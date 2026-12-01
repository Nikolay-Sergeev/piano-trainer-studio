const http = require('node:http');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const page = readFileSync(join(__dirname, 'probe.html'));
const cookie = 'piano_compat=transport-check';
const attributes = 'Path=/compatibility/; Secure; HttpOnly; SameSite=Strict';
const testFile = Buffer.from('Piano Trainer transport check\n');

http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET' && req.url === '/compatibility/') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(page);
    }
    if (req.method === 'POST' && req.url === '/compatibility/cookie') {
        res.setHeader('Set-Cookie', `${cookie}; ${attributes}; Max-Age=60`);
        res.writeHead(204);
        return res.end();
    }
    if (req.method !== 'POST' || req.url !== '/compatibility/upload') {
        res.writeHead(404);
        return res.end();
    }
    if (!req.headers.cookie?.split(';').some(value => value.trim() === cookie)) {
        res.writeHead(401);
        return res.end();
    }
    res.setHeader('Set-Cookie', `piano_compat=; ${attributes}; Max-Age=0`);
    if (Number(req.headers['content-length']) !== testFile.length) {
        res.writeHead(400);
        return res.end();
    }
    try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        res.writeHead(Buffer.concat(chunks).equals(testFile) ? 204 : 400);
        res.end();
    } catch (error) {
        if (!req.destroyed) res.destroy(error);
    }
}).listen(8081, '0.0.0.0');

require('/app/local-web-server.js');
