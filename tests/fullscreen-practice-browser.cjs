const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const origin = process.env.PT_TEST_ORIGIN || 'http://127.0.0.1:5500';
const title = 'Opening passage';
const score = fs.readFileSync(path.join(__dirname, 'fixtures/wide-measure.musicxml'), 'utf8')
    .replace('<note>', `<direction placement="above"><direction-type><words>${title}</words></direction-type></direction><note>`)
    .replace('<measure number="3">', '<measure number="3"><print new-system="yes"/>');

async function main() {
    const browser = await chromium.launch({ channel: 'chrome', args: ['--mute-audio'] });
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
        await heading.evaluate(element => {
            const pane = element.closest('#music-area');
            pane.scrollTop += element.getBoundingClientRect().top - pane.getBoundingClientRect().top + 8;
        });
        assert((await heading.boundingBox()).y < (await scorePane.boundingBox()).y, 'The fixture starts with a clipped heading');
        await page.getByRole('button', { name: /Play/ }).click();
        await page.waitForFunction(() => AppState.isPlaying && AppState.isAudioBusy);
        assert((await heading.boundingBox()).y >= (await scorePane.boundingBox()).y, 'Playing reveals the opening heading');
        await page.getByRole('button', { name: /Pause/ }).click();

        const fullscreenHeight = (await scorePane.boundingBox()).height;
        assert(fullscreenHeight > windowedHeight, 'Fullscreen uses a shorter toolbar');
        const keyboard = page.getByRole('button', { name: 'Virtual keyboard' });
        await keyboard.click();
        assert((await scorePane.boundingBox()).height > fullscreenHeight, 'Hiding the keyboard frees space for notation');
        await keyboard.click();
        assert.equal((await scorePane.boundingBox()).height, fullscreenHeight);
        await exit.click();
        await page.getByRole('button', { name: 'Enter full screen' }).waitFor();
        console.log('Fullscreen reveals the heading during practice and reclaims score space through the toolbar and keyboard toggle.');
    } finally {
        await browser.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
