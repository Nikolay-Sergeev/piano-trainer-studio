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
        async findMatchingScore(rawData, scores = null, originalBytes = null, preferredId = null) {
            const bytes = bytesOf(originalBytes || rawData);
            const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
            const entries = scores || await this.getAllScores();
            return entries.find(row => row.id === preferredId && row.checksum === hash) || entries.find(row => row.checksum === hash) || null;
        },
        async createFolder(name) { return send('folders', { name }); },
        async renameFolder(id, name) { return send(`folders/${esc(id)}`, { name }, 'PATCH'); },
        async deleteFolder(id) { return request(`folders/${esc(id)}`, { method: 'DELETE' }); },
        async deleteFoldersAndScores(ids) {
            const deleteFolders = [...new Set(ids.filter(Boolean))];
            if (deleteFolders.length) await send('library/batch', { deleteFolders, includingScores: true });
            return deleteFolders.length;
        },
        async saveScore({ attachment, preferredId, ...score }) {
            let id;
            if (score.reuseMatching && preferredId) {
                const target = await this.findMatchingScore(score.rawData, null, score.originalBytes, preferredId);
                id = target?.id;
            }
            const record = encodeRecord({ ...score, ...(id ? { id } : {}) });
            if (attachment) Object.assign(record, { pdf: attachment.pdf, pdfData: binary(await attachment.file.arrayBuffer()) });
            return send('scores', record);
        },
        async getPdf(hash) {
            const response = await request(`pdfs/${esc(hash)}`, { response: 'raw' });
            return { hash, bytes: await response.arrayBuffer() };
        },
        async updatePdfMapping(id, hash, boxes, mapping, { noteAnchors, showMeasureBoxes } = {}) {
            await send(`${path(id)}/pdf-mapping`, { hash, boxes, mapping, noteAnchors, showMeasureBoxes }, 'PATCH');
            return true;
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
        async readMergeSnapshot(withPdfs = false, folderId = null) {
            const snapshot = await catalog();
            const selected = folderId ? snapshot.scores.filter(score => score.folderId === folderId) : snapshot.scores;
            const scores = await bulkLoad(selected);
            if (!withPdfs) return { ...snapshot, scores };
            const hashes = [...new Set(scores.flatMap(score => score.pdf ? [score.pdf.hash] : []))];
            const pdfs = [];
            for (let i = 0; i < hashes.length; i += 4) pdfs.push(...await Promise.all(hashes.slice(i, i + 4).map(hash => this.getPdf(hash))));
            return { ...snapshot, scores, pdfs };
        },
        async applyBackupMerge(prepared, choices = {}) {
            const plan = this.planBackupMerge(prepared, choices);
            const { folders, scores } = this.buildMergeChanges(plan, prepared.snapshot);
            const pdfs = {};
            const changes = scores.map(({ record, added, pdf }) => {
                const encoded = encodeRecord(added ? record : { id: record.id, mergeIds: record.mergeIds });
                if (pdf) {
                    pdfs[pdf.hash] ||= binary(prepared.incoming.pdfs.get(pdf.hash));
                    encoded.pdf = pdf;
                }
                return encoded;
            });
            await send('library/batch', { revision: prepared.snapshot.revision, folders: folders.map(row => row.record), scores: changes, pdfs });
            return { added: plan.added, skipped: plan.skipped, foldersAdded: plan.foldersAdded, foldersReused: plan.foldersReused };
        }
    });
})();
