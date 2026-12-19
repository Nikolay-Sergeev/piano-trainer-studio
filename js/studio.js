(() => {
    const api = window.PianoAPI;
    if (!api) return;
    const byId = id => document.getElementById(id);
    const screen = byId('piano-screen');
    const dialog = byId('piano-dialog');
    const modeNames = { wait: 'Learn', realtime: 'Rhythm', follow: 'Follow Me', listen: 'Listen' };
    const handNames = { both: 'Both', left: 'Left', right: 'Right', none: '—' };
    const statusNames = ['new', 'learning', 'practicing', 'mastered'];
    let page = 'home';
    let generation = 0;
    let listening = false;
    let previousRealtime;
    let filter = '';
    let difficulty = '';
    let midiOutput;
    let editTarget;
    let touchCount = 0;

    const stylesheet = document.createElement('link');
    stylesheet.rel = 'stylesheet';
    stylesheet.href = `/assets/studio.css?v=${encodeURIComponent(window.__PT_ASSET_VERSION__)}`;
    document.head.append(stylesheet);

    function element(tag, text, props = {}) {
        return Object.assign(document.createElement(tag), { ...(text == null ? {} : { textContent: text }), ...props });
    }
    function button(text, fn, className = '') {
        return element('button', text, { type: 'button', onclick(event) { event.stopPropagation(); fn(event); }, className });
    }
    function showText(message) {
        screen.append(element('p', message, { className: 'piano-empty' }));
    }
    function dateTime(timestamp) {
        return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp);
    }
    function minutes(ms) {
        const value = Math.round(ms / 60000);
        return value < 60 ? `${value} min` : `${Math.floor(value / 60)} h ${value % 60} min`;
    }
    function boundaries() {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const week = new Date(today);
        week.setDate(today.getDate() - (today.getDay() + 6) % 7);
        return `today=${today.getTime()}&week=${week.getTime()}`;
    }

    function openDialog(title) {
        if (dialog.open) dialog.close();
        const header = element('div', null, { className: 'piano-dialog-header' });
        const heading = element('h2', title, { id: 'piano-dialog-title' });
        header.append(heading, button('Close', () => dialog.close()));
        dialog.setAttribute('aria-labelledby', heading.id);
        dialog.replaceChildren(header);
        const content = element('div');
        dialog.append(content);
        dialog.showModal();
        return content;
    }

    function select(options, current, onChange) {
        const control = element('select');
        for (const [value, label] of options) control.add(new Option(label, value));
        control.value = current;
        control.onchange = () => onChange(control.value);
        return control;
    }
    function cardList(title, scores) {
        const section = element('section', null, { className: 'piano-card' });
        section.append(element('h2', title));
        if (!scores.length) section.append(element('p', 'No scores yet.', { className: 'piano-empty' }));
        for (const score of scores.slice(0, 6)) {
            const row = button(score.title, () => openScore(score.id), 'piano-score-link');
            if (score.composer) row.append(element('span', score.composer));
            section.append(row);
        }
        return section;
    }

    async function renderHome(token) {
        const [scores, stats] = await Promise.all([ScoreLibrary.getAllScores(), api.request(`practice/statistics?${boundaries()}`)]);
        if (token !== generation) return;
        const demos = await practicedDemos(stats);
        if (token !== generation) return;
        const last = api.session.preferences.continuePractice;
        const choice = [...scores, ...demos].find(score => score.id === last?.scoreId);
        const recent = [...scores, ...demos].filter(score => score.lastPracticedAt).sort((a, b) => b.lastPracticedAt - a.lastPracticedAt);
        const top = element('section', null, { className: 'piano-card piano-continue' });
        top.append(element('h2', 'Continue practicing'));
        if (choice) {
            top.append(element('h3', choice.title), element('p', `${modeNames[last.mode]} · ${handNames[last.hands]} · ${last.percent}%`),
                button('Resume', () => openScore(choice.id, last), 'piano-primary'));
        } else top.append(element('p', 'Open a score to start practicing.'), button('Open Library', () => navigate('library'), 'piano-primary'));
        top.append(element('p', `Today’s practice · ${minutes(stats.todayMs)}`));
        screen.append(top);
        const groups = element('div', null, { className: 'piano-cards' });
        groups.append(cardList('Recently practiced', recent), cardList('Favorites', scores.filter(score => score.favorite)),
            cardList('Recently added', scores.slice().sort((a, b) => b.createdAt - a.createdAt)));
        screen.append(groups);
    }

    function attemptsTable(attempts) {
        if (!attempts.length) return element('p', 'No practice attempts yet.', { className: 'piano-empty' });
        const wrapper = element('div', null, { className: 'piano-table' });
        const table = element('table');
        const headings = table.createTHead().insertRow();
        for (const title of ['Date', 'Composition', 'Mode', 'Hands', 'Tempo', 'Accuracy', 'Result']) headings.append(element('th', title, { scope: 'col' }));
        const body = table.createTBody();
        for (const attempt of attempts) {
            const row = body.insertRow();
            const accuracy = attempt.accuracy == null ? '—' : `${Math.round(attempt.accuracy * 100)}%`;
            const result = attempt.repetitions ? `${attempt.repetitions} loops` : attempt.completed ? 'Completed' : 'Stopped';
            for (const text of [dateTime(attempt.endedAt), attempt.title, modeNames[attempt.mode], handNames[attempt.hands], `${attempt.endBpm} BPM`, accuracy, result]) row.insertCell().textContent = text;
        }
        wrapper.append(table);
        return wrapper;
    }

    async function practicedDemos(stats) {
        const played = new Map(stats.scores.filter(item => item.scoreId.startsWith('demo-')).map(item => [item.scoreId, item.lastPracticedAt]));
        const active = api.session.preferences.continuePractice?.scoreId;
        if (!played.size && !active?.startsWith('demo-')) return [];
        return (await ScoreLibrary.getDemoScores()).filter(score => played.has(score.demoId) || score.demoId === active)
            .map(score => ({ ...score, id: score.demoId, lastPracticedAt: played.get(score.demoId) }));
    }

    async function renderProgress(token) {
        const [scores, stats] = await Promise.all([ScoreLibrary.getAllScores(), api.request(`practice/statistics?${boundaries()}`)]);
        const compositions = [...scores, ...await practicedDemos(stats)];
        if (token !== generation) return;
        const cards = element('div', null, { className: 'piano-cards' });
        for (const [label, value] of [['Today', stats.todayMs], ['This week', stats.weekMs], ['All time', stats.totalMs]]) {
            const item = element('section', null, { className: 'piano-card' });
            item.append(element('h2', label), element('strong', minutes(value)));
            cards.append(item);
        }
        const section = element('section', null, { className: 'piano-card' });
        const details = element('div');
        const showHistory = async scoreId => {
            const version = ++touchCount;
            try {
                const attempts = await api.request(`practice/attempts${scoreId ? `?score=${encodeURIComponent(scoreId)}` : ''}`);
                if (version !== touchCount || token !== generation) return;
                const summary = stats.scores.find(item => item.scoreId === scoreId);
                details.replaceChildren();
                if (scoreId) {
                    const accuracy = summary?.bestAccuracy == null ? '—' : `${Math.round(summary.bestAccuracy * 100)}%`;
                    const tempo = summary?.highestTempo ? `${summary.highestTempo} BPM` : '—';
                    const status = compositions.find(s => s.id === scoreId)?.status || 'new';
                    details.append(element('p', `Best accuracy ${accuracy} · Highest completed tempo ${tempo} · ${status}`));
                }
                details.append(attemptsTable(attempts));
            } catch (error) { details.textContent = error.message; }
        };
        const chooser = select([['', 'All compositions'], ...compositions.map(score => [score.id, score.title])], '', showHistory);
        chooser.setAttribute('aria-label', 'Composition history');
        section.append(element('h2', 'Practice history'), chooser, details);
        screen.append(cards, section);
        await showHistory('');
    }

    async function navigate(next) {
        page = next;
        const token = ++generation;
        document.querySelectorAll('[data-piano-page]').forEach(control => {
            if (control.dataset.pianoPage === next) control.setAttribute('aria-current', 'page');
            else control.removeAttribute('aria-current');
        });
        const dashboard = next === 'home' || next === 'progress';
        if (dashboard && AppState.isPlaying) pausePlaybackFromToolbar();
        document.body.classList.toggle('piano-dashboard', dashboard);
        document.body.classList.toggle('piano-library', next === 'library');
        screen.hidden = !dashboard;
        byId('piano-practice').hidden = dashboard || next === 'library';
        if (next === 'library') {
            ensureScoresDrawerOpen();
            await refreshScoresDrawer();
        } else closeScoresDrawer();
        if (!dashboard) {
            requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
            return;
        }
        screen.replaceChildren(element('h1', next === 'home' ? 'Piano Trainer Studio' : 'Progress'));
        try {
            if (next === 'home') await renderHome(token);
            else await renderProgress(token);
        } catch (error) {
            if (token === generation) showText(error.message);
        }
    }

    function toggleCheck(id, checked) {
        const control = byId(id);
        control.checked = checked;
        control.dispatchEvent(new Event('change', { bubbles: true }));
    }
    function updateModeButtons() {
        document.querySelectorAll('[data-piano-mode]').forEach(control => control.setAttribute('aria-pressed', String(control.dataset.pianoMode === (listening ? 'listen' : AppState.mode))));
        syncFullscreenMode();
    }
    function leaveListen() {
        if (!listening) return;
        listening = false;
        const current = AppState.modeSettings.realtime;
        current.practice = previousRealtime.practice;
        current.playback = previousRealtime.playback;
        Object.assign(AppState.audioEnabled, previousRealtime.audio);
        Object.assign(AppState.midiOutEnabled, previousRealtime.midi);
        if (AppState.mode === 'realtime') applyModeSettings();
    }
    function switchMode(mode) {
        if (AppState.isPlaying) pausePlaybackFromToolbar();
        leaveListen();
        const realMode = mode === 'listen' ? 'realtime' : mode;
        toggleCheck(`mode-${realMode}`, true);
        if (mode === 'listen') {
            listening = true;
            const settings = AppState.modeSettings.realtime;
            previousRealtime = { practice: { ...settings.practice }, playback: { ...settings.playback }, audio: { ...AppState.audioEnabled }, midi: { ...AppState.midiOutEnabled } };
            settings.practice = { left: false, right: false };
            settings.playback = { left: true, right: true };
            AppState.audioEnabled.hands = true;
            AppState.audioEnabled.other = true;
            AppState.midiOutEnabled.hands = false;
            AppState.midiOutEnabled.other = false;
            applyModeSettings();
        }
        updateModeButtons();
        PianoPractice.remember();
    }
    function restore(config) {
        switchMode(config.mode);
        if (config.mode === 'follow') toggleCheck(config.hands === 'left' ? 'practice-lh' : 'practice-rh', true);
        else if (config.mode !== 'listen') {
            toggleCheck('practice-lh', ['left', 'both'].includes(config.hands));
            toggleCheck('practice-rh', ['right', 'both'].includes(config.hands));
        }
        toggleCheck('check-metronome', config.metronome);
        updateTempo('percent', config.percent);
        applyZoom(config.zoom);
        PianoPractice.remember();
    }
    function openScore(id, config) {
        return runScoreOpen(async () => {
            try {
                const demo = id.startsWith('demo-') ? (await ScoreLibrary.getDemoScores()).find(score => score.demoId === id) : null;
                const score = demo || await ScoreLibrary.separateLegacyCopies(await ScoreLibrary.getScoreById(id));
                await navigate('practice');
                await loadScoreIntoApp(score.rawData, { ...score, libraryScoreId: demo ? null : score.id,
                    libraryCopyId: score.copyId, libraryPdf: score.pdf, originalBytes: score.originalBytes, resumeLoop: config });
                if (config) restore(config);
            } catch (error) { api.updateStatus(error.message); }
        });
    }

    function editScore(score) {
        editTarget = score;
        const content = openDialog(`Score details · ${score.title}`);
        const form = element('form', null, { className: 'piano-form' });
        function field(name, label, input) {
            input.name = name;
            const wrap = element('label', label);
            wrap.append(input);
            form.append(wrap);
        }
        for (const [name, label] of [['title', 'Title'], ['composer', 'Composer'], ['difficulty', 'Difficulty'], ['source', 'Source URL'], ['license', 'Licence']]) {
            field(name, label, element('input', null, { value: score[name] || '', type: name === 'source' ? 'url' : 'text', required: name === 'title' }));
        }
        field('status', 'Learning status', select(statusNames.map(value => [value, value]), score.status || 'new', () => {}));
        field('notes', 'Practice notes', element('textarea', null, { value: score.notes || '', rows: 4 }));
        field('favorite', 'Favorite', element('input', null, { type: 'checkbox', checked: Boolean(score.favorite) }));
        const feedback = element('p');
        feedback.setAttribute('role', 'status');
        const submit = element('button', 'Save details', { type: 'submit', className: 'piano-primary' });
        form.append(submit, feedback);
        form.onsubmit = async event => {
            event.preventDefault();
            submit.disabled = true;
            try {
                const changes = Object.fromEntries(new FormData(form));
                changes.favorite = form.elements.favorite.checked;
                const updated = await ScoreLibrary.updateScoreMetadata(editTarget.id, changes);
                if (AppState.currentScoreLibraryId === updated.id) {
                    AppState.currentScoreTitle = updated.title;
                    scoreChanged();
                }
                dialog.close();
                await refreshScoresDrawer();
            } catch (error) { feedback.textContent = error.message; }
            finally { submit.disabled = false; }
        };
        content.append(form);
    }

    function scoreChanged() {
        if (!AppState.currentScoreData) return;
        byId('piano-piece').textContent = AppState.currentScoreTitle;
        if (page === 'home' || page === 'library' || page === 'progress') navigate('practice');
        PianoPractice.remember();
    }
    function updateMidi() {
        const source = byId('midi-in');
        const device = source.selectedOptions[0];
        const output = byId('piano-midi');
        const status = byId('midi-in-connection-status').textContent.trim();
        output.textContent = !navigator.requestMIDIAccess ? 'MIDI unavailable' : !midiAccess && !byId('midi-permission-help').classList.contains('hidden') ? 'MIDI unavailable'
            : !midiAccess ? 'MIDI connecting' : device?.value !== 'none' && (midiAccess.inputs.get(device.value)?.state === 'connected') ? `MIDI · ${device.textContent}` : 'MIDI disconnected';
        output.title = status;
    }
    function midiDialog() {
        const content = openDialog('MIDI connection');
        content.append(element('p', 'Connect the piano by USB and select it in Settings. On iPad, use MIDIWeb Browser.'),
            button('Open trainer settings', () => { dialog.close(); byId('btn-options').click(); }));
        midiOutput = element('p', 'Play a key or use the pedal to check input.');
        midiOutput.setAttribute('role', 'status');
        content.append(midiOutput);
    }
    function midiEvent(command, note, value) {
        if (!midiOutput?.isConnected || !dialog.open) return;
        if (command === 0x90 && value > 0) {
            const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
            midiOutput.textContent = `${names[note % 12]}${Math.floor(note / 12) - 1} · MIDI ${note} · velocity ${value}`;
        } else if (command === 0xB0 && note === 64) midiOutput.textContent = value >= 64 ? 'Sustain pedal down' : 'Sustain pedal up';
    }

    function account() {
        const content = openDialog('Account');
        content.append(element('p', `Signed in as ${api.session.username}.`),
            button('Trainer settings', () => { dialog.close(); byId('btn-options').click(); }));
        const form = element('form', null, { className: 'piano-form' });
        form.append(element('input', null, { name: 'username', autocomplete: 'username', value: api.session.username, hidden: true }));
        for (const [name, label, autocomplete] of [['currentPassword', 'Current password', 'current-password'], ['newPassword', 'New password', 'new-password']]) {
            const wrap = element('label', label);
            wrap.append(element('input', null, { name, type: 'password', required: true, autocomplete, maxLength: 256, minLength: name === 'newPassword' ? 12 : 1 }));
            form.append(wrap);
        }
        const status = element('p');
        status.setAttribute('role', 'status');
        form.append(element('button', 'Change password', { type: 'submit' }), status);
        form.onsubmit = async event => {
            event.preventDefault();
            try {
                await PianoPractice.sync();
                await api.flushPreferences();
                await api.request('auth/change-password', { method: 'POST', data: Object.fromEntries(new FormData(form)) });
                location.replace('/login');
            } catch (error) { status.textContent = error.message; }
        };
        content.append(form, button('Sign out', async () => {
            try {
                if (AppState.isPlaying) pausePlaybackFromToolbar();
                await PianoPractice.sync();
                await api.flushPreferences().catch(() => {});
                await api.request('auth/logout', { method: 'POST' });
                location.replace('/login');
            } catch (error) { status.textContent = error.message; }
        }), element('a', 'Source code', { href: 'https://github.com/Nikolay-Sergeev/piano-trainer-studio', className: 'piano-source' }));
    }

    function libraryFilters() {
        const shelf = element('div', null, { className: 'piano-library-filters' });
        const categories = select([['', 'All scores'], ['favorite', 'Favorites'], ['recent', 'Recently practiced'], ...statusNames.map(s => [s, s[0].toUpperCase() + s.slice(1)])], '', value => {
            filter = value;
            refreshScoresDrawer();
        });
        categories.setAttribute('aria-label', 'Library filter');
        const grade = element('input', null, { type: 'search', placeholder: 'Filter by difficulty', maxLength: 60 });
        grade.setAttribute('aria-label', 'Difficulty');
        grade.oninput = () => { difficulty = grade.value.trim().toLowerCase(); refreshScoresDrawer(); };
        shelf.append(categories, grade);
        byId('scores-library-list').before(shelf);
    }
    function matchesFilter(score) {
        return (!difficulty || score.difficulty?.toLowerCase().includes(difficulty)) &&
            (!filter || (filter === 'favorite' ? score.favorite : filter === 'recent' ? score.lastPracticedAt : score.status === filter));
    }
    async function resumeScore(score) {
        try {
            const config = await api.request(`scores/${encodeURIComponent(score.id)}/preferences`);
            await openScore(score.id, config.continuePractice);
        } catch (error) { api.updateStatus(error.message); }
    }
    for (const control of document.querySelectorAll('[data-piano-mode]')) {
        const option = byId('fullscreen-mode-popup').querySelector(`[data-fullscreen-mode="${control.dataset.pianoMode}"]`);
        option.textContent = control.textContent;
        option.hidden = false;
    }
    window.PianoStudio = { resumeScore, get listening() { return listening; }, switchMode, editScore, matchesFilter, midiEvent, scoreChanged };
    byId('piano-nav').hidden = false;
    byId('piano-status').hidden = false;
    byId('piano-account').onclick = account;
    byId('piano-midi').onclick = midiDialog;
    byId('library-storage-note').textContent = 'Your account saves scores and loops on the server.';
    byId('help-library-storage').textContent = 'Your account saves scores, loops and Progress on the server. Practice history for measure review stays in this browser. Use Backup Library to take it with you.';
    libraryFilters();
    document.querySelectorAll('[data-piano-page]').forEach(control => { control.onclick = event => { event.stopPropagation(); navigate(control.dataset.pianoPage); }; });
    document.querySelectorAll('[data-piano-mode]').forEach(control => { control.onclick = () => switchMode(control.dataset.pianoMode); });
    byId('piano-focus').onclick = event => {
        const hidden = document.body.classList.toggle('piano-focus');
        event.currentTarget.textContent = hidden ? 'Show navigation' : 'Hide navigation';
        event.currentTarget.setAttribute('aria-pressed', String(hidden));
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    };
    document.addEventListener('change', event => {
        if (event.target.name === 'practice-mode') { leaveListen(); updateModeButtons(); }
        if (event.target.name === 'practice-mode' || /^(practice-(lh|rh)|check-metronome|val-(zoom|speed|bpm))$/.test(event.target.id)) PianoPractice.remember();
    });
    new MutationObserver(updateMidi).observe(byId('midi-in-connection-status'), { attributes: true, childList: true, subtree: true, characterData: true });
    new MutationObserver(updateMidi).observe(byId('midi-permission-help'), { attributes: true, childList: true, subtree: true });
    new MutationObserver(updateMidi).observe(byId('midi-in'), { childList: true });
    byId('midi-in').addEventListener('change', updateMidi);
    window.addEventListener('pageshow', event => { if (event.persisted) api.request('auth/me').catch(error => { if (error.status === 401) location.replace('/login'); }); });
    updateMidi();
    updateModeButtons();
    navigate('home');
    if ('serviceWorker' in navigator) navigator.serviceWorker.register(`/service-worker.js?v=${encodeURIComponent(window.__PT_ASSET_VERSION__)}`).catch(() => {});
})();
