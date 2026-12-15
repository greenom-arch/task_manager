// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../app/logic.js');
const NOW = new Date(2026, 11, 14, 10, 0); // Mon 14 Dec 2026 10:00 local

test('quick add: Hebrew tokens', () => {
  const p = L.parseQuickAdd('לשלם חשמל #בית @טלפון !2 מחר 14:00 30ד', NOW);
  assert.equal(p.title, 'לשלם חשמל');
  assert.equal(p.list, 'בית');
  assert.deepEqual(p.tags, ['טלפון']);
  assert.equal(p.quadrant, 2);
  assert.equal(p.date, '2026-12-15');
  assert.equal(p.time, '14:00');
  assert.equal(p.duration, 30);
});
test('quick add: English tokens, deadline, weekday', () => {
  const p = L.parseQuickAdd('write report #work due:2026-12-20 1h fri', NOW);
  assert.equal(p.title, 'write report');
  assert.equal(p.deadline, '2026-12-20');
  assert.equal(p.duration, 60);
  assert.equal(p.date, '2026-12-18');
});
test('quick add: Hebrew weekday and recurrence', () => {
  const p = L.parseQuickAdd('אימון יום ג\' כל שבוע 1.5ש', NOW);
  assert.equal(p.title, 'אימון');
  assert.equal(p.date, '2026-12-15');
  assert.equal(p.recurrence.freq, 'weekly');
  assert.equal(p.duration, 90);
});
test('quick add: dd.mm date rolls to next year when past', () => {
  assert.equal(L.parseQuickAdd('x 3.1', NOW).date, '2027-01-03');
  assert.equal(L.parseQuickAdd('x עד 20.12', NOW).deadline, '2026-12-20');
});

test('quadrant derives from flags and auto-urgency 48h before deadline', () => {
  assert.equal(L.quadrant({ important: true, urgent: true }, NOW), 1);
  assert.equal(L.quadrant({ important: true }, NOW), 2);
  assert.equal(L.quadrant({ urgent: true }, NOW), 3);
  assert.equal(L.quadrant({}, NOW), 4);
  assert.equal(L.quadrant({ important: true, deadline: '2026-12-15' }, NOW), 1); // ends 16th 00:00 = 38h
  assert.equal(L.quadrant({ important: true, deadline: '2026-12-20' }, NOW), 2);
});
test('flagsForQuadrant round-trips', () => {
  for (const q of [1, 2, 3, 4]) assert.equal(L.quadrant(L.flagsForQuadrant(q), NOW), q);
});
test('overload warning when Q1 > 30%', () => {
  const ts = [1, 1, 2, 4, 4].map((q, i) => Object.assign({ id: 'a' + i, status: 'backlog' }, L.flagsForQuadrant(q)));
  assert.ok(L.overloadWarning(ts, NOW));
  ts[0] = Object.assign({ id: 'z', status: 'backlog' }, L.flagsForQuadrant(4));
  assert.equal(L.overloadWarning(ts, NOW), null);
});

test('bank sort: quadrant, then deadline, then age; excludes scheduled/done', () => {
  const ts = [
    { id: 'q4', status: 'backlog', createdAt: 1 },
    { id: 'q2late', status: 'backlog', important: true, deadline: '2027-02-01', createdAt: 2 },
    { id: 'q2soon', status: 'backlog', important: true, deadline: '2027-01-01', createdAt: 3 },
    { id: 'q1', status: 'inbox', important: true, urgent: true, createdAt: 4 },
    { id: 'sched', status: 'scheduled', important: true, urgent: true, scheduledStart: '2026-12-14T11:00' },
    { id: 'done', status: 'done', important: true, urgent: true },
  ];
  assert.deepEqual(L.bankSort(ts, NOW).map(t => t.id), ['q1', 'q2soon', 'q2late', 'q4']);
});

test('recurrence: from due date vs from completion', () => {
  assert.equal(L.nextOccurrence({ freq: 'daily', interval: 1, mode: 'due' }, '2026-12-10', NOW), '2026-12-11');
  assert.equal(L.nextOccurrence({ freq: 'daily', interval: 3, mode: 'done' }, '2026-12-10', NOW), '2026-12-17');
  assert.equal(L.nextOccurrence({ freq: 'weekly', interval: 1, mode: 'due' }, '2026-12-14'), '2026-12-21');
  assert.equal(L.nextOccurrence({ freq: 'weekly', interval: 1, days: [1, 4], mode: 'due' }, '2026-12-14'), '2026-12-17');
  assert.equal(L.nextOccurrence({ freq: 'monthly', interval: 1, mode: 'due' }, '2027-01-31'), '2027-02-28');
});
test('completing a recurring task creates exactly one next instance', () => {
  const t = { id: 't1', title: 'x', status: 'scheduled', recurrence: { freq: 'daily', interval: 1, mode: 'due' }, deadline: '2026-12-14', subtasks: [{ t: 'a', done: true }] };
  const r = L.completeTask(t, NOW);
  assert.equal(r.done.status, 'done');
  assert.equal(r.done.recurrence, null);
  assert.equal(r.next.deadline, '2026-12-15');
  assert.equal(r.next.status, 'backlog');
  assert.equal(r.next.subtasks[0].done, false);
  assert.notEqual(r.next.id, 't1');
  assert.equal(L.completeTask({ id: 'p', status: 'backlog' }, NOW).next, null);
});

test('routine reset is idempotent and records each elapsed period', () => {
  const r = { id: 'r', period: 'week', target: 3, count: 2, periodStart: '2026-11-29', history: [] };
  const a = L.rollRoutine(r, NOW);
  assert.equal(a.periodStart, '2026-12-13');
  assert.equal(a.count, 0);
  assert.equal(a.history.length, 2);
  assert.deepEqual(a.history[0], { start: '2026-11-29', count: 2, target: 3 });
  assert.equal(a.history[1].count, 0);
  assert.equal(L.rollRoutine(a, NOW), a); // unchanged object when nothing elapsed
});
test('routine: custom N-day period and first-time init', () => {
  const r = L.rollRoutine({ period: 'days', every: 3, target: 1, count: 1, periodStart: '2026-12-10' }, NOW);
  assert.equal(r.periodStart, '2026-12-13');
  const init = L.rollRoutine({ period: 'month', target: 4 }, NOW);
  assert.equal(init.periodStart, '2026-12-01');
});

test('rollover returns past unfinished scheduled tasks to bank with deferCount++', () => {
  const ts = [
    { id: 'a', status: 'scheduled', scheduledStart: '2026-12-13T09:00', deferCount: 2 },
    { id: 'b', status: 'scheduled', scheduledStart: '2026-12-14T09:00' },
    { id: 'c', status: 'done', scheduledStart: '2026-12-12T09:00' },
  ];
  const out = L.rollover(ts, NOW);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'a');
  assert.equal(out[0].deferCount, 3);
  assert.equal(out[0].scheduledStart, null);
});

test('day load counts events inside work hours and tasks', () => {
  const ev = [{ start: '2026-12-14T10:00:00+02:00', end: '2026-12-14T11:00:00+02:00' }];
  // compute with local-zone-agnostic event: use local strings
  const evLocal = [{ start: '2026-12-14T10:00', end: '2026-12-14T11:00' }, { start: '2026-12-14T10:30', end: '2026-12-14T11:30' }];
  const ts = [{ id: 'x', status: 'scheduled', scheduledStart: '2026-12-14T12:00', durationMin: 90 }];
  const d = L.dayLoad('2026-12-14', evLocal, ts, { start: '09:00', end: '17:00' });
  assert.equal(d.workMin, 480);
  assert.equal(d.eventMin, 90);
  assert.equal(d.taskMin, 90);
  assert.equal(d.freeMin, 390);
  assert.equal(d.over, false);
  assert.ok(ev);
});
test('overlap detection', () => {
  const evLocal = [{ id: 'e', start: '2026-12-14T10:00', end: '2026-12-14T11:00' }];
  assert.equal(L.overlaps('2026-12-14T10:30', 30, '2026-12-14', evLocal, []).length, 1);
  assert.equal(L.overlaps('2026-12-14T11:00', 30, '2026-12-14', evLocal, []).length, 0);
});

test('suggest plan: Q1 first, respects events+buffer, skips Q4, chunks long tasks', () => {
  const ev = [{ start: '2026-12-15T10:00', end: '2026-12-15T11:00' }];
  const ts = [
    { id: 'q4', status: 'backlog', durationMin: 30, createdAt: 1 },
    { id: 'q2', status: 'backlog', important: true, durationMin: 60, createdAt: 2 },
    { id: 'q1', status: 'backlog', important: true, urgent: true, durationMin: 45, createdAt: 3 },
    { id: 'big', status: 'backlog', important: true, durationMin: 240, createdAt: 4 },
  ];
  const plan = L.suggestPlan('2026-12-15', ts, ev, { start: '09:00', end: '13:00' }, NOW);
  assert.equal(plan[0].taskId, 'q1');
  assert.equal(plan[0].start, '2026-12-15T09:00');
  assert.ok(!plan.some(p => p.taskId === 'q4'));
  // nothing overlaps the event +-10 min buffer
  for (const p of plan) {
    const s = L.parseLocal(p.start), e = L.addMin(s, p.durationMin);
    assert.ok(e <= L.parseLocal('2026-12-15T09:50') || s >= L.parseLocal('2026-12-15T11:10'), JSON.stringify(p));
  }
});

test('sync diff: calendar wins on time; deleted mapped event unschedules; marker adopts', () => {
  const tasks = [
    { id: 'a', status: 'scheduled', scheduledStart: '2026-12-14T09:00', durationMin: 30 },
    { id: 'b', status: 'scheduled', scheduledStart: '2026-12-14T12:00', durationMin: 30 },
    { id: 'c', status: 'scheduled', scheduledStart: '2026-12-14T15:00', durationMin: 30 },
  ];
  const map = {
    a: { eventId: 'E1', lastStart: '2026-12-14T09:00', lastDur: 30, confirmed: true },
    b: { eventId: 'E2', lastStart: '2026-12-14T12:00', lastDur: 30, confirmed: true },
  };
  const events = [
    { id: 'E1', start: '2026-12-14T10:00', end: '2026-12-14T11:00', status: 'confirmed', description: 'mesima:a' },
    { id: 'E3', start: '2026-12-14T15:00', end: '2026-12-14T15:30', status: 'confirmed', description: 'x\nmesima:c' },
  ];
  const acts = L.diffPull(events, map, tasks, '2026-12-14', '2026-12-15');
  assert.deepEqual(acts.find(a => a.taskId === 'a'), { type: 'time', taskId: 'a', start: '2026-12-14T10:00', durationMin: 60 });
  assert.deepEqual(acts.find(a => a.taskId === 'b'), { type: 'unschedule', taskId: 'b' });
  assert.equal(acts.find(a => a.taskId === 'c').type, 'adopt');
});
test('sync diff is stable: after applying, a second pass yields nothing (no echo loop)', () => {
  const tasks = [{ id: 'a', status: 'scheduled', scheduledStart: '2026-12-14T10:00', durationMin: 60 }];
  const map = { a: { eventId: 'E1', lastStart: '2026-12-14T10:00', lastDur: 60, confirmed: true } };
  const events = [{ id: 'E1', start: '2026-12-14T10:00', end: '2026-12-14T11:00', status: 'confirmed', description: 'mesima:a' }];
  for (let i = 0; i < 10; i++) assert.deepEqual(L.diffPull(events, map, tasks, '2026-12-14', '2026-12-15'), []);
});
test('unconfirmed mapping is not unscheduled (create still in flight)', () => {
  const tasks = [{ id: 'a', status: 'scheduled', scheduledStart: '2026-12-14T10:00', durationMin: 60 }];
  const map = { a: { eventId: 'E1', lastStart: '2026-12-14T10:00', lastDur: 60, confirmed: false } };
  assert.deepEqual(L.diffPull([], map, tasks, '2026-12-14', '2026-12-15'), []);
});
test('push payload: local times without zone, marker line', () => {
  const p = L.pushPayload({ id: 'a', title: 'T', scheduledStart: '2026-12-14T23:30', durationMin: 45, status: 'scheduled' }, 'בית');
  assert.equal(p.startTime, '2026-12-14T23:30:00');
  assert.equal(p.endTime, '2026-12-15T00:15:00');
  assert.match(p.description, /mesima:a$/);
  assert.equal(L.hashPayload(p), L.hashPayload(Object.assign({}, p)));
});
test('normEvent handles all-day and timed', () => {
  const a = L.normEvent({ id: '1', summary: 's', start: { date: '2026-12-15' }, end: { date: '2026-12-16' } });
  assert.equal(a.allDay, true);
  const b = L.normEvent({ id: '2', start: { dateTime: '2026-12-15T10:00:00+02:00' }, end: { dateTime: '2026-12-15T11:00:00+02:00' } });
  assert.equal(b.allDay, false);
  assert.equal(L.eventMinutes(b), 60);
});
test('hotkey validation for Windows', () => {
  assert.equal(L.validAccelerator('Ctrl+Shift+Space', 'win32'), null);
  assert.equal(L.validAccelerator('Alt+Shift+K', 'win32'), null);
  assert.ok(L.validAccelerator('Ctrl+Alt+K', 'win32'));
  assert.ok(L.validAccelerator('Ctrl+K', 'win32'));
  assert.ok(L.validAccelerator('Ctrl+Shift+Tab', 'win32'));
});
test('google reminder: per task overrides the default', () => {
  const on = { byDefault: true, minutes: 10 }, off = { byDefault: false, minutes: 10 };
  assert.equal(L.reminderMinutes({ reminder: null }, on), 10);
  assert.equal(L.reminderMinutes({ reminder: null }, off), 0);
  assert.equal(L.reminderMinutes({ reminder: 0 }, on), 0);
  assert.equal(L.reminderMinutes({ reminder: 30 }, off), 30);
  const t = { id: 'a', title: 'T', scheduledStart: '2026-12-14T10:00', durationMin: 30, status: 'scheduled' };
  const p0 = L.pushPayload(t, '', { reminderMin: 0 }), p30 = L.pushPayload(t, '', { reminderMin: 30 });
  assert.equal(p0.useDefaultReminders, false);
  assert.deepEqual(p0.overrideReminders, []);
  assert.deepEqual(p30.overrideReminders, [{ method: 'popup', minutes: 30 }]);
  assert.notEqual(L.hashPayload(p0), L.hashPayload(p30));
});
test('suggest plan uses the whole 07:00-21:00 day by default', () => {
  const tasks = [{ id: 'x', title: 'x', status: 'backlog', important: true, urgent: true, durationMin: 60, createdAt: 1 }];
  const plan = L.suggestPlan('2030-01-07', tasks, [], null, new Date(2030, 0, 1));
  assert.equal(plan[0].start, '2030-01-07T07:00');
});
