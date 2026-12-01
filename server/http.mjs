export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

export function ensure(condition, message, status = 400) {
    if (!condition) throw new HttpError(status, message);
}

export async function body(req, limit) {
    ensure(!req.headers['content-length'] || Number(req.headers['content-length']) <= limit, 'Request is too large.', 413);
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        ensure(size <= limit, 'Request is too large.', 413);
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

export async function jsonBody(req, limit = 128 * 1024) {
    ensure(req.headers['content-type']?.split(';')[0] === 'application/json', 'Send JSON.', 415);
    try {
        return object(JSON.parse(await body(req, limit)));
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'Invalid JSON.');
    }
}

export function object(value) {
    ensure(value && typeof value === 'object' && !Array.isArray(value), 'Expected an object.');
    return value;
}

export function string(value, limit, label, empty = false) {
    ensure(typeof value === 'string' && value.length <= limit && (empty || value.trim()), `Invalid ${label}.`);
    return value;
}

export function id(value) {
    ensure(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value), 'Invalid ID.');
    return value;
}

export function integer(value, minimum, maximum, label) {
    ensure(Number.isSafeInteger(value) && value >= minimum && value <= maximum, `Invalid ${label}.`);
    return value;
}

export function json(res, value, status = 200) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
}
