// Run only with a disposable self-hosted account and library.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const origin = process.env.PT_TEST_ORIGIN;
const username = process.env.PT_TEST_USERNAME;
const passwordFile = process.env.PT_TEST_PASSWORD_FILE;
if (!origin || !username || !passwordFile) throw new Error('Set PT_TEST_ORIGIN, PT_TEST_USERNAME and PT_TEST_PASSWORD_FILE for a disposable account.');
const password = readFileSync(passwordFile, 'utf8').trim();
const title = `Browser Study ${randomUUID().slice(0, 8)}`;
const score = readFileSync(path.join(__dirname, 'fixtures', 'wide-measure.musicxml'), 'utf8')
    .replace(/<work-title>[^<]+<\/work-title>/, `<work-title>${title}</work-title>`);
const version = require('../version.json').version;

(async () => {
    const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
    try {
        const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true,
            ignoreHTTPSErrors: new URL(origin).hostname === '127.0.0.1' });
        const page = await context.newPage();
        const errors = [];
        const external = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => {
            const url = new URL(route.request().url());
            if (/^https?:$/.test(url.protocol) && url.origin !== origin) {
                external.push(url.hostname);
                return route.abort();
            }
            return route.continue();
        });
        await page.addInitScript(() => Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined }));
        await page.goto(origin);
        assert.match(page.url(), /\/login$/);
        assert.equal(await page.evaluate(() => isSecureContext), true);
        await page.getByLabel('Username').fill(username);
        await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByLabel('Remember me').check();
        await page.getByRole('button', { name: 'Sign in' }).click();
        await page.getByRole('heading', { name: 'Continue practicing' }).waitFor();
        assert.equal(await page.evaluate(() => window.__PT_ASSET_VERSION__), version);
        const session = (await context.cookies()).find(cookie => cookie.name === '__Host-piano-session');
        assert(session?.secure && session?.httpOnly && session.sameSite === 'Strict');
        if (await page.locator('#btn-help-got-it').isVisible()) await page.locator('#btn-help-got-it').click();
        await page.getByRole('button', { name: 'Library', exact: true }).first().click();
        await page.locator('#scores-panel.is-open:not(.hidden)').waitFor();
        const imported = page.waitForResponse(response => response.url().endsWith('/api/v1/scores') && response.request().method() === 'POST');
        await page.locator('#score-import-input').setInputFiles({ name: `${title}.musicxml`, mimeType: 'application/xml', buffer: Buffer.from(score) });
        const result = await imported;
        assert.equal(result.status(), 201, await result.text());
        const entry = await result.json();
        await page.locator('#scores-panel .scores-item-button:visible').filter({ hasText: entry.title }).first().click();
        await page.waitForFunction(id => AppState.currentScoreLibraryId === id && !!document.querySelector('#osmd-container svg'), entry.id);
        await page.locator('[data-piano-mode=listen]').click();
        assert(await page.evaluate(() => PianoStudio.listening && !AppState.practice.left && !AppState.practice.right));
        await page.locator('[data-piano-mode=wait]').click();
        assert(!await page.evaluate(() => PianoStudio.listening));
        await page.locator('#btn-play').click();
        await page.waitForFunction(() => AppState.isPlaying && !AppState.countInActive && AppState.expectedNotes.length > 0);
        const grading = await page.evaluate(() => {
            const pitches = AppState.expectedNotes.map(note => note.midi);
            let wrongPitch = 60;
            while (pitches.includes(wrongPitch)) wrongPitch++;
            const target = AppState.currentExpectedContext.enrolledTime;
            triggerVirtualKey(wrongPitch, true, 'ui');
            triggerVirtualKey(wrongPitch, false, 'ui');
            const stayed = AppState.currentExpectedContext.enrolledTime === target;
            for (const pitch of pitches) triggerVirtualKey(pitch, true, 'ui');
            for (const pitch of pitches) triggerVirtualKey(pitch, false, 'ui');
            return { stayed, correct: AppState.score.correct, wrong: AppState.score.wrong };
        });
        assert(grading.stayed && grading.correct > 0 && grading.wrong > 0, JSON.stringify(grading));
        await context.setOffline(true);
        await page.locator('#btn-play').click();
        await page.getByText('1 practice result pending sync').waitFor();
        await context.setOffline(false);
        await page.waitForFunction(() => !document.getElementById('piano-attempt-status').textContent);
        await page.getByRole('button', { name: 'Progress', exact: true }).click();
        await page.getByRole('cell', { name: entry.title, exact: true }).waitFor();
        await page.setViewportSize({ width: 820, height: 1180 });
        await page.getByRole('button', { name: 'Home', exact: true }).click();
        await page.getByRole('button', { name: 'Resume', exact: true }).click();
        await page.waitForFunction(id => !document.body.classList.contains('piano-dashboard') && !activeScoreLoads &&
            AppState.currentScoreLibraryId === id && AppState.mode === 'wait', entry.id);
        const attempts = await page.evaluate(async () => (await fetch('/api/v1/practice/attempts')).json());
        assert.equal(attempts.filter(attempt => attempt.scoreId === entry.id).length, 1);

        async function openLoopMenu() {
            if (await page.locator('#btn-looper').isVisible()) await page.locator('#btn-looper').click();
            else {
                await page.locator('#btn-more').click();
                await page.locator('#btn-more-loop').click();
            }
        }
        await openLoopMenu();
        await page.locator('#check-looper').check();
        await page.locator('#val-loop-max').fill('2');
        await page.locator('#val-loop-max').press('Tab');
        const loopSaved = page.waitForResponse(response => response.url().endsWith('/api/v1/preferences') &&
            response.request().method() === 'PATCH' && response.ok() && response.request().postDataJSON().continuePractice?.measureFrom === 2);
        await page.locator('#btn-loop-min-increase').click();
        await loopSaved;

        await page.waitForFunction(() => !activeScoreLoads);
        const transfer = await page.evaluate(async id => {
            const [source] = await ScoreLibrary.getScoresByIds([id]);
            const candidates = await ScoreLibrary.saveCandidates(source);
            const recent = await ScoreLibrary.getRecentScores(1);
            const key = scoreLoopStorageKey;
            const handsKey = await HandAssignment.sourceIdentity(source);
            const hands = { mode: 'staff', staff: { 1: 'right', 2: 'left' }, voice: {}, playAccompaniment: false };
            appLocalStorage.setItem(handsKey, JSON.stringify(hands));
            if (!setReviewLoop(1, 1)) throw new Error('Review loop unavailable');
            PianoPractice.remember();
            await PianoAPI.flushPreferences();
            const prefs = await PianoAPI.request('preferences');
            const backup = await ScoreLibrary.exportBackup();
            const loop = backup.practice.loops.find(item => item.scoreId === id);
            document.getElementById('return-review-loop').click();
            appLocalStorage.removeItem(key);
            appLocalStorage.removeItem(handsKey);
            await PianoAPI.flushPreferences();
            const imported = await ScoreLibrary.importBackup(backup);
            const restored = await PianoAPI.request('preferences');
            return { recent: recent[0]?.id, matching: candidates.matches.some(item => item.id === id),
                resume: prefs.continuePractice.measureFrom, loop, summary: imported.practice,
                hands, restoredHands: JSON.parse(restored[handsKey]), restored: JSON.parse(restored[key]) };
        }, entry.id);
        assert.deepEqual(transfer.restoredHands, transfer.hands);
        assert.equal(transfer.recent, entry.id);
        assert(transfer.matching);
        assert.equal(transfer.resume, 2);
        assert.equal(transfer.loop.min, 2);
        assert.match(transfer.summary, /Saved loops added: 1/);
        assert.deepEqual(transfer.restored, {enabled: true, min: 2, max: 2});

        const pdfData = readFileSync(path.join(__dirname, 'fixtures', 'wide-measure.pdf')).toString('base64');
        const marker = { page: 1, x: .1, y: .2, w: .6, h: .1,
            highlights: { source: 1, enabled: true, points: [{ t: 0, x: null, candidates: [.3] }] } };
        await page.evaluate(async ({ id, data, marker }) => {
            const hash = LibraryPDF.hash(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer);
            const pdf = { hash, fileName: 'Study.pdf', pageCount: 2, boxes: { 1: marker }, mapping: [1, 2, 3] };
            await PianoAPI.request(`scores/${id}/pdf`, { method: 'POST', data: { pdf, data } });
            // Clearing the boxes must leave the independent note positions on the server.
            await ScoreLibrary.updatePdfMapping(id, hash, {}, pdf.mapping, { noteAnchors: pdf.boxes, showMeasureBoxes: false, showBeatGuide: false, showAutomaticNotes: true });
        }, { id: entry.id, data: pdfData, marker });
        await page.reload();
        await page.getByRole('heading', { name: 'Continue practicing' }).waitFor();
        await page.getByRole('button', { name: 'Library', exact: true }).first().click();
        await page.locator('#scores-panel .scores-folder-list-item').getByText('All Scores', { exact: true }).click();
        await page.locator('#scores-panel .scores-item-button:visible').filter({ hasText: entry.title }).first().click();
        await page.waitForFunction(id => AppState.currentScoreLibraryId === id, entry.id);
        await page.waitForFunction(() => !!window.CompanionPDF?.attachment());
        const reopened = await page.evaluate(() => CompanionPDF.attachment().pdf);
        assert.deepEqual(reopened.boxes, {});
        assert.deepEqual(reopened.mapping, [1, 2, 3]);
        assert.deepEqual(reopened.noteAnchors, { 1: marker });
        assert.equal(reopened.showMeasureBoxes, false);
        assert.equal(reopened.showBeatGuide, false);
        assert.equal(reopened.showAutomaticNotes, true);
        await openLoopMenu();
        assert.equal(await page.locator('#check-looper').isChecked(), true);
        assert.equal(await page.locator('#val-loop-min').inputValue(), '2');
        assert.equal(await page.locator('#val-loop-max').inputValue(), '2');
        assert.equal(await page.evaluate(() => osmd.cursor.Iterator.CurrentMeasureIndex), 1);

        await page.getByRole('button', { name: 'Account', exact: true }).click();
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
        assert.equal(await page.evaluate(async id => (await fetch(`/api/v1/scores/${id}/file`)).status, entry.id), 401);
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        console.log('Chrome passed sign-in, LAN-only requests, score upload and rendering, Wait grading, offline practice retry, progress, portrait resume, PDF markers, saved loop restoration and post-logout file denial.');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
