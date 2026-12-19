import { createHash } from 'node:crypto';
import { SaxesParser } from 'saxes';
import yauzl from 'yauzl';
import { ensure, HttpError } from './http.mjs';

export const MiB = 1024 ** 2;
export const SCORE_LIMIT = 12 * MiB;
export const PDF_LIMIT = 20 * MiB;
export const BATCH_LIMIT = 56 * MiB;
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function decodeXml(bytes) {
    let encoding = 'utf-8';
    if (bytes[0] === 255 && bytes[1] === 254 || bytes[0] === 60 && bytes[1] === 0) encoding = 'utf-16le';
    else if (bytes[0] === 254 && bytes[1] === 255 || bytes[0] === 0 && bytes[1] === 60) encoding = 'utf-16be';
    else {
        const declared = bytes.subarray(0, 256).toString('latin1').match(/^\s*<\?xml[^?]*\bencoding\s*=\s*["']([\w-]+)["']/i)?.[1];
        if (declared && !/^utf-?16/i.test(declared)) encoding = declared.toLowerCase();
    }
    try {
        const decoder = new TextDecoder(encoding, { fatal: true });
        return { xml: decoder.decode(bytes), encoding: decoder.encoding };
    } catch {
        throw new HttpError(422, 'Invalid or unsupported XML encoding.');
    }
}

function parseXml(bytes, roots) {
    const { xml, encoding } = decodeXml(bytes);
    const parser = new SaxesParser({ xmlns: true });
    const stack = [];
    const metadata = { title: '', composer: '', encoding };
    let titleRank = 0;
    let rootfile = '';
    let capture;
    parser.on('doctype', declaration => {
        ensure(!declaration.includes('['), 'MusicXML internal DTDs and entity declarations are unsupported.', 422);
    });
    parser.on('opentag', tag => {
        stack.push(tag.local);
        ensure(stack.length <= 96, 'XML nesting is too deep.', 422);
        if (stack.length === 1) ensure(roots.includes(tag.local), 'Unsupported MusicXML or container root.', 422);
        if (stack[0] === 'container' && tag.local === 'rootfile') rootfile ||= tag.attributes['full-path']?.value || '';
        const rank = ({ 'work-title': 3, 'movement-title': 2, 'credit-words': 1 })[tag.local];
        const creator = tag.local === 'creator' && tag.attributes.type?.value === 'composer';
        if (rank && rank > titleRank || creator && !metadata.composer) capture = { depth: stack.length, value: '', rank, creator };
    });
    const captureText = text => { if (capture) capture.value = (capture.value + text).slice(0, 300); };
    parser.on('text', captureText);
    parser.on('cdata', captureText);
    parser.on('closetag', () => {
        if (capture?.depth === stack.length) {
            if (capture.creator) metadata.composer = capture.value.trim();
            else if (capture.value.trim()) {
                metadata.title = capture.value.trim();
                titleRank = capture.rank;
            }
            capture = null;
        }
        stack.pop();
    });
    try { parser.write(xml).close(); }
    catch (error) { throw error instanceof HttpError ? error : new HttpError(422, 'File is not well-formed MusicXML.'); }
    return { ...metadata, rootfile };
}

function zipOpen(bytes) {
    return new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { autoClose: false, lazyEntries: true, strictFileNames: true },
        (error, zip) => error ? reject(error) : resolve(zip)));
}

async function nextEntry(zip) {
    return new Promise((resolve, reject) => {
        function settle(error, entry) {
            zip.off('error', onError);
            zip.off('entry', onEntry);
            zip.off('end', onEnd);
            if (error) reject(error);
            else resolve(entry);
        }
        const onError = error => settle(error);
        const onEntry = entry => settle(null, entry);
        const onEnd = () => settle(null, null);
        zip.once('error', onError).once('entry', onEntry).once('end', onEnd);
        zip.readEntry();
    });
}

async function readMxl(bytes) {
    const zip = await zipOpen(bytes);
    const entries = new Map();
    try {
        ensure(zip.entryCount <= 192, 'MXL has too many archive entries.', 422);
        let declaredSize = 0;
        let entry;
        while ((entry = await nextEntry(zip))) {
            const name = entry.fileName;
            ensure(!name.includes('\\') && !name.includes('\0') && !name.startsWith('/') &&
                !name.split('/').includes('..') && !entries.has(name) && !entry.isEncrypted(), 'Invalid MXL archive path or entry.', 422);
            declaredSize += entry.uncompressedSize;
            ensure(declaredSize <= 48 * MiB && entry.uncompressedSize <= SCORE_LIMIT &&
                entry.uncompressedSize <= Math.max(256 * 1024, entry.compressedSize * 250), 'MXL expands beyond its allowed size.', 422);
            const stream = await new Promise((resolve, reject) => zip.openReadStream(entry,
                (error, value) => error ? reject(error) : resolve(value)));
            const xmlEntry = /\.(xml|musicxml)$/i.test(name);
            const chunks = [];
            for await (const chunk of stream) if (xmlEntry) chunks.push(chunk);
            entries.set(name, xmlEntry ? Buffer.concat(chunks) : null);
        }
        const container = [...entries].find(([name]) => name.toLowerCase() === 'meta-inf/container.xml')?.[1];
        const rootfile = container ? parseXml(container, ['container']).rootfile : '';
        const score = rootfile ? entries.get(rootfile) : [...entries].find(([name, data]) => data && !/^meta-inf\//i.test(name))?.[1];
        ensure(score, 'MXL is missing its MusicXML score.', 422);
        return parseXml(score, ['score-partwise', 'score-timewise']);
    } finally {
        zip.close();
    }
}

export async function validateScore(bytes, fileType) {
    ensure(bytes.length && bytes.length <= SCORE_LIMIT, 'Score exceeds its allowed size or is empty.', 413);
    ensure(['xml', 'musicxml', 'mxl'].includes(fileType), 'Choose MusicXML or MXL.', 415);
    try {
        const metadata = fileType === 'mxl' ? await readMxl(bytes) : parseXml(bytes, ['score-partwise', 'score-timewise']);
        return { ...metadata, hash: digest(bytes), kind: 'score' };
    } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(422, 'Invalid or unsupported MXL archive.');
    }
}

export function validatePdf(bytes) {
    ensure(bytes.length && bytes.length <= PDF_LIMIT, 'PDF exceeds its allowed size or is empty.', 413);
    ensure(/^%PDF-[12]\.\d/.test(bytes.subarray(0, 12).toString()) && /%%EOF\s*$/.test(bytes.subarray(-4096).toString()), 'Invalid PDF file.', 422);
    return { hash: digest(bytes), kind: 'pdf' };
}

export function fromBase64(encoded, limit) {
    ensure(typeof encoded === 'string' && encoded.length <= 4 * Math.ceil(limit / 3), 'File exceeds its allowed size.', 413);
    const data = Buffer.from(encoded, 'base64');
    ensure(data.toString('base64') === encoded, 'Invalid file bytes.');
    return data;
}
