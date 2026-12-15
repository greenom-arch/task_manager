/* Mesima core logic: pure functions, no DOM, no platform calls.
   Loaded by app/index.html and by tests/logic.test.js (Node). */
(function (root) {
  'use strict';

  // ---------- dates (all local, never toISOString for local values) ----------
  const pad = n => String(n).padStart(2, '0');
  const dstr = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const dtstr = d => dstr(d) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  function parseLocal(s) { // "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM[:SS]" (no zone) -> local Date
    if (!s) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
    if (!m) return null;
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  }
  function parseAny(s) { // ISO with zone -> Date; without zone -> local
    if (!s) return null;
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return new Date(s);
    return parseLocal(s);
  }
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const addMin = (d, n) => new Date(d.getTime() + n * 60000);
  const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const daysBetween = (a, b) => Math.round((startOfDay(b) - startOfDay(a)) / 86400000);
  const startOfWeek = d => addDays(startOfDay(d), -startOfDay(d).getDay()); // Sunday
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // ---------- quadrants ----------
  // Q1 important+urgent, Q2 important, Q3 urgent, Q4 neither.
  const URGENT_HOURS = 48;
  function isUrgent(t, now) {
    if (t.urgent) return true;
    if (t.deadline) {
      const dl = parseLocal(t.deadline);
      const end = t.deadline.length === 10 ? addDays(dl, 1) : dl;
      if ((end - now) / 3600000 <= URGENT_HOURS) return true;
    }
    return false;
  }
  function quadrant(t, now) {
    const u = isUrgent(t, now || new Date());
    if (t.important && u) return 1;
    if (t.important) return 2;
    if (u) return 3;
    return 4;
  }
  function flagsForQuadrant(q) {
    return { important: q === 1 || q === 2, urgent: q === 1 || q === 3 };
  }
  function overloadWarning(tasks, now) {
    const open = tasks.filter(t => t.status !== 'done' && t.status !== 'archived');
    if (open.length < 5) return null;
    const q1 = open.filter(t => quadrant(t, now) === 1).length;
    const ratio = q1 / open.length;
    return ratio > 0.3 ? { q1, open: open.length, ratio } : null;
  }

  // ---------- bank ----------
  function isOpen(t) { return t.status === 'inbox' || t.status === 'backlog'; }
  function bankSort(tasks, now) {
    now = now || new Date();
    return tasks.filter(t => (t.status === 'backlog' || t.status === 'inbox') && !t.scheduledStart)
      .slice().sort((a, b) => {
        const qa = quadrant(a, now), qb = quadrant(b, now);
        if (qa !== qb) return qa - qb;
        const da = a.deadline || '9999', db = b.deadline || '9999';
        if (da !== db) return da < db ? -1 : 1;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  // ---------- quick add parser (Hebrew + English) ----------
  const HEB_DAYS = { "א": 0, "ב": 1, "ג": 2, "ד": 3, "ה": 4, "ו": 5, "ש": 6 };
  const EN_DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  function nextWeekday(now, dow) {
    const diff = (dow - now.getDay() + 7) % 7 || 7;
    return addDays(startOfDay(now), diff);
  }
  function parseQuickAdd(text, now) {
    now = now || new Date();
    const out = { title: '', list: null, tags: [], quadrant: null, date: null, time: null, duration: null, recurrence: null, deadline: null, chips: [] };
    let s = ' ' + String(text || '').trim() + ' ';
    const take = (re, fn) => { s = s.replace(re, (...m) => { fn(m); return ' '; }); };

    // recurrence first (contains day words)
    take(/\s(?:כל\s+יום|every\s+day|daily)(?=\s)/i, () => { out.recurrence = { freq: 'daily', interval: 1, mode: 'due' }; });
    take(/\s(?:כל\s+שבוע|every\s+week|weekly)(?=\s)/i, () => { out.recurrence = { freq: 'weekly', interval: 1, mode: 'due' }; });
    take(/\s(?:כל\s+חודש|every\s+month|monthly)(?=\s)/i, () => { out.recurrence = { freq: 'monthly', interval: 1, mode: 'due' }; });
    take(/\s(?:כל\s+(\d+)\s+ימים|every\s+(\d+)\s+days)(?=\s)/i, m => { out.recurrence = { freq: 'daily', interval: +(m[1] || m[2]), mode: 'due' }; });
    take(/\s(?:אחרי\s+ביצוע|after\s+done)(?=\s)/i, () => { if (out.recurrence) out.recurrence.mode = 'done'; });

    take(/\s#([^\s#@!]+)(?=\s)/, m => { out.list = m[1].replace(/_/g, ' '); });
    take(/\s@([^\s#@!]+)(?=\s)/g, m => { out.tags.push(m[1].replace(/_/g, ' ')); });
    take(/\s!([1-4])(?=\s)/, m => { out.quadrant = +m[1]; });

    // duration: 30ד 30דק 1.5ש 2שעות 30m 1h 90min ~45m
    take(/\s~?(\d+(?:\.\d+)?)\s?(דק(?:ות)?|ד'?|m|min|mins)(?=\s)/i, m => { out.duration = Math.round(+m[1]); });
    take(/\s~?(\d+(?:\.\d+)?)\s?(שעות|שעה|ש'?|h|hr|hrs)(?=\s)/i, m => { out.duration = Math.round(+m[1] * 60); });

    // time 14:00 / 9:30
    take(/\s(\d{1,2}):(\d{2})(?=\s)/, m => { const h = +m[1], mi = +m[2]; if (h < 24 && mi < 60) out.time = pad(h) + ':' + pad(mi); });

    // deadline: עד 20.12 / due:2026-12-20
    const dateFrom = (d, mo, y) => { let yr = y ? (+y < 100 ? 2000 + +y : +y) : now.getFullYear(); let dt = new Date(yr, mo - 1, d); if (!y && dt < startOfDay(now)) dt = new Date(yr + 1, mo - 1, d); return dt; };
    take(/\s(?:עד|due:?)\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?=\s)/i, m => { out.deadline = dstr(dateFrom(+m[1], +m[2], m[3])); });
    take(/\sdue:(\d{4}-\d{2}-\d{2})(?=\s)/i, m => { out.deadline = m[1]; });

    // dates
    take(/\s(?:היום|today)(?=\s)/i, () => { out.date = dstr(now); });
    take(/\s(?:מחרתיים)(?=\s)/i, () => { out.date = dstr(addDays(now, 2)); });
    take(/\s(?:מחר|tomorrow)(?=\s)/i, () => { out.date = dstr(addDays(now, 1)); });
    take(/\s(?:יום\s+)?([אבגדהוש])['׳](?=\s)/, m => { out.date = dstr(nextWeekday(now, HEB_DAYS[m[1]])); });
    take(/\s(sun|mon|tue|wed|thu|fri|sat)[a-z]*(?=\s)/i, m => { out.date = dstr(nextWeekday(now, EN_DAYS[m[1].toLowerCase()])); });
    take(/\s(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?=\s)/, m => { out.date = dstr(dateFrom(+m[1], +m[2], m[3])); });
    take(/\s(\d{4}-\d{2}-\d{2})(?=\s)/, m => { out.date = m[1]; });

    out.title = s.replace(/\s+/g, ' ').trim();
    if (out.list) out.chips.push({ k: 'list', v: out.list });
    out.tags.forEach(t => out.chips.push({ k: 'tag', v: t }));
    if (out.quadrant) out.chips.push({ k: 'q', v: out.quadrant });
    if (out.date) out.chips.push({ k: 'date', v: out.date });
    if (out.time) out.chips.push({ k: 'time', v: out.time });
    if (out.duration) out.chips.push({ k: 'dur', v: out.duration });
    if (out.deadline) out.chips.push({ k: 'deadline', v: out.deadline });
    if (out.recurrence) out.chips.push({ k: 'rec', v: out.recurrence });
    return out;
  }

  // ---------- recurrence ----------
  // rule: {freq:'daily'|'weekly'|'monthly', interval:n, days?:[0..6], mode:'due'|'done'}
  function nextOccurrence(rule, dueDateStr, doneDate) {
    if (!rule) return null;
    const base = rule.mode === 'done' ? startOfDay(doneDate || new Date()) : parseLocal(dueDateStr || dstr(doneDate || new Date()));
    const n = Math.max(1, rule.interval || 1);
    if (rule.freq === 'daily') return dstr(addDays(base, n));
    if (rule.freq === 'weekly') {
      if (rule.days && rule.days.length) {
        for (let i = 1; i <= 7 * n; i++) { const c = addDays(base, i); if (rule.days.includes(c.getDay()) && (n === 1 || Math.floor(daysBetween(startOfWeek(base), c) / 7) % n === 0)) return dstr(c); }
      }
      return dstr(addDays(base, 7 * n));
    }
    if (rule.freq === 'monthly') {
      const day = rule.monthDay || base.getDate();
      const y = base.getFullYear(), m = base.getMonth() + n;
      const last = new Date(y, m + 1, 0).getDate();
      return dstr(new Date(y, m, Math.min(day, last)));
    }
    return null;
  }
  function completeTask(task, now) {
    // returns {done, next|null}
    now = now || new Date();
    const done = Object.assign({}, task, { status: 'done', completedAt: now.getTime(), updatedAt: now.getTime() });
    let next = null;
    if (task.recurrence) {
      const due = task.deadline || (task.scheduledStart ? task.scheduledStart.slice(0, 10) : null);
      const nd = nextOccurrence(task.recurrence, due, now);
      next = Object.assign({}, task, {
        id: uid(), status: 'backlog', completedAt: null, scheduledStart: null, eventId: null, deferCount: 0,
        deadline: nd, createdAt: now.getTime(), updatedAt: now.getTime(),
        subtasks: (task.subtasks || []).map(s => Object.assign({}, s, { done: false }))
      });
      done.recurrence = null; // the finished instance no longer spawns
    }
    return { done, next };
  }

  // ---------- routines ----------
  // routine: {period:'day'|'week'|'month'|'days', every:n, target, count, periodStart:'YYYY-MM-DD', history:[]}
  function periodEnd(r, startStr) {
    const s = parseLocal(startStr);
    if (r.period === 'day') return addDays(s, 1);
    if (r.period === 'week') return addDays(s, 7);
    if (r.period === 'month') return new Date(s.getFullYear(), s.getMonth() + 1, s.getDate());
    return addDays(s, Math.max(1, r.every || 1));
  }
  function alignedStart(r, now) {
    if (r.period === 'day') return dstr(now);
    if (r.period === 'week') return dstr(startOfWeek(now));
    if (r.period === 'month') return dstr(new Date(now.getFullYear(), now.getMonth(), 1));
    return dstr(now);
  }
  function rollRoutine(r, now) {
    now = now || new Date();
    let start = r.periodStart || alignedStart(r, now);
    let count = r.count || 0;
    const history = (r.history || []).slice();
    let changed = !r.periodStart;
    let guard = 0;
    while (periodEnd(r, start) <= now && guard++ < 400) {
      history.push({ start, count, target: r.target });
      count = 0;
      start = dstr(periodEnd(r, start));
      changed = true;
    }
    if (!changed) return r;
    return Object.assign({}, r, { periodStart: start, count, history: history.slice(-60) });
  }
  function routineProgress(r, now) {
    const end = periodEnd(r, r.periodStart || alignedStart(r, now || new Date()));
    return { ratio: r.target ? Math.min(1, (r.count || 0) / r.target) : 0, msLeft: end - (now || new Date()), end };
  }

  // ---------- rollover ----------
  function rollover(tasks, now) {
    // unfinished tasks scheduled before today -> back to bank, deferCount++
    const today = dstr(now || new Date());
    return tasks.filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) < today && t.status !== 'done' && t.status !== 'archived')
      .map(t => Object.assign({}, t, { scheduledStart: null, status: 'backlog', deferCount: (t.deferCount || 0) + 1, updatedAt: (now || new Date()).getTime() }));
  }

  // ---------- day load / capacity ----------
  function intervalsForDay(dayStr, events, tasks) {
    const d0 = parseLocal(dayStr), d1 = addDays(d0, 1);
    const ev = (events || []).filter(e => !e.allDay).map(e => ({ s: parseAny(e.start), e: parseAny(e.end), kind: 'event', ref: e }))
      .filter(x => x.e > d0 && x.s < d1);
    const tk = (tasks || []).filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === dayStr && t.status !== 'archived')
      .map(t => { const s = parseLocal(t.scheduledStart); return { s, e: addMin(s, t.durationMin || 30), kind: 'task', ref: t }; });
    return { ev, tk };
  }
  function clip(a, b, lo, hi) { const s = Math.max(a, lo), e = Math.min(b, hi); return Math.max(0, e - s); }
  function dayLoad(dayStr, events, tasks, work) {
    work = work || { start: '07:00', end: '21:00' };
    const ws = parseLocal(dayStr + 'T' + work.start), we = parseLocal(dayStr + 'T' + work.end);
    const { ev, tk } = intervalsForDay(dayStr, events, tasks);
    const evMin = merged(ev).reduce((a, x) => a + clip(x.s, x.e, ws, we), 0) / 60000;
    const tkMin = tk.filter(x => x.ref.status !== 'done').reduce((a, x) => a + (x.e - x.s), 0) / 60000;
    const workMin = Math.max(0, (we - ws) / 60000);
    const free = Math.max(0, workMin - evMin);
    return { workMin, eventMin: Math.round(evMin), taskMin: Math.round(tkMin), freeMin: Math.round(free), over: tkMin > free };
  }
  function merged(iv) {
    const a = iv.map(x => ({ s: +x.s, e: +x.e })).sort((x, y) => x.s - y.s);
    const out = [];
    for (const x of a) { const l = out[out.length - 1]; if (l && x.s <= l.e) l.e = Math.max(l.e, x.e); else out.push({ s: x.s, e: x.e }); }
    return out.map(x => ({ s: new Date(x.s), e: new Date(x.e) }));
  }
  function overlaps(startStr, durMin, dayStr, events, tasks, ignoreTaskId) {
    const s = parseLocal(startStr), e = addMin(s, durMin);
    const { ev, tk } = intervalsForDay(dayStr, events, tasks);
    return ev.concat(tk.filter(x => x.ref.id !== ignoreTaskId)).filter(x => x.s < e && x.e > s).map(x => x.ref);
  }

  // ---------- suggest plan (greedy, preview only) ----------
  const ceil15 = d => new Date(Math.ceil(d.getTime() / 900000) * 900000);
  function suggestPlan(dayStr, tasks, events, work, now, opts) {
    opts = Object.assign({ buffer: 10, chunk: 60, minChunk: 30 }, opts || {});
    work = work || { start: '07:00', end: '21:00' };
    now = now || new Date();
    let ws = parseLocal(dayStr + 'T' + work.start); const we = parseLocal(dayStr + 'T' + work.end);
    if (dayStr === dstr(now) && now > ws) { ws = new Date(Math.ceil(now.getTime() / 900000) * 900000); }
    const { ev, tk } = intervalsForDay(dayStr, events, tasks);
    let busy = merged(ev.map(x => ({ s: addMin(x.s, -opts.buffer), e: addMin(x.e, opts.buffer) })).concat(tk));
    const free = [];
    let cur = ws;
    for (const b of busy) { if (b.s > cur) free.push({ s: cur, e: new Date(Math.min(b.s, we)) }); if (b.e > cur) cur = b.e; if (cur >= we) break; }
    if (cur < we) free.push({ s: cur, e: we });
    const slots = free.map(f => ({ s: ceil15(f.s), e: f.e })).filter(f => f.e - f.s >= 15 * 60000);
    const cands = bankSort(tasks, now).filter(t => quadrant(t, now) <= 3);
    const plan = [];
    for (const t of cands) {
      let need = t.durationMin || 30;
      // whole fit first
      const whole = slots.find(sl => (sl.e - sl.s) / 60000 >= need);
      if (whole) { plan.push({ taskId: t.id, start: dtstr(whole.s), durationMin: need }); whole.s = ceil15(addMin(whole.s, need + opts.buffer)); continue; }
      // chunk long tasks
      if (need >= opts.minChunk * 2) {
        const parts = [];
        for (const sl of slots) {
          while (need > 0 && (sl.e - sl.s) / 60000 >= opts.minChunk) {
            const len = Math.min(need, opts.chunk, Math.floor((sl.e - sl.s) / 60000 / 15) * 15);
            if (len < opts.minChunk) break;
            parts.push({ taskId: t.id, start: dtstr(sl.s), durationMin: len, chunk: true });
            sl.s = ceil15(addMin(sl.s, len + opts.buffer)); need -= len;
          }
          if (need <= 0) break;
        }
        if (need <= 0) plan.push(...parts);
      }
    }
    return plan;
  }

  // ---------- calendar sync diff ----------
  const MARK = 'mesima:';
  function taskIdFromEvent(ev) {
    const m = /mesima:([A-Za-z0-9_-]+)/.exec(ev.description || '');
    return m ? m[1] : null;
  }
  function normEvent(e) {
    const allDay = !!(e.start && e.start.date && !e.start.dateTime);
    return {
      id: e.id, title: e.summary || '', status: e.status, updated: e.updated || '', description: e.description || '',
      allDay, start: allDay ? e.start.date : (e.start && e.start.dateTime), end: allDay ? e.end.date : (e.end && e.end.dateTime),
      calendarId: e.calendarId || null, htmlLink: e.htmlLink || ''
    };
  }
  function eventLocalStart(ev) { const d = parseAny(ev.start); return d ? dtstr(d) : null; }
  function eventMinutes(ev) { const s = parseAny(ev.start), e = parseAny(ev.end); return s && e ? Math.round((e - s) / 60000) : 30; }
  /**
   * Pull diff. events: normalized events from the tasks calendar in [rangeStart, rangeEnd).
   * syncMap: {taskId: {eventId, lastStart, lastDur}}; tasks: all tasks.
   * Returns list of actions: {type:'time', taskId, start, durationMin} | {type:'unschedule', taskId} | {type:'adopt', eventId, taskId}
   * Rule: calendar wins on time, app wins on content; a mapped event that disappeared -> unschedule (never delete task).
   */
  function diffPull(events, syncMap, tasks, rangeStart, rangeEnd) {
    const byEvent = {}; events.forEach(e => { if (e.status !== 'cancelled') byEvent[e.id] = e; });
    const actions = [];
    const taskById = {}; tasks.forEach(t => { taskById[t.id] = t; });
    for (const taskId in syncMap) {
      const m = syncMap[taskId]; const t = taskById[taskId];
      if (!t || !m || !m.eventId) continue;
      const inRange = m.lastStart && m.lastStart >= rangeStart && m.lastStart < rangeEnd;
      const ev = byEvent[m.eventId];
      if (!ev) { if (inRange && m.confirmed) actions.push({ type: 'unschedule', taskId }); continue; }
      const st = eventLocalStart(ev), dur = eventMinutes(ev);
      if (st !== m.lastStart || dur !== m.lastDur) {
        if (t.scheduledStart !== st || (t.durationMin || 30) !== dur) actions.push({ type: 'time', taskId, start: st, durationMin: dur });
      }
    }
    // events carrying our marker but not in the map (e.g. map lost) -> adopt
    events.forEach(e => {
      const tid = taskIdFromEvent(e);
      if (tid && taskById[tid] && !(syncMap[tid] && syncMap[tid].eventId === e.id)) actions.push({ type: 'adopt', eventId: e.id, taskId: tid, start: eventLocalStart(e), durationMin: eventMinutes(e) });
    });
    return actions;
  }
  // Google reminder for a task: task.reminder null = follow settings, 0 = none, N = minutes before
  function reminderMinutes(task, rs) {
    if (task && task.reminder != null && task.reminder !== '') return Math.max(0, +task.reminder || 0);
    return rs && rs.byDefault ? Math.max(0, +rs.minutes || 0) : 0;
  }
  function pushPayload(task, listName, opts) {
    const s = parseLocal(task.scheduledStart);
    const e = addMin(s, task.durationMin || 30);
    const lines = [];
    if (listName) lines.push('רשימה: ' + listName);
    if (task.notes) lines.push(task.notes);
    lines.push(MARK + task.id);
    const rm = (opts && opts.reminderMin) || 0;
    return { summary: (task.status === 'done' ? '✓ ' : '') + task.title, startTime: dtstr(s) + ':00', endTime: dtstr(e) + ':00', description: lines.join('\n'),
      useDefaultReminders: false, overrideReminders: rm > 0 ? [{ method: 'popup', minutes: rm }] : [] };
  }
  function hashPayload(p) { const s = JSON.stringify(p); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return String(h); }
  function backoffMs(attempts) { return Math.min(30 * 60000, 5000 * Math.pow(2, attempts)) + Math.floor(Math.random() * 1000); }

  // ---------- hotkeys ----------
  function validAccelerator(acc, platform) {
    const parts = String(acc || '').split('+').map(x => x.trim()).filter(Boolean);
    if (parts.length < 3) return 'צריך לפחות שני מקשי שינוי ומקש';
    const mods = parts.slice(0, -1).map(x => x.toLowerCase());
    const key = parts[parts.length - 1];
    const okMods = ['ctrl', 'control', 'cmdorctrl', 'commandorcontrol', 'alt', 'shift', 'option', 'cmd', 'command', 'super', 'meta'];
    if (!mods.every(m => okMods.includes(m))) return 'מקש שינוי לא מוכר';
    if (/^(escape|esc)$/i.test(key)) return 'Escape אסור';
    if (platform === 'win32') {
      const hasCtrl = mods.some(m => /ctrl|control/.test(m)), hasAlt = mods.includes('alt'), hasShift = mods.includes('shift');
      if (mods.some(m => /^(cmd|command|super|meta)$/.test(m))) return 'מקש Windows אסור ב-Windows';
      if (hasCtrl && hasAlt) return 'Ctrl+Alt אסור ב-Windows';
      if (!((hasCtrl || hasAlt) && hasShift)) return 'ב-Windows: Ctrl+Shift או Alt+Shift ומקש';
      if (/^(tab|printscreen|numlock|insert|capslock)$/i.test(key)) return 'מקש לא מותר ב-Windows';
    }
    return null;
  }

  const api = { pad, dstr, dtstr, parseLocal, parseAny, addDays, addMin, startOfDay, startOfWeek, daysBetween, uid,
    isUrgent, quadrant, flagsForQuadrant, overloadWarning, isOpen, bankSort, parseQuickAdd, nextOccurrence, completeTask,
    periodEnd, alignedStart, rollRoutine, routineProgress, rollover, dayLoad, merged, overlaps, intervalsForDay, suggestPlan,
    taskIdFromEvent, normEvent, eventLocalStart, eventMinutes, diffPull, pushPayload, reminderMinutes, hashPayload, backoffMs, validAccelerator, MARK };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
