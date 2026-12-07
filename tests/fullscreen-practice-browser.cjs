const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const origin = process.env.PT_TEST_ORIGIN || 'http://127.0.0.1:5500';
const title = 'Opening passage';
const score = fs.readFileSync(path.join(__dirname, 'fixtures/wide-measure.musicxml'), 'utf8')
    .replace('<note>', `<direction placement="above"><direction-type><words>${title}</words></direction-type></direction><note>`)
    .replace('<measure number="3">', '<measure number="3"><print new-system="yes"/>');

async function main() {
    const browser = process.env.PT_TEST_BROWSER === 'webkit'
        ? await webkit.launch()
        : await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
    try {
        const page = await browser.newPage({ viewport: { width: 900, height: 560 }, hasTouch: true });
        await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin
            ? route.continue() : route.abort());
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined });
            localStorage.setItem('pt_firstRunIntroSeen', 'true');
            localStorage.setItem('pt_notationLayout', 'score-breaks');
        });
        await page.goto(origin);
        await page.locator('#file-input').setInputFiles({
            name: 'fullscreen-practice.musicxml', mimeType: 'application/xml', buffer: Buffer.from(score)
        });
        const heading = page.locator('#osmd-container text').filter({ hasText: title }).first();
        await heading.waitFor();
        await page.locator('#mode-wait').evaluate(input => input.click());
        const scorePane = page.getByRole('region', { name: 'Digital notation' });
        const windowedHeight = (await scorePane.boundingBox()).height;

        await page.getByRole('button', { name: 'Enter full screen' }).click();
        const exit = page.getByRole('button', { name: 'Exit full screen' });
        await exit.waitFor();
        await page.waitForFunction(() => !!(document.fullscreenElement || document.webkitFullscreenElement));
        const toolbar = page.locator('#static-menu');
        const reset = toolbar.getByRole('button', { name: /Reset/ });
        assert(await reset.isVisible(), 'Reset is directly available in the fullscreen toolbar');
        const mode = page.getByRole('button', { name: 'Practice mode (Wait for Me)', exact: true });
        await mode.click();
        const modes = page.getByRole('group', { name: 'Practice mode', exact: true });
        await modes.getByRole('button', { name: 'Realtime', exact: true }).click();
        assert.equal(await page.evaluate(() => AppState.mode), 'realtime');
        const realtime = page.getByRole('button', { name: 'Practice mode (Realtime)', exact: true });
        assert(await realtime.evaluate(button => button === document.activeElement));
        await realtime.click();
        await modes.getByRole('button', { name: 'Wait for Me', exact: true }).click();
        assert.equal(await page.evaluate(() => AppState.mode), 'wait');
        for (const [button, panel] of [['Tempo', '#tempo-popup'], ['Loop', '#looper-popup'], ['More', '#more-popup']]) {
            const launcher = toolbar.getByRole('button', { name: new RegExp(button) });
            await launcher.click();
            await page.locator(`${panel}.is-open`).waitFor();
            await launcher.click();
            await page.locator(panel).waitFor({ state: 'hidden' });
        }

        await heading.evaluate(element => {
            const pane = element.closest('#music-area');
            pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top + 8;
        });
        assert((await heading.boundingBox()).y < (await scorePane.boundingBox()).y, 'The fixture starts with a clipped heading');
        const opening = await page.evaluate(() => osmd.cursor.Iterator.CurrentEnrolledTimestamp.RealValue);
        await page.getByRole('button', { name: /Play/ }).click();
        await page.waitForFunction(() => AppState.isPlaying && AppState.isAudioBusy && AppState.expectedNotes.length);
        assert((await heading.boundingBox()).y >= (await scorePane.boundingBox()).y, 'Playing reveals the opening heading');
        const start = await page.evaluate(() => {
            const position = osmd.cursor.Iterator.CurrentEnrolledTimestamp.RealValue;
            const pitches = AppState.expectedNotes.map(note => note.midi);
            for (const pitch of pitches) triggerVirtualKey(pitch, true, 'ui');
            for (const pitch of pitches) triggerVirtualKey(pitch, false, 'ui');
            return position;
        });
        await page.waitForFunction(position => osmd.cursor.Iterator.CurrentEnrolledTimestamp.RealValue > position, start);
        await reset.click();
        assert.deepEqual(await page.evaluate(() => [
            AppState.isPlaying, osmd.cursor.Iterator.CurrentEnrolledTimestamp.RealValue, AppState.score.correct
        ]), [false, opening, 0], 'Reset stops playback, returns to the score start and clears accuracy');

        const fullscreenHeight = (await scorePane.boundingBox()).height;
        assert(fullscreenHeight > windowedHeight, 'Fullscreen uses a shorter toolbar');
        const keyboard = page.getByRole('button', { name: 'Virtual keyboard' });
        await keyboard.click();
        assert((await scorePane.boundingBox()).height > fullscreenHeight, 'Hiding the keyboard frees space for notation');
        await keyboard.click();
        assert.equal((await scorePane.boundingBox()).height, fullscreenHeight);
        await exit.click();
        await page.getByRole('button', { name: 'Enter full screen' }).waitFor();
        console.log('Native fullscreen passed toolbar clicks, mode selection, playback reset, heading visibility and keyboard space.');
    } finally {
        await browser.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
