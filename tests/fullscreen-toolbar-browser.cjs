const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');

const origin = process.env.PT_TEST_ORIGIN || 'http://127.0.0.1:5500';
const device = process.env.PT_TEST_DEVICE;
const ipad = device === 'ipad';
const midiweb = device === 'midiweb';
const touch = ipad || device === 'touch';
const inApp = touch || midiweb;
const activate = button => touch ? button.tap() : button.click();
const title = 'Opening passage';
const score = fs.readFileSync(path.join(__dirname, 'fixtures/wide-measure.musicxml'), 'utf8')
    .replace('<note>', `<direction placement="above"><direction-type><words>${title}</words></direction-type></direction><note>`)
    .replace('<measure number="3">', '<measure number="3"><print new-system="yes"/>');

async function main() {
    const browser = process.env.PT_TEST_BROWSER === 'webkit'
        ? await webkit.launch()
        : await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
    try {
        const page = await browser.newPage({ viewport: { width: 900, height: 560 }, hasTouch: touch });
        await page.route(/^https?:/, route => new URL(route.request().url()).origin === origin
            ? route.continue() : route.abort());
        await page.addInitScript(({ ipad, midiweb }) => {
            Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined });
            if (ipad) {
                // iPad Safari in desktop-site mode reports a Mac platform and a touch display.
                Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
                Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
            }
            if (midiweb) {
                // Identify the browser through its documented bridge with desktop input and UA.
                window.midiweb = { openBluetoothMIDI: () => false };
            }
            localStorage.setItem('pt_firstRunIntroSeen', 'true');
            localStorage.setItem('pt_notationLayout', 'score-breaks');
        }, { ipad, midiweb });
        await page.goto(origin);
        await page.evaluate(() => window.__PT_READY__);
        await page.locator('#file-input').setInputFiles({
            name: 'fullscreen-practice.musicxml', mimeType: 'application/xml', buffer: Buffer.from(score)
        });
        const heading = page.locator('#osmd-container text').filter({ hasText: title }).first();
        await heading.waitFor();
        await page.locator('#mode-wait').evaluate(input => input.click());
        const scorePane = page.getByRole('region', { name: 'Digital notation' });
        const windowedHeight = (await scorePane.boundingBox()).height;

        await activate(page.getByRole('button', { name: 'Enter full screen' }));
        const exit = page.getByRole('button', { name: 'Exit full screen' });
        await exit.waitFor();
        const nativeFullscreen = () => page.evaluate(() => !!(document.fullscreenElement || document.webkitFullscreenElement));
        assert.equal(await nativeFullscreen(), !inApp, inApp
            ? `${device} with native fullscreen support uses the in-app view`
            : 'Desktop uses native fullscreen');
        const toolbar = page.locator('#static-menu');
        if (midiweb) {
            const buttons = toolbar.getByRole('button');
            for (const button of await buttons.all()) {
                assert((await button.boundingBox()).y >= 60, 'MIDIWeb toolbar buttons clear the upper touch zone');
            }
        }
        const reset = toolbar.getByRole('button', { name: /Reset/ });
        assert(await reset.isVisible(), 'Reset is directly available in the fullscreen toolbar');
        const mode = page.getByRole('button', { name: 'Practice mode (Wait for Me)', exact: true });
        await activate(mode);
        const modes = page.getByRole('group', { name: 'Practice mode', exact: true });
        await activate(modes.getByRole('button', { name: 'Realtime', exact: true }));
        assert.equal(await page.evaluate(() => AppState.mode), 'realtime');
        const realtime = page.getByRole('button', { name: 'Practice mode (Realtime)', exact: true });
        assert(await realtime.evaluate(button => button === document.activeElement));
        await activate(realtime);
        await activate(modes.getByRole('button', { name: 'Wait for Me', exact: true }));
        assert.equal(await page.evaluate(() => AppState.mode), 'wait');
        for (const [button, panel] of [['Tempo', '#tempo-popup'], ['Loop', '#looper-popup'], ['More', '#more-popup']]) {
            const launcher = toolbar.getByRole('button', { name: new RegExp(button) });
            await activate(launcher);
            await page.locator(`${panel}.is-open`).waitFor();
            await activate(launcher);
            await page.locator(panel).waitFor({ state: 'hidden' });
        }

        await heading.evaluate(element => {
            const pane = element.closest('#music-area');
            pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top + 8;
        });
        assert((await heading.boundingBox()).y < (await scorePane.boundingBox()).y, 'The fixture starts with a clipped heading');
        const opening = await page.evaluate(() => osmd.cursor.Iterator.CurrentEnrolledTimestamp.RealValue);
        await activate(page.getByRole('button', { name: /Play/ }));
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
        await activate(reset);
        assert.deepEqual(await page.evaluate(() => [
            AppState.isPlaying, osmd.cursor.Iterator.CurrentEnrolledTimestamp.RealValue, AppState.score.correct
        ]), [false, opening, 0], 'Reset stops playback, returns to the score start and clears accuracy');

        const fullscreenHeight = (await scorePane.boundingBox()).height;
        if (!midiweb) assert(fullscreenHeight > windowedHeight, 'Fullscreen uses a shorter toolbar');
        const keyboard = page.getByRole('button', { name: 'Virtual keyboard' });
        await activate(keyboard);
        assert((await scorePane.boundingBox()).height > fullscreenHeight, 'Hiding the keyboard frees space for notation');
        await activate(keyboard);
        assert.equal((await scorePane.boundingBox()).height, fullscreenHeight);
        await activate(exit);
        await page.getByRole('button', { name: 'Enter full screen' }).waitFor();

        if (inApp) {
            await activate(toolbar.getByRole('button', { name: /More/ }));
            await activate(page.locator('#more-popup').getByRole('button', { name: /Display/ }));
            await page.getByRole('checkbox', { name: 'Full Screen on Play' }).check();
            await activate(toolbar.getByRole('button', { name: /Play/ }));
            await exit.waitFor();
            assert.equal(await nativeFullscreen(), false, 'Full Screen on Play also uses the in-app view');
            await activate(reset);
            await activate(exit);
        }
        console.log(`${inApp ? device + ' in-app fullscreen profile' : 'Native fullscreen'} passed toolbar inputs, mode selection, playback reset, heading visibility and keyboard space.`);
    } finally {
        await browser.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
