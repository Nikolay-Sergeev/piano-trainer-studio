// Keep the local adapter for static hosting and use authenticated storage on the LAN app.
(() => {
    const api = window.PianoAPI;
    if (!api) return;
    const { request } = api;
    const esc = encodeURIComponent;
    const path = id => `scores/${esc(id)}`;
    const ascending = key => (a, b) => String(a[key] || '').localeCompare(String(b[key] || ''));
    const bytesOf = value => typeof value === 'string' ? new TextEncoder().encode(value) : value;
    const send = (endpoint, data, method = 'POST') => request(endpoint, { method, data });
    const binary = value => LibraryPDF.encode(bytesOf(value));
    let listing;

    function catalog() {
        if (!listing) listing = request('library').finally(() => { listing = null; });
        return listing;
    }

    async function loadScore(score) {
        const response = await request(`${path(score.id)}/file`, { response: 'raw' });
        const bytes = await response.arrayBuffer();
        const rawData = score.fileType === 'mxl' ? bytes : api.xmlText(bytes, score.encoding);
        const details = { ...score, rawData };
        Object.defineProperty(details, 'originalBytes', { value: bytes });
        if (typeof rawData === 'string' && (score.encoding !== 'utf-8' || bytes.byteLength !== new TextEncoder().encode(rawData).byteLength)) {
            details.originalData = binary(bytes);
        }
        return details;
    }

    async function bulkLoad(scores) {
        const result = [];
        for (let index = 0; index < scores.length; index += 6) result.push(...await Promise.all(scores.slice(index, index + 6).map(loadScore)));
        return result;
    }

    function encodeRecord(score) {
        const { rawData, originalBytes, originalData, ...metadata } = score;
        return { ...metadata, ...(rawData === undefined ? {} : { data: originalData || binary(originalBytes || rawData) }) };
    }

    Object.assign(ScoreLibrary, {
        async init() {},
        async getAllFolders() { return (await catalog()).folders.sort(ascending('name')); },
        async getAllScores() { return (await catalog()).scores.sort(ascending('title')); },
        async getScoreCatalog() { return this.getAllScores(); },
        async getRecentScores(limit = 8) {
            return (await this.getAllScores()).filter(score => score.lastOpenedAt > 0)
                .sort((a, b) => b.lastOpenedAt - a.lastOpenedAt).slice(0, Math.max(0, limit));
        },
        async matchCatalogEntry(rawData, entries, preferredId) {
            return this.findMatchingScore(rawData, entries, AppState.currentScoreOriginalBytes, preferredId);
        },
        async matchingScores(rawData, entries, originalBytes) {
            const bytes = bytesOf(originalBytes || rawData);
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
            return entries.filter(row => row.checksum === hash);
        },
        async findMatchingScore(rawData, scores = null, originalBytes = null, preferredId = null) {
            const matches = await this.matchingScores(rawData, scores || await this.getAllScores(), originalBytes);
            return matches.find(row => row.id === preferredId) || matches.find(row => !row.copyId) || matches[0] || null;
        },
        async saveCandidates(source) {
            const { scores, revision } = await catalog();
            return { matches: await this.matchingScores(source.rawData, scores, source.originalBytes), revision };
        },
        async createFolder(name) { return send('folders', { name }); },
        async renameFolder(id, name) { return send(`folders/${esc(id)}`, { name }, 'PATCH'); },
        async deleteFolder(id) { return request(`folders/${esc(id)}`, { method: 'DELETE' }); },
        async deleteFoldersAndScores(ids) {
            const deleteFolders = [...new Set(ids.filter(Boolean))];
            if (deleteFolders.length) await send('library/batch', { deleteFolders, includingScores: true });
            return deleteFolders.length;
        },
        async separateLegacyCopies(source) {
            if (source.copyId) return source;
            const {scores, revision} = await catalog();
            const rows = scores.filter(row => row.checksum === source.checksum && !row.copyId)
                .sort((a,b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
            if (!rows.some(row => row.id === source.id)) return this.getScoreById(source.id);
            if (rows.length < 2) return source;
            const updates = rows.slice(1).map(({id}) => ({id, copyId:'legacy-' + scoreContentFingerprint(id,'saved-edition-v1')}));
            await send('library/batch', {revision, scores:updates});
            for (const update of updates) {
                const warning = await PracticeTransfer.copyPreferences(source, {...source, ...update});
                if (warning) api.updateStatus(warning);
            }
            return Object.assign(source, updates.find(row => row.id === source.id));
        },
        async duplicateScore(id) {
            const source = await this.separateLegacyCopies(await this.getScoreById(id));
            const {scores, revision} = await catalog();
            const record = encodeRecord(source);
            delete record.id;
            delete record.mergeIds;
            Object.assign(record, {copyId:makeLibraryId(), title:this.copyTitle(source.title,scores),
                createdAt:Date.now(), lastOpenedAt:null, revision});
            if (source.pdf) record.pdfData = binary((await this.getPdf(source.pdf.hash)).bytes);
            const copy = await send('scores', record);
            return {source, copy:{...copy, rawData:source.rawData}};
        },
        async detachPdf(id, hash) {
            const {scores, revision} = await catalog();
            if (scores.find(row => row.id === id)?.pdf?.hash !== hash) return false;
            await send('library/batch', {revision, scores:[{id, removePdf:true}]});
            return true;
        },
        async saveScore({ attachment, expectedMatch, revision, copy, ...score }) {
            if (copy) score.copyId = makeLibraryId();
            const id = score.reuseMatching && expectedMatch?.id;
            const record = encodeRecord({ ...score, ...(id ? { id } : {}) });
            if (attachment && score.reuseMatching) record.revision = revision;
            if (attachment) Object.assign(record, { pdf: attachment.pdf, pdfData: binary(await attachment.file.arrayBuffer()) });
            const saved = await send('scores', record);
            return {...saved, rawData:score.rawData};
        },
        async getPdf(hash) {
            const response = await request(`pdfs/${esc(hash)}`, { response: 'raw' });
            return { hash, bytes: await response.arrayBuffer() };
        },
        async updatePdfMapping(id, hash, boxes, mapping, { noteAnchors, showMeasureBoxes, showBeatGuide, showAutomaticNotes } = {}) {
            await send(`${path(id)}/pdf-mapping`, { hash, boxes, mapping, noteAnchors, showMeasureBoxes, showBeatGuide, showAutomaticNotes }, 'PATCH');
            return true;
        },
        async getScoresByIds(ids) {
            const scores = new Map((await catalog()).scores.map(score => [score.id, score]));
            return bulkLoad(ids.map(id => scores.get(id)).filter(Boolean));
        },
        async getScoreById(id) { return id ? loadScore(await request(path(id))) : null; },
        async updateScoreMetadata(id, changes) { return send(path(id), changes, 'PATCH'); },
        async moveScoresToFolder(ids, folderId = null) {
            const scores = [...new Set(ids.filter(Boolean))].map(id => ({ id, folderId }));
            if (scores.length) await send('library/batch', { scores });
            return scores.length;
        },
        async deleteScores(ids) {
            const deleteScores = [...new Set(ids.filter(Boolean))];
            if (deleteScores.length) await send('library/batch', { deleteScores });
            return deleteScores.length;
        },
        async readMergeSnapshot(withPdfs = false, includesScore = () => true) {
            const snapshot = await catalog();
            const selected = snapshot.scores.filter(includesScore);
            const scores = await bulkLoad(selected);
            if (!withPdfs) return { ...snapshot, scores };
            const hashes = [...new Set(scores.flatMap(score => score.pdf ? [score.pdf.hash] : []))];
            const pdfs = [];
            for (let i = 0; i < hashes.length; i += 4) pdfs.push(...await Promise.all(hashes.slice(i, i + 4).map(hash => this.getPdf(hash))));
            return { ...snapshot, scores, pdfs };
        },
        async applyBackupMerge(prepared, choices = {}, openAfterImport = false) {
            const plan = this.planBackupMerge(prepared, choices);
            const { folders, scores, openId } = this.buildMergeChanges(plan, prepared.snapshot);
            const pdfs = {};
            const changes = scores.map(({ record, added, pdf, replace }) => {
                const encoded = encodeRecord(added ? record : { id: record.id, mergeIds: record.mergeIds });
                if (replace) encoded.title = record.title;
                if (pdf) {
                    pdfs[pdf.hash] ||= binary(prepared.incoming.pdfs.get(pdf.hash));
                    encoded.pdf = pdf;
                }
                return encoded;
            });
            await send('library/batch', { revision: prepared.snapshot.revision, folders: folders.map(row => row.record), scores: changes, pdfs });
            const result = { added: plan.added, skipped: plan.skipped, foldersAdded: plan.foldersAdded, foldersReused: plan.foldersReused };
            if (openAfterImport && plan.scoreRows.length === 1) result.openId = openId;
            if (prepared.practice) {
                try {
                    result.practice = PracticeTransfer.merge(prepared.practice, true);
                    await api.flushPreferences();
                } catch { result.practice = 'Library saved. Some practice data could not be restored.'; }
            }
            return result;
        }
    });
})();
