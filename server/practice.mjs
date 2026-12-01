import { readFileSync } from 'node:fs';
import { ensure, id, integer, object, string } from './http.mjs';

const demos = new Map(JSON.parse(readFileSync(new URL('../assets/Starter_Scores.json', import.meta.url), 'utf8')).scores
    .map(score => [`demo-${score.id}`, { title: score.title }]));
const modes = ['wait', 'realtime', 'follow', 'listen'];
const hands = ['left', 'right', 'both', 'none'];
const dayMs = 86400000;
const tempo = value => integer(value, 1, 2000, 'tempo');

export function recordAttempt(store, user, input) {
    const key = id(input.id);
    const existing = store.db.prepare('SELECT details FROM attempts WHERE user_id=? AND id=?').get(user, key);
    if (existing) return JSON.parse(existing.details);
    const scoreId = id(input.scoreId);
    const score = demos.get(scoreId) || JSON.parse(store.getScoreRow(user, scoreId).metadata);
    ensure(modes.includes(input.mode) && hands.includes(input.hands), 'Invalid practice mode or hands.');
    const start = integer(input.startedAt, 1, Date.now() + 300000, 'start time');
    const end = integer(input.endedAt, start, Date.now() + 300000, 'end time');
    const min = integer(input.measureFrom, 1, 99999, 'first measure');
    const max = integer(input.measureTo, min, 99999, 'last measure');
    const correct = integer(input.correct, 0, 1000000, 'correct note count');
    const wrong = integer(input.wrong, 0, 1000000, 'incorrect note count');
    const missed = integer(input.missed, 0, 1000000, 'missed note count');
    ensure(typeof input.completed === 'boolean', 'Invalid completion status.');
    const attempt = {
        id: key, scoreId, title: score.title, startedAt: start, endedAt: end, mode: input.mode, hands: input.hands,
        measureFrom: min, measureTo: max, startBpm: tempo(input.startBpm), endBpm: tempo(input.endBpm),
        startPercent: integer(input.startPercent, 1, 500, 'starting tempo scale'), endPercent: integer(input.endPercent, 1, 500, 'ending tempo scale'),
        durationMs: integer(input.durationMs, 0, Math.min(end - start + 1000, dayMs), 'active duration'),
        correct, wrong, missed, accuracy: correct + wrong + missed ? correct / (correct + wrong + missed) : null,
        completed: input.completed, repetitions: integer(input.repetitions ?? 0, 0, 100000, 'repetitions'), scoringVersion: 1
    };
    store.db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?)').run(user, key, scoreId, end, JSON.stringify(attempt));
    return attempt;
}

export function recentAttempts(store, user, scoreId = null, limit = 100, offset = 0) {
    return store.db.prepare('SELECT details FROM attempts WHERE user_id=? AND (? IS NULL OR score_id=?) ORDER BY ended_at DESC,id LIMIT ? OFFSET ?')
        .all(user, scoreId, scoreId, limit, offset).map(row => JSON.parse(row.details));
}

export function statistics(store, user, today, week) {
    const rows = store.db.prepare(`SELECT sum(json_extract(details,'$.durationMs')) AS totalMs,
        sum(CASE WHEN ended_at>=? THEN json_extract(details,'$.durationMs') ELSE 0 END) AS todayMs,
        sum(CASE WHEN ended_at>=? THEN json_extract(details,'$.durationMs') ELSE 0 END) AS weekMs,
        count(*) AS attempts FROM attempts WHERE user_id=?`).get(today, week, user);
    const scores = store.db.prepare(`SELECT score_id AS scoreId, max(json_extract(details,'$.accuracy')) AS bestAccuracy,
        max(CASE WHEN json_extract(details,'$.completed') AND json_extract(details,'$.accuracy')>=0.9
            THEN json_extract(details,'$.endBpm') END) AS highestTempo,
        max(ended_at) AS lastPracticedAt, count(*) AS attempts FROM attempts WHERE user_id=? GROUP BY score_id`).all(user);
    return { totalMs: rows.totalMs ?? 0, todayMs: rows.todayMs ?? 0, weekMs: rows.weekMs ?? 0, attempts: rows.attempts, scores };
}

export function preferencePatch(previous, patch) {
    const updated = { ...previous };
    for (const [key, value] of Object.entries(object(patch))) {
        ensure(/^[\w.:-]{1,160}$/.test(key) && !['__proto__', 'constructor', 'prototype'].includes(key), 'Invalid preference key.');
        if (value === null) delete updated[key];
        else if (key === 'continuePractice') {
            object(value);
            ensure(modes.includes(value.mode) && hands.includes(value.hands), 'Invalid continue-practice setting.');
            const measureFrom = integer(value.measureFrom, 1, 99999, 'first measure');
            ensure(typeof value.loop === 'boolean' && typeof value.metronome === 'boolean', 'Invalid practice switches.');
            updated[key] = { scoreId: id(value.scoreId), mode: value.mode, hands: value.hands, measureFrom,
                measureTo: integer(value.measureTo, measureFrom, 99999, 'last measure'), loop: value.loop, metronome: value.metronome,
                percent: integer(value.percent, 10, 200, 'tempo scale'), zoom: integer(value.zoom, 50, 150, 'zoom') };
        } else updated[key] = string(value, 100000, 'preference value', true);
    }
    ensure(Object.keys(updated).length <= 1800 && JSON.stringify(updated).length <= 900000, 'Preferences exceed their storage limit.', 413);
    return updated;
}
