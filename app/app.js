/* Mesima app: UI, storage, calendar sync, desktop integration. */
{
'use strict';
const L = window.Logic;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const now = () => new Date();
const today = () => L.dstr(now());
const SCHEMA = 1;
const COLS = ['tasks', 'lists', 'tags', 'routines', 'syncmap', 'outbox', 'focuslog', 'meta'];
const QNAMES = { 1: 'חשוב ודחוף', 2: 'חשוב, לא דחוף', 3: 'דחוף, לא חשוב', 4: 'לא חשוב ולא דחוף' };
const QHINT = { 1: 'לעשות עכשיו', 2: 'לתכנן', 3: 'לקצר או להאציל', 4: 'לוותר' };
const DURS = [15, 30, 45, 60, 90];
let HOUR_START = 7, HOUR_END = 21; const SNAP = 15;
const DEFAULT_SETTINGS = {
  schemaVersion: SCHEMA, work: { start: '07:00', end: '21:00' },
  reminders: { byDefault: false, minutes: 10 },
  hotkeys: { quickAdd: 'Ctrl+Shift+Space', focus: 'Ctrl+Shift+F8', today: 'Ctrl+Shift+F9' },
  cal: { enabled: false, tasksCalendarId: '', readCalendarIds: [], paused: false },
  pomodoro: false, notifyStart: true, lastOpenDay: '', hourHeight: 48
};
const CAL = 'Google Calendar';

// ====================== state ======================
const S = { tasks: {}, lists: {}, tags: {}, routines: {}, syncmap: {}, outbox: {}, focuslog: {}, meta: {},
  view: 'day', day: today(), sel: null, catSel: null, ghost: null, ready: false, mode: 'loading', search: '' };
const settings = () => {
  const st = Object.assign({}, DEFAULT_SETTINGS, (S.meta.settings && S.meta.settings.v) || {});
  // alpha 0.1 shipped a 09:00-18:00 default; Omer chose a 07:00-21:00 day (2026-12-15)
  if (st.work && st.work.start === '09:00' && st.work.end === '18:00' && !st.workChosen) st.work = DEFAULT_SETTINGS.work;
  st.reminders = Object.assign({}, DEFAULT_SETTINGS.reminders, st.reminders || {});
  return st;
};
function syncHours() {
  const w = settings().work, a = parseInt(w.start, 10), b = w.end.split(':');
  const e = +b[0] + (+b[1] > 0 ? 1 : 0);
  if (a >= 0 && e > a && e <= 24) { HOUR_START = a; HOUR_END = e; }
}
const reminderMin = t => L.reminderMinutes(t, settings().reminders);
const tasksArr = () => Object.values(S.tasks);
const listName = id => (S.lists[id] && S.lists[id].name) || '';
const listColor = id => (S.lists[id] && S.lists[id].color) || '';

// ====================== storage ======================
const Store = {
  db: null, root: null, mode: 'local', pending: {}, chains: {}, unsubs: [], gotLive: {}, listeners: [],
  async init() {
    let db = null, user = null;
    try { [db, user] = await Promise.all([withTimeout(claude.use('db'), 15000), withTimeout(claude.use('user'), 15000)]); } catch (e) { /* no runtime */ }
    let id = null;
    if (db && user) { try { id = await user.id(); } catch (e) { id = null; } }
    if (db && id) {
      this.db = db; this.mode = 'db';
      this.root = db.doc('data/users/' + id + '/mesima');
      const timer = setTimeout(() => { if (!S.ready) banner('הנתונים עוד לא נטענו מהענן. ייתכן שמה שמוצג אינו עדכני.'); }, 10000);
      COLS.forEach(col => {
        const un = this.root.collection(col).onSnapshot(snap => {
          const m = {};
          snap.docs.forEach(d => { if (d.exists) m[d.id] = Object.assign({}, d.data()); });
          // keep local writes not yet confirmed
          Object.keys(this.pending).forEach(k => { const [c, i] = k.split('/'); if (c === col) { const p = this.pending[k]; if (p === null) delete m[i]; else m[i] = p; } });
          S[col] = m;
          if (!snap.metadata.fromCache) this.gotLive[col] = true;
          if (!S.ready && COLS.every(c => this.gotLive[c])) { clearTimeout(timer); banner(''); onReady(); }
          scheduleRender();
        }, err => { banner('שגיאת אחסון (' + esc(err && err.code) + '). השינויים לא יישמרו עד רענון.'); });
        this.unsubs.push(un);
      });
    } else {
      this.mode = 'local';
      try { const raw = localStorage.getItem('mesima.v1'); if (raw) { const all = JSON.parse(raw); COLS.forEach(c => { S[c] = all[c] || {}; }); } } catch (e) { /* ignore */ }
      banner('מצב מקומי: הנתונים נשמרים רק בדפדפן הזה. פתח את האפליקציה מתוך Claude כדי לשמור בענן.');
      onReady();
    }
  },
  put(col, obj) {
    S[col][obj.id] = obj;
    this.write(col, obj.id, obj);
  },
  del(col, id) {
    delete S[col][id];
    this.write(col, id, null);
  },
  write(col, id, val) {
    if (this.mode === 'local') { saveLocalSoon(); return; }
    const key = col + '/' + id;
    const first = !(key in this.pending);
    this.pending[key] = val;
    if (!S.ready || !first) return; // coalesced; flushed by running chain or onReady
    this.flush(key);
  },
  flush(key) {
    const [col, id] = key.split('/');
    const ref = this.root.collection(col).doc(id);
    const run = async () => {
      while (key in this.pending) {
        const val = this.pending[key];
        try { if (val === null) await ref.delete(); else await ref.set(JSON.parse(JSON.stringify(val))); }
        catch (e) {
          if (e && e.code === 'unavailable') { await sleep(1500 + Math.random() * 1000); continue; }
          toast('שמירה נכשלה: ' + (e && (e.code || e.message)));
        }
        if (this.pending[key] === val) delete this.pending[key];
      }
    };
    this.chains[key] = (this.chains[key] || Promise.resolve()).then(run);
  },
  flushAll() { Object.keys(this.pending).forEach(k => this.flush(k)); }
};
let localTimer = 0;
function saveLocalSoon() {
  clearTimeout(localTimer);
  localTimer = setTimeout(() => { try { const all = {}; COLS.forEach(c => { all[c] = S[c]; }); localStorage.setItem('mesima.v1', JSON.stringify(all)); } catch (e) { /* ignore */ } }, 300);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function withTimeout(p, ms) { return Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]); }

// ====================== transactions + undo ======================
const Undo = { stack: [], redo: [] };
function tx(label, fn, opts) {
  const ops = []; const seen = {};
  const api = {
    put(col, obj) { const k = col + '/' + obj.id; if (!seen[k]) { seen[k] = 1; ops.push({ col, id: obj.id, before: S[col][obj.id] ? clone(S[col][obj.id]) : null }); } obj.updatedAt = Date.now(); Store.put(col, obj); afterPut(col, obj); },
    del(col, id) { const k = col + '/' + id; if (!seen[k]) { seen[k] = 1; ops.push({ col, id, before: S[col][id] ? clone(S[col][id]) : null }); } Store.del(col, id); afterPut(col, { id }); }
  };
  fn(api);
  ops.forEach(o => { o.after = S[o.col][o.id] ? clone(S[o.col][o.id]) : null; });
  if (!(opts && opts.noUndo) && ops.some(o => ['tasks', 'lists', 'tags', 'routines'].includes(o.col))) {
    Undo.stack.push({ label, ops: ops.filter(o => o.col !== 'syncmap' && o.col !== 'outbox') }); Undo.redo = [];
    if (Undo.stack.length > 50) Undo.stack.shift();
    if (!(opts && opts.quiet)) toast(label, [{ t: 'ביטול', f: undo }]);
  }
  scheduleRender();
}
function applyOps(ops, which) {
  tx('', api => ops.forEach(o => { const v = o[which]; if (v) api.put(o.col, clone(v)); else api.del(o.col, o.id); }), { noUndo: true });
}
function undo() { const e = Undo.stack.pop(); if (!e) return toast('אין מה לבטל'); applyOps(e.ops, 'before'); Undo.redo.push(e); toast('בוטל: ' + e.label, [{ t: 'שחזור', f: redo }]); }
function redo() { const e = Undo.redo.pop(); if (!e) return; applyOps(e.ops, 'after'); Undo.stack.push(e); toast('שוחזר: ' + e.label); }
const clone = o => JSON.parse(JSON.stringify(o));
function afterPut(col, obj) { if (col === 'tasks') Sync.markDirty(obj.id); }

// ====================== task helpers ======================
function newTask(p) {
  const t = Object.assign({ id: L.uid(), title: '', notes: '', listId: null, tagIds: [], important: false, urgent: false, deadline: null,
    durationMin: 30, status: 'inbox', scheduledStart: null, deferCount: 0, subtasks: [], recurrence: null, private: false, reminder: null, localOnly: false, createdAt: Date.now(), updatedAt: Date.now(), completedAt: null }, p);
  return t;
}
function ensureList(api, name) {
  if (!name) return null;
  const ex = Object.values(S.lists).find(l => l.name === name && !l.archived);
  if (ex) return ex.id;
  const colors = ['#2f7de1', '#0f9d8a', '#8b5cf6', '#e86f2d', '#c2417b', '#5b8c2a', '#a16207'];
  const l = { id: L.uid(), name, color: colors[Object.keys(S.lists).length % colors.length], order: Object.keys(S.lists).length, archived: false };
  api.put('lists', l); return l.id;
}
function ensureTag(api, name) {
  const ex = Object.values(S.tags).find(t => t.name === name);
  if (ex) return ex.id;
  const t = { id: L.uid(), name }; api.put('tags', t); return t.id;
}
function addFromText(text) {
  const p = L.parseQuickAdd(text, now());
  if (!p.title) return null;
  let id;
  tx('נוספה: ' + p.title, api => {
    const f = p.quadrant ? L.flagsForQuadrant(p.quadrant) : {};
    const t = newTask(Object.assign({ title: p.title, durationMin: p.duration || 30, deadline: p.deadline || (p.recurrence ? p.date : null), recurrence: p.recurrence }, f));
    t.listId = ensureList(api, p.list);
    t.tagIds = p.tags.map(n => ensureTag(api, n));
    if (p.date && p.time) { t.scheduledStart = p.date + 'T' + p.time; t.status = 'scheduled'; }
    else if (p.date && !t.deadline) t.deadline = p.date;
    if (t.status === 'inbox' && (p.quadrant || p.list)) t.status = 'backlog';
    id = t.id; api.put('tasks', t);
  });
  return id;
}
function upd(id, patch, label) {
  const t = S.tasks[id]; if (!t) return;
  tx(label || 'עודכן', api => api.put('tasks', Object.assign(clone(t), patch)), { quiet: !label });
}
function schedule(id, start, dur) {
  const t = S.tasks[id]; if (!t) return;
  const d = dur || t.durationMin || 30;
  const conflicts = L.overlaps(start, d, start.slice(0, 10), allEvents(), tasksArr(), id);
  tx('שובץ: ' + t.title, api => api.put('tasks', Object.assign(clone(t), { scheduledStart: start, durationMin: d, status: t.status === 'done' ? 'done' : 'scheduled' })), { quiet: true });
  if (conflicts.length) toast('חופף ל: ' + conflicts.map(c => c.title || c.summary || '').slice(0, 2).join(', ') + '. שובץ בכל זאת.', [{ t: 'ביטול', f: undo }]);
}
function toggleLocal(id) {
  const t = S.tasks[id]; if (!t) return;
  const on = !t.localOnly;
  tx((on ? 'בלוק מקומי (לא בגוגל): ' : 'מסונכרן לגוגל: ') + t.title, api => api.put('tasks', Object.assign(clone(t), { localOnly: on })));
}
function unschedule(id) {
  const t = S.tasks[id]; if (!t) return;
  tx('הוחזר לבנק: ' + t.title, api => api.put('tasks', Object.assign(clone(t), { scheduledStart: null, status: t.status === 'done' ? 'done' : 'backlog' })));
}
function toggleDone(id) {
  const t = S.tasks[id]; if (!t) return;
  if (t.status === 'done') return tx('הוחזר: ' + t.title, api => api.put('tasks', Object.assign(clone(t), { status: t.scheduledStart ? 'scheduled' : 'backlog', completedAt: null })));
  const r = L.completeTask(t, now());
  tx('בוצע: ' + t.title, api => { api.put('tasks', r.done); if (r.next) api.put('tasks', r.next); });
}
function archive(id) { const t = S.tasks[id]; if (!t) return; tx('הועבר לארכיון: ' + t.title, api => api.put('tasks', Object.assign(clone(t), { status: 'archived' }))); }
function setQuadrant(id, q) { const t = S.tasks[id]; if (!t) return; tx('רבע ' + q + ': ' + t.title, api => api.put('tasks', Object.assign(clone(t), L.flagsForQuadrant(q), { status: t.status === 'inbox' ? 'backlog' : t.status })), { quiet: true }); }
function setDuration(id, d) { const t = S.tasks[id]; if (!t) return; d = Math.max(15, Math.min(600, d)); tx('משך ' + d + ' ד׳', api => api.put('tasks', Object.assign(clone(t), { durationMin: d })), { quiet: true }); }
const qOf = t => L.quadrant(t, now());
function fmtDur(m) { if (!m) return ''; if (m < 60) return m + 'ד׳'; const h = Math.floor(m / 60), r = m % 60; return h + (r ? ':' + L.pad(r) : '') + 'ש׳'; }
function fmtDate(s) { if (!s) return ''; const d = L.parseLocal(s); const diff = L.daysBetween(now(), d); if (diff === 0) return 'היום'; if (diff === 1) return 'מחר'; if (diff === -1) return 'אתמול'; return d.toLocaleDateString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric' }); }
function fmtTime(s) { return s ? s.slice(11, 16) : ''; }

// ====================== rendering ======================
let rq = 0;
function scheduleRender() { if (rq) return; rq = requestAnimationFrame(() => { rq = 0; render(); }); }
function render() {
  syncHours();
  const ae = document.activeElement;
  if (ae && $('#main').contains(ae) && /INPUT|TEXTAREA|SELECT/.test(ae.tagName)) { ae.addEventListener('blur', scheduleRender, { once: true }); return; }
  $$('#nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === S.view ? 'page' : 'false'));
  const ic = tasksArr().filter(t => t.status === 'inbox').length;
  $('#inboxCount').textContent = ic ? ic : '';
  const views = { day: vDay, week: vWeek, inbox: vInbox, matrix: vMatrix, cats: vCats, routines: vRoutines, settings: vSettings, debug: vDebug };
  const scrollY = $('.gridwrap') ? $('.gridwrap').scrollTop : null;
  $('#main').innerHTML = (views[S.view] || vDay)();
  if (S.view === 'day') { const g = $('.gridwrap'); if (g) { const fresh = S.scrolledDay !== S.day; S.scrolledDay = S.day; const anchor = S.day === today() ? now().getHours() : parseInt(settings().work.start, 10) || 9; g.scrollTop = !fresh && scrollY != null ? scrollY : Math.max(0, (Math.max(anchor, HOUR_START) - HOUR_START - 1) * settings().hourHeight); } }
  Sync.renderBadge();
}
function taskCard(t, o) {
  o = o || {};
  const q = qOf(t), lc = listColor(t.listId);
  const meta = [];
  if (t.listId) meta.push('<span><i class="listdot" style="background:' + esc(lc) + '"></i>' + esc(listName(t.listId)) + '</span>');
  (t.tagIds || []).forEach(id => S.tags[id] && meta.push('<span>@' + esc(S.tags[id].name) + '</span>'));
  if (t.deadline) meta.push('<span>יעד ' + esc(fmtDate(t.deadline)) + '</span>');
  if (t.scheduledStart && !o.noTime) meta.push('<span>' + esc(fmtDate(t.scheduledStart.slice(0, 10)) + ' ' + fmtTime(t.scheduledStart)) + '</span>');
  meta.push('<span>' + fmtDur(t.durationMin) + '</span>');
  if (t.recurrence) meta.push('<span title="חוזרת">↻</span>');
  if (t.deferCount) meta.push('<span title="נדחתה">נדחתה ×' + t.deferCount + '</span>');
  if ((t.subtasks || []).length) meta.push('<span>' + t.subtasks.filter(s => s.done).length + '/' + t.subtasks.length + '</span>');
  const durs = o.durs ? '<div class="durs">' + DURS.map(d => '<button data-act="dur" data-id="' + t.id + '" data-d="' + d + '" class="' + (t.durationMin === d ? 'on' : '') + '">' + fmtDur(d) + '</button>').join('') + '</div>' : '';
  return '<div class="task q' + q + (t.status === 'done' ? ' done' : '') + (S.sel === t.id ? ' sel' : '') + '" draggable="true" data-task="' + t.id + '" tabindex="0">' +
    '<button class="chk' + (t.status === 'done' ? ' on' : '') + '" data-act="done" data-id="' + t.id + '" aria-label="סמן כבוצע"></button>' +
    '<div class="body"><div class="tt">' + esc(t.title) + '</div><div class="meta">' + meta.join('') + '</div>' + durs + '</div>' +
    '<button class="ghost small" data-act="edit" data-id="' + t.id + '" aria-label="עריכה">✎</button></div>';
}

// ---------- day planner ----------
function allEvents() { return Sync.busyEvents(); }
function vDay() {
  const st = settings(), hh = st.hourHeight, day = S.day;
  const evs = allEvents().filter(e => e.allDay ? (e.start <= day && e.end > day) : (L.parseAny(e.start) < L.addDays(L.parseLocal(day), 1) && L.parseAny(e.end) > L.parseLocal(day)));
  const load = L.dayLoad(day, evs, tasksArr(), st.work);
  const pct = load.freeMin ? Math.min(100, Math.round(load.taskMin / load.freeMin * 100)) : 100;
  const hours = []; for (let h = HOUR_START; h < HOUR_END; h++) hours.push('<div class="hr" data-h="' + h + '"><b>' + L.pad(h) + ':00</b></div>');
  const maxY = (HOUR_END - HOUR_START) * hh;
  const y = s => Math.max(0, Math.min(maxY - 18, ((s.getHours() + s.getMinutes() / 60) - HOUR_START) * hh));
  const d0 = L.parseLocal(day);
  const blocks = [];
  evs.filter(e => !e.allDay).forEach(e => {
    let s = L.parseAny(e.start), en = L.parseAny(e.end);
    if (s < d0) s = L.addMin(d0, HOUR_START * 60); const top = Math.max(0, y(s)), h = Math.max(16, (en - s) / 3600000 * hh);
    blocks.push('<div class="blk ev" style="top:' + top + 'px;height:' + h + 'px" title="' + esc(e.title) + '">' + esc(fmtTime(L.dtstr(s)) + ' ' + e.title) + '</div>');
  });
  tasksArr().filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === day && t.status !== 'archived').forEach(t => {
    const s = L.parseLocal(t.scheduledStart), h = Math.max(18, (t.durationMin || 30) / 60 * hh);
    const c = listColor(t.listId) || ({ 1: '#e5484d', 2: '#2f7de1', 3: '#e8a317', 4: '#8b939f' })[qOf(t)];
    const ss = Sync.stateOf(t.id);
    blocks.push('<div class="blk tk' + (t.status === 'done' ? ' done' : '') + (t.localOnly ? ' local' : '') + (S.sel === t.id ? ' sel' : '') + '" data-block="' + t.id + '" style="--c:' + esc(c) + ';top:' + y(s) + 'px;height:' + h + 'px" tabindex="0" title="' + esc(t.title) + '">' +
      '<b>' + esc(fmtTime(t.scheduledStart)) + '</b> ' + esc(t.title) + ' <span class="muted">' + fmtDur(t.durationMin) + '</span>' +
      (ss ? '<span class="st" title="' + esc(ss.t) + '">' + ss.i + '</span>' : '') + '<div class="rs" data-resize="' + t.id + '"></div></div>');
  });
  (S.ghost && S.ghost.day === day ? S.ghost.plan : []).forEach(p => {
    const s = L.parseLocal(p.start); const t = S.tasks[p.taskId]; if (!t) return;
    blocks.push('<div class="blk ghost" style="top:' + y(s) + 'px;height:' + (p.durationMin / 60 * hh) + 'px">' + esc(fmtTime(p.start) + ' ' + t.title) + (p.chunk ? ' (חלק)' : '') + '</div>');
  });
  let nowLine = '';
  if (day === today()) { const n = now(); if (n.getHours() >= HOUR_START && n.getHours() < HOUR_END) nowLine = '<div class="nowline" style="top:' + y(n) + 'px"></div>'; }
  const allday = evs.filter(e => e.allDay).map(e => '<span>' + esc(e.title) + '</span>').join('');
  const bank = L.bankSort(tasksArr(), now());
  const groups = [1, 2, 3, 4].map(q => {
    const ts = bank.filter(t => qOf(t) === q);
    return '<h4><span class="qtag" style="background:var(--q' + q + ')"></span>' + QNAMES[q] + ' <span class="cnt">' + ts.length + '</span></h4>' + ts.map(t => taskCard(t, { durs: true })).join('');
  }).join('');
  const dayDone = tasksArr().filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === day);
  return '<div class="dayhead">' +
    '<button data-act="day-prev" aria-label="יום קודם">→</button><button data-act="day-today">היום</button><button data-act="day-next" aria-label="יום הבא">←</button>' +
    '<h2 style="margin:0 8px">' + esc(L.parseLocal(day).toLocaleDateString('he-IL', { weekday: 'long', day: 'numeric', month: 'long' })) + '</h2>' +
    '<span class="small muted">מתוכנן ' + fmtDur(load.taskMin) + ' מתוך ' + fmtDur(load.freeMin) + ' פנויות</span>' +
    '<span class="load' + (load.over ? ' over' : '') + '" title="עומס"><i style="width:' + pct + '%"></i></span>' +
    (load.over ? '<b style="color:var(--bad)" class="small">עומס יתר</b>' : '') +
    '<span class="spacer"></span>' +
    (S.ghost && S.ghost.day === day ? '<button class="pri" data-act="ghost-accept">אשר הצעה (' + S.ghost.plan.length + ')</button><button data-act="ghost-cancel">בטל הצעה</button>' : '<button data-act="suggest">הצע תכנון</button>') +
    '<button data-act="morning">טקס בוקר</button><button data-act="shutdown">סגירת יום</button></div>' +
    '<div class="day"><div><div class="gridwrap" id="grid">' + (allday ? '<div class="allday">' + allday + '</div>' : '') +
    '<div class="hours" style="--hh:' + hh + 'px" id="hours">' + hours.join('') + blocks.join('') + nowLine + '</div></div>' +
    '<p class="small muted">גרור משימה מהבנק לשעה. גרור בלוק כדי להזיז, את הקצה התחתון כדי לשנות משך, ובחזרה לבנק כדי לבטל שיבוץ. ' + dayDone.filter(t => t.status === 'done').length + '/' + dayDone.length + ' בוצעו היום.</p></div>' +
    '<aside class="bank"><div class="drop" id="bankDrop"><h3>בנק משימות <span class="cnt">' + bank.length + '</span></h3>' + (bank.length ? groups : '<div class="empty">הבנק ריק. הוסף משימה בשורה למעלה.</div>') + '</div></aside></div>';
}

// ---------- week ----------
function vWeek() {
  const ws = L.startOfWeek(L.parseLocal(S.day));
  const st = settings();
  const cols = [];
  for (let i = 0; i < 7; i++) {
    const d = L.addDays(ws, i), ds = L.dstr(d);
    const evs = allEvents().filter(e => e.allDay ? (e.start <= ds && e.end > ds) : L.dstr(L.parseAny(e.start)) === ds);
    const ts = tasksArr().filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === ds && t.status !== 'archived').sort((a, b) => a.scheduledStart < b.scheduledStart ? -1 : 1);
    const load = L.dayLoad(ds, evs, tasksArr(), st.work);
    const pct = load.freeMin ? Math.min(100, Math.round(load.taskMin / load.freeMin * 100)) : 100;
    cols.push('<div class="wcol' + (ds === today() ? ' today' : '') + '" data-wday="' + ds + '"><h4><a href="#day" data-act="goday" data-d="' + ds + '">' + esc(d.toLocaleDateString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric' })) + '</a><span class="load' + (load.over ? ' over' : '') + '" style="width:50px"><i style="width:' + pct + '%"></i></span></h4>' +
      evs.map(e => '<div class="wev">' + esc((e.allDay ? '' : fmtTime(L.dtstr(L.parseAny(e.start))) + ' ') + e.title) + '</div>').join('') +
      ts.map(t => taskCard(t, { noTime: false })).join('') + '</div>');
  }
  const bank = L.bankSort(tasksArr(), now()).slice(0, 30);
  return '<div class="dayhead"><button data-act="week-prev">→</button><button data-act="day-today">השבוע</button><button data-act="week-next">←</button><h2 style="margin:0 8px">שבוע ' + esc(ws.toLocaleDateString('he-IL', { day: 'numeric', month: 'long' })) + '</h2><span class="small muted">גרור משימות בין ימים. משימה מהבנק נכנסת לשעה הפנויה הראשונה באותו יום.</span></div>' +
    '<div class="week">' + cols.join('') + '</div><h3 style="margin-top:16px">בנק (30 הראשונות)</h3><div class="drop" id="bankDrop" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:6px">' + bank.map(t => taskCard(t)).join('') + '</div>';
}

// ---------- inbox ----------
function vInbox() {
  const ts = tasksArr().filter(t => t.status === 'inbox').sort((a, b) => a.createdAt - b.createdAt);
  const lists = Object.values(S.lists).filter(l => !l.archived);
  return '<h2>Inbox</h2><p class="muted small">כל מה שנקלט במהירות נוחת כאן. מיין: בחר רבע, רשימה, או העבר לבנק.</p>' +
    (ts.length ? ts.map(t => '<div class="panel" style="margin-bottom:8px">' + taskCard(t, { durs: true }) +
      '<div class="row small">' + [1, 2, 3, 4].map(q => '<button data-act="setq" data-id="' + t.id + '" data-q="' + q + '"><span class="qtag" style="background:var(--q' + q + ')"></span> ' + QNAMES[q] + '</button>').join('') +
      '<select data-act="setlist" data-id="' + t.id + '"><option value="">רשימה…</option>' + lists.map(l => '<option value="' + l.id + '"' + (t.listId === l.id ? ' selected' : '') + '>' + esc(l.name) + '</option>').join('') + '</select>' +
      '<button data-act="tobank" data-id="' + t.id + '">לבנק</button><button class="danger" data-act="archive" data-id="' + t.id + '">ארכיון</button></div></div>').join('')
      : '<div class="empty">Inbox ריק. כל הכבוד.</div>');
}

// ---------- matrix ----------
function vMatrix() {
  const open = tasksArr().filter(t => t.status !== 'done' && t.status !== 'archived');
  const warn = L.overloadWarning(open, now());
  return '<div class="row"><h2>מטריצת אייזנהאואר</h2><span class="spacer"></span><span class="small muted">גרור בין רבעים, או בחר משימה והקש 1–4. משימה עם יעד ב-48 השעות הקרובות נעשית דחופה לבד.</span></div>' +
    (warn ? '<div class="panel" style="border-color:var(--warn);margin-bottom:10px">' + warn.q1 + ' מתוך ' + warn.open + ' משימות פתוחות מסומנות "חשוב ודחוף". כשהכול דחוף, שום דבר לא דחוף. שקול להוריד חלק לרבע 2.</div>' : '') +
    '<div class="matrix"><div class="muted small" style="grid-column:1/-1;display:grid;grid-template-columns:1fr 1fr;text-align:center"><span>דחוף</span><span>לא דחוף</span></div>' +
    [1, 2, 3, 4].map(q => { const ts = open.filter(t => qOf(t) === q).sort((a, b) => (a.deadline || '9') < (b.deadline || '9') ? -1 : 1);
      return '<section class="quad q' + q + '" data-quad="' + q + '"><h3><span>' + QNAMES[q] + ' <span class="muted small">' + QHINT[q] + '</span></span><span class="cnt">' + ts.length + '</span></h3>' + ts.map(t => taskCard(t)).join('') + '</section>'; }).join('') + '</div>';
}
// order in grid (RTL): row1: Q1 (right, urgent) Q2 (left); row2: Q3 Q4

// ---------- categories ----------
function vCats() {
  const lists = Object.values(S.lists).filter(l => !l.archived).sort((a, b) => (a.order || 0) - (b.order || 0));
  const tags = Object.values(S.tags).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const openCount = f => tasksArr().filter(t => f(t) && t.status !== 'done' && t.status !== 'archived').length;
  const sel = S.catSel || 'all';
  const filt = sel === 'all' ? () => true : sel === 'none' ? t => !t.listId : sel.startsWith('tag:') ? t => (t.tagIds || []).includes(sel.slice(4)) : t => t.listId === sel;
  const q = (S.search || '').trim();
  let ts = tasksArr().filter(t => t.status !== 'archived' && filt(t) && (!q || (t.title + ' ' + (t.notes || '')).includes(q)));
  ts.sort((a, b) => (a.status === 'done') - (b.status === 'done') || qOf(a) - qOf(b));
  const cur = S.lists[sel];
  return '<div class="cats"><aside class="catlist"><h3>רשימות</h3>' +
    '<button data-act="cat" data-c="all" class="' + (sel === 'all' ? 'on' : '') + '"><span>הכול</span><span class="cnt">' + openCount(() => true) + '</span></button>' +
    lists.map(l => '<button data-act="cat" data-c="' + l.id + '" class="' + (sel === l.id ? 'on' : '') + '"><span><i class="listdot" style="background:' + esc(l.color) + '"></i>' + esc(l.name) + '</span><span class="cnt">' + openCount(t => t.listId === l.id) + '</span></button>').join('') +
    '<button data-act="cat" data-c="none" class="' + (sel === 'none' ? 'on' : '') + '"><span>ללא רשימה</span><span class="cnt">' + openCount(t => !t.listId) + '</span></button>' +
    '<form class="row" data-form="newlist" style="margin:8px 0 16px"><input name="n" placeholder="רשימה חדשה" style="flex:1"><button>הוסף</button></form>' +
    '<h3>תגיות</h3><div class="row">' + (tags.map(t => '<button class="small' + (sel === 'tag:' + t.id ? ' pri' : '') + '" data-act="cat" data-c="tag:' + t.id + '">@' + esc(t.name) + ' ' + openCount(x => (x.tagIds || []).includes(t.id)) + '</button>').join('') || '<span class="muted small">הוסף תגית עם @ בהוספה מהירה</span>') + '</div></aside>' +
    '<section><div class="row" style="margin-bottom:10px"><h2 style="margin:0">' + esc(sel === 'all' ? 'כל המשימות' : sel === 'none' ? 'ללא רשימה' : cur ? cur.name : sel.startsWith('tag:') && S.tags[sel.slice(4)] ? '@' + S.tags[sel.slice(4)].name : '') + '</h2><span class="spacer"></span>' +
    '<input id="catSearch" placeholder="חיפוש" value="' + esc(S.search) + '" style="width:200px">' +
    (cur ? '<input type="color" data-act="listcolor" data-id="' + cur.id + '" value="' + esc(cur.color) + '" title="צבע"><button data-act="renamelist" data-id="' + cur.id + '">שינוי שם</button><button data-act="mergelist" data-id="' + cur.id + '">מיזוג</button><button class="danger" data-act="archivelist" data-id="' + cur.id + '">ארכיון</button>' : '') +
    (sel.startsWith('tag:') ? '<button class="danger" data-act="deltag" data-id="' + sel.slice(4) + '">מחיקת תגית</button>' : '') +
    '</div>' + (ts.length ? ts.map(t => taskCard(t)).join('') : '<div class="empty">אין משימות כאן.</div>') + '</section></div>';
}

// ---------- routines ----------
function vRoutines() {
  const rs = Object.values(S.routines).filter(r => !r.archived).sort((a, b) => (a.order || 0) - (b.order || 0));
  const per = { day: 'ביום', week: 'בשבוע', month: 'בחודש', days: 'ימים' };
  return '<h2>שגרות</h2><p class="muted small">מונה שמתאפס בכל תקופה שתגדיר. ההיסטוריה נשמרת לכל תקופה.</p><div class="rgrid">' +
    rs.map(r => { const pr = L.routineProgress(r, now()); const left = Math.max(0, pr.msLeft); const dl = Math.floor(left / 86400000), hl = Math.floor(left % 86400000 / 3600000);
      const hist = (r.history || []).slice(-12);
      return '<div class="panel rcard"><div class="row"><h3 style="margin:0">' + esc(r.title) + '</h3><span class="spacer"></span><button class="ghost small" data-act="editroutine" data-id="' + r.id + '">✎</button></div>' +
        '<div class="row"><span class="big">' + (r.count || 0) + '/' + r.target + '</span><span class="muted">' + esc(r.unit || '') + ' ' + (r.period === 'days' ? 'כל ' + r.every + ' ימים' : per[r.period]) + '</span></div>' +
        '<div class="bar"><i style="width:' + Math.round(pr.ratio * 100) + '%"></i></div>' +
        '<div class="row"><button class="pri" data-act="rplus" data-id="' + r.id + '">+1</button><button data-act="rminus" data-id="' + r.id + '">−1</button><span class="spacer"></span><span class="small muted">מתאפס בעוד ' + (dl ? dl + ' ימים ' : '') + hl + ' שע׳</span></div>' +
        (hist.length ? '<div class="spark" title="תקופות קודמות">' + hist.map(h => '<i class="' + (h.count >= h.target ? 'hit' : '') + '" style="height:' + Math.max(8, Math.min(100, h.target ? h.count / h.target * 100 : 0)) + '%" title="' + esc(h.start + ': ' + h.count + '/' + h.target) + '"></i>').join('') + '</div>' : '') + '</div>'; }).join('') +
    '<form class="panel newr" data-form="newroutine"><h3>שגרה חדשה</h3><div class="form" style="grid-template-columns:64px minmax(0,1fr)">' +
    '<label>שם</label><input name="title" required placeholder="אימון">' +
    '<label>יעד</label><input name="target" type="number" min="1" value="3">' +
    '<label>יחידה</label><input name="unit" placeholder="פעמים">' +
    '<label>תקופה</label><select name="period"><option value="day">יום</option><option value="week" selected>שבוע</option><option value="month">חודש</option><option value="days">כל X ימים</option></select>' +
    '<label class="every">X ימים</label><input class="every" name="every" type="number" min="1" value="3">' +
    '</div><button class="pri" style="margin-top:8px">יצירה</button></form></div>';
}

// ---------- settings ----------
function vSettings() {
  const st = settings();
  const cals = Sync.calendars;
  const calOpts = (sel, writable) => cals.filter(c => !writable || /owner|writer/.test(c.accessRole || 'owner')).map(c => '<option value="' + esc(c.id) + '"' + (sel === c.id ? ' selected' : '') + '>' + esc(c.summary || c.id) + (c.primary ? ' (ראשי)' : '') + '</option>').join('');
  return '<h2>הגדרות</h2>' +
    '<div class="sect panel"><h3>שעות היום</h3><p class="small muted">כל השעות האלה נחשבות זמן פנוי לתכנון, חוץ מאירועים ביומן ומשימות שכבר קבעת.</p><form class="form" data-form="work"><label>תחילת היום</label><input type="time" name="start" value="' + esc(st.work.start) + '"><label>סוף היום</label><input type="time" name="end" value="' + esc(st.work.end) + '"><label>גובה שעה בתכנון</label><input type="number" name="hh" min="32" max="120" value="' + st.hourHeight + '"><span></span><button class="pri">שמירה</button></form></div>' +
    '<div class="sect panel"><h3>Google Calendar</h3><p class="small muted">האפליקציה כותבת רק ליומן המשימות שתבחר, וקוראת את היומנים המסומנים כזמן תפוס. מומלץ ליצור ב-Google Calendar יומן נפרד בשם "משימות" ולבחור בו.</p>' +
    '<div class="row"><button data-act="cal-load">טען רשימת יומנים</button><span class="small">' + esc(Sync.statusText()) + '</span></div>' +
    (cals.length ? '<form class="form" data-form="cal" style="margin-top:10px"><label>יומן משימות (כתיבה)</label><select name="tasks"><option value="">בחר…</option>' + calOpts(st.cal.tasksCalendarId, true) + '</select>' +
      '<label>יומנים לקריאה</label><div>' + cals.map(c => '<label class="row small"><input type="checkbox" name="read" value="' + esc(c.id) + '"' + (st.cal.readCalendarIds.includes(c.id) ? ' checked' : '') + '> ' + esc(c.summary || c.id) + '</label>').join('') + '</div>' +
      '<label>סנכרון</label><label class="row"><input type="checkbox" name="enabled"' + (st.cal.enabled ? ' checked' : '') + '> פעיל</label><span></span><button class="pri">שמירה</button></form>' : '') +
    '<form class="form" data-form="reminders" style="margin-top:10px"><label>תזכורת של גוגל</label><label class="row"><input type="checkbox" name="byDefault"' + (st.reminders.byDefault ? ' checked' : '') + '> להוסיף כברירת מחדל לכל משימה שנכנסת ליומן</label>' +
      '<label>כמה זמן לפני</label><div class="row"><input type="number" name="minutes" min="0" max="1440" value="' + st.reminders.minutes + '" style="width:90px"> דק׳</div><span></span><button>שמירה</button></form>' +
    '<p class="small muted">אפשר לשנות לכל משימה בנפרד בחלון העריכה.</p>' +
    '<div class="row small" style="margin-top:8px"><button data-act="sync-now">סנכרן עכשיו</button><button data-act="sync-pause">' + (st.cal.paused ? 'חידוש סנכרון' : 'השהיית סנכרון') + '</button><span class="muted">בתור: ' + Object.keys(S.outbox).length + '</span></div></div>' +
    '<div class="sect panel"><h3>קיצורים גלובליים (כשהאפליקציה ברקע)</h3><p class="small muted">ב-Windows: Ctrl+Shift או Alt+Shift ועוד מקש. Alt+Shift מחליף שפת מקלדת, לכן עדיף Ctrl+Shift.</p><form class="form" data-form="hotkeys">' +
    '<label>הוספה מהירה</label><input name="quickAdd" value="' + esc(st.hotkeys.quickAdd) + '"><label>התחלת פוקוס</label><input name="focus" value="' + esc(st.hotkeys.focus) + '"><label>פתיחת היום</label><input name="today" value="' + esc(st.hotkeys.today) + '"><span></span><button class="pri">שמירה והפעלה</button></form>' +
    '<p class="small">' + esc(Desk.statusText()) + '</p><div class="row"><button data-act="desk-perms">הפעלת קיצורים, מגש והתראות</button><button data-act="desk-manage">ניהול הרשאות</button></div></div>' +
    '<div class="sect panel"><h3>פוקוס</h3><label class="row"><input type="checkbox" data-act="pomo"' + (st.pomodoro ? ' checked' : '') + '> פומודורו 25/5 במקום משך המשימה</label><label class="row"><input type="checkbox" data-act="notifystart"' + (st.notifyStart ? ' checked' : '') + '> התראה כשמשימה מתוזמנת מתחילה</label></div>' +
    '<div class="sect panel"><h3>גיבוי</h3><div class="row"><button data-act="export">העתק גיבוי JSON</button><button data-act="import">ייבוא מגיבוי</button><a href="#debug" data-act="debug">בדיקות עצמיות</a></div><p class="small muted">אחסון: ' + (Store.mode === 'db' ? 'ענן Claude, נתיב פרטי למשתמש' : 'מקומי בדפדפן') + '. גרסת סכמה ' + SCHEMA + '.</p></div>';
}
function vDebug() {
  const res = window.SelfTest ? window.SelfTest.run(L) : [];
  const fails = res.filter(r => !r.ok).length;
  return '<h2>בדיקות עצמיות</h2><p>' + (fails ? '<b style="color:var(--bad)">' + fails + ' נכשלו</b>' : '<b style="color:var(--ok)">הכול עבר</b>') + ' (' + res.length + ' בדיקות)</p><ul class="tests">' +
    res.map(r => '<li class="' + (r.ok ? 'pass' : 'fail') + '">' + (r.ok ? '✓ ' : '✗ ') + esc(r.name) + (r.err ? ' — ' + esc(r.err) : '') + '</li>').join('') + '</ul>' +
    '<h3>מצב סנכרון</h3><pre class="small" style="white-space:pre-wrap">' + esc(JSON.stringify({ mode: Store.mode, ready: S.ready, outbox: Object.values(S.outbox), log: Sync.log.slice(-20) }, null, 1)) + '</pre>';
}

// ====================== modals ======================
function openModal(html, cls) { const m = $('#modal'); const sh = $('.sheet', m); sh.className = 'sheet ' + (cls || ''); sh.innerHTML = html; m.hidden = false; const f = $('[autofocus]', sh) || $('input,select,textarea,button', sh); if (f) f.focus(); }
function closeModal() { $('#modal').hidden = true; $('.sheet', $('#modal')).innerHTML = ''; }
function modalOpen() { return !$('#modal').hidden; }

function openEditor(id) {
  const t = S.tasks[id]; if (!t) return;
  const lists = Object.values(S.lists).filter(l => !l.archived);
  const rec = t.recurrence || {};
  openModal('<form data-form="edit" data-id="' + t.id + '" class="edit"><div class="form">' +
    '<label>כותרת</label><input name="title" value="' + esc(t.title) + '" autofocus required>' +
    '<label>רשימה</label><select name="listId"><option value="">ללא</option>' + lists.map(l => '<option value="' + l.id + '"' + (t.listId === l.id ? ' selected' : '') + '>' + esc(l.name) + '</option>').join('') + '</select>' +
    '<label>תגיות</label><input name="tags" value="' + esc((t.tagIds || []).map(i => S.tags[i] && S.tags[i].name).filter(Boolean).join(', ')) + '" placeholder="מופרדות בפסיק">' +
    '<label>עדיפות</label><div class="row"><label><input type="checkbox" name="important"' + (t.important ? ' checked' : '') + '> חשוב</label><label><input type="checkbox" name="urgent"' + (t.urgent ? ' checked' : '') + '> דחוף</label><span class="small muted">רבע נוכחי: ' + QNAMES[qOf(t)] + '</span></div>' +
    '<label>משך (דק׳)</label><div class="row"><input name="durationMin" type="number" min="5" step="5" value="' + (t.durationMin || 30) + '" style="width:90px">' + DURS.map(d => '<button type="button" class="small" data-setdur="' + d + '">' + fmtDur(d) + '</button>').join('') + '</div>' +
    '<label>יעד</label><input name="deadline" type="date" value="' + esc(t.deadline || '') + '">' +
    '<label>שיבוץ</label><div class="row"><input name="sdate" type="date" value="' + esc(t.scheduledStart ? t.scheduledStart.slice(0, 10) : '') + '"><input name="stime" type="time" step="900" value="' + esc(t.scheduledStart ? t.scheduledStart.slice(11, 16) : '') + '"></div>' +
    '<label>חזרה</label><div class="row"><select name="rfreq"><option value="">ללא</option><option value="daily"' + (rec.freq === 'daily' ? ' selected' : '') + '>יומית</option><option value="weekly"' + (rec.freq === 'weekly' ? ' selected' : '') + '>שבועית</option><option value="monthly"' + (rec.freq === 'monthly' ? ' selected' : '') + '>חודשית</option></select>' +
    '<span>כל</span><input name="rint" type="number" min="1" value="' + (rec.interval || 1) + '" style="width:60px"><select name="rmode"><option value="due"' + (rec.mode !== 'done' ? ' selected' : '') + '>מתאריך היעד</option><option value="done"' + (rec.mode === 'done' ? ' selected' : '') + '>מיום הביצוע</option></select></div>' +
    '<label>ביומן</label><label class="row small"><input type="checkbox" name="private"' + (t.private ? ' checked' : '') + '> להציג ביומן רק "עסוק" (בלי שם המשימה)</label>' +
    '<label>גוגל</label><label class="row small"><input type="checkbox" name="localOnly"' + (t.localOnly ? ' checked' : '') + '> בלוק מקומי: להציג רק באפליקציה, בלי ליצור אירוע בגוגל</label>' +
    '<label>תזכורת בגוגל</label><select name="reminder">' + [['', 'ברירת מחדל (' + (settings().reminders.byDefault ? settings().reminders.minutes + ' דק׳' : 'בלי') + ')'], ['0', 'בלי תזכורת'], ['5', '5 דק׳ לפני'], ['10', '10 דק׳ לפני'], ['15', '15 דק׳ לפני'], ['30', '30 דק׳ לפני'], ['60', 'שעה לפני'], ['1440', 'יום לפני']].map(o => '<option value="' + o[0] + '"' + (String(t.reminder == null ? '' : t.reminder) === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>' +
    '<label>הערות</label><textarea name="notes">' + esc(t.notes || '') + '</textarea>' +
    '<label>תתי-משימות</label><div>' + (t.subtasks || []).map((s, i) => '<label class="row small"><input type="checkbox" name="sub' + i + '"' + (s.done ? ' checked' : '') + '> <input name="subt' + i + '" value="' + esc(s.t) + '" style="flex:1"></label>').join('') + '<input name="subnew" placeholder="תת-משימה חדשה + Enter" style="width:100%"></div>' +
    '</div><div class="row" style="margin-top:12px"><button class="pri">שמירה</button><button type="button" data-act="focus-task" data-id="' + t.id + '">פוקוס</button>' + (t.scheduledStart ? '<button type="button" data-act="unschedule" data-id="' + t.id + '">ביטול שיבוץ</button>' : '') +
    '<span class="spacer"></span><button type="button" class="danger" data-act="archive" data-id="' + t.id + '">ארכיון</button><button type="button" class="danger" data-act="delete" data-id="' + t.id + '">מחיקה</button></div></form>');
}
function saveEditor(form) {
  const id = form.dataset.id, t = S.tasks[id]; if (!t) return;
  const f = new FormData(form);
  const subs = (t.subtasks || []).map((s, i) => ({ t: String(f.get('subt' + i) || s.t), done: !!f.get('sub' + i) })).filter(s => s.t.trim());
  const sn = String(f.get('subnew') || '').trim(); if (sn) subs.push({ t: sn, done: false });
  const sdate = f.get('sdate'), stime = f.get('stime');
  const scheduledStart = sdate && stime ? sdate + 'T' + stime : null;
  const freq = f.get('rfreq');
  tx('נשמר: ' + f.get('title'), api => {
    const tagIds = String(f.get('tags') || '').split(',').map(s => s.trim().replace(/^@/, '')).filter(Boolean).map(n => ensureTag(api, n));
    api.put('tasks', Object.assign(clone(t), {
      title: String(f.get('title')).trim(), listId: f.get('listId') || null, tagIds, important: !!f.get('important'), urgent: !!f.get('urgent'),
      durationMin: Math.max(5, +f.get('durationMin') || 30), deadline: f.get('deadline') || null, scheduledStart,
      status: t.status === 'done' || t.status === 'archived' ? t.status : scheduledStart ? 'scheduled' : (t.status === 'scheduled' ? 'backlog' : t.status),
      recurrence: freq ? { freq, interval: Math.max(1, +f.get('rint') || 1), mode: f.get('rmode') || 'due' } : null,
      private: !!f.get('private'), localOnly: !!f.get('localOnly'), reminder: f.get('reminder') === '' || f.get('reminder') == null ? null : +f.get('reminder'), notes: String(f.get('notes') || ''), subtasks: subs
    }));
  });
  if (sn) openEditor(id); else closeModal();
}

// command palette
const COMMANDS = [
  { k: 'היום / תכנון יומי', f: () => go('day'), key: 'G T' }, { k: 'שבוע', f: () => go('week'), key: 'G W' }, { k: 'Inbox', f: () => go('inbox'), key: 'G I' },
  { k: 'מטריצת אייזנהאואר', f: () => go('matrix'), key: 'G E' }, { k: 'קטגוריות', f: () => go('cats'), key: 'G C' }, { k: 'שגרות', f: () => go('routines'), key: 'G R' },
  { k: 'הגדרות', f: () => go('settings'), key: 'G S' }, { k: 'משימה חדשה', f: () => $('#qaInput').focus(), key: 'N' }, { k: 'הצע תכנון להיום', f: () => { go('day'); suggest(); } },
  { k: 'התחל פוקוס', f: () => startFocus(currentTaskId()), key: 'F' }, { k: 'טקס בוקר', f: () => morning(true) }, { k: 'סגירת יום', f: shutdown },
  { k: 'סנכרן יומן עכשיו', f: () => Sync.now() }, { k: 'ביטול פעולה אחרונה', f: undo, key: 'Ctrl+Z' }, { k: 'קיצורי מקלדת', f: help, key: '?' }, { k: 'בדיקות עצמיות', f: () => go('debug') }
];
let palSel = 0, palItems = [];
function palette() {
  openModal('<div class="pal"><input id="palIn" placeholder="חפש משימה או פקודה…" autofocus><ul id="palList"></ul></div>');
  palSel = 0; palFill('');
}
function palFill(q) {
  q = q.trim();
  const cmds = COMMANDS.filter(c => !q || c.k.includes(q)).map(c => ({ label: c.k, hint: c.key || '', run: c.f }));
  const ts = q ? tasksArr().filter(t => t.status !== 'archived' && (t.title + ' ' + (t.notes || '')).includes(q)).slice(0, 12).map(t => ({ label: t.title, hint: QNAMES[qOf(t)], run: () => { openEditor(t.id); } })) : [];
  palItems = ts.concat(cmds).slice(0, 18);
  if (q && !ts.length) palItems.unshift({ label: 'הוסף משימה: ' + q, hint: 'Enter', run: () => addFromText(q) });
  palSel = Math.min(palSel, palItems.length - 1);
  $('#palList').innerHTML = palItems.map((it, i) => '<li data-pal="' + i + '" class="' + (i === palSel ? 'on' : '') + '"><span>' + esc(it.label) + '</span><span class="kbd">' + esc(it.hint) + '</span></li>').join('');
}
function palRun(i) { const it = palItems[i]; if (!it) return; closeModal(); it.run(); }
function help() {
  const rows = [['Ctrl+K', 'פלטת פקודות וחיפוש'], ['N', 'משימה חדשה (שורת הוספה)'], ['/', 'חיפוש'], ['G ואז T/W/I/E/C/R/S', 'מעבר מסך'], ['↑ ↓ / J K', 'ניווט בין משימות'], ['Space', 'בוצע / לא בוצע'],
    ['Enter / E', 'עריכה'], ['1–4', 'העברה לרבע'], ['[ ]', 'קיצור/הארכת משך ב-15 דק׳'], ['F', 'פוקוס על המשימה'], ['L', 'בלוק מקומי / מסונכרן לגוגל'], ['S', 'שיבוץ לשעה הפנויה הבאה היום'], ['U', 'ביטול שיבוץ'], ['Delete', 'ארכיון'], ['Ctrl+Z / Ctrl+Shift+Z', 'ביטול / שחזור'],
    ['Esc', 'סגירה'], [settings().hotkeys.quickAdd, 'הוספה מהירה מכל מקום (אפליקציה מותקנת)'], [settings().hotkeys.focus, 'פוקוס על הבלוק הנוכחי'], [settings().hotkeys.today, 'פתיחת היום']];
  openModal('<h2>קיצורי מקלדת</h2><table style="width:100%">' + rows.map(r => '<tr><td><span class="kbd">' + esc(r[0]) + '</span></td><td>' + esc(r[1]) + '</td></tr>').join('') + '</table>' +
    '<h3 style="margin-top:14px">תחביר הוספה מהירה</h3><p class="small">#רשימה · @תגית · !1–!4 רבע · היום/מחר/יום ב׳/20.12 · 14:00 · 30ד / 1.5ש / 45m · עד 20.12 (יעד) · כל יום / כל שבוע / כל 3 ימים · אחרי ביצוע</p><button data-act="close">סגירה</button>');
}

// ====================== rituals ======================
function morning(force) {
  const st = settings();
  const td = today();
  const rolled = tasksArr().filter(t => t.deferCount && t.status === 'backlog');
  const stuck = rolled.filter(t => t.deferCount >= 3);
  const evs = allEvents();
  const load = L.dayLoad(td, evs, tasksArr(), st.work);
  const todays = tasksArr().filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === td && t.status !== 'archived');
  if (!force && !rolled.length && !todays.length) return;
  openModal('<h2>בוקר טוב</h2><p>היום מתוכננות ' + todays.length + ' משימות' + (load.taskMin ? ' (' + fmtDur(load.taskMin) + ')' : '') + ', ופנויות לך ' + fmtDur(load.freeMin) + ' בשעות העבודה.' + (load.over ? ' <b style="color:var(--bad)">זה יותר ממה שיש לך.</b>' : '') + '</p>' +
    (stuck.length ? '<h3>נדחו 3 פעמים או יותר</h3><p class="small muted">משימה שנדחית שוב ושוב צריכה החלטה: למחוק, לפרק, או לקבוע לה זמן עכשיו.</p>' + stuck.map(t => '<div class="row">' + taskCard(t) + '<button data-act="archive" data-id="' + t.id + '">למחוק</button><button data-act="edit" data-id="' + t.id + '">לפרק</button><button data-act="schednext" data-id="' + t.id + '">לקבוע היום</button></div>').join('') : '') +
    (rolled.length - stuck.length > 0 ? '<h3>חזרו לבנק מאתמול</h3>' + rolled.filter(t => t.deferCount < 3).map(t => taskCard(t)).join('') : '') +
    '<div class="row" style="margin-top:12px"><button class="pri" data-act="morning-plan">לתכנון היום</button><button data-act="close">סגירה</button></div>');
}
function shutdown() {
  const td = S.day;
  const open = tasksArr().filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === td && t.status === 'scheduled');
  const done = tasksArr().filter(t => t.scheduledStart && t.scheduledStart.slice(0, 10) === td && t.status === 'done');
  openModal('<h2>סגירת יום</h2><p>' + done.length + ' בוצעו. ' + (open.length ? 'נשארו ' + open.length + ':' : 'לא נשאר כלום פתוח.') + '</p>' +
    open.map(t => '<div class="panel" style="margin-bottom:6px"><div class="tt">' + esc(t.title) + '</div><div class="row small"><button data-act="sd-tomorrow" data-id="' + t.id + '">למחר, אותה שעה</button><button data-act="sd-bank" data-id="' + t.id + '">לבנק</button><button data-act="sd-done" data-id="' + t.id + '">בוצע</button><button class="danger" data-act="sd-archive" data-id="' + t.id + '">ארכיון</button></div></div>').join('') +
    '<div class="row" style="margin-top:12px"><button class="pri" data-act="close">סיימתי להיום</button></div>');
}
function onNewDay() {
  const st = settings(); const td = today();
  if (st.lastOpenDay === td) return;
  const moved = L.rollover(tasksArr(), now());
  tx('גלגול יומי', api => {
    moved.forEach(t => api.put('tasks', t));
    api.put('meta', { id: 'settings', v: Object.assign({}, st, { lastOpenDay: td }) });
  }, { noUndo: true });
  if (st.lastOpenDay) morning(false);
}
function rollRoutines() {
  const n = now();
  const changed = Object.values(S.routines).map(r => [r, L.rollRoutine(r, n)]).filter(p => p[0] !== p[1]);
  if (changed.length) tx('שגרות', api => changed.forEach(p => api.put('routines', p[1])), { noUndo: true });
}
function saveSettings(patch, label) {
  const st = Object.assign({}, settings(), patch);
  tx(label || 'הגדרות נשמרו', api => api.put('meta', { id: 'settings', v: st }), { noUndo: true });
  toast(label || 'הגדרות נשמרו');
}

// ====================== suggest plan ======================
function suggest() {
  const plan = L.suggestPlan(S.day, tasksArr(), allEvents(), settings().work, now());
  if (!plan.length) return toast('אין זמן פנוי או אין משימות מתאימות ברבעים 1–3.');
  S.ghost = { day: S.day, plan }; scheduleRender();
}
function acceptGhost() {
  const g = S.ghost; if (!g) return; S.ghost = null;
  tx('הצעת תכנון אושרה (' + g.plan.length + ')', api => {
    const byTask = {};
    g.plan.forEach(p => { (byTask[p.taskId] = byTask[p.taskId] || []).push(p); });
    Object.keys(byTask).forEach(id => {
      const t = S.tasks[id]; const parts = byTask[id];
      if (parts.length === 1) api.put('tasks', Object.assign(clone(t), { scheduledStart: parts[0].start, durationMin: parts[0].durationMin, status: 'scheduled' }));
      else parts.forEach((p, i) => { // chunked: first part keeps the task, others become linked tasks
        if (i === 0) api.put('tasks', Object.assign(clone(t), { scheduledStart: p.start, durationMin: p.durationMin, status: 'scheduled', title: t.title + ' (1/' + parts.length + ')' }));
        else api.put('tasks', newTask(Object.assign({}, clone(t), { id: L.uid(), title: t.title + ' (' + (i + 1) + '/' + parts.length + ')', scheduledStart: p.start, durationMin: p.durationMin, status: 'scheduled', recurrence: null, createdAt: Date.now() })));
      });
    });
  });
}

// ====================== focus ======================
const F = { id: null, end: 0, paused: 0, start: 0, timer: 0, planned: 0, phase: 'work' };
function currentTaskId() {
  if (S.sel && S.tasks[S.sel]) return S.sel;
  const n = now();
  const cur = tasksArr().find(t => t.scheduledStart && t.status === 'scheduled' && L.parseLocal(t.scheduledStart) <= n && L.addMin(L.parseLocal(t.scheduledStart), t.durationMin || 30) > n);
  return cur ? cur.id : (L.bankSort(tasksArr(), n)[0] || {}).id;
}
function startFocus(id) {
  const t = S.tasks[id]; if (!t) return toast('אין משימה לפוקוס');
  const st = settings();
  const mins = st.pomodoro ? 25 : (t.durationMin || 30);
  Object.assign(F, { id, start: Date.now(), end: Date.now() + mins * 60000, paused: 0, planned: mins, phase: 'work' });
  closeModal(); $('#focus').hidden = false; focusTick(); clearInterval(F.timer); F.timer = setInterval(focusTick, 1000);
  Desk.trayUpdate();
}
function focusTick() {
  const t = S.tasks[F.id]; if (!t) return stopFocus(false);
  const left = F.paused ? F.end - F.paused : F.end - Date.now();
  if (left <= 0 && !F.paused) {
    if (F.phase === 'work') { Desk.notify('הזמן לפוקוס נגמר: ' + t.title); logFocus(false); if (settings().pomodoro) { F.phase = 'break'; F.end = Date.now() + 5 * 60000; } else { F.end = Date.now(); F.paused = Date.now(); } }
    else { Desk.notify('ההפסקה נגמרה'); F.phase = 'work'; F.start = Date.now(); F.end = Date.now() + 25 * 60000; }
  }
  const l = Math.max(0, left), mm = Math.floor(l / 60000), ss = Math.floor(l % 60000 / 1000);
  $('#focus').innerHTML = '<div><div class="muted">' + (F.phase === 'break' ? 'הפסקה' : 'פוקוס') + '</div><div class="ft">' + esc(t.title) + '</div><div class="clock">' + L.pad(mm) + ':' + L.pad(ss) + '</div>' +
    ((t.subtasks || []).length ? '<div class="small">' + t.subtasks.map(s => (s.done ? '✓ ' : '○ ') + esc(s.t)).join(' · ') + '</div>' : '') +
    '<div class="row"><button data-act="f-pause">' + (F.paused ? 'המשך' : 'השהיה') + '</button><button data-act="f-plus">+5 דק׳</button><button class="pri" data-act="f-done">סיימתי</button><button data-act="f-stop">יציאה</button></div></div>';
}
function logFocus(completed) {
  const day = today(); const doc = S.focuslog[day] ? clone(S.focuslog[day]) : { id: day, sessions: [] };
  doc.sessions.push({ taskId: F.id, start: F.start, plannedMin: F.planned, actualMin: Math.round(((F.paused || Date.now()) - F.start) / 60000), completed });
  doc.sessions = doc.sessions.slice(-200);
  tx('', api => api.put('focuslog', doc), { noUndo: true });
}
function stopFocus(done) { clearInterval(F.timer); if (F.id && done) { logFocus(true); toggleDone(F.id); } F.id = null; $('#focus').hidden = true; Desk.trayUpdate(); }

// ====================== calendar sync ======================
const Sync = {
  mcp: null, calendars: [], events: {}, watches: [], range: null, status: 'off', err: '', lastPull: 0, busy: false, dirty: new Set(), log: [], needApproval: false,
  async init() {
    try { this.mcp = await withTimeout(claude.use('mcp'), 15000); } catch (e) { this.mcp = null; }
    if (!this.mcp) { this.status = 'unavailable'; this.renderBadge(); return; }
    this.status = settings().cal.enabled ? 'idle' : 'off';
    this.rewatch(); this.loop();
    setInterval(() => this.loop(), 15000);
    window.addEventListener('focus', () => this.now(true));
  },
  cfg() { return settings().cal; },
  on() { const c = this.cfg(); return !!(this.mcp && c.enabled && c.tasksCalendarId && !c.paused); },
  statusText() {
    if (!this.mcp) return 'יומן לא זמין בתצוגה הזו (פתח מתוך Claude).';
    const m = { off: 'כבוי', idle: 'מסונכרן', pushing: 'שולח…', error: 'שגיאה: ' + this.err, auth: 'נדרש חיבור מחדש ל-Google Calendar בהגדרות Claude → Connectors', notconn: 'Google Calendar לא מחובר בהגדרות Claude → Connectors', approval: 'צריך לאשר גישה ליומן', denied: 'הגישה ליומן לא אושרה לאפליקציה הזו', paused: 'מושהה' };
    return (this.cfg().paused ? m.paused : m[this.status] || this.status) + (this.lastPull ? ' · עודכן ' + new Date(this.lastPull).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : '');
  },
  renderBadge() {
    const b = $('#syncBadge'); if (!b) return;
    const on = this.on(), pend = Object.keys(S.outbox).length;
    b.textContent = !this.mcp ? 'יומן: לא זמין' : !this.cfg().enabled ? 'יומן: כבוי' : this.cfg().paused ? 'יומן: מושהה' : ['auth', 'notconn', 'error', 'denied'].includes(this.status) ? 'יומן: שגיאה' : this.status === 'approval' ? 'יומן: לאשר גישה' : pend ? 'יומן: ' + pend + ' ממתינים' : 'יומן: מסונכרן';
    b.className = 'badge ' + (!on ? '' : ['auth', 'notconn', 'error', 'denied', 'approval'].includes(this.status) ? 'bad' : pend ? 'warn' : 'ok');
    b.title = this.statusText();
  },
  handleErr(e, ctx) {
    const code = e && e.code;
    this.log.push({ t: Date.now(), ctx, code, msg: e && e.message });
    if (code === 'needs_reauth') this.status = 'auth';
    else if (code === 'server_not_connected' || code === 'selection_required') this.status = 'notconn';
    else if (code === 'approval_required') this.status = 'approval';
    else if (code === 'not_in_manifest' || code === 'blocked_by_policy' || code === 'held_export') this.status = 'denied';
    else { this.status = 'error'; this.err = code || 'unknown'; }
    this.renderBadge();
  },
  async loadCalendars() {
    if (!this.mcp) return toast('היומן לא זמין כאן');
    try {
      let arr = [], token = null;
      for (let i = 0; i < 5; i++) {
        const r = await this.mcp.callTool(CAL, 'list_calendars', token ? { pageSize: 250, pageToken: token } : { pageSize: 250 });
        const p = r.payload || {};
        arr = arr.concat(Array.isArray(p) ? p : (p.calendars || p.items || p.calendarList || []));
        token = !Array.isArray(p) && p.nextPageToken; if (!token) break;
      }
      this.calendars = arr.map(c => ({ id: c.id, summary: c.summary || c.summaryOverride || c.id, accessRole: c.accessRole || '', primary: !!c.primary }));
      if (!this.calendars.length) toast('לא נמצאו יומנים');
      this.status = this.cfg().enabled ? 'idle' : 'off';
    } catch (e) { this.handleErr(e, 'list_calendars'); toast('טעינת יומנים נכשלה: ' + this.statusText()); }
    scheduleRender();
  },
  stateOf(taskId) {
    const tk = S.tasks[taskId];
    if (tk && tk.localOnly && tk.scheduledStart) return { i: '⌂', t: 'בלוק מקומי: מופיע רק באפליקציה, לא בגוגל' };
    if (!this.on()) return null;
    const m = S.syncmap[taskId];
    if (S.outbox[taskId]) return { i: '⟳', t: 'ממתין לסנכרון' + (S.outbox[taskId].lastErr ? ': ' + S.outbox[taskId].lastErr : '') };
    if (m && m.eventId) return { i: '✓', t: 'מסונכרן ליומן' };
    return null;
  },
  desired(t) {
    if (!t || !t.scheduledStart || t.status === 'archived' || t.localOnly) return null;
    const p = L.pushPayload(t, listName(t.listId), { reminderMin: reminderMin(t) });
    if (t.private) p.summary = 'עסוק';
    return p;
  },
  markDirty(id) {
    if (!this.mcp || !this.cfg().enabled || !this.cfg().tasksCalendarId) return;
    const t = S.tasks[id], m = S.syncmap[id];
    const want = this.desired(t);
    const need = want ? (!m || !m.eventId || m.hash !== L.hashPayload(want)) : !!(m && m.eventId);
    if (need && !S.outbox[id]) Store.put('outbox', { id, attempts: 0, nextAt: 0, createdAt: Date.now() });
    if (!need && S.outbox[id]) Store.del('outbox', id);
  },
  async loop() {
    if (!this.on() || this.busy || !S.ready) { this.renderBadge(); return; }
    this.busy = true;
    try {
      const items = Object.values(S.outbox).filter(o => (o.nextAt || 0) <= Date.now()).sort((a, b) => a.createdAt - b.createdAt);
      for (const o of items) { if (!this.on()) break; const ok = await this.pushOne(o.id); if (ok === 'stop') break; }
    } finally { this.busy = false; this.renderBadge(); }
  },
  async pushOne(id) {
    const calId = this.cfg().tasksCalendarId;
    const t = S.tasks[id], m = S.syncmap[id] ? clone(S.syncmap[id]) : null;
    const want = this.desired(t);
    this.status = 'pushing'; this.renderBadge();
    try {
      if (want && (!m || !m.eventId)) {
        const r = await this.mcp.callTool(CAL, 'create_event', Object.assign({ calendarId: calId, useDefaultReminders: false, overrideReminders: [] }, want));
        const p = r.payload || {}; const eid = p.id || (p.event && p.event.id) || (p.data && p.data.id);
        if (!eid) throw { code: 'tool_error', message: 'no event id' };
        Store.put('syncmap', { id, eventId: eid, calendarId: calId, hash: L.hashPayload(want), lastStart: t.scheduledStart, lastDur: t.durationMin || 30, confirmed: true });
      } else if (want && m && m.eventId) {
        await this.mcp.callTool(CAL, 'update_event', Object.assign({ eventId: m.eventId, calendarId: m.calendarId || calId, notificationLevel: 'NONE' }, want));
        Store.put('syncmap', Object.assign(m, { hash: L.hashPayload(want), lastStart: t.scheduledStart, lastDur: t.durationMin || 30, confirmed: true }));
      } else if (!want && m && m.eventId) {
        await this.mcp.callTool(CAL, 'delete_event', { eventId: m.eventId, calendarId: m.calendarId || calId, notificationLevel: 'NONE' });
        Store.del('syncmap', id);
      }
      Store.del('outbox', id);
      this.status = 'idle';
      this.mcp.invalidate(CAL, 'list_events').catch(() => {});
      return 'ok';
    } catch (e) {
      const code = e && e.code;
      if (code === 'tool_error' && !want && m) { Store.del('syncmap', id); Store.del('outbox', id); return 'ok'; } // already gone
      if (code === 'tool_error' && want && m && m.eventId && /not ?found|404|deleted/i.test(e.message || '')) { const mm = clone(m); delete mm.eventId; Store.put('syncmap', mm); return 'ok'; }
      this.handleErr(e, 'push');
      const o = S.outbox[id]; if (o) Store.put('outbox', Object.assign(clone(o), { attempts: (o.attempts || 0) + 1, nextAt: Date.now() + (e && e.retryAfterMs || L.backoffMs(o.attempts || 0)), lastErr: code || '' }));
      if (['needs_reauth', 'server_not_connected', 'not_in_manifest', 'blocked_by_policy', 'approval_required', 'held_export'].includes(code)) return 'stop';
      return 'fail';
    }
  },
  wantRange() { const ws = L.startOfWeek(L.parseLocal(S.day)); return [L.dstr(L.addDays(ws, -7)), L.dstr(L.addDays(ws, 14))]; },
  rewatch() {
    if (!this.mcp) return;
    const c = this.cfg();
    const rg = this.wantRange();
    const ids = c.enabled ? Array.from(new Set([c.tasksCalendarId].concat(c.readCalendarIds || []).filter(Boolean))) : [];
    const key = rg.join('|') + '|' + ids.join(',');
    if (key === this.rangeKey) return;
    this.rangeKey = key; this.range = rg;
    this.watches.forEach(u => u()); this.watches = [];
    ids.forEach(cid => {
      const input = { calendarId: cid, startTime: rg[0] + 'T00:00:00', endTime: rg[1] + 'T00:00:00', pageSize: 250, orderBy: 'startTime' };
      const un = this.mcp.watchTool(CAL, 'list_events', input, ev => {
        if (ev.type === 'data') {
          const p = ev.result.payload || {};
          const arr = (p.events || p.items || []).map(e => Object.assign(L.normEvent(e), { calendarId: cid })).filter(e => e.status !== 'cancelled');
          this.events[cid] = arr; this.lastPull = (ev.result.cache && ev.result.cache.storedAt) || Date.now();
          if (['error', 'auth', 'notconn', 'approval', 'denied'].includes(this.status)) this.status = 'idle';
          if (cid === this.cfg().tasksCalendarId && !(ev.result.cache && ev.result.cache.revalidating)) this.applyPull(arr);
          scheduleRender();
        } else {
          const code = ev.error && ev.error.code;
          if (['needs_reauth', 'server_not_connected', 'blocked_by_policy', 'approval_required', 'not_in_manifest'].includes(code)) delete this.events[cid];
          this.handleErr(ev.error, 'watch'); scheduleRender();
        }
      }, { refetchInterval: 5 * 60000 });
      this.watches.push(un);
    });
  },
  applyPull(events) {
    if (!S.ready || !this.on()) return;
    const [a, b] = this.range;
    const acts = L.diffPull(events, S.syncmap, tasksArr(), a, b);
    // duplicates: our marker on an event that is not the mapped one, while the mapped one exists
    const ids = new Set(events.map(e => e.id));
    const dupes = events.filter(e => { const tid = L.taskIdFromEvent(e); const m = tid && S.syncmap[tid]; return m && m.eventId && m.eventId !== e.id && ids.has(m.eventId); });
    dupes.forEach(e => this.mcp.callTool(CAL, 'delete_event', { eventId: e.id, calendarId: this.cfg().tasksCalendarId, notificationLevel: 'NONE' }).catch(() => {}));
    const real = acts.filter(x => !(x.type === 'adopt' && dupes.some(d => d.id === x.eventId)));
    if (!real.length) return;
    tx('עדכון מהיומן', api => {
      real.forEach(x => {
        const t = S.tasks[x.taskId]; if (!t) return;
        if (x.type === 'time' || x.type === 'adopt') {
          const nt = Object.assign(clone(t), { scheduledStart: x.start, durationMin: x.durationMin, status: t.status === 'done' ? 'done' : 'scheduled' });
          const want = this.desired(nt);
          Store.put('syncmap', Object.assign({}, S.syncmap[x.taskId] || {}, { id: x.taskId, eventId: x.eventId || (S.syncmap[x.taskId] || {}).eventId, calendarId: this.cfg().tasksCalendarId, lastStart: x.start, lastDur: x.durationMin, confirmed: true, hash: x.type === 'adopt' ? '' : L.hashPayload(want) }));
          api.put('tasks', nt);
        } else if (x.type === 'unschedule') {
          Store.del('syncmap', x.taskId);
          api.put('tasks', Object.assign(clone(t), { scheduledStart: null, status: t.status === 'done' ? 'done' : 'backlog' }));
          if (S.outbox[x.taskId]) Store.del('outbox', x.taskId);
        }
      });
    }, { quiet: true });
    toast('עודכן מהיומן: ' + real.length + ' שינויים', [{ t: 'ביטול', f: undo }]);
  },
  busyEvents() {
    const c = this.cfg(); const out = [];
    const mine = new Set(Object.values(S.syncmap).map(m => m.eventId));
    Object.keys(this.events).forEach(cid => this.events[cid].forEach(e => { if (cid === c.tasksCalendarId && (mine.has(e.id) || L.taskIdFromEvent(e))) return; out.push(e); }));
    return out;
  },
  now(quiet) {
    if (!this.mcp) return quiet ? null : toast('היומן לא זמין בתצוגה הזו');
    if (this.status === 'approval') { this.status = 'idle'; }
    this.mcp.invalidate(CAL, 'list_events').catch(() => {});
    this.loop();
    if (!quiet) toast('מסנכרן…');
  }
};

// ====================== desktop ======================
const Desk = {
  d: null, platform: '', state: {}, registered: [], trayKey: '',
  async init() {
    try { this.d = await withTimeout(claude.use('desktop'), 15000); } catch (e) { this.d = null; }
    const d = this.d;
    if (!d) return;
    if (!d.globalShortcut) {
      try { const s = await d.install.state(); if (s === 'available' || (s === 'installed' && d.install.open)) { const b = $('#installBtn'); b.hidden = false; b.textContent = s === 'installed' ? 'פתיחת האפליקציה' : 'התקנה כאפליקציה'; b.dataset.state = s; } } catch (e) { /* ignore */ }
      return;
    }
    $('#trayBtn').hidden = false;
    try { this.platform = await d.os.platform(); } catch (e) { this.platform = ''; }
    d.app.dock.setIcon(drawIcon(256, true)).catch(() => {});
    try { this.state = await d.permissions.state(); } catch (e) { this.state = {}; }
    if (this.state.shortcuts === 'granted') this.registerAll();
    if (this.state['menu-bar'] === 'granted') this.trayUpdate();
    setInterval(() => this.trayUpdate(), 30000);
  },
  statusText() {
    if (!this.d) return 'קיצורים גלובליים זמינים רק באפליקציה המותקנת.';
    if (!this.d.globalShortcut) return 'פתוח בדפדפן: התקן כאפליקציה מתוך Claude לדסקטופ כדי לקבל קיצורים ומגש.';
    const s = this.state || {};
    const he = { granted: 'מאושר', prompt: 'טרם אושר', denied: 'נדחה', unavailable: 'לא זמין' };
    return 'קיצורים: ' + (he[s.shortcuts] || '?') + ' · מגש: ' + (he[s['menu-bar']] || '?') + ' · התראות: ' + (he[s.notifications] || '?') + (this.registered.length ? ' · רשומים: ' + this.registered.join(', ') : '');
  },
  async request() {
    if (!this.d || !this.d.permissions) return toast('זמין רק באפליקציה המותקנת');
    try { this.state = await this.d.permissions.request(['shortcuts', 'menu-bar', 'notifications']); } catch (e) { toast('בקשת הרשאות נכשלה: ' + e.message); }
    if (this.state.shortcuts === 'granted') await this.registerAll();
    if (this.state['menu-bar'] === 'granted') { this.trayKey = ''; this.trayUpdate(); }
    scheduleRender();
  },
  async registerAll() {
    const d = this.d; if (!d || !d.globalShortcut) return;
    await d.globalShortcut.unregisterAll().catch(() => {});
    this.registered = [];
    const hk = settings().hotkeys;
    const map = { quickAdd: () => { this.show(); quickAddFocus(); }, focus: () => { this.show(); startFocus(currentTaskId()); }, today: () => { this.show(); go('day'); S.day = today(); scheduleRender(); } };
    for (const k of Object.keys(map)) {
      const acc = hk[k]; if (!acc) continue;
      const bad = L.validAccelerator(acc, this.platform);
      if (bad) { toast('קיצור ' + acc + ' לא תקין: ' + bad); continue; }
      try { const ok = await d.globalShortcut.register(acc, map[k]); if (ok) this.registered.push(acc); else toast('הקיצור ' + acc + ' תפוס על ידי תוכנה אחרת. בחר אחר בהגדרות.'); }
      catch (e) { toast('רישום ' + acc + ' נכשל: ' + e.message); }
    }
    scheduleRender();
  },
  show() { if (this.d) this.d.window.show().catch(() => {}); },
  hide() { if (this.d) this.d.window.hide().catch(() => {}); },
  notify(body) {
    if (this.d && this.d.notification && this.state.notifications === 'granted') this.d.notification.show({ body: String(body).slice(0, 300) }).catch(() => {});
    else toast(body);
  },
  trayUpdate() {
    const d = this.d; if (!d || !d.tray || this.state['menu-bar'] !== 'granted') return;
    let tip = 'משימה';
    if (F.id && S.tasks[F.id]) tip = 'פוקוס: ' + S.tasks[F.id].title;
    else { const id = currentTaskId(); const t = id && S.tasks[id]; if (t && t.scheduledStart && t.status === 'scheduled') tip = 'עכשיו: ' + t.title; }
    tip = tip.slice(0, 100);
    if (tip === this.trayKey) return; this.trayKey = tip;
    d.tray.set({ icon: drawIcon(32, false), iconIsTemplate: false, title: 'משימה', toolTip: tip, menu: [
      { label: 'הוספה מהירה', click: () => { this.show(); quickAddFocus(); } },
      { label: 'התחלת פוקוס', click: () => { this.show(); startFocus(currentTaskId()); } },
      { label: 'היום', click: () => { this.show(); go('day'); } },
      { type: 'separator' },
      { label: settings().cal.paused ? 'חידוש סנכרון' : 'השהיית סנכרון', click: () => saveSettings({ cal: Object.assign({}, settings().cal, { paused: !settings().cal.paused }) }) }
    ] }).catch(() => {});
  }
};
function drawIcon(size, rounded) {
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  const r = size * 0.18;
  if (rounded) { g.fillStyle = '#15181d'; g.beginPath(); g.roundRect(0, 0, size, size, r); g.fill(); }
  const pad = rounded ? size * 0.2 : size * 0.06, gap = size * 0.06, w = (size - 2 * pad - gap) / 2;
  const cols = ['#e5484d', '#2f7de1', '#e8a317', '#8b939f'];
  [[1, 0], [0, 0], [1, 1], [0, 1]].forEach((p, i) => { g.fillStyle = cols[i]; g.beginPath(); g.roundRect(pad + p[0] * (w + gap), pad + p[1] * (w + gap), w, w, w * 0.2); g.fill(); });
  return c.toDataURL('image/png');
}
function quickAddFocus() { closeModal(); const i = $('#qaInput'); i.focus(); i.select(); }

// ====================== ticker ======================
const notified = new Set();
function tick() {
  if (!S.ready) return;
  onNewDay(); rollRoutines();
  const n = now(); const st = settings();
  if (st.notifyStart) tasksArr().forEach(t => {
    if (t.status !== 'scheduled' || !t.scheduledStart || notified.has(t.id + t.scheduledStart)) return;
    const s = L.parseLocal(t.scheduledStart);
    if (s <= n && n - s < 90000) { notified.add(t.id + t.scheduledStart); Desk.notify('מתחיל עכשיו: ' + t.title + ' (' + fmtDur(t.durationMin) + ')'); }
  });
  Desk.trayUpdate();
  if (S.view === 'day' && S.day === today()) scheduleRender();
}

// ====================== UI helpers ======================
function go(v) { S.view = v; if (location.hash.slice(1) !== v) history.replaceState(null, '', '#' + v); Sync.rewatch(); scheduleRender(); $('#main').focus({ preventScroll: true }); }
function banner(text) { const b = $('#banner'); b.hidden = !text; b.textContent = text; }
function toast(text, actions) {
  if (!text) return;
  const el = document.createElement('div'); el.className = 'toast';
  const sp = document.createElement('span'); sp.textContent = text; el.appendChild(sp);
  (actions || []).forEach(a => { const b = document.createElement('button'); b.textContent = a.t; b.onclick = () => { el.remove(); a.f(); }; el.appendChild(b); });
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), actions && actions.length ? 5000 : 3000);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
}
function visibleTaskIds() { return $$('#main [data-task]').map(e => e.dataset.task); }
function selectRel(d) { const ids = visibleTaskIds(); if (!ids.length) return; let i = ids.indexOf(S.sel); i = i < 0 ? 0 : Math.max(0, Math.min(ids.length - 1, i + d)); S.sel = ids[i]; scheduleRender(); requestAnimationFrame(() => { const el = $('[data-task="' + S.sel + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); }); }
function nextFreeSlotAhead(dayStr, dur) {
  for (let i = 0; i < 7; i++) { const s = nextFreeSlot(L.dstr(L.addDays(L.parseLocal(dayStr + 'T00:00'), i)), dur); if (s) return s; }
  return null;
}
function nextFreeSlot(dayStr, dur) {
  const plan = L.suggestPlan(dayStr, [{ id: '__x', status: 'backlog', important: true, urgent: true, durationMin: dur }].concat(tasksArr().filter(t => t.scheduledStart)), allEvents(), settings().work, now(), { buffer: 0 });
  const p = plan.find(x => x.taskId === '__x'); return p ? p.start : null;
}

// ====================== events ======================
$('#qa').addEventListener('submit', e => {
  e.preventDefault(); const i = $('#qaInput'); const v = i.value.trim(); if (!v) return;
  const id = addFromText(v); if (id) { i.value = ''; $('#qaChips').innerHTML = ''; }
});
$('#qaInput').addEventListener('input', e => {
  const p = L.parseQuickAdd(e.target.value, now());
  const lab = { list: v => '#' + v, tag: v => '@' + v, q: v => QNAMES[v], date: v => fmtDate(v), time: v => v, dur: v => fmtDur(v), deadline: v => 'יעד ' + fmtDate(v), rec: v => '↻ ' + ({ daily: 'יומי', weekly: 'שבועי', monthly: 'חודשי' })[v.freq] + (v.interval > 1 ? ' ×' + v.interval : '') };
  $('#qaChips').innerHTML = e.target.value.trim() ? p.chips.map(c => '<span class="chip ' + (c.k === 'q' ? 'q' + c.v : '') + '">' + esc(lab[c.k](c.v)) + '</span>').join('') : '';
});
$('#qaInput').addEventListener('keydown', e => { if (e.key === 'Escape') { e.target.value = ''; $('#qaChips').innerHTML = ''; e.target.blur(); if (Desk.d && Desk.d.window && !document.hasFocus()) Desk.hide(); } });
$('#nav').addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) go(b.dataset.view); });
window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (v && v !== S.view) { S.view = v; scheduleRender(); } });

document.addEventListener('click', e => {
  const pal = e.target.closest('[data-pal]'); if (pal) return palRun(+pal.dataset.pal);
  const sd = e.target.closest('[data-setdur]'); if (sd) { const f = sd.closest('form'); f.durationMin.value = sd.dataset.setdur; return; }
  if (e.target === $('#modal')) return closeModal();
  const a = e.target.closest('[data-act]'); if (!a) { const tk = e.target.closest('[data-task],[data-block]'); if (tk) { S.sel = tk.dataset.task || tk.dataset.block; scheduleRender(); } return; }
  const id = a.dataset.id, act = a.dataset.act;
  if (a.tagName === 'A') e.preventDefault();
  const acts = {
    done: () => toggleDone(id), edit: () => openEditor(id), dur: () => setDuration(id, +a.dataset.d), setq: () => setQuadrant(id, +a.dataset.q),
    tobank: () => upd(id, { status: 'backlog' }, 'הועבר לבנק'), archive: () => { archive(id); if (modalOpen()) closeModal(); },
    delete: () => { const t = S.tasks[id]; if (!t) return; closeModal(); tx('נמחקה: ' + t.title, api => api.del('tasks', id)); },
    unschedule: () => { unschedule(id); closeModal(); }, 'focus-task': () => startFocus(id),
    palette, help, close: closeModal, 'sync-now': () => Sync.now(), 'to-tray': () => Desk.hide(),
    install: async () => { const d = Desk.d; if (!d) return; const r = await (a.dataset.state === 'installed' ? d.install.open() : d.install.request()).catch(() => 'failed'); if (r === 'failed' || r === 'unavailable') toast('ההתקנה לא זמינה כאן. פתח את הארטיפקט באפליקציית Claude לדסקטופ.'); },
    'day-prev': () => { S.day = L.dstr(L.addDays(L.parseLocal(S.day), -1)); S.ghost = null; Sync.rewatch(); scheduleRender(); },
    'day-next': () => { S.day = L.dstr(L.addDays(L.parseLocal(S.day), 1)); S.ghost = null; Sync.rewatch(); scheduleRender(); },
    'day-today': () => { S.day = today(); Sync.rewatch(); scheduleRender(); },
    'week-prev': () => { S.day = L.dstr(L.addDays(L.parseLocal(S.day), -7)); Sync.rewatch(); scheduleRender(); },
    'week-next': () => { S.day = L.dstr(L.addDays(L.parseLocal(S.day), 7)); Sync.rewatch(); scheduleRender(); },
    goday: () => { S.day = a.dataset.d; go('day'); },
    suggest, 'ghost-accept': acceptGhost, 'ghost-cancel': () => { S.ghost = null; scheduleRender(); },
    morning: () => morning(true), shutdown, 'morning-plan': () => { closeModal(); S.day = today(); go('day'); },
    schednext: () => { const t = S.tasks[id]; const s = t && nextFreeSlotAhead(today(), t.durationMin || 30); if (s) { schedule(id, s); closeModal(); morning(true); } else toast('אין חלון פנוי בשבוע הקרוב'); },
    'sd-tomorrow': () => { const t = S.tasks[id]; schedule(id, L.dstr(L.addDays(L.parseLocal(t.scheduledStart), 1)) + t.scheduledStart.slice(10)); shutdown(); },
    'sd-bank': () => { unschedule(id); shutdown(); }, 'sd-done': () => { toggleDone(id); shutdown(); }, 'sd-archive': () => { archive(id); shutdown(); },
    cat: () => { S.catSel = a.dataset.c; scheduleRender(); },
    renamelist: () => { const l = S.lists[id]; openModal('<form data-form="renamelist" data-id="' + id + '"><h3>שינוי שם</h3><input name="n" value="' + esc(l.name) + '" autofocus><button class="pri">שמירה</button></form>'); },
    mergelist: () => { const others = Object.values(S.lists).filter(l => l.id !== id && !l.archived); openModal('<form data-form="mergelist" data-id="' + id + '"><h3>מיזוג "' + esc(S.lists[id].name) + '" לתוך:</h3><select name="to">' + others.map(l => '<option value="' + l.id + '">' + esc(l.name) + '</option>').join('') + '</select> <button class="pri">מיזוג</button></form>'); },
    archivelist: () => { const l = S.lists[id]; tx('רשימה בארכיון: ' + l.name, api => api.put('lists', Object.assign(clone(l), { archived: true }))); S.catSel = 'all'; },
    deltag: () => { const tg = S.tags[id]; tx('תגית נמחקה: ' + tg.name, api => { tasksArr().filter(t => (t.tagIds || []).includes(id)).forEach(t => api.put('tasks', Object.assign(clone(t), { tagIds: t.tagIds.filter(x => x !== id) }))); api.del('tags', id); }); S.catSel = 'all'; },
    rplus: () => { const r = S.routines[id]; tx('+1 ' + r.title, api => api.put('routines', Object.assign(clone(r), { count: (r.count || 0) + 1 })), { quiet: true }); if ((r.count || 0) + 1 === r.target) toast('יעד ' + r.title + ' הושג לתקופה הזו'); },
    rminus: () => { const r = S.routines[id]; tx('−1 ' + r.title, api => api.put('routines', Object.assign(clone(r), { count: Math.max(0, (r.count || 0) - 1) })), { quiet: true }); },
    editroutine: () => { const r = S.routines[id]; openModal('<form data-form="editroutine" data-id="' + id + '"><h3>עריכת שגרה</h3><div class="form" style="grid-template-columns:90px 1fr"><label>שם</label><input name="title" value="' + esc(r.title) + '"><label>יעד</label><input name="target" type="number" min="1" value="' + r.target + '"><label>יחידה</label><input name="unit" value="' + esc(r.unit || '') + '"></div><div class="row" style="margin-top:10px"><button class="pri">שמירה</button><span class="spacer"></span><button type="button" class="danger" data-act="delroutine" data-id="' + id + '">מחיקה</button></div></form>'); },
    delroutine: () => { const r = S.routines[id]; closeModal(); tx('שגרה נמחקה: ' + r.title, api => api.del('routines', id)); },
    'cal-load': () => Sync.loadCalendars(), 'sync-pause': () => saveSettings({ cal: Object.assign({}, settings().cal, { paused: !settings().cal.paused }) }),
    'desk-perms': () => Desk.request(), 'desk-manage': () => Desk.d && Desk.d.permissions ? Desk.d.permissions.manage().then(() => Desk.init()).catch(() => {}) : toast('זמין רק באפליקציה המותקנת'),
    export: async () => { const all = { app: 'mesima', schemaVersion: SCHEMA, exportedAt: new Date().toISOString() }; ['tasks', 'lists', 'tags', 'routines', 'focuslog', 'meta'].forEach(c => { all[c] = S[c]; }); try { await navigator.clipboard.writeText(JSON.stringify(all)); toast('הגיבוי הועתק. הדבק אותו לקובץ טקסט ושמור.'); } catch (err) { openModal('<h3>העתק ידנית</h3><textarea style="min-height:300px">' + esc(JSON.stringify(all)) + '</textarea>'); } },
    import: () => openModal('<form data-form="import"><h3>ייבוא גיבוי</h3><p class="small muted">הדבק JSON שהועתק מ"העתק גיבוי". פריטים עם אותו מזהה יוחלפו; שום דבר לא יימחק.</p><textarea name="j" style="min-height:200px" autofocus></textarea><button class="pri">ייבוא</button></form>'),
    debug: () => go('debug'),
    'f-pause': () => { if (F.paused) { F.end += Date.now() - F.paused; F.paused = 0; } else F.paused = Date.now(); focusTick(); },
    'f-plus': () => { F.end += 5 * 60000; if (F.paused && F.end <= F.paused) F.paused = 0; if (F.paused) { F.end = F.paused + 5 * 60000; } focusTick(); },
    'f-done': () => stopFocus(true), 'f-stop': () => { logFocus(false); stopFocus(false); }
  };
  if (acts[act]) acts[act]();
});
document.addEventListener('change', e => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  const id = a.dataset.id;
  if (a.dataset.act === 'setlist') { const t = S.tasks[id]; tx('רשימה עודכנה', api => api.put('tasks', Object.assign(clone(t), { listId: a.value || null, status: t.status === 'inbox' ? 'backlog' : t.status }))); }
  if (a.dataset.act === 'listcolor') { const l = S.lists[id]; tx('צבע עודכן', api => api.put('lists', Object.assign(clone(l), { color: a.value })), { quiet: true }); }
  if (a.dataset.act === 'pomo') saveSettings({ pomodoro: a.checked });
  if (a.dataset.act === 'notifystart') saveSettings({ notifyStart: a.checked });
});
document.addEventListener('input', e => { if (e.target.id === 'catSearch') { S.search = e.target.value; clearTimeout(window.__cs); window.__cs = setTimeout(() => { const pos = e.target.selectionStart; e.target.blur(); render(); const n = $('#catSearch'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }, 250); } if (e.target.id === 'palIn') { palSel = 0; palFill(e.target.value); } });
document.addEventListener('submit', e => {
  const f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault();
  const fd = new FormData(f), k = f.dataset.form, id = f.dataset.id;
  if (k === 'edit') return saveEditor(f);
  if (k === 'newlist') { const n = String(fd.get('n') || '').trim(); if (n) tx('רשימה נוספה: ' + n, api => { S.catSel = ensureList(api, n); }); return; }
  if (k === 'renamelist') { const l = S.lists[id]; tx('שם עודכן', api => api.put('lists', Object.assign(clone(l), { name: String(fd.get('n')).trim() || l.name }))); return closeModal(); }
  if (k === 'mergelist') { const to = fd.get('to'); const l = S.lists[id]; tx('מוזג: ' + l.name, api => { tasksArr().filter(t => t.listId === id).forEach(t => api.put('tasks', Object.assign(clone(t), { listId: to }))); api.put('lists', Object.assign(clone(l), { archived: true })); }); S.catSel = to; return closeModal(); }
  if (k === 'newroutine') { const r = { id: L.uid(), title: String(fd.get('title')).trim(), target: Math.max(1, +fd.get('target') || 1), unit: String(fd.get('unit') || ''), period: fd.get('period'), every: Math.max(1, +fd.get('every') || 1), count: 0, history: [], order: Object.keys(S.routines).length, createdAt: Date.now() }; if (!r.title) return; tx('שגרה נוספה: ' + r.title, api => api.put('routines', L.rollRoutine(r, now()))); return; }
  if (k === 'editroutine') { const r = S.routines[id]; tx('שגרה עודכנה', api => api.put('routines', Object.assign(clone(r), { title: String(fd.get('title')).trim() || r.title, target: Math.max(1, +fd.get('target') || r.target), unit: String(fd.get('unit') || '') }))); return closeModal(); }
  if (k === 'work') return saveSettings({ workChosen: true, work: { start: fd.get('start') || '07:00', end: fd.get('end') || '21:00' }, hourHeight: Math.max(32, Math.min(120, +fd.get('hh') || 48)) });
  if (k === 'reminders') { saveSettings({ reminders: { byDefault: !!fd.get('byDefault'), minutes: Math.max(0, Math.min(1440, Math.round(+fd.get('minutes') || 0))) } }, 'התזכורות עודכנו'); setTimeout(() => tasksArr().forEach(t => Sync.markDirty(t.id)), 0); return; }
  if (k === 'cal') { const c = Object.assign({}, settings().cal, { tasksCalendarId: fd.get('tasks') || '', readCalendarIds: fd.getAll('read'), enabled: !!fd.get('enabled') }); if (c.enabled && !c.tasksCalendarId) return toast('בחר יומן משימות'); saveSettings({ cal: c }, 'הגדרות יומן נשמרו'); Sync.rangeKey = ''; Sync.status = c.enabled ? 'idle' : 'off'; Sync.rewatch(); if (c.enabled) tasksArr().forEach(t => Sync.markDirty(t.id)); Sync.loop(); return; }
  if (k === 'hotkeys') { const hk = { quickAdd: String(fd.get('quickAdd')).trim(), focus: String(fd.get('focus')).trim(), today: String(fd.get('today')).trim() }; const bad = Object.values(hk).map(a => a && L.validAccelerator(a, Desk.platform || 'win32')).filter(Boolean); if (bad.length) return toast(bad[0]); const vals = Object.values(hk).filter(Boolean); if (new Set(vals).size !== vals.length) return toast('שני קיצורים זהים'); saveSettings({ hotkeys: hk }, 'קיצורים נשמרו'); setTimeout(() => Desk.registerAll(), 50); return; }
  if (k === 'import') { try { const j = JSON.parse(fd.get('j')); if (j.app !== 'mesima') throw new Error('not a backup'); let n = 0; tx('ייבוא גיבוי', api => { ['tasks', 'lists', 'tags', 'routines', 'focuslog'].forEach(c => Object.values(j[c] || {}).forEach(o => { if (o && o.id) { api.put(c, o); n++; } })); }); toast('יובאו ' + n + ' פריטים'); closeModal(); } catch (err) { toast('JSON לא תקין: ' + err.message); } }
});
// subtask add on Enter inside editor
document.addEventListener('keydown', e => { if (e.target.name === 'subnew' && e.key === 'Enter') { e.preventDefault(); saveEditor(e.target.closest('form')); } }, true);

// keyboard
let gPending = 0;
document.addEventListener('keydown', e => {
  const tag = (e.target.tagName || ''), typing = /INPUT|TEXTAREA|SELECT/.test(tag) || e.target.isContentEditable;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key === 'k' || e.key === 'K' || e.code === 'KeyK')) { e.preventDefault(); return modalOpen() ? closeModal() : palette(); }
  if (e.key === 'Escape') { if (!$('#focus').hidden) { logFocus(false); return stopFocus(false); } if (modalOpen()) return closeModal(); if (S.ghost) { S.ghost = null; return scheduleRender(); } S.sel = null; return scheduleRender(); }
  if (modalOpen() && $('#palIn')) {
    if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palItems.length - 1, palSel + 1); palFill($('#palIn').value); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(0, palSel - 1); palFill($('#palIn').value); }
    else if (e.key === 'Enter') { e.preventDefault(); palRun(palSel); }
    return;
  }
  if (mod && (e.code === 'KeyZ')) { if (typing) return; e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && e.code === 'KeyY') { if (typing) return; e.preventDefault(); return redo(); }
  if (typing || modalOpen() || mod || e.altKey) return;
  if (!$('#focus').hidden) { if (e.code === 'Space') { e.preventDefault(); $('[data-act="f-pause"]').click(); } return; }
  const k = e.key, code = e.code;
  if (gPending && Date.now() - gPending < 1200) {
    gPending = 0;
    const m = { KeyT: 'day', KeyW: 'week', KeyI: 'inbox', KeyE: 'matrix', KeyC: 'cats', KeyR: 'routines', KeyS: 'settings', KeyD: 'day' };
    if (m[code]) { e.preventDefault(); if (code === 'KeyT') S.day = today(); return go(m[code]); }
  }
  if (code === 'KeyG') { gPending = Date.now(); return; }
  if (code === 'KeyN') { e.preventDefault(); return quickAddFocus(); }
  if (k === '/') { e.preventDefault(); return palette(); }
  if (k === '?') { e.preventDefault(); return help(); }
  if (k === 'ArrowDown' || code === 'KeyJ') { e.preventDefault(); return selectRel(1); }
  if (k === 'ArrowUp' || code === 'KeyK') { e.preventDefault(); return selectRel(-1); }
  const id = S.sel && S.tasks[S.sel] ? S.sel : null;
  if (S.view === 'day' && !id) { if (k === 'ArrowRight') return $('[data-act="day-prev"]').click(); if (k === 'ArrowLeft') return $('[data-act="day-next"]').click(); }
  if (!id && code === 'KeyF') return startFocus(currentTaskId());
  if (!id) return;
  const t = S.tasks[id];
  if (code === 'Space') { e.preventDefault(); return toggleDone(id); }
  if (k === 'Enter' || code === 'KeyE') { e.preventDefault(); return openEditor(id); }
  if (/^[1-4]$/.test(k)) return setQuadrant(id, +k);
  if (code === 'BracketLeft') return setDuration(id, (t.durationMin || 30) - 15);
  if (code === 'BracketRight') return setDuration(id, (t.durationMin || 30) + 15);
  if (code === 'KeyF') return startFocus(id);
  if (code === 'KeyU') return unschedule(id);
  if (code === 'KeyL') return toggleLocal(id);
  if (code === 'KeyS') { const s = nextFreeSlotAhead(S.view === 'day' && S.day > today() ? S.day : today(), t.durationMin || 30); return s ? schedule(id, s) : toast('אין חלון פנוי בשבוע הקרוב'); }
  if (k === 'Delete' || k === 'Backspace') return archive(id);
});

// ====================== drag and drop ======================
let dragId = null;
document.addEventListener('dragstart', e => { const el = e.target.closest && e.target.closest('[data-task]'); if (!el) return; dragId = el.dataset.task; e.dataTransfer.setData('text/plain', dragId); e.dataTransfer.effectAllowed = 'move'; });
document.addEventListener('dragend', () => { dragId = null; $$('.over,.over-drop').forEach(x => x.classList.remove('over', 'over-drop')); const p = $('.droppreview'); if (p) p.remove(); });
function minuteFromY(clientY) {
  const hrs = $('#hours'); const r = hrs.getBoundingClientRect(); const hh = settings().hourHeight;
  let m = Math.round(((clientY - r.top) / hh * 60) / SNAP) * SNAP + HOUR_START * 60;
  return Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - SNAP, m));
}
const minToStr = (day, m) => day + 'T' + L.pad(Math.floor(m / 60)) + ':' + L.pad(m % 60);
document.addEventListener('dragover', e => {
  if (!dragId) return;
  const hrs = e.target.closest && e.target.closest('#hours');
  const quad = e.target.closest && e.target.closest('[data-quad]');
  const bank = e.target.closest && e.target.closest('#bankDrop');
  const wcol = e.target.closest && e.target.closest('[data-wday]');
  if (hrs || quad || bank || wcol) e.preventDefault();
  $$('.over,.over-drop').forEach(x => x.classList.remove('over', 'over-drop'));
  if (quad) quad.classList.add('over'); if (bank) bank.classList.add('over'); if (wcol) wcol.classList.add('over-drop');
  if (hrs) {
    const m = minuteFromY(e.clientY), t = S.tasks[dragId], hh = settings().hourHeight;
    let p = $('.droppreview'); if (!p) { p = document.createElement('div'); p.className = 'droppreview'; hrs.appendChild(p); }
    p.style.top = ((m / 60 - HOUR_START) * hh) + 'px'; p.style.height = ((t.durationMin || 30) / 60 * hh) + 'px';
    p.textContent = L.pad(Math.floor(m / 60)) + ':' + L.pad(m % 60);
  } else { const p = $('.droppreview'); if (p) p.remove(); }
});
document.addEventListener('drop', e => {
  if (!dragId) return; e.preventDefault();
  const id = dragId; dragId = null;
  const hrs = e.target.closest('#hours'), quad = e.target.closest('[data-quad]'), bank = e.target.closest('#bankDrop'), wcol = e.target.closest('[data-wday]');
  const p = $('.droppreview'); if (p) p.remove();
  if (hrs) return schedule(id, minToStr(S.day, minuteFromY(e.clientY)));
  if (quad) return setQuadrant(id, +quad.dataset.quad);
  if (wcol) { const t = S.tasks[id]; const ds = wcol.dataset.wday; const time = t.scheduledStart ? t.scheduledStart.slice(11, 16) : null; const s = time ? ds + 'T' + time : nextFreeSlot(ds, t.durationMin || 30); return s ? schedule(id, s) : toast('אין חלון פנוי ביום הזה'); }
  if (bank) { const t = S.tasks[id]; if (t && t.scheduledStart) unschedule(id); }
});
// pointer move/resize for blocks on the grid
let pd = null;
document.addEventListener('pointerdown', e => {
  const rs = e.target.closest('[data-resize]'); const blk = e.target.closest('[data-block]');
  if (!rs && !blk) return;
  if (e.button !== 0) return;
  const id = rs ? rs.dataset.resize : blk.dataset.block; const t = S.tasks[id]; if (!t) return;
  pd = { id, mode: rs ? 'resize' : 'move', y0: e.clientY, el: blk || rs.parentElement, startMin: (() => { const s = L.parseLocal(t.scheduledStart); return s.getHours() * 60 + s.getMinutes(); })(), dur: t.durationMin || 30, moved: false, offMin: 0 };
  pd.offMin = minuteFromY(e.clientY) - pd.startMin;
  pd.el.setPointerCapture(e.pointerId); e.preventDefault();
});
document.addEventListener('pointermove', e => {
  if (!pd) return; const hh = settings().hourHeight;
  const dy = e.clientY - pd.y0; if (Math.abs(dy) > 3) pd.moved = true; if (!pd.moved) return;
  if (pd.mode === 'resize') { pd.newDur = Math.max(15, Math.round((pd.dur + dy / hh * 60) / SNAP) * SNAP); pd.el.style.height = (pd.newDur / 60 * hh) + 'px'; }
  else {
    const bank = $('#bankDrop'); const br = bank && bank.getBoundingClientRect();
    pd.toBank = !!(br && e.clientX >= br.left && e.clientX <= br.right && e.clientY >= br.top && e.clientY <= br.bottom);
    if (bank) bank.classList.toggle('over', pd.toBank);
    pd.newStart = Math.max(HOUR_START * 60, Math.min(HOUR_END * 60 - SNAP, minuteFromY(e.clientY) - pd.offMin)); pd.newStart = Math.round(pd.newStart / SNAP) * SNAP; pd.el.style.top = ((pd.newStart / 60 - HOUR_START) * hh) + 'px';
  }
});
document.addEventListener('pointerup', () => {
  if (!pd) return; const p = pd; pd = null;
  const bank = $('#bankDrop'); if (bank) bank.classList.remove('over');
  if (!p.moved) { S.sel = p.id; scheduleRender(); return; }
  if (p.mode === 'resize') { if (p.newDur && p.newDur !== p.dur) setDuration(p.id, p.newDur); else scheduleRender(); }
  else if (p.toBank) unschedule(p.id);
  else if (p.newStart != null && p.newStart !== p.startMin) schedule(p.id, minToStr(S.day, p.newStart)); else scheduleRender();
});
document.addEventListener('dblclick', e => { const b = e.target.closest('[data-block],[data-task]'); if (b) openEditor(b.dataset.block || b.dataset.task); });

// ====================== boot ======================
function onReady() {
  if (S.ready) return; S.ready = true;
  Store.flushAll();
  const st = S.meta.settings && S.meta.settings.v;
  if (st && st.schemaVersion !== SCHEMA) { /* migrations go here */ tx('', api => api.put('meta', { id: 'settings', v: Object.assign({}, st, { schemaVersion: SCHEMA }) }), { noUndo: true }); }
  onNewDay(); rollRoutines(); scheduleRender();
  Object.keys(S.tasks).forEach(id => Sync.markDirty(id));
  Sync.loop();
}
(async function boot() {
  const h = location.hash.slice(1); if (h) S.view = h;
  render();
  if (typeof claude === 'undefined' || !claude.use) { await Store.init(); render(); setInterval(tick, 30000); return; }
  await Store.init();
  render();
  Sync.init(); Desk.init();
  setInterval(tick, 30000);
})();
window.__mesima = { S, L, Store, Sync, Desk, tx, addFromText, render };
}
