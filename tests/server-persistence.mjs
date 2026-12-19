import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { Auth } from '../server/auth.mjs';
import { createApp } from '../server/index.mjs';
import { openStore } from '../server/store.mjs';
import { digest } from '../server/files.mjs';

const origin = 'https://piano.example.lan';
const password = 'unique disposable test passphrase';
const xml = readFileSync(new URL('./fixtures/wide-measure.musicxml', import.meta.url));
const pdfFile = readFileSync(new URL('./fixtures/grand-staff-repeat.pdf', import.meta.url));
const demo = JSON.parse(readFileSync(new URL('../assets/Starter_Scores.json', import.meta.url)));
const mxl = Buffer.from(demo.scores.find(score => score.fileType === 'mxl').rawData.bytes);
const pdf = { hash: 'fixture-pdf-fingerprint', fileName: 'Edition.pdf', pageCount: 2, boxes: {}, mapping: [1, null] };

async function start(directory) {
    const server = createApp({ directory, origin });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        stop: () => new Promise(resolve => server.close(resolve)),
        async request(path, { method = 'GET', data, cookie, requestOrigin = origin, redirect = 'manual' } = {}) {
            return fetch(`${base}${path}`, { method, redirect, headers: { Origin: requestOrigin, ...(cookie ? { Cookie: cookie } : {}),
                ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: data === undefined ? undefined : JSON.stringify(data) });
        }
    };
}

async function signIn(app, username) {
    const result = await app.request('/api/v1/auth/login', { method: 'POST', data: { username, password, remember: true } });
    assert.equal(result.status, 200);
    const cookie = result.headers.get('set-cookie');
    assert.match(cookie, /Secure; HttpOnly; SameSite=Strict; Max-Age=/);
    return cookie.split(';')[0];
}

async function status(response, code) {
    assert.equal(response.status, code, `${response.status} ${response.url}: ${response.ok ? '' : await response.clone().text()}`);
    return response;
}

test('account isolation, exact score and PDF bytes, atomic changes, attempt retries and restored sessions', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'piano-integration-'));
    const data = join(temporary, 'data');
    const backupRoot = join(temporary, 'backups');
    const restored = join(temporary, 'restored');
    mkdirSync(data);
    let app;
    try {
        const store = openStore(data);
        assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 1);
        const auth = new Auth(store);
        await auth.provision('owner', password);
        await auth.provision('second', password);
        store.db.close();
        app = await start(data);
        await status(await app.request('/'), 303);
        await status(await app.request('/.env'), 404);
        await status(await app.request('/session.js'), 401);
        await status(await app.request('/api/v1/scores/hidden/file'), 401);
        await status(await app.request('/api/v1/auth/login', { method: 'POST', data: { username: 'owner', password: 'bad-password' } }), 401);
        const cookie = await signIn(app, 'owner');
        const second = await signIn(app, 'second');
        const call = (path, method, data, requestOrigin) => app.request(`/api/v1/${path}`, { method, data, cookie, requestOrigin });
        await status(await app.request('/session.js', { cookie }), 200);
        await status(await call('folders', 'POST', { name: 'Blocked' }, 'https://unrelated.example.lan'), 403);
        const folder = await (await status(await call('folders', 'POST', { name: 'Lessons' }), 201)).json();
        const scoreRequest = { folderId: folder.id, fileName: 'Study.musicxml', fileType: 'xml', data: xml.toString('base64') };
        await status(await call('scores', 'POST', { ...scoreRequest, data: Buffer.from('<bad/>').toString('base64') }), 422);
        const score = await (await status(await call('scores', 'POST', scoreRequest), 201)).json();
        assert.equal(score.checksum, digest(xml));
        const again = await (await status(await call('scores', 'POST', { ...scoreRequest, reuseMatching: true }), 201)).json();
        assert.equal(again.id, score.id);
        const copy = await (await status(await call('scores', 'POST', { ...scoreRequest, title: 'Arrangement', copyId: 'independent-copy' }), 201)).json();
        assert.equal(copy.copyId, 'independent-copy');
        await status(await call('scores', 'POST', { ...scoreRequest, copyId: copy.copyId }), 409);
        await status(await call('scores', 'POST', { ...scoreRequest, copyId: 'bad' }), 400);
        assert.notEqual(copy.id, score.id);
        assert.equal(readdirSync(join(data, 'scores')).length, 1);
        await status(await call('scores', 'POST', { fileName: 'Demo.mxl', fileType: 'mxl', data: mxl.toString('base64') }), 201);
        const scorePath = `scores/${score.id}`;
        assert.deepEqual(Buffer.from(await (await status(await call(`${scorePath}/file`, 'GET'), 200)).arrayBuffer()), xml);
        await status(await app.request(`/api/v1/${scorePath}/file`, { cookie: second }), 404);
        await status(await call(`${scorePath}/pdf`, 'POST', { pdf, data: 'YXNk' }), 422);
        const scanSource = 'a'.repeat(32);
        const guide = { source: 1, enabled: false, needsReview: true, points: [{ t: 0, x: .3 }, { t: 50000000, x: null, candidates: [.6, .7] }] };
        const frame = { page: 1, x: .1, y: .2, w: .6, h: .1, automatic: false, highlights: guide };
        const scanned = { ...pdf, scanSource, boxes: { 1: frame } };
        const attached = await (await status(await call(`${scorePath}/pdf`, 'POST', { pdf: scanned, data: pdfFile.toString('base64') }), 200)).json();
        assert.deepEqual(attached.pdf, scanned);
        const mapping = { hash: pdf.hash, boxes: { 1: { page: 1, x: .1, y: .2, w: .6, h: .1 } }, mapping: [1, 1] };
        const changed = await (await status(await call(`${scorePath}/pdf-mapping`, 'PATCH', mapping), 200)).json();
        assert.deepEqual(changed.pdf.mapping, [1, 1]);
        const markers = { ...mapping, boxes: {}, noteAnchors: { 1: frame }, showMeasureBoxes: false, showBeatGuide: false, showAutomaticNotes: true };
        const saved = await (await status(await call(`${scorePath}/pdf-mapping`, 'PATCH', markers), 200)).json();
        assert.deepEqual(saved.pdf, { ...scanned, ...markers });
        for (const key of ['showBeatGuide', 'showAutomaticNotes']) {
            await status(await call(`${scorePath}/pdf-mapping`, 'PATCH', { ...markers, [key]: 'no' }), 400);
        }
        for (const highlights of [undefined, { ...guide, points: [{ t: 1, x: null, candidates: [2] }] },
            { ...guide, points: [{ t: 1, x: .5 }, { t: 2, x: .4 }] }, { ...guide, enabled: 'no' }]) {
            await status(await call(`${scorePath}/pdf-mapping`, 'PATCH', { ...markers, noteAnchors: { 1: { ...frame, highlights } } }), 400);
        }
        await status(await app.request(`/api/v1/pdfs/${pdf.hash}`, { cookie: second }), 404);
        const catalog = await (await call('library', 'GET')).json();
        await status(await call(scorePath, 'PATCH', { favorite: true, difficulty: 'Beginner' }), 200);
        await status(await call('scores', 'POST', { ...scoreRequest, id: score.id, revision: catalog.revision,
            pdf, pdfData: pdfFile.toString('base64') }), 409);
        assert.deepEqual((await (await call(scorePath, 'GET')).json()).pdf, saved.pdf);
        await status(await call('library/batch', 'POST', { revision: catalog.revision, deleteScores: [score.id] }), 409);
        await status(await call('library/batch', 'POST', { folders: [{ id: 'temporary', name: 'Rollback' }], scores: [{ ...scoreRequest, folderId: 'missing' }] }), 404);
        assert(!(await (await call('folders', 'GET')).json()).some(item => item.id === 'temporary'));
        await status(await call('preferences', 'PATCH', { pt_trainerZoom: '110', 'pt_hand_assignment:abc': '{"left":2}' }), 200);
        await status(await call(`${scorePath}/preferences`, 'PATCH', { zoom: '110' }), 200);
        const end = Date.now();
        const attempt = { id: 'attempt-1', scoreId: score.id, startedAt: end - 8000, endedAt: end, durationMs: 6500, mode: 'wait', hands: 'right',
            measureFrom: 1, measureTo: 3, startBpm: 120, endBpm: 120, startPercent: 100, endPercent: 100, correct: 7, wrong: 1, missed: 1, completed: true };
        const first = await (await status(await call('practice/attempts', 'POST', attempt), 201)).json();
        assert.equal(first.accuracy, 7 / 9);
        const retry = await (await status(await call('practice/attempts', 'POST', attempt), 201)).json();
        assert.deepEqual(retry, first);
        assert.equal((await (await call(`${scorePath}/progress`, 'GET')).json()).attempts.length, 1);
        const snapshot = execFileSync(process.execPath, ['server/admin.mjs', 'backup', backupRoot], { encoding: 'utf8', env: { ...process.env, PIANO_DATA_DIR: data } }).trim();
        execFileSync(process.execPath, ['server/admin.mjs', 'restore', snapshot, restored]);
        await app.stop();
        app = await start(restored);
        const settings = await (await status(await call('preferences', 'GET'), 200)).json();
        assert.equal(settings.pt_trainerZoom, '110');
        assert.deepEqual((await (await status(await call(scorePath, 'GET'), 200)).json()).pdf, saved.pdf);
        assert.deepEqual(Buffer.from(await (await status(await call(`${scorePath}/pdf`, 'GET'), 200)).arrayBuffer()), pdfFile);
        assert.equal((await (await call(`${scorePath}/progress`, 'GET')).json()).attempts.length, 1);
        await status(await call('auth/change-password', 'POST', { currentPassword: password, newPassword: 'new disposable passphrase 2' }), 200);
        await status(await call('auth/me', 'GET'), 401);
        await status(await app.request('/api/v1/auth/logout', { method: 'POST', cookie: second }), 200);
        await status(await app.request('/api/v1/auth/me', { cookie: second }), 401);
    } finally {
        if (app) await app.stop();
        rmSync(temporary, { recursive: true, force: true });
    }
});
