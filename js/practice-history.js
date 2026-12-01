(() => {
    const api = window.PianoAPI;
    if (!api) return;
    const prefix = `piano.pending.${api.session.id}.`;
    const queue = new Map();
    let attempt;
    let syncing;
    let wakeLock;
    let awakePending;
    let nextSync;
    let settingsSync;
    const pendingSettings = new Map();
    const savedSettings = new Map();

    try {
        for (const key of appPracticeQueueStorage.keys()) {
            if (!key.startsWith(prefix)) continue;
            const item = JSON.parse(appPracticeQueueStorage.getItem(key));
            if (item?.id === key.slice(prefix.length)) queue.set(item.id, item);
        }
    } catch { /* The in-memory queue is available when browser storage is restricted. */ }

    function updatePending() {
        const node = document.getElementById('piano-attempt-status');
        if (node) node.textContent = queue.size ? `${queue.size} practice ${queue.size === 1 ? 'result' : 'results'} pending sync` : '';
    }

    async function sync() {
        clearTimeout(nextSync);
        if (syncing) return syncing;
        syncing = (async () => {
            for (const [id, data] of queue) {
                try {
                    await api.request('practice/attempts', { method: 'POST', data, keepalive: true });
                } catch (error) {
                    if (error.status === 401) api.updateStatus('Sign in again to sync practice');
                    if (error.status === 404 || error.status === 400) {
                        api.updateStatus(`Practice result needs attention: ${error.message}`);
                        continue;
                    }
                    nextSync = setTimeout(sync, 15000);
                    return;
                }
                queue.delete(id);
                try { appPracticeQueueStorage.requireStorage().removeItem(prefix + id); } catch { /* Already acknowledged by the server. */ }
                updatePending();
            }
        })();
        try { await syncing; } finally { syncing = null; }
    }

    function persist(data) {
        queue.set(data.id, data);
        try { appPracticeQueueStorage.requireStorage().setItem(prefix + data.id, JSON.stringify(data)); } catch {
            api.updateStatus('Keep this tab open until practice syncs');
        }
        updatePending();
        sync();
    }

    function settings() {
        const scoreId = AppState.currentScoreLibraryId || AppState.currentPracticeDemoId;
        if (!scoreId) return null;
        const { left, right } = AppState.practice;
        const hands = left && right ? 'both' : left ? 'left' : right ? 'right' : 'none';
        return {
            scoreId, mode: window.PianoStudio?.listening ? 'listen' : AppState.mode, hands,
            measureFrom: AppState.looper.enabled ? AppState.looper.min : 1,
            measureTo: AppState.looper.enabled ? AppState.looper.max : Math.max(1, osmd.Sheet.SourceMeasures.length),
            loop: Boolean(AppState.looper.enabled), metronome: document.querySelector('#check-metronome').checked,
            percent: Math.round(AppState.speedPercent * 100), zoom: Math.round(AppState.zoom * 100)
        };
    }

    function remember() {
        const value = settings();
        if (!value) return;
        api.setPreference('continuePractice', value);
        if (!AppState.currentScoreLibraryId) return;
        const serialized = JSON.stringify(value);
        if (savedSettings.get(value.scoreId) === serialized && !pendingSettings.has(value.scoreId)) return;
        pendingSettings.set(value.scoreId, value);
        clearTimeout(settingsSync);
        settingsSync = setTimeout(flushScoreSettings, 500);
    }

    async function flushScoreSettings() {
        for (const [id, value] of pendingSettings) {
            try {
                await api.request(`scores/${encodeURIComponent(id)}/preferences`, { method: 'PATCH', data: { continuePractice: value }, keepalive: true });
                savedSettings.set(id, JSON.stringify(value));
                if (pendingSettings.get(id) === value) pendingSettings.delete(id);
            } catch (error) {
                if (error.status === 404 && pendingSettings.get(id) === value) pendingSettings.delete(id);
                else api.updateStatus('Practice settings pending sync');
            }
        }
    }

    function bpm() { return Math.min(2000, Math.max(1, Math.round(AppState.baseBpm * AppState.speedPercent))); }

    async function keepAwake() {
        if (awakePending || wakeLock || document.hidden || !navigator.wakeLock?.request || !AppState.isPlaying) return;
        awakePending = true;
        try {
            const lock = await navigator.wakeLock.request('screen');
            if (!AppState.isPlaying) { await lock.release(); return; }
            wakeLock = lock;
            lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
        } catch { /* Some clients provide no wake lock while playing. */ }
        finally { awakePending = false; }
    }

    function startSegment() {
        keepAwake();
        if (attempt && !document.hidden) attempt.activeSince = performance.now();
    }

    function stopSegment() {
        if (!attempt || attempt.activeSince === null) return;
        attempt.durationMs += performance.now() - attempt.activeSince;
        attempt.activeSince = null;
    }

    function begin() {
        const config = settings();
        if (config) {
            remember();
            const measureFrom = AppState.looper.enabled ? config.measureFrom : Math.max(1, (osmd.cursor.Iterator.CurrentMeasureIndex ?? 0) + 1);
            attempt = { ...config, id: crypto.randomUUID(), startedAt: Date.now(), durationMs: 0, activeSince: null,
                measureFrom, measureTo: Math.max(measureFrom, config.measureTo), startBpm: bpm(), startPercent: config.percent,
                correct: 0, wrong: 0, missed: 0, repetitions: 0 };
        }
        startSegment();
    }

    function finish(completed = false) {
        if (wakeLock) {
            wakeLock.release().catch(() => {});
            wakeLock = null;
        }
        if (!attempt) return;
        stopSegment();
        const { activeSince, loop, metronome, percent, zoom, ...fields } = attempt;
        attempt = null;
        if (fields.durationMs < 250 && !fields.correct && !fields.wrong && !fields.missed) return;
        persist({ ...fields, durationMs: Math.round(fields.durationMs), endedAt: Date.now(), endBpm: bpm(),
            endPercent: Math.round(AppState.speedPercent * 100), completed: completed || fields.repetitions > 0 });
        remember();
    }

    function grade(correct, wrong, missed) {
        if (!attempt) return;
        attempt.correct += correct;
        attempt.wrong += wrong;
        attempt.missed += missed;
    }

    window.PianoPractice = { begin, finish, grade, remember, sync, startSegment, loopPass() {
        if (!attempt) return;
        stopSegment();
        attempt.repetitions++;
    } };
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) stopSegment();
        else if (AppState.isPlaying && !AppState.countInActive) startSegment();
    });
    window.addEventListener('online', () => { sync(); flushScoreSettings(); });
    window.addEventListener('focus', sync);
    window.addEventListener('pagehide', () => { sync(); flushScoreSettings(); });
    window.addEventListener('DOMContentLoaded', () => { updatePending(); sync(); });
})();
