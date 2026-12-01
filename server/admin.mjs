import { backup, DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, createReadStream, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Auth } from './auth.mjs';
import { ensure } from './http.mjs';
import { openStore } from './store.mjs';

const database = 'piano-trainer.sqlite';
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;
process.umask(0o077);

async function hash(path) {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(path)) digest.update(chunk);
    return digest.digest('hex');
}

function fileReferences(db) {
    return db.prepare("SELECT DISTINCT 'scores/' || score_hash AS path FROM scores UNION SELECT DISTINCT 'pdf/' || pdf_hash FROM scores WHERE pdf_hash IS NOT NULL ORDER BY path")
        .all().map(row => row.path);
}

function databaseContents(path) {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
        ensure(db.prepare('PRAGMA integrity_check').all().every(row => row.integrity_check === 'ok'), 'Database failed integrity check.');
        ensure(db.prepare('PRAGMA foreign_key_check').all().length === 0, 'Database has invalid references.');
        return fileReferences(db);
    } finally { db.close(); }
}

async function verify(snapshot) {
    const manifest = JSON.parse(readFileSync(join(snapshot, 'checksums.json'), 'utf8'));
    const paths = [database, ...databaseContents(join(snapshot, database))];
    ensure(Array.isArray(manifest) && manifest.length === paths.length, 'Backup manifest is incomplete.');
    for (const [index, path] of paths.entries()) {
        ensure(path === database || /^(scores|pdf)\/[a-f0-9]{64}$/.test(path), 'Invalid backup path.');
        const digest = await hash(join(snapshot, path));
        ensure(manifest[index].path === path && manifest[index].sha256 === digest, `Checksum failed for ${path}.`);
        if (path !== database) ensure(path.endsWith(digest), `Library file does not match its stored hash: ${path}.`);
    }
    return paths;
}

function retention(path, keep) {
    const items = readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory() && timestampPattern.test(entry.name))
        .map(entry => entry.name).sort().reverse();
    for (const entry of items.slice(keep)) rmSync(join(path, entry), { recursive: true });
}

function cloneFile(source, target) {
    try { linkSync(source, target); }
    catch (error) {
        if (error.code !== 'EXDEV') throw error;
        copyFileSync(source, target);
    }
}

async function createBackup(data, destination, daily, weekly, config) {
    ensure(Number.isSafeInteger(daily) && daily >= 1 && Number.isSafeInteger(weekly) && weekly >= 0, 'Invalid retention.');
    const now = new Date();
    const stamp = now.toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z');
    const dailyDir = join(destination, 'daily');
    const weeklyDir = join(destination, 'weekly');
    for (const dir of [dailyDir, weeklyDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dailyDir, `.incoming-${randomUUID()}`);
    mkdirSync(temporary, { mode: 0o700 });
    let weeklyTemporary;
    try {
        for (const name of ['scores', 'pdf']) mkdirSync(join(temporary, name), { mode: 0o700 });
        const live = join(data, database);
        ensure(existsSync(live), 'Live database is missing.');
        const guard = new DatabaseSync(live);
        try {
            guard.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
            const reader = new DatabaseSync(live, { readOnly: true });
            try {
                await backup(reader, join(temporary, database));
                for (const file of fileReferences(reader)) cloneFile(join(data, file), join(temporary, file));
            } finally { reader.close(); }
            guard.exec('COMMIT');
        } finally { guard.close(); }
        if (config && existsSync(config)) copyFileSync(config, join(temporary, 'deployment.env'));
        const files = [database, ...databaseContents(join(temporary, database))];
        const checksums = [];
        for (const path of files) checksums.push({ path, sha256: await hash(join(temporary, path)) });
        writeFileSync(join(temporary, 'checksums.json'), `${JSON.stringify(checksums, null, 2)}\n`, { mode: 0o600 });
        await verify(temporary);
        const target = join(dailyDir, stamp);
        renameSync(temporary, target);
        if (weekly && (now.getUTCDay() === 0 || !readdirSync(weeklyDir).some(name => timestampPattern.test(name)))) {
            weeklyTemporary = join(weeklyDir, `.incoming-${randomUUID()}`);
            cpSync(target, weeklyTemporary, { recursive: true, errorOnExist: true, force: false });
            await verify(weeklyTemporary);
            renameSync(weeklyTemporary, join(weeklyDir, stamp));
        }
        retention(dailyDir, daily);
        retention(weeklyDir, weekly);
        console.log(target);
    } finally {
        if (existsSync(temporary)) rmSync(temporary, { recursive: true });
        if (weeklyTemporary && existsSync(weeklyTemporary)) rmSync(weeklyTemporary, { recursive: true });
    }
}

async function restore(snapshot, destination) {
    const files = await verify(snapshot);
    ensure(!existsSync(destination), 'Restore destination must be a new directory.');
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    const temporary = `${destination}.${randomUUID()}.tmp`;
    mkdirSync(temporary, { mode: 0o700 });
    try {
        for (const name of ['scores', 'pdf']) mkdirSync(join(temporary, name), { mode: 0o700 });
        for (const name of files) copyFileSync(join(snapshot, name), join(temporary, name));
        if (existsSync(join(snapshot, 'deployment.env'))) copyFileSync(join(snapshot, 'deployment.env'), join(temporary, 'deployment.env'));
        ensure(!existsSync(destination), 'Restore destination appeared during the operation.');
        renameSync(temporary, destination);
    } finally { if (existsSync(temporary)) rmSync(temporary, { recursive: true }); }
    console.log(destination);
}

try {
    const [command, ...args] = process.argv.slice(2);
    const data = process.env.PIANO_DATA_DIR || '/data';
    if (command === 'create-user' || command === 'set-password') {
        ensure(args[0], 'Specify a username and supply its password on standard input.');
        ensure(statSync(data, { throwIfNoEntry: false })?.isDirectory(), 'The data directory must exist.');
        const store = openStore(data);
        try { await new Auth(store).provision(args[0], readFileSync(0, 'utf8').replace(/\r?\n$/, ''), command === 'set-password'); }
        finally { store.db.close(); }
        console.log(command === 'create-user' ? 'Account created.' : 'Password updated and sessions revoked.');
    } else if (command === 'backup') {
        ensure(args[0], 'Specify a backup destination.');
        await createBackup(data, resolve(args[0]), Number(args[1] ?? 7), Number(args[2] ?? 4), args[3]);
    } else if (command === 'restore') {
        ensure(args.length === 2, 'Specify a snapshot and a new destination.');
        await restore(resolve(args[0]), resolve(args[1]));
    } else if (command === 'verify') {
        ensure(args[0], 'Specify a backup to verify.');
        const files = await verify(resolve(args[0]));
        console.log(`${files.length} files verified.`);
    } else throw new Error('Use create-user, set-password, backup, restore, or verify.');
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
