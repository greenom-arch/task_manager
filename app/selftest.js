/* In-app self-test (#debug). Mirrors the core cases of tests/logic.test.js. */
(function (root) {
  function run(L) {
    const NOW = new Date(2026, 11, 14, 10, 0);
    const out = [];
    const eq = (a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) throw new Error(x + ' ≠ ' + y); };
    const t = (name, fn) => { try { fn(); out.push({ name, ok: true }); } catch (e) { out.push({ name, ok: false, err: e.message }); } };
    t('quick add parses Hebrew tokens', () => { const p = L.parseQuickAdd('לשלם חשמל #בית @טלפון !2 מחר 14:00 30ד', NOW); eq([p.title, p.list, p.tags, p.quadrant, p.date, p.time, p.duration], ['לשלם חשמל', 'בית', ['טלפון'], 2, '2026-12-15', '14:00', 30]); });
    t('quadrant auto-urgent 48h before deadline', () => { eq(L.quadrant({ important: true, deadline: '2026-12-15' }, NOW), 1); eq(L.quadrant({ important: true, deadline: '2026-12-20' }, NOW), 2); });
    t('bank sorted by quadrant then deadline', () => { eq(L.bankSort([{ id: 'a', status: 'backlog' }, { id: 'b', status: 'backlog', important: true, urgent: true }], NOW).map(x => x.id), ['b', 'a']); });
    t('recurrence from due vs done', () => { eq(L.nextOccurrence({ freq: 'daily', interval: 1, mode: 'due' }, '2026-12-10', NOW), '2026-12-11'); eq(L.nextOccurrence({ freq: 'daily', interval: 3, mode: 'done' }, '2026-12-10', NOW), '2026-12-17'); });
    t('routine reset idempotent', () => { const a = L.rollRoutine({ period: 'week', target: 3, count: 2, periodStart: '2026-11-29', history: [] }, NOW); eq([a.periodStart, a.count, a.history.length], ['2026-12-13', 0, 2]); if (L.rollRoutine(a, NOW) !== a) throw new Error('changed on second run'); });
    t('rollover moves past unfinished to bank', () => { const r = L.rollover([{ id: 'a', status: 'scheduled', scheduledStart: '2026-12-13T09:00' }], NOW); eq([r.length, r[0].deferCount, r[0].status], [1, 1, 'backlog']); });
    t('sync diff: calendar wins on time, deletion unschedules', () => {
      const acts = L.diffPull([{ id: 'E1', start: '2026-12-14T10:00', end: '2026-12-14T11:00', status: 'confirmed' }], { a: { eventId: 'E1', lastStart: '2026-12-14T09:00', lastDur: 30, confirmed: true }, b: { eventId: 'E2', lastStart: '2026-12-14T12:00', lastDur: 30, confirmed: true } },
        [{ id: 'a', scheduledStart: '2026-12-14T09:00', durationMin: 30 }, { id: 'b', scheduledStart: '2026-12-14T12:00', durationMin: 30 }], '2026-12-14', '2026-12-15');
      eq(acts.map(a => a.type).sort(), ['time', 'unschedule']);
    });
    t('sync diff stable after apply (no echo)', () => { eq(L.diffPull([{ id: 'E1', start: '2026-12-14T10:00', end: '2026-12-14T11:00', status: 'confirmed' }], { a: { eventId: 'E1', lastStart: '2026-12-14T10:00', lastDur: 60, confirmed: true } }, [{ id: 'a', scheduledStart: '2026-12-14T10:00', durationMin: 60 }], '2026-12-14', '2026-12-15'), []); });
    t('suggest plan puts Q1 first and skips Q4', () => { const p = L.suggestPlan('2026-12-15', [{ id: 'q4', status: 'backlog' }, { id: 'q1', status: 'backlog', important: true, urgent: true, durationMin: 45 }], [], { start: '09:00', end: '12:00' }, NOW); eq(p.map(x => x.taskId), ['q1']); });
    t('Windows hotkey rules', () => { eq(L.validAccelerator('Ctrl+Shift+Space', 'win32'), null); if (!L.validAccelerator('Ctrl+Alt+K', 'win32')) throw new Error('Ctrl+Alt accepted'); });
    return out;
  }
  root.SelfTest = { run };
})(window);
