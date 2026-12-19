// The self-hosted server supplies PianoSession before the normal app scripts.
(() => {
    const session = window.PianoSession;
    if (!session) return;
    const pending = new Map();
    let timer;
    let saving;

    async function request(path, { method = 'GET', data, response = 'json', keepalive = false } = {}) {
        const options = { method, keepalive, credentials: 'same-origin' };
        if (data !== undefined) {
            options.headers = { 'Content-Type': 'application/json' };
            options.body = JSON.stringify(data);
        }
        const result = await fetch(`/api/v1/${path}`, options);
        if (!result.ok) {
            const problem = await result.json().catch(() => ({}));
            const error = new Error(problem.error || `Server returned ${result.status}.`);
            error.status = result.status;
            throw error;
        }
        return response === 'raw' ? result : result.json();
    }

    function updateStatus(message) {
        const output = document.getElementById('piano-sync-status');
        if (output && output.textContent !== message) output.textContent = message;
    }

    function setPreference(key, value) {
        const previous = session.preferences[key];
        if (value === null && previous === undefined || value !== null && JSON.stringify(value) === JSON.stringify(previous)) return;
        if (value === null) delete session.preferences[key];
        else session.preferences[key] = value;
        pending.set(key, value);
        clearTimeout(timer);
        timer = setTimeout(() => flushPreferences().catch(() => {}), 250);
    }

    async function flushPreferences() {
        if (saving) await saving;
        if (!pending.size) return;
        const batch = Object.fromEntries(pending);
        saving = request('preferences', { method: 'PATCH', data: batch, keepalive: JSON.stringify(batch).length < 12000 });
        try {
            await saving;
            for (const [key, value] of Object.entries(batch)) if (pending.get(key) === value) pending.delete(key);
            if (!pending.size && document.getElementById('piano-sync-status')?.textContent === 'Settings pending sync') updateStatus('');
        } catch (error) {
            updateStatus(error.status === 401 ? 'Sign in again to sync settings' : 'Settings pending sync');
            throw error;
        } finally { saving = null; }
    }

    const state = {
        get length() { return Object.keys(session.preferences).filter(key => typeof session.preferences[key] === 'string').length; },
        key(index) { return Object.keys(session.preferences).filter(key => typeof session.preferences[key] === 'string')[index] ?? null; },
        getItem(key) { const value = session.preferences[key]; return typeof value === 'string' ? value : null; },
        setItem(key, value) { setPreference(key, String(value)); },
        removeItem(key) { setPreference(key, null); }
    };

    function xmlText(bytes, encoding) {
        const start = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 256));
        const guess = start[0] === 255 && start[1] === 254 || start[0] === 60 && start[1] === 0 ? 'utf-16le'
            : start[0] === 254 && start[1] === 255 || start[0] === 0 && start[1] === 60 ? 'utf-16be'
            : String.fromCharCode(...start).match(/^\s*<\?xml[^?]*\bencoding\s*=\s*["']([\w-]+)["']/i)?.[1] || 'utf-8';
        // Some exporters label ordinary UTF-8 bytes as UTF-16.
        const mislabeled = start[0] !== 0 && start[1] !== 0 && start[0] !== 255 && start[0] !== 254 && /^utf-?16/i.test(guess);
        return new TextDecoder(encoding || (mislabeled ? 'utf-8' : guess), { fatal: true }).decode(bytes);
    }

    window.PianoAPI = { request, state, session, setPreference, flushPreferences, updateStatus, xmlText };
    window.addEventListener('online', () => flushPreferences().catch(() => {}));
    window.addEventListener('pagehide', () => flushPreferences().catch(() => {}));
})();
