import { createServer } from 'node:http';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { resolve, extname, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth } from './auth.mjs';
import { BATCH_LIMIT, MiB } from './files.mjs';
import { HttpError, body, ensure, id, integer, json, jsonBody, object } from './http.mjs';
import { preferencePatch, recentAttempts, recordAttempt, statistics } from './practice.mjs';
import { openStore } from './store.mjs';

const source = 'https://github.com/Nikolay-Sergeev/piano-trainer-studio';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const login = readFileSync(new URL('./login.html', import.meta.url));
const app = readFileSync(join(root, 'index.html'), 'utf8').replace('<head>', '<head>\n    <script src="/session.js"></script>');
const mime = {
    '.md': 'text/markdown; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json',
    '.pdf': 'application/pdf', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.png': 'image/png', '.ico': 'image/x-icon',
    '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'
};
const isStatic = path => /^\/(?:assets|js)\/(?:[A-Za-z0-9_][A-Za-z0-9_.@-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.@-]*$/.test(path) ||
    ['/style.css', '/version.json', '/site.webmanifest', '/service-worker.js', '/quick-start.html',
     '/README.html', '/README.md', '/docs/LED-Setup.html', '/docs/LED-Setup.md', '/docs/COMPANION_PDF.md',
     '/docs/examples/five-white-keys.pdf', '/docs/screenshots/five-white-keys-pdf.png',
     '/docs/UI_CONTROLS.md', '/docs/SCORES_AND_STORAGE.md', '/docs/MIDI_AUDIO_LED.md'].includes(path);

function redirect(res, target) {
    res.writeHead(303, { Location: target });
    res.end();
}

function streamFile(req, res, path, type, cache = 'no-store', downloadName) {
    const info = statSync(path, { throwIfNoEntry: false });
    ensure(info?.isFile(), 'File not found.', 404);
    const headers = { 'Content-Type': type || mime[extname(path)] || 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': cache };
    if (downloadName) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16)}`)}`;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    const input = createReadStream(path);
    input.on('error', error => res.destroy(error));
    res.on('close', () => input.destroy());
    input.pipe(res);
}

export function createApp({ directory, origin }) {
    const canonical = new URL(origin);
    ensure(canonical.protocol === 'https:' && canonical.origin === origin, 'PIANO_PUBLIC_ORIGIN must be an HTTPS origin.');
    const store = openStore(directory);
    store.pruneFiles();
    const auth = new Auth(store);
    let inFlightUploads = 0;

    async function upload(action) {
        ensure(inFlightUploads < 2, 'The library is busy with other uploads. Try again shortly.', 429);
        inFlightUploads++;
        try { return await action(); } finally { inFlightUploads--; }
    }

    const server = createServer({ requestTimeout: 90000 }, (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Security-Policy', "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
        res.setHeader('Link', `<${source}>; rel=source`);
        handle(req, res).catch(error => {
            if (res.headersSent) return res.destroy(error);
            if (!(error instanceof HttpError)) console.error(error);
            const status = error instanceof HttpError ? error.status : 500;
            json(res, { error: error instanceof HttpError ? error.message : 'Server operation failed.' }, status);
        });
    });
    server.on('close', () => store.db.close());

    async function handle(req, res) {
        const url = new URL(req.url, origin);
        ensure(url.origin === origin && req.url.startsWith('/'), 'Invalid request URL.');
        const path = url.pathname;
        const method = req.method;
        const read = method === 'GET' || method === 'HEAD';
        if (read && path === '/health') return json(res, { ok: true });
        if (read && path === '/ready') {
            store.db.prepare('SELECT 1 FROM users LIMIT 1').get();
            return json(res, { ready: true });
        }
        if (read && path === '/login') {
            res.writeHead(200, { 'Content-Type': mime['.html'] });
            return res.end(method === 'HEAD' ? undefined : login);
        }
        if (read && isStatic(path)) return streamFile(req, res, resolve(root, `.${path}`), null,
            path.startsWith('/assets/') || path.startsWith('/js/') && url.searchParams.has('v') ? 'public, max-age=3600' : 'no-cache');
        const user = auth.session(req);
        if (read && (path === '/' || path === '/index.html')) {
            if (!user) return redirect(res, '/login');
            res.writeHead(200, { 'Content-Type': mime['.html'] });
            return res.end(method === 'HEAD' ? undefined : app);
        }
        if (read && path === '/session.js') {
            ensure(user, 'Sign in required.', 401);
            const session = JSON.stringify({ id: user.id, username: user.username, preferences: JSON.parse(user.preferences) });
            res.writeHead(200, { 'Content-Type': mime['.js'] });
            return res.end(method === 'HEAD' ? undefined : `window.PianoSession = ${session};`);
        }
        ensure(path.startsWith('/api/v1/'), 'Page not found.', 404);
        const endpoint = path.slice('/api/v1/'.length);
        const formLogin = endpoint === 'auth/login' && method === 'POST' && req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded';
        if (!read && req.headers.origin !== origin) {
            if (formLogin) return redirect(res, '/login?error=origin');
            throw new HttpError(403, 'Request must originate from this application.');
        }
        if (endpoint === 'auth/login' && method === 'POST') {
            if (!formLogin) return json(res, await auth.login(await jsonBody(req, 8192), req, res));
            try {
                const fields = Object.fromEntries(new URLSearchParams((await body(req, 8192)).toString()));
                await auth.login(fields, req, res);
                return redirect(res, '/');
            } catch (error) {
                if (!(error instanceof HttpError)) throw error;
                return redirect(res, `/login?error=${error.status === 429 ? 'rate' : 'credentials'}`);
            }
        }
        ensure(user, 'Sign in required.', 401);
        const userId = user.id;
        if (endpoint === 'auth/me' && read) return json(res, { id: userId, username: user.username });
        if (endpoint === 'auth/logout' && method === 'POST') {
            auth.logout(req, res);
            return json(res, { ok: true });
        }
        if (endpoint === 'auth/change-password' && method === 'POST') {
            await auth.changePassword(user, await jsonBody(req, 8192), res);
            return json(res, { ok: true });
        }
        if (endpoint === 'library' && read) return json(res, { revision: store.version(userId), scores: store.scores(userId), folders: store.folders(userId) });
        if (endpoint === 'library/batch' && method === 'POST') return json(res, await upload(async () => store.applyBatch(userId, await jsonBody(req, BATCH_LIMIT))));
        if (endpoint === 'scores' && read) return json(res, url.searchParams.has('checksum') ? store.findScore(userId, url.searchParams.get('checksum')) : store.scores(userId));
        if (endpoint === 'scores' && method === 'POST') return upload(async () => {
            const fields = await jsonBody(req, BATCH_LIMIT);
            const prepared = await store.prepareScore(fields);
            const pdf = fields.pdf ? store.preparePdf(fields.pdf, fields.pdfData) : null;
            return json(res, store.change(userId, () => store.putScore(userId, fields, prepared, pdf), fields.revision), 201);
        });
        if (endpoint === 'folders' && read) return json(res, store.folders(userId));
        if (endpoint === 'folders' && method === 'POST') {
            const fields = await jsonBody(req);
            return json(res, store.change(userId, () => store.putFolder(userId, fields, true)), 201);
        }
        const folder = /^folders\/([^/]+)$/.exec(endpoint);
        if (folder && method === 'PATCH') {
            const fields = await jsonBody(req);
            const key = id(folder[1]);
            return json(res, store.change(userId, () => {
                ensure(store.db.prepare('SELECT 1 FROM folders WHERE user_id=? AND id=?').get(userId, key), 'Folder not found.', 404);
                return store.putFolder(userId, { ...fields, id: key });
            }));
        }
        if (folder && method === 'DELETE') {
            store.change(userId, () => store.deleteFolder(userId, id(folder[1])));
            return json(res, { ok: true });
        }
        const pdfAlias = /^pdfs\/([a-zA-Z0-9:_-]{1,128})$/.exec(endpoint);
        if (pdfAlias && read) {
            const found = store.db.prepare('SELECT pdf_hash FROM scores WHERE user_id=? AND pdf_alias=? LIMIT 1').get(userId, pdfAlias[1]);
            ensure(found, 'PDF not found.', 404);
            return streamFile(req, res, store.file('pdf', found.pdf_hash), mime['.pdf']);
        }
        const score = /^scores\/([^/]+)(?:\/(file|pdf|pdf-mapping|preferences|progress))?$/.exec(endpoint);
        if (score) {
            const key = id(score[1]);
            const row = store.getScoreRow(userId, key);
            const metadata = JSON.parse(row.metadata);
            const section = score[2];
            if (!section && read) return json(res, metadata);
            if (!section && method === 'PATCH') {
                const fields = await jsonBody(req);
                return json(res, store.change(userId, () => store.putScore(userId, { ...fields, removePdf: false, pdfMapping: null, id: key })));
            }
            if (!section && method === 'DELETE') {
                store.change(userId, () => store.deleteScore(userId, key));
                return json(res, { ok: true });
            }
            if (section === 'file' && read) return streamFile(req, res, store.file('score', row.score_hash), metadata.fileType === 'mxl' ?
                'application/vnd.recordare.musicxml' : `application/vnd.recordare.musicxml+xml; charset=${metadata.encoding}`, 'no-store', metadata.fileName);
            if (section === 'pdf' && read) {
                ensure(row.pdf_hash, 'PDF not found.', 404);
                return streamFile(req, res, store.file('pdf', row.pdf_hash), mime['.pdf'], 'no-store', metadata.pdf.fileName);
            }
            if (section === 'pdf' && method === 'POST') return upload(async () => {
                const fields = await jsonBody(req, 30 * MiB);
                const pdf = store.preparePdf(fields.pdf, fields.data);
                return json(res, store.change(userId, () => store.putScore(userId, { id: key }, null, pdf)));
            });
            if (section === 'pdf' && method === 'DELETE') return json(res, store.change(userId, () => store.putScore(userId, { id: key, removePdf: true })));
            if (section === 'pdf-mapping' && method === 'PATCH') {
                const fields = await jsonBody(req, 2 * MiB);
                return json(res, store.change(userId, () => store.putScore(userId, { id: key, pdfMapping: fields })));
            }
            if (section === 'preferences' && read) return json(res, JSON.parse(row.preferences));
            if (section === 'preferences' && method === 'PATCH') {
                const fields = await jsonBody(req, 1024 * 1024);
                return json(res, store.transaction(() => {
                    const latest = store.getScoreRow(userId, key);
                    const result = preferencePatch(JSON.parse(latest.preferences), fields);
                    store.db.prepare('UPDATE scores SET preferences=? WHERE user_id=? AND id=?').run(JSON.stringify(result), userId, key);
                    return result;
                }));
            }
            if (section === 'progress' && read) return json(res, { attempts: recentAttempts(store, userId, key),
                statistics: statistics(store, userId, 0, 0).scores.find(item => item.scoreId === key) || null });
        }
        if (endpoint === 'preferences' && read) return json(res, JSON.parse(user.preferences));
        if (endpoint === 'preferences' && method === 'PATCH') {
            const fields = await jsonBody(req, MiB);
            return json(res, store.transaction(() => {
                const previous = store.db.prepare('SELECT preferences FROM users WHERE id=?').get(userId);
                const result = preferencePatch(JSON.parse(previous.preferences), fields);
                store.db.prepare('UPDATE users SET preferences=? WHERE id=?').run(JSON.stringify(result), userId);
                return result;
            }));
        }
        if (endpoint === 'practice/attempts' && read) return json(res, recentAttempts(store, userId,
            url.searchParams.has('score') ? id(url.searchParams.get('score')) : null,
            integer(Number(url.searchParams.get('limit') ?? 100), 1, 200, 'page size'),
            integer(Number(url.searchParams.get('offset') ?? 0), 0, 1000000, 'page offset')));
        if (endpoint === 'practice/attempts' && method === 'POST') {
            const fields = await jsonBody(req);
            return json(res, store.transaction(() => recordAttempt(store, userId, fields)), 201);
        }
        if (endpoint === 'practice/statistics' && read) return json(res, statistics(store, userId,
            integer(Number(url.searchParams.get('today')), 0, Date.now() + 86400000, 'day boundary'),
            integer(Number(url.searchParams.get('week')), 0, Date.now() + 86400000, 'week boundary')));
        throw new HttpError(404, 'Endpoint not found.');
    }
    return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.umask(0o077);
    const server = createApp({ directory: process.env.PIANO_DATA_DIR || '/data', origin: process.env.PIANO_PUBLIC_ORIGIN });
    server.listen(Number(process.env.PORT || 8080), '0.0.0.0');
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close());
}
