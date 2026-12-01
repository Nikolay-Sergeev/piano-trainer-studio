import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ensure, string } from './http.mjs';

const derive = promisify(scrypt);
const scheme = { N: 32768, r: 8, p: 1, maxmem: 40 * 1024 ** 2 };
const cookieName = '__Host-piano-session';
const cookieAttributes = 'Path=/; Secure; HttpOnly; SameSite=Strict';
const digest = value => createHash('sha256').update(value).digest('hex');
const dummy = `${'0'.repeat(32)}:${'0'.repeat(128)}`;
const hours = 60 * 60 * 1000;

export function username(value) {
    ensure(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,63}$/.test(value), 'Invalid username.');
    return value;
}

export async function hashPassword(value) {
    string(value, 256, 'password');
    ensure(value.length >= 12, 'Use at least 12 characters for the password.');
    const salt = randomBytes(16);
    const hash = await derive(value, salt, 64, scheme);
    return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

async function verifyPassword(value, stored) {
    const [salt, expected] = stored.split(':').map(text => Buffer.from(text, 'hex'));
    return timingSafeEqual(await derive(value, salt, 64, scheme), expected);
}

function token(req) {
    const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(value || '') ? digest(value) : null;
}

export function clearCookie(res) {
    res.setHeader('Set-Cookie', `${cookieName}=; ${cookieAttributes}; Max-Age=0`);
}

export class Auth {
    constructor(store) {
        this.store = store;
        this.db = store.db;
        this.concurrent = 0;
    }
    async provision(name, password, replace = false) {
        const validName = username(name);
        const hash = await hashPassword(password);
        return this.store.transaction(() => {
            const previous = this.db.prepare('SELECT id FROM users WHERE username=?').get(validName);
            ensure(!previous || replace, 'User already exists.', 409);
            ensure(previous || !replace, 'User does not exist.', 404);
            if (previous) {
                this.db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hash, previous.id);
                this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(previous.id);
            } else this.db.prepare('INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(randomUUID(), validName, hash, Date.now());
        });
    }
    session(req) {
        const hash = token(req);
        if (!hash) return null;
        return this.db.prepare(`SELECT u.id,u.username,u.preferences FROM sessions s JOIN users u ON u.id=s.user_id
            WHERE s.token_hash=? AND s.expires_at>?`).get(hash, Date.now()) || null;
    }
    async login(fields, req, res) {
        const name = typeof fields.username === 'string' ? fields.username.trim().slice(0, 64) : '';
        const address = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',').at(-1).trim().slice(0, 80);
        const timestamp = Date.now();
        const limits = [[`address:${address}`, 10], [`name:${name.toLowerCase()}`, 12], ['global', 30]];
        const password = string(fields.password, 256, 'password');
        this.db.prepare('DELETE FROM login_limits WHERE expires_at<=?').run(timestamp);
        this.db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(timestamp);
        const failureCount = this.db.prepare('SELECT failed FROM login_limits WHERE key=?');
        ensure(this.concurrent < 2 && limits.every(([key, limit]) => (failureCount.get(key)?.failed || 0) < limit), 'Too many attempts. Try again in 15 minutes.', 429);
        const user = this.db.prepare('SELECT id,username,password_hash FROM users WHERE username=?').get(name);
        let valid;
        this.concurrent++;
        try { valid = await verifyPassword(password, user?.password_hash || dummy); }
        finally { this.concurrent--; }
        if (!user || !valid) {
            const increment = this.db.prepare(`INSERT INTO login_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET failed=failed+1`);
            this.store.transaction(() => { for (const [key] of limits) increment.run(key, timestamp + hours / 4); });
            ensure(false, 'Incorrect username or password.', 401);
        }
        const current = this.db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id);
        ensure(current?.password_hash === user.password_hash, 'Sign in again with your current password.', 401);
        this.db.prepare('DELETE FROM login_limits WHERE key=?').run(limits[1][0]);
        const remember = fields.remember === true || fields.remember === 'on';
        const duration = remember ? 30 * 24 * hours : 12 * hours;
        const sessionToken = randomBytes(32).toString('base64url');
        this.db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(sessionToken), user.id, timestamp + duration);
        res.setHeader('Set-Cookie', `${cookieName}=${sessionToken}; ${cookieAttributes}${remember ? `; Max-Age=${duration / 1000}` : ''}`);
        return { id: user.id, username: user.username };
    }
    logout(req, res) {
        this.db.prepare('DELETE FROM sessions WHERE token_hash=?').run(token(req));
        clearCookie(res);
    }
    async changePassword(user, fields, res) {
        const old = this.db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id)?.password_hash;
        ensure(this.concurrent < 2, 'Too many password checks. Try again shortly.', 429);
        this.concurrent++;
        try {
            ensure(old && await verifyPassword(string(fields.currentPassword, 256, 'current password'), old), 'Incorrect current password.', 401);
            const hash = await hashPassword(fields.newPassword);
            this.store.transaction(() => {
                ensure(this.db.prepare('UPDATE users SET password_hash=? WHERE id=? AND password_hash=?').run(hash, user.id, old).changes, 'Password changed in another session.', 409);
                this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
            });
        } finally { this.concurrent--; }
        clearCookie(res);
    }
}
