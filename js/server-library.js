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
            return matches.find(row => row.id === preferredId) || matches[0] || null;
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
        async saveScore({ attachment, expectedMatch, revision, ...score }) {
            const id = score.reuseMatching && expectedMatch?.id;
            const record = encodeRecord({ ...score, ...(id ? { id } : {}) });
            if (attachment && score.reuseMatching) record.revision = revision;
            if (attachment) Object.assign(record, { pdf: attachment.pdf, pdfData: binary(await attachment.file.arrayBuffer()) });
            return send('scores', record);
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
            const result = { added: plan.added, skipped: plan.skipped, foldersAdded: plan.foldersAdded, foldersReused: plan.foldersReused };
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
