// Route disposable HTTPS browser contexts to an isolated loopback app.
const {mkdtempSync, rmSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {once} = require('node:events');

module.exports = async function signedInLibrary() {
    const {openStore} = await import('../../server/store.mjs');
    const {Auth} = await import('../../server/auth.mjs');
    const {createApp} = await import('../../server/index.mjs');
    const directory = mkdtempSync(join(tmpdir(), 'trainer-library-'));
    const origin = 'https://trainer.example.test';
    const password = 'Disposable local browser fixture';
    const store = openStore(directory);
    const auth = new Auth(store);
    const users = ['source', 'target'];
    for (const user of users) await auth.provision(user, password);
    store.db.close();
    const app = createApp({directory, origin});
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const base = 'http://127.0.0.1:' + app.address().port;
    return {
        origin,
        async login(page) {
            const response = await fetch(base + '/api/v1/auth/login', {
                method:'POST', headers:{origin, 'content-type':'application/json'},
                body:JSON.stringify({username:users.shift(), password})
            });
            if (!response.ok) throw Error('Fixture login failed');
            const cookie = response.headers.get('set-cookie').split(';')[0];
            await page.route(/^https?:/, async route => {
                const url = new URL(route.request().url());
                if (url.origin !== origin) return route.abort();
                const result = await route.fetch({url:base + url.pathname + url.search, headers:{...route.request().headers(),origin,cookie}});
                await route.fulfill({response:result});
            });
        },
        async close() {
            await new Promise(resolve => app.close(resolve));
            rmSync(directory,{recursive:true,force:true});
        }
    };
};
