import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ensure, id, integer, object, string } from './http.mjs';
import { fromBase64, PDF_LIMIT, SCORE_LIMIT, validatePdf, validateScore } from './files.mjs';

const own = (value, key) => Object.hasOwn(value, key);
const now = () => Date.now();
const statuses = ['new', 'learning', 'practicing', 'mastered'];
const decode = row => row ? JSON.parse(row.metadata) : null;

export function openStore(root) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const dir of ['scores', 'pdf']) mkdirSync(join(root, dir), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(root, 'piano-trainer.sqlite'));
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000');
    const store = new Store(root, db);
    store.transaction(() => {
        const version = db.prepare('PRAGMA user_version').get().user_version;
        ensure(version <= 1, 'Database version is newer than this server.', 503);
        if (version === 0) db.exec(`${readFileSync(new URL('./migrations/001.sql', import.meta.url), 'utf8')}\nPRAGMA user_version=1;`);
    });
    return store;
}

function dates(record, previous) {
    return { createdAt: previous?.createdAt || (Number.isSafeInteger(record.createdAt) && record.createdAt > 0 ? record.createdAt : now()), updatedAt: now() };
}

function aliases(record) {
    const value = record.mergeIds || [];
    ensure(Array.isArray(value) && value.length <= 2048, 'Invalid saved identities.');
    return [...new Set(value.map(id))];
}

function fileName(value) {
    const name = string(value, 240, 'file name');
    ensure(!/[/\\\p{Cc}]/u.test(name), 'Invalid file name.');
    return name;
}

function scoreMetadata(changes, previous = {}) {
    const record = {};
    for (const [key, limit] of Object.entries({ title: 300, composer: 300, difficulty: 60, license: 300, notes: 4000, source: 2048, sourceFileName: 240 })) {
        if (own(changes, key)) record[key] = string(changes[key], limit, key, key !== 'title').trim();
    }
    if (record.source) ensure(/^https?:\/\//i.test(record.source), 'Source must be an HTTP(S) URL.');
    if (own(changes, 'favorite')) {
        ensure(typeof changes.favorite === 'boolean', 'Invalid favorite.');
        record.favorite = changes.favorite;
    }
    if (own(changes, 'status')) {
        ensure(statuses.includes(changes.status), 'Invalid learning status.');
        record.status = changes.status;
    }
    if (own(changes, 'folderId')) record.folderId = changes.folderId === null ? null : id(changes.folderId);
    if (own(changes, 'lastOpenedAt')) record.lastOpenedAt = changes.lastOpenedAt === null ? null : integer(changes.lastOpenedAt, 0, 9e15, 'last opened timestamp');
    if (own(changes, 'mergeIds')) record.mergeIds = aliases(changes);
    return { ...previous, ...record, ...dates(changes, previous) };
}

function optionalFlag(record, key) {
    if (!own(record, key)) return {};
    ensure(typeof record[key] === 'boolean', `Invalid PDF ${key}.`);
    return { [key]: record[key] };
}

function pdfHighlights(value) {
    const guide = object(value);
    const source = integer(guide.source, 1, Number.MAX_SAFE_INTEGER, 'PDF source measure');
    ensure(Array.isArray(guide.points) && guide.points.length, 'Invalid PDF highlights.');
    const position = x => Number.isFinite(x) && x >= 0 && x <= 1;
    let lastTime = -1, lastX = -1;
    const points = guide.points.map(point => {
        const { t, x, candidates } = object(point);
        lastTime = integer(t, lastTime + 1, 99999999, 'PDF note time');
        if (x !== null) {
            ensure(position(x) && x > lastX, 'Invalid PDF note position.');
            lastX = x;
        }
        if (candidates === undefined) return { t, x };
        ensure(Array.isArray(candidates) && candidates.every(position), 'Invalid PDF suggestions.');
        return { t, x, candidates };
    });
    return { source, points, ...optionalFlag(guide, 'enabled'), ...optionalFlag(guide, 'needsReview') };
}

function pdfBoxes(value, pageCount, requireHighlights = false) {
    const entries = Object.entries(object(value));
    ensure(entries.length <= 10000, 'Too many PDF boxes.');
    return Object.fromEntries(entries.map(([number, box]) => {
        ensure(/^[1-9][0-9]{0,4}$/.test(number), 'Invalid measure number.');
        object(box);
        const { page, x, y, w, h } = box;
        integer(page, 1, pageCount, 'PDF page');
        ensure([x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1.000001 && y + h <= 1.000001, 'Invalid PDF measure box.');
        const frame = { page, x, y, w, h, ...optionalFlag(box, 'automatic') };
        if (requireHighlights || own(box, 'highlights')) frame.highlights = pdfHighlights(box.highlights);
        return [number, frame];
    }));
}

function attachment(value) {
    const entry = object(value);
    const hash = string(entry.hash, 128, 'PDF identifier');
    ensure(/^[a-zA-Z0-9:_-]+$/.test(hash), 'Invalid PDF identifier.');
    const pageCount = integer(entry.pageCount, 1, 2000, 'page count');
    const boxes = pdfBoxes(entry.boxes, pageCount);
    ensure(Array.isArray(entry.mapping) && entry.mapping.length <= 20000, 'Invalid PDF mapping.');
    const mapping = entry.mapping.map(number => number === null ? null : integer(number, 1, 99999, 'PDF measure mapping'));
    const pdf = { hash, fileName: fileName(entry.fileName), pageCount, boxes, mapping,
        ...optionalFlag(entry, 'showMeasureBoxes'), ...optionalFlag(entry, 'showBeatGuide'), ...optionalFlag(entry, 'showAutomaticNotes') };
    if (own(entry, 'noteAnchors')) pdf.noteAnchors = pdfBoxes(entry.noteAnchors, pageCount, true);
    if (own(entry, 'scanSource')) {
        ensure(typeof entry.scanSource === 'string' && /^[a-f0-9]{32}$/.test(entry.scanSource), 'Invalid Audiveris source.');
        pdf.scanSource = entry.scanSource;
    }
    return pdf;
}

export class Store {
    constructor(root, db) {
        this.root = root;
        this.db = db;
    }
    transaction(operation) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = operation();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }
    file(kind, hash) {
        return join(this.root, kind === 'pdf' ? 'pdf' : 'scores', hash);
    }
    putFile(bytes, descriptor) {
        const target = this.file(descriptor.kind, descriptor.hash);
        if (existsSync(target)) return;
        const temporary = `${target}.${randomUUID()}.tmp`;
        const fd = openSync(temporary, 'wx', 0o600);
        try {
            try {
                writeFileSync(fd, bytes);
                fsyncSync(fd);
            } finally { closeSync(fd); }
            renameSync(temporary, target);
            const directory = openSync(this.file(descriptor.kind, ''), 'r');
            try { fsyncSync(directory); } finally { closeSync(directory); }
        } finally {
            if (existsSync(temporary)) unlinkSync(temporary);
        }
    }
    pruneFiles() {
        for (const [kind, column] of [['score', 'score_hash'], ['pdf', 'pdf_hash']]) {
            const used = new Set(this.db.prepare(`SELECT DISTINCT ${column} AS hash FROM scores WHERE ${column} IS NOT NULL`).all().map(row => row.hash));
            for (const name of readdirSync(this.file(kind, ''))) {
                if (!used.has(name) && /^(?:[a-f0-9]{64}|[a-f0-9]{64}\.[a-f0-9-]+\.tmp)$/.test(name)) unlinkSync(this.file(kind, name));
            }
        }
    }
    version(user) {
        return this.db.prepare('SELECT library_revision AS revision FROM users WHERE id=?').get(user).revision;
    }
    change(user, action, revision) {
        try {
            return this.transaction(() => {
                if (revision !== undefined) ensure(revision === this.version(user), 'The library changed. Refresh and retry.', 409);
                const result = action();
                this.db.prepare('UPDATE users SET library_revision=library_revision+1 WHERE id=?').run(user);
                return result;
            });
        } finally {
            // Orphan files from a rejected write are also reclaimed on process startup.
            if (this.cleanupNeeded) {
                this.cleanupNeeded = false;
                this.pruneFiles();
            }
        }
    }
    folders(user) {
        return this.db.prepare('SELECT metadata FROM folders WHERE user_id=? ORDER BY id').all(user).map(decode);
    }
    putFolder(user, record, create = false) {
        const key = id(record.id ?? randomUUID());
        const previous = decode(this.db.prepare('SELECT metadata FROM folders WHERE user_id=? AND id=?').get(user, key));
        if (create) ensure(!previous, 'Folder already exists.', 409);
        const folder = { ...previous, id: key, name: string(record.name ?? previous?.name, 160, 'folder name').trim(), ...dates(record, previous) };
        if (own(record, 'mergeIds')) folder.mergeIds = aliases(record);
        this.db.prepare(`INSERT INTO folders(user_id,id,metadata) VALUES(?,?,?)
            ON CONFLICT(user_id,id) DO UPDATE SET metadata=excluded.metadata`).run(user, key, JSON.stringify(folder));
        return folder;
    }
    deleteFolder(user, key, includingScores = false) {
        const occupants = this.db.prepare('SELECT id FROM scores WHERE user_id=? AND folder_id=?').all(user, key);
        ensure(includingScores || !occupants.length, 'Folder must be empty before deleting.', 409);
        for (const score of occupants) this.deleteScore(user, score.id);
        const changed = this.db.prepare('DELETE FROM folders WHERE user_id=? AND id=?').run(user, key).changes;
        ensure(changed, 'Folder not found.', 404);
    }
    getScoreRow(user, key) {
        const row = this.db.prepare('SELECT * FROM scores WHERE user_id=? AND id=?').get(user, key);
        ensure(row, 'Score not found.', 404);
        return row;
    }
    scores(user) {
        return this.db.prepare(`SELECT metadata, (SELECT max(ended_at) FROM attempts a WHERE a.user_id=s.user_id AND a.score_id=s.id) AS lastPracticedAt
            FROM scores s WHERE user_id=? ORDER BY id`).all(user).map(row => ({ ...decode(row), lastPracticedAt: row.lastPracticedAt }));
    }
    findScore(user, hash) {
        ensure(/^[a-f0-9]{64}$/.test(hash), 'Invalid checksum.');
        return decode(this.db.prepare('SELECT metadata FROM scores WHERE user_id=? AND score_hash=? ORDER BY id LIMIT 1').get(user, hash));
    }
    async prepareScore(record) {
        const bytes = fromBase64(record.data, SCORE_LIMIT);
        const fileType = record.fileType === 'musicxml' ? 'xml' : record.fileType;
        const descriptor = await validateScore(bytes, fileType);
        const filename = fileName(record.fileName);
        ensure(fileType === 'mxl' ? /\.mxl$/i.test(filename) : /\.(xml|musicxml)$/i.test(filename), 'File name does not match the score format.');
        return { bytes, descriptor, fileType, filename };
    }
    preparePdf(pdf, data) {
        const metadata = attachment(pdf);
        const bytes = fromBase64(data, PDF_LIMIT);
        return { bytes, descriptor: validatePdf(bytes), metadata };
    }
    putScore(user, record, prepared, pdf) {
        const key = id(record.id ?? randomUUID());
        const row = this.db.prepare('SELECT * FROM scores WHERE user_id=? AND id=?').get(user, key);
        const previous = decode(row);
        let metadata;
        let scoreHash = row?.score_hash;
        let pdfHash = row?.pdf_hash ?? null;
        if (prepared) {
            if (record.reuseMatching && !row) {
                const match = this.findScore(user, prepared.descriptor.hash);
                if (match) return pdf ? this.putScore(user, { id: match.id }, null, pdf) : match;
            }
            ensure(!row || scoreHash === prepared.descriptor.hash, 'An existing score cannot be replaced with different bytes.', 409);
            this.cleanupNeeded = true;
            this.putFile(prepared.bytes, prepared.descriptor);
            scoreHash = prepared.descriptor.hash;
            const base = { id: key, folderId: null, status: 'new', favorite: false, ...(previous || dates(record)) };
            metadata = scoreMetadata({ title: prepared.descriptor.title || prepared.filename.replace(/\.(mxl|musicxml|xml)$/i, ''), composer: prepared.descriptor.composer, ...record }, base);
            Object.assign(metadata, { checksum: scoreHash, fileName: prepared.filename, fileType: prepared.fileType, encoding: prepared.descriptor.encoding });
        } else {
            ensure(previous, 'Score not found.', 404);
            metadata = scoreMetadata(record, previous);
        }
        if (own(record, 'copyId')) {
            ensure(typeof record.copyId === 'string' && /^[a-z0-9-]{8,100}$/i.test(record.copyId), 'Invalid copy identity.');
            ensure(!previous?.copyId || previous.copyId === record.copyId, 'Copy identity changed.', 409);
            const conflict = this.db.prepare("SELECT 1 FROM scores WHERE user_id=? AND id<>? AND json_extract(metadata,'$.copyId')=? LIMIT 1").get(user, key, record.copyId);
            ensure(!conflict, 'Copy identity already in use.', 409);
            metadata.copyId = record.copyId;
        }
        if (pdf) {
            const alias = this.db.prepare('SELECT pdf_hash FROM scores WHERE user_id=? AND pdf_alias=? LIMIT 1').get(user, pdf.metadata.hash);
            ensure(!alias || alias.pdf_hash === pdf.descriptor.hash, 'PDF fingerprint is already used by a different file.', 409);
            this.cleanupNeeded = true;
            this.putFile(pdf.bytes, pdf.descriptor);
            metadata.pdf = pdf.metadata;
            pdfHash = pdf.descriptor.hash;
        }
        if (record.removePdf && pdfHash) {
            this.cleanupNeeded = true;
            delete metadata.pdf;
            pdfHash = null;
        }
        if (record.pdfMapping) {
            ensure(metadata.pdf && metadata.pdf.hash === record.pdfMapping.hash, 'The attached PDF changed.', 409);
            const { boxes, mapping } = record.pdfMapping;
            const updated = { ...metadata.pdf, boxes, mapping };
            for (const key of ['noteAnchors', 'showMeasureBoxes', 'showBeatGuide', 'showAutomaticNotes']) {
                if (own(record.pdfMapping, key)) updated[key] = record.pdfMapping[key];
            }
            metadata.pdf = attachment(updated);
        }
        ensure(metadata.folderId === null || this.db.prepare('SELECT 1 FROM folders WHERE user_id=? AND id=?').get(user, metadata.folderId), 'Folder not found.', 404);
        this.db.prepare(`INSERT INTO scores(user_id,id,folder_id,score_hash,pdf_hash,pdf_alias,metadata) VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(user_id,id) DO UPDATE SET folder_id=excluded.folder_id,score_hash=excluded.score_hash,pdf_hash=excluded.pdf_hash,pdf_alias=excluded.pdf_alias,metadata=excluded.metadata`)
            .run(user, key, metadata.folderId, scoreHash, pdfHash, metadata.pdf?.hash ?? null, JSON.stringify(metadata));
        return metadata;
    }
    deleteScore(user, key) {
        ensure(this.db.prepare('DELETE FROM scores WHERE user_id=? AND id=?').run(user, key).changes, 'Score not found.', 404);
        this.cleanupNeeded = true;
    }
    async applyBatch(user, batch) {
        const folders = batch.folders ?? [];
        const scores = batch.scores ?? [];
        ensure(Array.isArray(folders) && folders.length <= 2000 && Array.isArray(scores) && scores.length <= 3000, 'Invalid library batch.');
        const pdfs = object(batch.pdfs ?? {});
        const pdfCache = new Map();
        const rows = [];
        for (const record of scores) {
            object(record);
            let pdf;
            if (record.pdf) {
                const metadata = attachment(record.pdf);
                if (!pdfCache.has(metadata.hash)) pdfCache.set(metadata.hash, this.preparePdf(metadata, own(pdfs, metadata.hash) ? pdfs[metadata.hash] : undefined));
                pdf = { ...pdfCache.get(metadata.hash), metadata };
            }
            rows.push({ record, pdf, prepared: own(record, 'data') ? await this.prepareScore(record) : null });
        }
        const scoreDeletes = batch.deleteScores ?? [];
        const folderDeletes = batch.deleteFolders ?? [];
        ensure(Array.isArray(scoreDeletes) && scoreDeletes.length <= 3000 && Array.isArray(folderDeletes) && folderDeletes.length <= 2000, 'Invalid library deletion.');
        return this.change(user, () => {
            for (const record of folders) this.putFolder(user, object(record), record.create === true);
            for (const { record, pdf, prepared } of rows) this.putScore(user, record, prepared, pdf);
            for (const key of scoreDeletes) this.deleteScore(user, id(key));
            for (const key of folderDeletes) this.deleteFolder(user, id(key), batch.includingScores === true);
            return { revision: this.version(user) + 1 };
        }, batch.revision);
    }
}
