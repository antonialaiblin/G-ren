const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

let state = null;
let token = store.get('goeren-session');   // Anmelde-Sitzung, bleibt auf dem Handy gespeichert
let account = null;                         // { username, person }
let authView = 'start';                     // start | login | register

async function api(path, body) {
  const headers = token ? { 'x-session': token } : {};
  const res = await fetch(path, body
    ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }
    : { cache: 'no-store', headers });
  const data = await res.json().catch(() => ({}));
  if (data.auth) { setSession(null); }
  if (!res.ok) throw new Error(data.error || 'Etwas ist schiefgelaufen.');
  return data;
}

function setSession(t, acc = null) {
  token = t;
  account = t ? acc : null;
  store.set('goeren-session', t);
}

async function load() {
  try {
    state = await api('/api/state');
    $('load-error').hidden = true;
  } catch {
    $('load-error').hidden = false;
    return;
  }
  account = state.account;
  if (!account && token) setSession(null);
  render();
}

// ---------- Anzeige ----------
function show(id) {
  for (const s of ['auth-start', 'login-form', 'register-form', 'auth-pick', 'bday-form']) $(s).hidden = s !== id;
}

function render() {
  const opened = new Set(state.opened);
  const claimed = new Set(state.claimed);

  // Fortschritt: wer hat schon nachgeschaut? (Gören und Gäste, die mitwichteln)
  const wl = state.wichtlers?.length ? state.wichtlers : state.names;
  const n = wl.filter(x => opened.has(x)).length, total = wl.length;
  $('bar').style.width = (n / total * 100) + '%';
  $('status-line').textContent = n === total
    ? 'Alle haben ihren Wichtel gesehen. Frohes Shoppen!'
    : `${n} von ${total} haben schon nachgeschaut. Noch offen: ${wl.filter(x => !opened.has(x)).map(displayName).join(', ')}.`;
  // Leiste unten (Übersicht / Kalender) gibt es erst, wenn man angemeldet ist und weiß, wer man ist
  // Erst rein, wenn man weiß, wer man ist, und den Geburtstag eingetragen hat
  const guest = !!account?.guest;   // Gast mit Einladungslink: sieht nur, was erlaubt ist
  const needBday = !guest && !!(account && account.person && !state.people?.[account.person]?.birthday);
  const inside = !!(account && account.person) && !needBday;
  // Wichteln gibt es bis einschließlich Friendsmas (12.12.), danach verschwindet der Brief
  const wichtelOn = inside && !(state.friendsmas && isoDay(new Date()) > state.friendsmas)
    && (!guest || (mayG('wichteln') && (state.wichtlers || []).includes(account.person)));
  const revealing = !$('reveal').hidden;
  $('status').hidden = !wichtelOn;
  $('foot').hidden = !wichtelOn;
  $('tabbar').hidden = !inside;
  $('settings').hidden = !inside;
  $('wichtel').hidden = !wichtelOn || revealing;
  const openSt = inside && !guest && (state.finds || []).find(f => f.kind === 'stammtisch' && !f.done);
  $('tisch-box').hidden = !openSt || revealing;
  if (openSt) renderTisch(openSt);
  $('polls-box').hidden = !inside || revealing;
  if (inside) { renderPolls(); renderForms(); }
  $('bucket-box').hidden = !inside || revealing;
  if (inside) renderBucket();
  if (inside) applyHome(revealing);
  else { $('home-edit-wrap').hidden = true; $('home-edit').hidden = true; $('next-box').hidden = true; $('bell-box').hidden = true; }
  document.body.classList.toggle('tabs', inside);
  let tab = !inside ? 'home' : location.hash === '#kalender' ? 'cal' : location.hash === '#chat' ? 'chat' : location.hash === '#einstellungen' ? 'set' : 'home';
  if ((tab === 'cal' && !mayG('kalender')) || (tab === 'chat' && !mayG('chat'))) tab = 'home';
  document.querySelector('.tabbar [data-tab="cal"]').hidden = !mayG('kalender');
  document.querySelector('.tabbar [data-tab="chat"]').hidden = !mayG('chat');
  document.querySelectorAll('.member-only').forEach(x => { x.hidden = guest; });
  for (const id of ['poll-new', 'form-new', 'chat-new']) $(id).hidden = guest;
  document.querySelector('[data-ev-mode="find"]').hidden = guest;
  showTab(tab);
  // Auf der Übersicht steht das große Logo, da braucht es die Kopfzeile nicht
  document.body.classList.toggle('home-in', inside);
  if (inside) { renderSettings(); renderChats(); }
  if (tab !== 'chat' && openChat) leaveChat();
  if (inside) renderCal();
  $('admin-box').hidden = !(inside && state.isAdmin);
  $('guest-box').hidden = !(inside && state.isAdmin);
  if (inside && state.isAdmin) { loadAccounts(); loadGuests(); }

  if (!$('reveal').hidden) return;

  if (!account) {
    // Nicht angemeldet: Willkommen, Anmelden oder Registrieren
    $('ready').hidden = true;
    $('auth').hidden = false;
    show(authView === 'login' ? 'login-form' : authView === 'register' ? 'register-form' : 'auth-start');
  } else if (needBday) {
    // Einmalig: Geburtstag eintragen
    $('ready').hidden = true;
    $('auth').hidden = false;
    show('bday-form');
  } else if (!account.person) {
    // Angemeldet, aber noch keine Person gewählt
    $('ready').hidden = true;
    $('auth').hidden = false;
    show('auth-pick');
    const box = $('people');
    box.innerHTML = '';
    for (const name of state.names) {
      const b = document.createElement('button');
      b.type = 'button';
      const taken = claimed.has(name);
      if (taken) { b.className = 'taken'; b.disabled = true; }
      b.innerHTML = '<span class="nm"></span>' + (taken ? '<span class="seen">vergeben</span>' : '');
      b.querySelector('.nm').textContent = name;
      b.onclick = () => claim(name);
      box.appendChild(b);
    }
  } else {
    // Alles klar: Übersicht
    const me = account.person;
    const first = !opened.has(me);
    const shown = account.display || me;
    $('auth').hidden = true;
    $('ready').hidden = false;
    $('ready-error').hidden = true;
    $('ready-title').textContent = `Hallo ${shown}! 👋`;
    $('guest-hello').hidden = !guest;
    if (guest) $('guest-hello').textContent = `🎟️ Du bist als Gast bei den Gören. Du kannst hier: ${account.areas.map(a => GUEST_AREA_SHORT[a]).join(', ')}.`;
    setAvatar($('hello-avatar'), me);
    $('hello-avatar').hidden = !state.people[me]?.avatar;
    $('addr-name').textContent = shown;
    $('addr-name2').textContent = shown;
    $('ready-hint').textContent = first
      ? 'Dein Brief ist da! Tipp drauf und schau, wen du beschenkst.'
      : 'Tipp auf den Brief, um ihn noch mal zu öffnen und deine Wünsche zu ändern.';
    $('open-go').classList.toggle('new', first);
    // Nächster Termin aus dem Kalender
    const today = isoDay(new Date());
    const next = allEvents().find(e => (e.end || e.day) >= today);
    const waiting = (state.finds || []).filter(f => !f.done && !f.answers[me]).length;
    $('find-hint').hidden = !waiting || !mayG('kalender');
    if (waiting) {
      $('find-hint').innerHTML = '🗳️ <b></b> <a href="#kalender">Abstimmen</a>';
      $('find-hint').querySelector('b').textContent = waiting === 1
        ? 'Eine Terminabstimmung wartet auf dich.' : `${waiting} Terminabstimmungen warten auf dich.`;
    }
    $('next-ev').hidden = !next || !mayG('kalender');
    if (next) {
      const [, mm, dd] = next.day.split('-').map(Number);
      $('next-ev').innerHTML = '📅 Nächster Termin: <b></b> <a href="#kalender">Kalender</a>';
      $('next-ev').querySelector('b').textContent = `${dd}.${mm}. ${next.title}`;
    }
  }
}

// Darf ich das? Gören dürfen alles, Gäste nur die Bereiche, die die Admin erlaubt hat
const mayG = (area) => !account?.guest || (account.areas || []).includes(area);
const GUEST_AREAS = [
  ['wichteln', '🎄 Wichteln', 'mitwichteln: Brief öffnen und Wünsche eintragen'],
  ['kalender', '📅 Kalender', 'Termine sehen, eintragen und abstimmen'],
  ['umfragen', '📊 Umfragen', 'bei Umfragen abstimmen und Fragebögen ausfüllen'],
  ['chat', '💬 Gören-Chat', 'im großen Chat mitlesen und schreiben'],
];
const GUEST_AREA_SHORT = { wichteln: 'wichteln', kalender: 'den Kalender sehen', umfragen: 'bei Umfragen mitmachen', chat: 'im Gören-Chat schreiben' };

// ---------- Seiten (Tabs) ----------
function showTab(name) {
  $('tab-home').hidden = name !== 'home';
  $('tab-cal').hidden = name !== 'cal';
  $('tab-chat').hidden = name !== 'chat';
  $('tab-set').hidden = name !== 'set';
  document.querySelectorAll('.tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === name));
}
window.addEventListener('hashchange', () => { if (state) { render(); window.scrollTo(0, 0); } });

// ---------- Accounts verwalten (nur Admin) ----------
async function loadAccounts(r) {
  try { r = r || await api('/api/admin/accounts', {}); } catch (e2) { err('admin-error', e2.message); return; }
  err('admin-error', '');
  const list = $('acct-list');
  list.innerHTML = '';
  for (const a of r.accounts) {
    const li = document.createElement('li');
    li.innerHTML = '<div><span class="who"></span> <span class="user"></span></div>'
      + '<form class="pw-row"><input type="text" minlength="4" maxlength="100" placeholder="Neues Passwort" autocomplete="off" required>'
      + '<button type="submit">Setzen</button></form>';
    li.querySelector('.who').textContent = a.person || 'noch niemand gewählt';
    li.querySelector('.user').textContent = `Benutzername: ${a.username}`;
    if (a.forgot) {
      const f = document.createElement('span'); f.className = 'flag'; f.textContent = 'Passwort vergessen';
      li.querySelector('div').appendChild(f);
    }
    const form = li.querySelector('form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const pw = form.querySelector('input').value;
      try {
        const r2 = await api('/api/admin/password', { key: a.key, password: pw });
        await loadAccounts(r2);
        const okLi = [...$('acct-list').children].find(x => x.dataset.key === a.key);
        if (okLi) {
          const ok = document.createElement('p'); ok.className = 'ok';
          ok.textContent = `✓ Neues Passwort gesetzt. Sag ${a.person || a.username}: „${pw}“`;
          okLi.appendChild(ok);
        }
      } catch (e2) { err('admin-error', e2.message); }
    };
    li.dataset.key = a.key;
    list.appendChild(li);
  }
}

// ---------- Kalender ----------
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const pad = (n) => String(n).padStart(2, '0');
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
let calMonth = new Date(); calMonth.setDate(1);

// Kalender-Termine plus Geburtstage (jedes Jahr wieder)
function allEvents() {
  const out = [...(state.events || [])];
  const years = new Set([new Date().getFullYear(), new Date().getFullYear() + 1, calMonth.getFullYear()]);
  const today = isoDay(new Date());
  const inAYear = isoDay(new Date(Date.now() + 365 * 86400000));
  for (const [person, p] of Object.entries(state.people || {})) {
    if (!p.birthday) continue;
    for (const y of years) {
      const day = `${y}-${p.birthday}`;
      if (y !== calMonth.getFullYear() && (day < today || day > inAYear)) continue;
      const age = p.year ? ` (${y - p.year})` : '';
      out.push({ id: `bday-${person}-${y}`, day, title: `🎂 ${p.display || person}${age}`, by: null, bday: true });
    }
  }
  const seen = new Set();
  return out.filter(e => !seen.has(e.id) && seen.add(e.id)).sort((a, b) => a.day.localeCompare(b.day));
}

function renderCal() {
  const events = allEvents();
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  $('cal-title').textContent = `${MONTHS[m]} ${y}`;
  const grid = $('cal-grid');
  grid.innerHTML = '';
  for (const d of ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']) {
    const el = document.createElement('div'); el.className = 'dow'; el.textContent = d; grid.appendChild(el);
  }
  // Start am Montag vor dem 1. des Monats
  const start = new Date(y, m, 1);
  start.setDate(1 - ((start.getDay() + 6) % 7));
  const today = isoDay(new Date());
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i);
    if (i >= 35 && d.getMonth() !== m) break;
    const key = isoDay(d);
    const cell = document.createElement('div');
    cell.className = 'day' + (d.getMonth() !== m ? ' out' : '') + (key === today ? ' today' : '');
    cell.innerHTML = '<span class="n"></span>';
    cell.querySelector('.n').textContent = d.getDate();
    for (const ev of events.filter(e => e.day <= key && key <= (e.end || e.day))) {
      const p = document.createElement('span'); p.className = 'pill-ev' + (ev.bday ? ' bday' : ''); p.textContent = ev.title; p.title = ev.title;
      cell.appendChild(p);
    }
    cell.onclick = () => openEventForm(key);
    grid.appendChild(cell);
  }
  // Liste der nächsten Termine
  const list = $('ev-list');
  list.innerHTML = '';
  const inAYear = isoDay(new Date(Date.now() + 365 * 86400000));
  const upcoming = events.filter(e => (e.end || e.day) >= today && (!e.bday || e.day <= inAYear));
  for (const ev of upcoming) {
    const [yy, mm, dd] = ev.day.split('-').map(Number);
    const wd = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(yy, mm - 1, dd).getDay()];
    const li = document.createElement('li');
    li.innerHTML = '<span class="date"></span><span class="txt"><span class="t"></span><span class="by"></span></span>';
    li.querySelector('.date').textContent = ev.end ? `${dd}.${mm}.\nbis ${shortDay(ev.end)}` : `${wd}\n${dd}.${mm}.`;
    li.querySelector('.date').style.whiteSpace = 'pre-line';
    li.querySelector('.t').textContent = ev.title;
    li.querySelector('.by').textContent = ev.bday ? 'Geburtstag'
      : ev.auto ? 'jede Woche automatisch · Abstimmung kann ihn verschieben'
      : ev.who ? `dabei: ${ev.who.map(displayName).join(', ')}`
      : ev.by ? `eingetragen von ${displayName(ev.by)}` : 'per Abstimmung';
    if (ev.bday) li.classList.add('bday');
    if (ev.by === account.person || (ev.auto && !account.guest)) {
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'del'; del.textContent = '✕'; del.setAttribute('aria-label', 'Termin löschen');
      del.onclick = () => deleteEvent(ev.id);
      li.appendChild(del);
    }
    list.appendChild(li);
  }
  $('ev-empty').hidden = upcoming.length > 0;
  renderFinds();
}

const shortDay = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d}.${m}.`; };
const rangeText = (o) => {
  const [y, m, d] = o.day.split('-').map(Number);
  const wd = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(y, m - 1, d).getDay()];
  return o.end && o.end !== o.day ? `${shortDay(o.day)} bis ${shortDay(o.end)}` : `${wd} ${shortDay(o.day)}`;
};

// ---------- „Wann könnt ihr?“ ----------
// ---------- Stammtisch-Tisch auf der Übersicht ----------
function renderTisch(f) {
  const me = account.person;
  const picks = new Set(draftPicks[f.id] || f.answers[me] || []);
  const votes = f.options.map((_, i) => state.names.filter(n => (f.answers[n] || []).includes(i)));
  const best = Math.max(0, ...votes.map(v => v.length));
  const [, mm, dd] = f.week.split('-').map(Number);
  $('tisch-sub').textContent = `Wann nächste Woche (ab Mo ${dd}.${mm}.) und wer ist dabei? Tipp auf die Bierdeckel, an denen du kannst.`;
  // Stühle: wer schon abgestimmt hat, sitzt am Tisch
  const names = state.names;
  const half = Math.ceil(names.length / 2);
  for (const [id, list] of [['tisch-chairs-top', names.slice(0, half)], ['tisch-chairs-bottom', names.slice(half)]]) {
    const row = $(id); row.innerHTML = '';
    for (const n of list) {
      const ans = f.answers[n];
      const c = el('div', 'chair' + (ans ? (ans.length ? ' in' : ' out') : ' wait'));
      const av = el('span', 'avatar'); setAvatar(av, n);
      c.append(av, el('span', 'chair-name', displayName(n) + (ans ? (ans.length ? ' 🍺' : ' ✗') : ' …')));
      c.title = ans ? (ans.length ? 'hat abgestimmt' : 'kann nicht') : 'hat noch nicht abgestimmt';
      row.append(c);
    }
  }
  // Bierdeckel: ein Deckel pro Tag
  const box = $('tisch-coasters'); box.innerHTML = '';
  f.options.forEach((o, i) => {
    const [y, m, d] = o.day.split('-').map(Number);
    const wd = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(y, m - 1, d).getDay()];
    const b = el('button', 'coaster' + (picks.has(i) ? ' mine' : '') + (best >= 2 && votes[i].length === best ? ' lead' : ''));
    b.type = 'button';
    b.setAttribute('aria-pressed', picks.has(i) ? 'true' : 'false');
    b.append(el('span', 'c-wd', wd), el('span', 'c-date', `${d}.${m}.`),
      el('span', 'c-mugs', votes[i].length ? '🍺'.repeat(votes[i].length) : '·'));
    b.title = votes[i].length ? votes[i].map(displayName).join(', ') : 'noch niemand';
    b.onclick = () => {
      picks.has(i) ? picks.delete(i) : picks.add(i);
      draftPicks[f.id] = [...picks];
      renderTisch(f);
    };
    box.append(b);
  });
  const missing = names.filter(n => !f.answers[n]);
  const lead = best >= 2 ? f.options[votes.findIndex(v => v.length === best)] : null;
  $('tisch-status').textContent = [lead ? `⭐ Gerade vorne: ${rangeText(lead).replace(/\.$/, '')}` : '', missing.length ? `Fehlt noch: ${missing.map(displayName).join(', ')}` : ''].filter(Boolean).join('\n');
  const dirty = !!draftPicks[f.id];
  $('tisch-send').textContent = f.answers[me] && !dirty ? 'Abgestimmt ✓' : 'Bin dabei 🍺';
  $('tisch-send').disabled = !picks.size || (!!f.answers[me] && !dirty);
  const send = async (list) => {
    try {
      const r = await api('/api/finds/answer', { id: f.id, picks: list });
      delete draftPicks[f.id];
      state.finds = r.finds; state.events = r.events;
      renderCal(); render();
    } catch (e) { alert(e.message); }
  };
  $('tisch-send').onclick = () => send([...picks]);
  $('tisch-no').onclick = () => send([]);
}

// ---------- Eigene Übersicht ----------
// Neue Elemente für die Übersicht hier eintragen: id (kurz, ohne Leerzeichen), Element-id im HTML, Name.
// off: true = ist am Anfang ausgeblendet und man kann es sich dazuholen.
// fixed: kommt nur, wenn es gerade etwas zu zeigen gibt (z. B. Wichteln bis Friendsmas).
const WIDGETS = [
  { id: 'wichtel', el: 'wichtel', name: '🎄 Wichtel-Brief', note: 'bis Friendsmas' },
  { id: 'tisch', el: 'tisch-box', name: '🍻 Stammtisch-Tisch', note: 'wenn abgestimmt wird' },
  { id: 'glocke', el: 'bell-box', name: '🔔 Glocke' },
  { id: 'termine', el: 'next-box', name: '📅 Nächste Termine', off: true },
  { id: 'polls', el: 'polls-box', name: '📊 Umfragen' },
  { id: 'bucket', el: 'bucket-box', name: '📝 Bucket List' },
];
function homeLayout() {
  if (account?.guest) {
    const need = { wichtel: 'wichteln', polls: 'umfragen', termine: 'kalender' };
    return { order: WIDGETS.map(w => w.id), hidden: new Set(WIDGETS.filter(w => !need[w.id] || !mayG(need[w.id])).map(w => w.id)) };
  }
  const h = account?.home?.order?.length ? account.home : {};
  const known = WIDGETS.map(w => w.id);
  const order = (h.order || []).filter(id => known.includes(id));
  for (const id of known) if (!order.includes(id)) order.push(id);   // neue Elemente landen unten
  const hidden = new Set(h.order ? (h.hidden || []) : WIDGETS.filter(w => w.off).map(w => w.id));
  // Elemente, die es beim Speichern noch nicht gab, starten so wie vorgesehen
  if (h.order) for (const w of WIDGETS) if (w.off && !h.order.includes(w.id)) hidden.add(w.id);
  return { order, hidden };
}
function applyHome(revealing) {
  const { order, hidden } = homeLayout();
  const box = $('home-widgets');
  for (const id of order) {
    const w = WIDGETS.find(x => x.id === id);
    const node = $(w.el);
    box.append(node);
    if (hidden.has(id)) node.hidden = true;
  }
  if (!hidden.has('termine')) renderNextBox();
  $('bell-box').hidden = hidden.has('glocke') || revealing;
  if (!hidden.has('glocke')) renderBell();
  $('next-box').hidden = hidden.has('termine') || revealing;
  $('home-edit-wrap').hidden = revealing || !$('home-edit').hidden || !!account?.guest;
  if (!$('home-edit').hidden) renderHomeEdit();
}
function renderNextBox() {
  const today = isoDay(new Date());
  const list = allEvents().filter(e => (e.end || e.day) >= today).slice(0, 5);
  const ul = $('next-list'); ul.innerHTML = '';
  for (const e of list) {
    const [y, m, d] = e.day.split('-').map(Number);
    const wd = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(y, m - 1, d).getDay()];
    const li = el('li', e.bday ? 'bday' : '');
    li.append(el('span', 'n-date', `${wd} ${d}.${m}.`), el('span', 'n-t', e.title));
    ul.append(li);
  }
  $('next-empty').hidden = list.length > 0;
}
// ---------- Glocke ----------
let bellImg = null;
function ringWhen(at) {
  const d = new Date(at), now = new Date();
  const hm = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `heute ${hm}`;
  if (d.toDateString() === new Date(now - 86400000).toDateString()) return `gestern ${hm}`;
  return `${d.getDate()}.${d.getMonth() + 1}. ${hm}`;
}
function renderBell() {
  const rings = state.rings || [];
  const slot = $('bell-img-slot');
  if (!slot.firstChild) slot.append(imgPicker(bellImg, (id) => { bellImg = id; }, '📷 Foto'));
  // Neu geklingelt, seit ich zuletzt geschaut habe?
  let seen = 0; try { seen = Number(localStorage.getItem('goeren-bell-seen')) || 0; } catch {}
  const fresh = rings.find(r => r.by !== account.person && r.at > seen);
  $('bell-new').hidden = !fresh;
  $('bell-btn').classList.toggle('ringing', !!fresh);
  const ul = $('bell-list'); ul.innerHTML = '';
  for (const r of rings.slice(0, 5)) {
    const li = el('li', r.by !== account.person && r.at > seen ? 'fresh' : '');
    const av = el('span', 'avatar'); setAvatar(av, r.by);
    const body = el('div', 'bell-msg');
    const head = el('div', 'bell-head');
    head.append(el('b', '', `${displayName(r.by)} hat geklingelt`), el('span', 'muted small', ` · ${ringWhen(r.at)}`));
    body.append(head);
    if (r.text) body.append(el('p', 'bell-txt', r.text));
    if (r.img) body.append(imgThumb(r.img, 'thumb'));
    li.append(av, body);
    if (r.by === account.person) {
      const x = el('button', 'ghost tiny', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Löschen');
      x.onclick = async () => { try { const res = await api('/api/ring/delete', { id: r.id }); state.rings = res.rings; renderBell(); } catch (e) { alert(e.message); } };
      li.append(x);
    }
    ul.append(li);
  }
}
function bellSeen() {
  try { localStorage.setItem('goeren-bell-seen', String(Date.now())); } catch {}
}
$('bell-btn').onclick = () => {
  bellSeen();
  const b = $('bell-btn'); b.classList.remove('ring-now'); void b.offsetWidth; b.classList.add('ring-now');
  renderBell();
  $('bell-text').focus();
};
$('bell-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('bell-error', '');
  const send = $('bell-send'); send.disabled = true;
  try {
    const r = await api('/api/ring', { text: $('bell-text').value, img: bellImg });
    state.rings = r.rings;
    $('bell-text').value = ''; bellImg = null; $('bell-img-slot').innerHTML = '';
    bellSeen();
    const b = $('bell-btn'); b.classList.remove('ring-now'); void b.offsetWidth; b.classList.add('ring-now');
    renderBell();
    send.textContent = '🔔 Geklingelt!';
    setTimeout(() => { send.textContent = '🔔 Klingeln!'; }, 2500);
  } catch (e2) { err('bell-error', e2.message); }
  send.disabled = false;
});
// Aus der Benachrichtigung kommend: zur Glocke springen
if (location.hash === '#glocke') setTimeout(() => { $('bell-box')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 800);

async function saveHome(order, hidden) {
  const r = await api('/api/me/home', { order, hidden: [...hidden] });
  account = r.account; state.account = r.account;
  render();
}
function renderHomeEdit() {
  const { order, hidden } = homeLayout();
  const ul = $('home-edit-list'); ul.innerHTML = '';
  order.forEach((id, k) => {
    const w = WIDGETS.find(x => x.id === id);
    const li = el('li', hidden.has(id) ? 'off' : '');
    const lab = el('label', 'he-name');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = !hidden.has(id);
    cb.onchange = () => { cb.checked ? hidden.delete(id) : hidden.add(id); saveHome(order, hidden); };
    lab.append(cb, el('span', '', w.name), ...(w.note ? [el('small', 'muted', ` (${w.note})`)] : []));
    const up = el('button', 'he-move', '↑'); up.type = 'button'; up.disabled = k === 0; up.setAttribute('aria-label', 'nach oben');
    const down = el('button', 'he-move', '↓'); down.type = 'button'; down.disabled = k === order.length - 1; down.setAttribute('aria-label', 'nach unten');
    const move = (dir) => { const o = [...order]; [o[k], o[k + dir]] = [o[k + dir], o[k]]; saveHome(o, hidden); };
    up.onclick = () => move(-1); down.onclick = () => move(1);
    li.append(lab, up, down);
    ul.append(li);
  });
}
$('home-edit-btn').onclick = () => { $('home-edit').hidden = false; render(); $('home-edit').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
$('home-edit-done').onclick = () => { $('home-edit').hidden = true; render(); };
$('home-edit-reset').onclick = () => { account.home = null; api('/api/me/home', { order: [], hidden: [] }).then(() => { account.home = null; render(); }); };

const draftPicks = {};   // noch nicht abgeschickte Kreuzchen, pro Abstimmung

function renderFinds() {
  const me = account.person;
  const finds = state.finds || [];
  $('finds-box').hidden = !finds.length;
  const box = $('find-list');
  box.innerHTML = '';
  for (const f of finds) {
    const el = document.createElement('div');
    el.className = 'find' + (f.done ? ' done' : '');
    const missing = state.names.filter(n => !f.answers[n]);
    const picks = draftPicks[f.id] || f.answers[me] || [];
    el.innerHTML = '<div class="find-head"><b class="t"></b><span class="by muted small"></span></div><ul class="opts"></ul><p class="muted small status"></p><div class="row end acts"></div>';
    el.querySelector('.t').textContent = f.title;
    el.querySelector('.by').textContent = f.by ? ` von ${displayName(f.by)}` : ' · kommt jede Woche automatisch';
    const ul = el.querySelector('.opts');
    f.options.forEach((o, i) => {
      const yes = Object.keys(f.answers).filter(n => f.answers[n].includes(i));
      const li = document.createElement('li');
      li.innerHTML = '<label><input type="checkbox"><span class="when"></span><span class="who small muted"></span></label>';
      const cb = li.querySelector('input');
      cb.checked = picks.includes(i);
      cb.disabled = !!f.done;
      cb.onchange = () => {
        const cur = new Set(draftPicks[f.id] || f.answers[me] || []);
        cb.checked ? cur.add(i) : cur.delete(i);
        draftPicks[f.id] = [...cur];
      };
      li.querySelector('.when').textContent = rangeText(o);
      li.querySelector('.who').textContent = yes.length ? `✓ ${yes.map(displayName).join(', ')}` : '';
      if (f.done && f.done.option === i) li.classList.add('win');
      if (state.names.every(n => yes.includes(n))) li.classList.add('all');
      ul.appendChild(li);
    });
    el.querySelector('.status').textContent = f.done
      ? (state.names.every(n => (f.answers[n] || []).includes(f.done.option))
        ? `🎉 Alle können am ${rangeText(f.options[f.done.option])} Das steht jetzt im Kalender!`
        : `🎉 Es wird ${rangeText(f.options[f.done.option])}, da können die meisten. Steht im Kalender!`)
      : missing.length
        ? `Noch nicht abgestimmt: ${missing.map(displayName).join(', ')}.`
        : f.kind === 'stammtisch'
          ? 'Alle haben abgestimmt, aber an keinem Tag können mindestens zwei. Diese Woche also kein Stammtisch.'
          : 'Alle haben abgestimmt, aber es gibt keinen Termin, an dem alle können. Schlagt neue Termine vor.';
    const acts = el.querySelector('.acts');
    if (!f.done) {
      const send = document.createElement('button');
      send.type = 'button';
      send.textContent = f.answers[me] ? 'Antwort ändern' : 'Abschicken';
      send.onclick = async () => {
        send.disabled = true;
        try {
          const r = await api('/api/finds/answer', { id: f.id, picks: draftPicks[f.id] || f.answers[me] || [] });
          delete draftPicks[f.id];
          state.finds = r.finds; state.events = r.events;
          renderCal(); render();
        } catch (e2) { alert(e2.message); send.disabled = false; }
      };
      acts.appendChild(send);
    }
    if (f.by === me && !account.guest) {
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'ghost'; del.textContent = 'Löschen';
      del.onclick = async () => {
        if (!confirm(`„${f.title}“ wirklich löschen?`)) return;
        try { const r = await api('/api/finds/delete', { id: f.id }); state.finds = r.finds; renderCal(); render(); } catch (e2) { alert(e2.message); }
      };
      acts.appendChild(del);
    }
    box.appendChild(el);
  }
}

// ---------- Umfragen ----------
let pollMode = 'choice';

function renderPolls() {
  const me = account.person;
  const polls = state.polls || [];
  const box = $('poll-list');
  box.innerHTML = '';
  for (const p of polls) {
    const el = document.createElement('div');
    el.className = 'poll' + (p.closed ? ' closed' : '');
    el.innerHTML = '<div class="find-head"><b class="t"></b><span class="by muted small"></span></div><ul class="opts"></ul><form class="idea-row" hidden><input maxlength="80" placeholder="Deine Idee …" required><button type="submit">+</button></form><p class="muted small status"></p><div class="row end acts"></div>';
    el.querySelector('.t').textContent = p.q;
    el.querySelector('.by').textContent = ` von ${displayName(p.by)}${p.ideas ? ' · Ideen erwünscht' : ''}`;
    if (p.img) el.querySelector('.find-head').after(imgThumb(p.img, 'q-pic'));
    const total = p.options.reduce((n, o) => n + o.votes.length, 0);
    const max = Math.max(0, ...p.options.map(o => o.votes.length));
    const ul = el.querySelector('.opts');
    for (const o of p.options) {
      const li = document.createElement('li');
      const mine = o.votes.includes(me);
      li.innerHTML = '<button type="button" class="vote"><span class="bar"></span><span class="txt"></span><span class="n"></span></button><span class="who small muted"></span>';
      const b = li.querySelector('.vote');
      b.classList.toggle('mine', mine);
      b.classList.toggle('top', !!p.closed && max > 0 && o.votes.length === max);
      b.disabled = !!p.closed;
      li.querySelector('.bar').style.width = total ? `${o.votes.length / total * 100}%` : '0';
      li.querySelector('.txt').textContent = (mine ? '✓ ' : '') + o.t;
      li.querySelector('.n').textContent = o.votes.length || '';
      if (o.img) { b.classList.add('has-img'); b.insertBefore(imgThumb(o.img, 'thumb'), li.querySelector('.txt')); }
      li.querySelector('.who').textContent = o.votes.length ? o.votes.map(displayName).join(', ') + (p.ideas && o.by ? ` · Idee von ${displayName(o.by)}` : '') : (p.ideas ? `Idee von ${displayName(o.by)}` : '');
      b.onclick = async () => {
        try { const r = await api('/api/polls/vote', { id: p.id, option: o.id }); state.polls = r.polls; renderPolls(); } catch (e2) { alert(e2.message); }
      };
      ul.appendChild(li);
    }
    const form = el.querySelector('.idea-row');
    form.hidden = !p.ideas || !!p.closed;
    let ideaImg = null;
    form.insertBefore(imgPicker(null, (id) => { ideaImg = id; }), form.querySelector('button'));
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { const r = await api('/api/polls/idea', { id: p.id, text: form.querySelector('input').value, img: ideaImg }); state.polls = r.polls; renderPolls(); } catch (e2) { alert(e2.message); }
    };
    const voted = state.names.filter(n => p.options.some(o => o.votes.includes(n)));
    el.querySelector('.status').textContent = p.closed
      ? 'Beendet.'
      : !p.options.length ? 'Noch keine Ideen. Schreib die erste rein!'
      : `${voted.length} von ${state.names.length} haben abgestimmt. Tipp auf eine Antwort, um zu wählen.`;
    if (p.by === me) {
      const acts = el.querySelector('.acts');
      if (!p.closed) {
        const c = document.createElement('button');
        c.type = 'button'; c.className = 'ghost'; c.textContent = 'Beenden';
        c.onclick = async () => { try { const r = await api('/api/polls/close', { id: p.id }); state.polls = r.polls; renderPolls(); } catch (e2) { alert(e2.message); } };
        acts.appendChild(c);
      }
      const d = document.createElement('button');
      d.type = 'button'; d.className = 'ghost'; d.textContent = 'Löschen';
      d.onclick = async () => {
        if (!confirm('Umfrage wirklich löschen?')) return;
        try { const r = await api('/api/polls/delete', { id: p.id }); state.polls = r.polls; renderPolls(); } catch (e2) { alert(e2.message); }
      };
      acts.appendChild(d);
    }
    box.appendChild(el);
  }
  $('poll-empty').hidden = polls.length > 0 || (state.forms || []).length > 0;
}

// ---------- Bucket List ----------
let bucketCat = null;
try { bucketCat = localStorage.getItem('goeren-bucket-cat'); } catch {}

function renderBucket() {
  const b = state.bucket;
  if (!b) return;
  if (!b.cats.some(c => c.id === bucketCat)) bucketCat = b.cats[0]?.id;
  const cat = b.cats.find(c => c.id === bucketCat);
  // Kategorien als Reiter
  const tabs = $('bucket-cats');
  tabs.innerHTML = '';
  for (const c of b.cats) {
    const n = b.items.filter(i => i.cat === c.id && !i.done).length;
    const t = el('button', 'chip' + (c.id === bucketCat ? ' on' : ''), `${c.emoji} ${c.name}${n ? ` · ${n}` : ''}`);
    t.type = 'button'; t.setAttribute('role', 'tab'); t.setAttribute('aria-selected', c.id === bucketCat);
    t.onclick = () => { bucketCat = c.id; try { localStorage.setItem('goeren-bucket-cat', c.id); } catch {} renderBucket(); };
    tabs.append(t);
  }
  const plus = el('button', 'chip ghost-chip', '+ Kategorie'); plus.type = 'button';
  plus.onclick = () => openCatForm(null);
  const pen = el('button', 'chip ghost-chip', '✏️ Bearbeiten'); pen.type = 'button';
  pen.setAttribute('aria-label', 'Kategorie bearbeiten');
  pen.onclick = () => openCatForm(cat);
  tabs.append(plus);
  if (cat) tabs.append(pen);

  // Für wen? (nur bei Geschenken)
  const forSel = $('bucket-for');
  forSel.hidden = !cat?.gifts;
  $('bucket-gift-note').hidden = !cat?.gifts;
  if (cat?.gifts && forSel.options.length !== state.names.length) {
    const keep = forSel.value;
    forSel.innerHTML = '';
    forSel.add(new Option('für …', ''));
    for (const n of state.names) if (n !== account.person) forSel.add(new Option(`für ${displayName(n)}`, n));
    forSel.value = keep;
  }
  $('bucket-text').placeholder = cat?.gifts ? 'Geschenkidee …' : cat?.id === 'urlaub' ? 'z. B. Roadtrip nach Kopenhagen' : cat?.id === 'berlin' ? 'z. B. Tempelhofer Feld Picknick' : 'Was wollt ihr machen?';

  const items = b.items.filter(i => i.cat === bucketCat);
  const open = items.filter(i => !i.done).sort((x, y) => y.likes.length - x.likes.length || x.at - y.at);
  const done = items.filter(i => i.done).sort((x, y) => y.done.at - x.done.at);
  const draw = (ul, list) => {
    ul.innerHTML = '';
    for (const i of list) {
      const li = el('li', i.done ? 'done' : '');
      const check = el('button', 'b-check', i.done ? '✓' : ''); check.type = 'button';
      check.setAttribute('aria-label', i.done ? 'Wieder offen' : 'Erledigt');
      check.onclick = () => bucketCall('/api/bucket/done', { id: i.id });
      const txt = el('div', 'b-txt');
      // Geschenke: „Kart fahren mit Leo 🏎️“ statt „für Leo · von Toni“
      let title = i.text;
      if (i.for) {
        const m = i.text.match(/^(.*?)(\s*[\p{Extended_Pictographic}\uFE0F\u200D]+)?$/u);
        title = `${m[1]} mit ${displayName(i.for)}${m[2] || ''}`;
      }
      txt.append(el('span', 'b-t', title));
      const meta = [i.for ? '' : `von ${displayName(i.by)}`, i.done ? `erledigt ${new Date(i.done.at).toLocaleDateString('de-DE')}` : ''].filter(Boolean).join(' · ');
      if (meta) txt.append(el('span', 'b-meta small muted', meta));
      const like = el('button', 'b-like' + (i.likes.includes(account.person) ? ' on' : ''), `♥ ${i.likes.length}`); like.type = 'button';
      like.title = i.likes.map(displayName).join(', ') || 'Will ich auch!';
      like.setAttribute('aria-label', `Will ich auch (${i.likes.length})`);
      like.onclick = () => bucketCall('/api/bucket/like', { id: i.id });
      li.append(check, txt, like);
      if (i.by === account.person) {
        const del = el('button', 'b-del', '✕'); del.type = 'button'; del.setAttribute('aria-label', 'Löschen');
        del.onclick = () => { if (confirm(`„${i.text}“ löschen?`)) bucketCall('/api/bucket/delete', { id: i.id }); };
        li.append(del);
      }
      ul.append(li);
    }
  };
  draw($('bucket-list'), open);
  draw($('bucket-done'), done);
  $('bucket-empty').textContent = open.length ? '' : (done.length ? 'Alles erledigt! 🎉 Was kommt als Nächstes?' : 'Noch nichts eingetragen. Schreib oben die erste Idee rein!');
  $('bucket-empty').hidden = !!open.length;
  $('bucket-done-box').hidden = !done.length;
  $('bucket-done-sum').textContent = `✓ Schon gemacht (${done.length})`;
}

async function bucketCall(path, body) {
  err('bucket-error', '');
  try { const r = await api(path, body); state.bucket = r.bucket; renderBucket(); return true; }
  catch (e2) { err('bucket-error', e2.message); return false; }
}
$('bucket-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('bucket-text').value.trim();
  if (!text) { $('bucket-text').focus(); return; }
  if (await bucketCall('/api/bucket/add', { cat: bucketCat, text, for: $('bucket-for').value || null })) { $('bucket-text').value = ''; $('bucket-for').value = ''; }
});
// Kategorie anlegen (c = null) oder bearbeiten
let catEditing = null;
function openCatForm(c) {
  const f = $('bucket-cat-form');
  if (!f.hidden && catEditing === (c?.id || null)) { f.hidden = true; return; }
  catEditing = c?.id || null;
  $('bucket-cat-emoji').value = c ? c.emoji : '';
  $('bucket-cat-name').value = c ? c.name : '';
  $('bucket-cat-save').textContent = c ? 'Speichern' : 'Anlegen';
  $('bucket-cat-edit').hidden = !c;
  f.hidden = false;
  $('bucket-cat-name').focus();
}
function closeCatForm() {
  $('bucket-cat-name').value = ''; $('bucket-cat-emoji').value = ''; $('bucket-cat-form').hidden = true; catEditing = null;
}
$('bucket-cat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const editing = catEditing;
  if (await bucketCall('/api/bucket/cat', { id: editing, name: $('bucket-cat-name').value, emoji: $('bucket-cat-emoji').value })) {
    if (!editing) { const cats = state.bucket.cats; bucketCat = cats[cats.length - 1].id; }
    closeCatForm();
    renderBucket();
  }
});
$('bucket-cat-cancel').onclick = closeCatForm;
$('bucket-cat-del').onclick = async () => {
  const c = state.bucket.cats.find(x => x.id === catEditing);
  if (!c || !confirm(`Kategorie „${c.name}“ löschen?`)) return;
  if (await bucketCall('/api/bucket/catdel', { id: c.id })) { closeCatForm(); renderBucket(); }
};

// ---------- Fragebögen ----------
const QTYPES = [
  ['short', '✏️ Kurze Antwort'], ['long', '📄 Absatz'], ['single', '🔘 Eine Auswahl'], ['multi', '☑️ Mehrfachauswahl'],
  ['dropdown', '🔽 Dropdown'], ['scale', '⭐ Skala'], ['yesno', '👍 Ja / Nein'], ['date', '📅 Datum'],
];
const hasOpts = (t) => t === 'single' || t === 'multi' || t === 'dropdown';
let fq = [];                    // Fragen im Baukasten
const openForms = {};           // id -> 'fill' | 'results'

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function newQ(type = 'single') { return { type, text: '', img: null, required: false, options: ['', ''], optImgs: [null, null], other: false, max: 5, low: '', high: '' }; }

function renderBuilder() {
  const box = $('fb-questions');
  box.innerHTML = '';
  fq.forEach((q, i) => {
    const card = el('div', 'q-card');
    const head = el('div', 'q-head');
    head.append(el('b', null, `Frage ${i + 1}`));
    const tools = el('div', 'q-tools');
    const tool = (label, title, fn, off) => { const b = el('button', 'ghost tiny', label); b.type = 'button'; b.title = title; b.setAttribute('aria-label', title); b.disabled = !!off; b.onclick = fn; tools.append(b); };
    tool('↑', 'Nach oben', () => { [fq[i - 1], fq[i]] = [fq[i], fq[i - 1]]; renderBuilder(); }, i === 0);
    tool('↓', 'Nach unten', () => { [fq[i + 1], fq[i]] = [fq[i], fq[i + 1]]; renderBuilder(); }, i === fq.length - 1);
    tool('⧉', 'Frage kopieren', () => { fq.splice(i + 1, 0, JSON.parse(JSON.stringify(q))); renderBuilder(); });
    tool('🗑', 'Frage löschen', () => { fq.splice(i, 1); renderBuilder(); }, fq.length === 1);
    head.append(tools);
    card.append(head);

    const text = el('input', 'q-text'); text.maxLength = 200; text.placeholder = 'Deine Frage'; text.value = q.text;
    text.oninput = () => { q.text = text.value; };
    const tRow = el('div', 'q-text-row');
    tRow.append(text, imgPicker(q.img, (id) => { q.img = id; }));
    card.append(tRow);

    const sel = el('select', 'q-type');
    for (const [v, label] of QTYPES) sel.add(new Option(label, v, false, v === q.type));
    sel.onchange = () => { q.type = sel.value; if (hasOpts(q.type) && q.options.length < 2) q.options = ['', '']; renderBuilder(); };
    card.append(sel);

    if (hasOpts(q.type)) {
      const list = el('div', 'q-opts');
      q.options.forEach((o, k) => {
        const row = el('div', 'q-opt');
        row.append(el('span', 'q-mark', q.type === 'multi' ? '☐' : q.type === 'dropdown' ? `${k + 1}.` : '○'));
        const inp = el('input'); inp.maxLength = 80; inp.placeholder = `Antwort ${k + 1}`; inp.value = o;
        inp.oninput = () => { q.options[k] = inp.value; };
        inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); q.options.push(''); q.optImgs.push(null); renderBuilder(); focusLast(i); } };
        row.append(inp);
        if (q.type !== 'dropdown') row.append(imgPicker(q.optImgs[k] || null, (id) => { q.optImgs[k] = id; }));
        if (q.options.length > 2) { const x = el('button', 'ghost tiny', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Antwort entfernen'); x.onclick = () => { q.options.splice(k, 1); q.optImgs.splice(k, 1); renderBuilder(); }; row.append(x); }
        list.append(row);
      });
      const add = el('button', 'link', '+ Antwort hinzufügen'); add.type = 'button';
      add.onclick = () => { q.options.push(''); q.optImgs.push(null); renderBuilder(); focusLast(i); };
      list.append(add);
      card.append(list);
      if (q.type !== 'dropdown') card.append(checkRow('„Sonstiges“ mit eigenem Text erlauben', q.other, v => { q.other = v; }));
    }
    if (q.type === 'scale') {
      const row = el('div', 'q-scale');
      const max = el('select');
      for (const n of [3, 5, 7, 10]) max.add(new Option(`1 bis ${n}`, n, false, n === q.max));
      max.onchange = () => { q.max = Number(max.value); };
      const low = el('input'); low.placeholder = 'Text bei 1 (optional)'; low.maxLength = 30; low.value = q.low; low.oninput = () => { q.low = low.value; };
      const high = el('input'); high.placeholder = 'Text beim Höchsten (optional)'; high.maxLength = 30; high.value = q.high; high.oninput = () => { q.high = high.value; };
      row.append(max, low, high);
      card.append(row);
    }
    card.append(checkRow('Pflichtfrage', q.required, v => { q.required = v; }));
    box.append(card);
  });
}
function focusLast(i) { const c = $('fb-questions').children[i]; const ins = c && c.querySelectorAll('.q-opt input'); if (ins && ins.length) ins[ins.length - 1].focus(); }
function checkRow(label, checked, onChange) {
  const l = el('label', 'check-row');
  const c = el('input'); c.type = 'checkbox'; c.checked = checked; c.onchange = () => onChange(c.checked);
  l.append(c, document.createTextNode(' ' + label));
  return l;
}

$('form-new').onclick = () => {
  $('poll-form').hidden = true;
  $('form-builder').hidden = false;
  $('fb-title').value = ''; $('fb-desc').value = ''; $('fb-anon').checked = false;
  fq = [newQ('single')];
  err('fb-error', '');
  renderBuilder();
  setTimeout(() => $('fb-title').focus(), 50);
};
$('fb-add').onclick = () => { fq.push(newQ('short')); renderBuilder(); const cards = $('fb-questions').children; cards[cards.length - 1].querySelector('.q-text').focus(); };
$('fb-cancel').onclick = () => { $('form-builder').hidden = true; };
$('form-builder').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('fb-error', '');
  const questions = fq.map(q => ({ ...q, options: hasOpts(q.type) ? q.options.map((o, k) => ({ t: o.trim(), img: q.optImgs[k] || null })).filter(o => o.t) : undefined }));
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const r = await api('/api/forms/add', { title: $('fb-title').value, desc: $('fb-desc').value, anonymous: $('fb-anon').checked, questions });
    state.forms = r.forms;
    $('form-builder').hidden = true;
    renderForms(); renderPolls();
  } catch (e2) { err('fb-error', e2.message); }
  finally { if (btn) btn.disabled = false; }
});

function renderForms() {
  const me = account.person;
  const box = $('form-list');
  box.innerHTML = '';
  for (const f of state.forms || []) {
    const card = el('div', 'poll form-item' + (f.closed ? ' closed' : ''));
    const head = el('div', 'find-head');
    head.append(el('b', 't', `📝 ${f.title}`), el('span', 'by muted small', ` von ${displayName(f.by)}${f.anonymous ? ' · anonym' : ''}`));
    card.append(head);
    if (f.desc) card.append(el('p', 'muted small pre', f.desc));
    const missing = state.names.filter(n => !f.answered.includes(n));
    const guestsAnswered = f.answered.filter(n => !state.names.includes(n)).length;
    card.append(el('p', 'muted small', `${f.questions.length} ${f.questions.length === 1 ? 'Frage' : 'Fragen'} · ${f.answered.length - guestsAnswered} von ${state.names.length} haben geantwortet${guestsAnswered ? ` (+ ${guestsAnswered} ${guestsAnswered === 1 ? 'Gast' : 'Gäste'})` : ''}`
      + (missing.length && !f.closed ? ` · offen: ${missing.map(displayName).join(', ')}` : '') + (f.closed ? ' · beendet' : '')));

    const acts = el('div', 'row acts');
    const btn = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = fn; acts.append(b); return b; };
    const mode = openForms[f.id];
    if (!f.closed) btn(mode === 'fill' ? 'Schließen' : f.mine ? 'Antwort ändern' : 'Ausfüllen ✍️', mode === 'fill' ? 'ghost' : '', () => { openForms[f.id] = mode === 'fill' ? null : 'fill'; renderForms(); });
    if (f.canSee) btn(mode === 'results' ? 'Ergebnisse zu' : '📊 Ergebnisse', 'ghost', () => { openForms[f.id] = mode === 'results' ? null : 'results'; renderForms(); });
    if (f.by === me) {
      if (!f.closed) btn('Beenden', 'ghost', async () => { try { const r = await api('/api/forms/close', { id: f.id }); state.forms = r.forms; renderForms(); } catch (e2) { alert(e2.message); } });
      btn('Löschen', 'ghost', async () => {
        if (!confirm(`Fragebogen „${f.title}“ mit allen Antworten löschen?`)) return;
        try { const r = await api('/api/forms/delete', { id: f.id }); state.forms = r.forms; renderForms(); renderPolls(); } catch (e2) { alert(e2.message); }
      });
    }
    if (!f.canSee && !f.closed) card.append(el('p', 'muted small', 'Die Ergebnisse siehst du, sobald du selbst geantwortet hast.'));
    card.append(acts);
    if (mode === 'fill' && !f.closed) card.append(fillView(f));
    if (mode === 'results' && f.canSee) card.append(resultsView(f));
    box.append(card);
  }
}

function fillView(f) {
  const form = el('form', 'fill');
  form.noValidate = true;
  const mine = f.mine || {};
  const getters = {};
  f.questions.forEach((q, i) => {
    const wrap = el('fieldset', 'fq');
    const lg = el('legend', null, `${i + 1}. ${q.text}`);
    if (q.required) lg.append(el('span', 'req', ' *'));
    wrap.append(lg);
    if (q.img) wrap.append(imgThumb(q.img, 'q-pic'));
    const cur = mine[q.id];
    const name = `${f.id}-${q.id}`;
    if (q.type === 'short' || q.type === 'long' || q.type === 'date') {
      const inp = el(q.type === 'long' ? 'textarea' : 'input', 'fq-input');
      if (q.type === 'date') inp.type = 'date';
      if (q.type === 'long') inp.rows = 3;
      inp.maxLength = q.type === 'long' ? 2000 : 200;
      inp.placeholder = q.type === 'date' ? '' : 'Deine Antwort';
      inp.value = cur || '';
      wrap.append(inp);
      getters[q.id] = () => inp.value;
    } else if (q.type === 'dropdown') {
      const sel = el('select', 'fq-input');
      sel.add(new Option('Bitte wählen …', ''));
      for (const o of q.options) sel.add(new Option(o, o, false, o === cur));
      wrap.append(sel);
      getters[q.id] = () => sel.value;
    } else if (q.type === 'single' || q.type === 'multi' || q.type === 'yesno') {
      const opts = q.type === 'yesno' ? ['Ja', 'Nein'] : q.options;
      const multi = q.type === 'multi';
      const curArr = multi ? (cur || []) : [cur];
      const otherCur = curArr.find(x => typeof x === 'string' && x.startsWith('Sonstiges: '));
      const list = el('div', 'fq-opts' + (q.type === 'yesno' ? ' yn' : ''));
      const inputs = [];
      for (const [k, o] of opts.entries()) {
        const l = el('label', 'fq-opt');
        const c = el('input'); c.type = multi ? 'checkbox' : 'radio'; c.name = name; c.value = o; c.checked = curArr.includes(o);
        l.append(c);
        if (q.optImgs?.[k]) { l.classList.add('has-img'); l.append(imgThumb(q.optImgs[k], 'thumb')); }
        l.append(el('span', null, o));
        list.append(l); inputs.push(c);
      }
      let otherBox = null, otherText = null;
      if (q.other) {
        const l = el('label', 'fq-opt other');
        otherBox = el('input'); otherBox.type = multi ? 'checkbox' : 'radio'; otherBox.name = name; otherBox.checked = !!otherCur;
        otherText = el('input'); otherText.placeholder = 'Sonstiges …'; otherText.maxLength = 180; otherText.value = otherCur ? otherCur.slice(11) : '';
        otherText.oninput = () => { if (otherText.value) otherBox.checked = true; };
        l.append(otherBox, otherText);
        list.append(l);
      }
      wrap.append(list);
      getters[q.id] = () => {
        const picked = inputs.filter(c => c.checked).map(c => c.value);
        if (otherBox && otherBox.checked && otherText.value.trim()) picked.push(`Sonstiges: ${otherText.value.trim()}`);
        return multi ? picked : (picked[0] || '');
      };
    } else if (q.type === 'scale') {
      const row = el('div', 'fq-scale');
      let val = cur || null;
      const btns = [];
      for (let n = 1; n <= q.max; n++) {
        const b = el('button', 'scale-btn' + (n === val ? ' on' : ''), n); b.type = 'button';
        b.onclick = () => { val = val === n ? null : n; btns.forEach((x, k) => x.classList.toggle('on', k + 1 === val)); };
        btns.push(b); row.append(b);
      }
      wrap.append(row);
      if (q.low || q.high) { const lab = el('div', 'fq-scale-lab small muted'); lab.append(el('span', null, q.low), el('span', null, q.high)); wrap.append(lab); }
      getters[q.id] = () => val;
    }
    form.append(wrap);
  });
  const e = el('p', 'error'); e.hidden = true;
  const row = el('div', 'row end');
  const send = el('button', null, f.mine ? 'Antwort speichern' : 'Abschicken'); send.type = 'submit';
  row.append(send);
  form.append(e, row);
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    e.hidden = true;
    const answers = {};
    for (const [id, get] of Object.entries(getters)) answers[id] = get();
    send.disabled = true;
    try {
      const r = await api('/api/forms/answer', { id: f.id, answers });
      state.forms = r.forms;
      openForms[f.id] = 'results';
      renderForms();
    } catch (e2) { e.textContent = e2.message; e.hidden = false; send.disabled = false; }
  };
  return form;
}

function resultsView(f) {
  const box = el('div', 'results');
  if (!f.responses.length) { box.append(el('p', 'muted small', 'Noch keine Antworten.')); return box; }
  f.questions.forEach((q, i) => {
    const sec = el('div', 'res-q');
    sec.append(el('b', null, `${i + 1}. ${q.text}`));
    const answers = f.responses.map(x => ({ who: x.who, v: x.r[q.id] })).filter(x => x.v !== undefined && x.v !== '' && x.v !== null);
    sec.append(el('span', 'muted small', ` · ${answers.length} ${answers.length === 1 ? 'Antwort' : 'Antworten'}`));
    if (q.img) sec.append(imgThumb(q.img, 'q-pic'));
    if (['single', 'multi', 'dropdown', 'yesno', 'scale'].includes(q.type)) {
      const labels = q.type === 'yesno' ? ['Ja', 'Nein'] : q.type === 'scale' ? Array.from({ length: q.max }, (_, k) => String(k + 1)) : [...q.options];
      const counts = new Map(labels.map(l => [l, []]));
      for (const a of answers) for (const v of (Array.isArray(a.v) ? a.v : [a.v])) {
        const key = String(v);
        if (!counts.has(key)) counts.set(key, []);
        counts.get(key).push(a.who);
      }
      const maxN = Math.max(1, ...[...counts.values()].map(x => x.length));
      const list = el('div', 'res-bars');
      for (const [label, whos] of counts) {
        const row = el('div', 'res-bar');
        const bar = el('span', 'bar'); bar.style.width = `${whos.length / maxN * 100}%`;
        row.append(bar);
        const oi = q.options ? q.options.indexOf(label) : -1;
        if (oi >= 0 && q.optImgs?.[oi]) row.append(imgThumb(q.optImgs[oi], 'thumb small rel'));
        row.append(el('span', 'lbl', label), el('span', 'n', whos.length));
        list.append(row);
        if (whos.length && !f.anonymous) list.append(el('span', 'who small muted', whos.map(displayName).join(', ')));
      }
      sec.append(list);
      if (q.type === 'scale' && answers.length) {
        const avg = answers.reduce((s, a) => s + a.v, 0) / answers.length;
        sec.append(el('p', 'small', `Durchschnitt: ${avg.toLocaleString('de-DE', { maximumFractionDigits: 1 })} von ${q.max}`
          + (q.low || q.high ? ` (1 = ${q.low || '…'}, ${q.max} = ${q.high || '…'})` : '')));
      }
    } else {
      const ul = el('ul', 'res-text');
      for (const a of answers) {
        const li = el('li');
        if (!f.anonymous) li.append(el('b', null, `${displayName(a.who)}: `));
        li.append(document.createTextNode(q.type === 'date' ? shortDay(a.v) + a.v.slice(0, 4) : a.v));
        ul.append(li);
      }
      sec.append(ul);
    }
    box.append(sec);
  });
  return box;
}

// ---------- Bilder in Umfragen und Fragebögen ----------
const imgCache = {};   // id -> Promise<dataURL>
function getImg(id) {
  if (!imgCache[id]) imgCache[id] = api('/api/img', { id }).then(r => r.image).catch(() => { delete imgCache[id]; return null; });
  return imgCache[id];
}
// Bild-Vorschau; Antippen zeigt es groß
function imgThumb(id, cls = 'thumb') {
  const im = el('img', cls);
  im.alt = '';
  im.loading = 'lazy';
  getImg(id).then(src => { if (src) im.src = src; });
  im.onclick = (e) => { e.preventDefault(); e.stopPropagation(); getImg(id).then(src => { if (!src) return; $('lightbox').querySelector('img').src = src; $('lightbox').hidden = false; }); };
  return im;
}
$('lightbox').onclick = () => { $('lightbox').hidden = true; };

// Knopf „📷“ zum Bild hinzufügen; zeigt danach eine Vorschau mit ✕
function imgPicker(current, onChange, label = '📷') {
  const box = el('span', 'img-pick');
  const draw = (id) => {
    box.innerHTML = '';
    if (id) {
      box.append(imgThumb(id, 'thumb small'));
      const x = el('button', 'ghost tiny', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Bild entfernen');
      x.onclick = () => { onChange(null); draw(null); };
      box.append(x);
    } else {
      const l = el('label', 'ghost tiny img-btn', label); l.title = 'Bild hinzufügen'; l.setAttribute('role', 'button');
      const f = el('input'); f.type = 'file'; f.accept = 'image/*'; f.hidden = true;
      f.onchange = async () => {
        const file = f.files[0]; if (!file) return;
        l.textContent = '⏳';
        try {
          const data = await shrinkImage(file, 900, false);
          const r = await api('/api/img/upload', { image: data });
          imgCache[r.id] = Promise.resolve(data);
          onChange(r.id); draw(r.id);
        } catch (e2) { alert(e2.message); draw(null); }
      };
      l.append(f);
      box.append(l);
    }
  };
  draw(current);
  return box;
}

function addOptInput(boxId, type, placeholder) {
  const wrap = document.createElement('div');
  wrap.className = type === 'date' ? 'two-col opt' : 'opt';
  if (type === 'date') {
    wrap.innerHTML = '<label class="field"><span>Von</span><input type="date" class="o-day"></label><label class="field"><span>Bis (optional)</span><input type="date" class="o-end"></label>';
  } else {
    wrap.className = 'opt opt-img';
    wrap.innerHTML = '<label class="field"><input class="o-t" maxlength="80"></label>';
    wrap.querySelector('input').placeholder = placeholder;
    wrap.append(imgPicker(null, (id) => { wrap.dataset.img = id || ''; }));
  }
  $(boxId).appendChild(wrap);
}
let pollQImg = null;

function setPollMode(mode) {
  pollMode = mode;
  document.querySelectorAll('[data-poll-mode]').forEach(b => { const on = b.dataset.pollMode === mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  $('poll-ideas-note').hidden = mode !== 'ideas';
}
document.querySelectorAll('[data-poll-mode]').forEach(b => b.onclick = () => setPollMode(b.dataset.pollMode));

$('poll-new').onclick = () => {
  $('form-builder').hidden = true;
  $('poll-form').hidden = false;
  $('poll-q').value = '';
  $('poll-opts').innerHTML = '';
  setPollMode('choice');
  ['z. B. Pasta', 'z. B. Curry', 'z. B. Pizza bestellen'].forEach(ph => addOptInput('poll-opts', 'text', ph));
  pollQImg = null;
  const slot = $('poll-q-img'); slot.innerHTML = '';
  slot.append(imgPicker(null, (id) => { pollQImg = id; }, '📷 Bild zur Frage'));
  err('poll-error', '');
  setTimeout(() => $('poll-q').focus(), 50);
};
$('poll-add-opt').onclick = () => addOptInput('poll-opts', 'text', 'Noch ein Vorschlag');
$('poll-cancel').onclick = () => { $('poll-form').hidden = true; };
$('poll-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('poll-error', '');
  const options = [...$('poll-opts').querySelectorAll('.opt')]
    .map(w => ({ t: w.querySelector('.o-t').value.trim(), img: w.dataset.img || null })).filter(o => o.t);
  try {
    const r = await api('/api/polls/add', { question: $('poll-q').value, img: pollQImg, ideas: pollMode === 'ideas', options });
    state.polls = r.polls;
    $('poll-form').hidden = true;
    renderPolls();
  } catch (e2) { err('poll-error', e2.message); }
});

let evMode = 'fixed';
function setEvMode(mode) {
  evMode = mode;
  document.querySelectorAll('[data-ev-mode]').forEach(b => { const on = b.dataset.evMode === mode; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  $('ev-fixed').hidden = mode !== 'fixed';
  $('ev-find').hidden = mode !== 'find';
  $('ev-day').required = mode === 'fixed';
  if (mode === 'find' && !$('find-opts').children.length) { addOptInput('find-opts', 'date'); addOptInput('find-opts', 'date'); }
}
document.querySelectorAll('[data-ev-mode]').forEach(b => b.onclick = () => setEvMode(b.dataset.evMode));
$('find-add-opt').onclick = () => addOptInput('find-opts', 'date');

function openEventForm(day) {
  $('ev-form').hidden = false;
  $('find-opts').innerHTML = '';
  setEvMode('fixed');
  $('ev-end').value = '';
  $('ev-day').value = day || isoDay(new Date());
  $('ev-title').value = '';
  err('ev-error', '');
  $('ev-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => $('ev-title').focus({ preventScroll: true }), 300);
}

$('cal-prev').onclick = () => { calMonth.setMonth(calMonth.getMonth() - 1); renderCal(); };
$('cal-next').onclick = () => { calMonth.setMonth(calMonth.getMonth() + 1); renderCal(); };
$('ev-open').onclick = () => openEventForm();
$('ev-cancel').onclick = () => { $('ev-form').hidden = true; };

$('ev-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('ev-error', '');
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    if (evMode === 'find') {
      const options = [...$('find-opts').querySelectorAll('.opt')]
        .map(o => ({ day: o.querySelector('.o-day').value, end: o.querySelector('.o-end').value || o.querySelector('.o-day').value }))
        .filter(o => o.day);
      const r = await api('/api/finds/add', { title: $('ev-title').value, options });
      state.finds = r.finds;
      $('ev-form').hidden = true;
      renderCal();
      $('finds-box').scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const r = await api('/api/events/add', { day: $('ev-day').value, end: $('ev-end').value, title: $('ev-title').value });
    state.events = r.events;
    $('ev-form').hidden = true;
    const [yy, mm] = $('ev-day').value.split('-').map(Number);
    calMonth = new Date(yy, mm - 1, 1);
    renderCal();
  } catch (e2) { err('ev-error', e2.message); }
  finally { if (btn) btn.disabled = false; }
});

async function deleteEvent(id) {
  try {
    const r = await api('/api/events/delete', { id });
    state.events = r.events;
    renderCal();
  } catch (e2) { /* Liste neu laden, falls sich etwas geändert hat */ await load(); }
}

function err(id, msg) { $(id).textContent = msg; $(id).hidden = !msg; }

// ---------- Profilbilder ----------
const avatarCache = {};   // person -> { v, url }
function initials(name) { return (name || '?').trim().slice(0, 1).toUpperCase(); }
function setAvatar(el, person) {
  const p = state.people?.[person] || {};
  el.textContent = '';
  el.style.backgroundImage = '';
  el.dataset.person = person;
  const c = avatarCache[person];
  if (p.avatar && c && c.v === p.avatar && c.url) { el.style.backgroundImage = `url("${c.url}")`; return; }
  el.textContent = initials(p.display || person);
  if (!p.avatar) return;
  if (!c || c.v !== p.avatar) {
    avatarCache[person] = { v: p.avatar, url: null };
    api('/api/avatar', { person }).then(r => {
      if (!r.image) return;
      avatarCache[person].url = r.image;
      document.querySelectorAll(`.avatar[data-person="${CSS.escape(person)}"]`).forEach(x => { x.textContent = ''; x.style.backgroundImage = `url("${r.image}")`; });
    }).catch(() => { delete avatarCache[person]; });
  }
}
const displayName = (person) => state.people?.[person]?.display || person;

// Bild verkleinern (quadratisch, 256 px), damit es schnell lädt
function shrinkImage(file, max = 256, square = true) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      if (square) {
        c.width = c.height = max;
        const k = Math.min(img.width, img.height);
        c.getContext('2d').drawImage(img, (img.width - k) / 2, (img.height - k) / 2, k, k, 0, 0, max, max);
      } else {
        const f = Math.min(1, max / Math.max(img.width, img.height));
        c.width = Math.round(img.width * f); c.height = Math.round(img.height * f);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      }
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = () => reject(new Error('Das Bild konnte nicht gelesen werden.'));
    img.src = URL.createObjectURL(file);
  });
}
$('avatar-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  err('avatar-error', '');
  try {
    const image = await shrinkImage(f);
    const r = await api('/api/me/avatar', { image });
    state.people = r.people;
    avatarCache[account.person] = { v: r.people[account.person].avatar, url: image };
    render();
  } catch (e2) { err('avatar-error', e2.message); }
});
$('avatar-del').onclick = async () => {
  try { const r = await api('/api/me/avatar', { image: null }); state.people = r.people; delete avatarCache[account.person]; render(); }
  catch (e2) { err('avatar-error', e2.message); }
};

// ---------- Geburtstag ----------
function fillBdaySelects(dId, mId) {
  const d = $(dId), m = $(mId);
  if (d.options.length) return;
  d.add(new Option('Tag', ''));
  for (let i = 1; i <= 31; i++) d.add(new Option(i, pad(i)));
  m.add(new Option('Monat', ''));
  MONTHS.forEach((name, i) => m.add(new Option(name, pad(i + 1))));
}
fillBdaySelects('bday-d', 'bday-m');
fillBdaySelects('bday-d2', 'bday-m2');
async function saveBday(d, m, y, errId) {
  err(errId, '');
  if (!d || !m) { err(errId, 'Bitte Tag und Monat wählen.'); return false; }
  try {
    const r = await api('/api/me/profile', { birthday: `${m}-${d}`, year: y.trim() || null });
    state.people = r.people;
    return true;
  } catch (e2) { err(errId, e2.message); return false; }
}
$('bday-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (await saveBday($('bday-d').value, $('bday-m').value, $('bday-y').value, 'bday-error')) render();
});
$('bday-set-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('bday2-ok').textContent = '';
  if (await saveBday($('bday-d2').value, $('bday-m2').value, $('bday-y2').value, 'bday2-error')) {
    render();
    $('bday2-ok').textContent = 'Gespeichert ✓';
  }
});
$('bday-set-form').closest('details').addEventListener('toggle', (e) => {
  if (!e.target.open) return;
  const p = state.people[account.person] || {};
  const [mm, dd] = (p.birthday || '-').split('-');
  $('bday-d2').value = dd || ''; $('bday-m2').value = mm || ''; $('bday-y2').value = p.year || '';
  $('bday2-ok').textContent = '';
});

// ---------- Einstellungen ----------
const WEEKDAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
(() => {
  const sel = $('st-day');
  sel.add(new Option('Kein Stammtisch', 0));
  WEEKDAYS.forEach((d, i) => sel.add(new Option(d, i + 1)));
  sel.onchange = async () => {
    try { const r = await api('/api/stammtisch', { day: Number(sel.value) }); state.stammtischDay = r.stammtischDay; renderSettings(); }
    catch (e2) { alert(e2.message); }
  };
})();

function renderSettings() {
  $('guest-info').hidden = !account.guest;
  if (account.guest) $('guest-info').textContent = `🎟️ Du bist als Gast angemeldet (${account.display}). Wenn du dich abmeldest, kommst du mit deinem Einladungslink jederzeit wieder rein.`;
  $('st-day').value = String(state.stammtischDay ?? 0);
  $('st-note').textContent = state.stammtischDay
    ? `Der Stammtisch steht jede Woche automatisch am ${WEEKDAYS[state.stammtischDay - 1]} im Kalender. Trotzdem kommt jeden ${WEEKDAYS[state.stammtischDay - 1]} eine Abstimmung, wann nächste Woche Stammtisch ist und wer dabei ist. Der Tag mit den meisten Stimmen ersetzt dann den automatischen Termin. Wer bis Sonntagabend nicht abgestimmt hat, wird erinnert. Gilt für alle.`
    : 'Es kommt keine automatische Stammtisch-Abstimmung.';
  const meP = state.people?.[account.person] || {};
  setAvatar($('me-avatar'), account.person);
  $('me-name').textContent = meP.display || account.person;
  $('avatar-del').hidden = !meP.avatar;
  if (meP.birthday) {
    const [mm, dd] = meP.birthday.split('-').map(Number);
    $('set-bday-now').textContent = `(${dd}. ${MONTHS[mm - 1]})`;
  }
  const shown = account.display || account.person;
  $('set-name-now').textContent = `(${shown})`;
  $('set-username').textContent = account.username;
  const choice = window.goerenTheme.getChoice();
  document.querySelectorAll('[data-theme-choice]').forEach(b => {
    const on = b.dataset.themeChoice === choice;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
  });
  const { rise, set } = window.goerenTheme.sunTimes(new Date());
  const hm = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
  $('theme-note').textContent = choice === 'auto'
    ? `Hell ab Sonnenaufgang (heute ${hm(rise)} Uhr), dunkel ab Sonnenuntergang (${hm(set)} Uhr).`
    : choice === 'dark' ? 'Die App ist immer dunkel.' : 'Die App ist immer hell.';
}

document.querySelectorAll('[data-theme-choice]').forEach(b => b.onclick = () => {
  window.goerenTheme.set(b.dataset.themeChoice);
  renderSettings();
});

$('name-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('name-error', ''); $('name-ok').textContent = '';
  try {
    const r = await api('/api/me/name', { name: $('set-name').value });
    account = r.account; state.account = r.account;
    if (state.people[account.person]) state.people[account.person].display = r.account.display;
    render();
    $('name-ok').textContent = 'Gespeichert ✓';
  } catch (e2) { err('name-error', e2.message); }
});
$('name-form').closest('details').addEventListener('toggle', (e) => {
  if (e.target.open) { $('set-name').value = account.display || account.person; $('name-ok').textContent = ''; }
});

$('pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('pw-error', ''); $('pw-ok').textContent = '';
  if ($('pw-new').value !== $('pw-new2').value) { err('pw-error', 'Die beiden neuen Passwörter sind nicht gleich.'); return; }
  try {
    await api('/api/me/password', { old: $('pw-old').value, password: $('pw-new').value });
    for (const id of ['pw-old', 'pw-new', 'pw-new2']) $(id).value = '';
    $('pw-ok').textContent = 'Neues Passwort gespeichert ✓';
  } catch (e2) { err('pw-error', e2.message); }
});

// Benachrichtigungen (Web Push)
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const b64ToBytes = (b64) => {
  const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - b64.length % 4) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
};
let swReg = null;

async function initPush() {
  const t = $('push-toggle');
  if (!pushSupported) {
    t.disabled = true;
    $('push-note').textContent = isIos && !standalone
      ? 'Auf dem iPhone geht das nur, wenn du die App auf den Home-Bildschirm legst (Teilen → „Zum Home-Bildschirm“) und sie von dort öffnest.'
      : 'Dieser Browser kann leider keine Benachrichtigungen empfangen.';
    return;
  }
  try {
    swReg = await navigator.serviceWorker.register('/sw.js');
    const sub = await swReg.pushManager.getSubscription();
    t.checked = !!sub && Notification.permission === 'granted';
  } catch { t.disabled = true; }
}

$('push-toggle').addEventListener('change', async (e) => {
  const t = e.target;
  t.disabled = true;
  try {
    if (t.checked) {
      if (await Notification.requestPermission() !== 'granted') {
        t.checked = false;
        $('push-note').textContent = 'Du hast Benachrichtigungen nicht erlaubt. Du kannst das in den Einstellungen deines Handys ändern.';
        return;
      }
      const { key } = await api('/api/push/key', {});
      swReg = swReg || await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      await api('/api/push/subscribe', { subscription: sub.toJSON() });
      $('push-note').textContent = 'An ✓ Du bekommst eine Nachricht, bei neuen Chat-Nachrichten, Terminen und Umfragen.';
    } else {
      const sub = swReg && await swReg.pushManager.getSubscription();
      if (sub) {
        await api('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
        await sub.unsubscribe();
      }
      $('push-note').textContent = 'Aus. Du bekommst keine Nachrichten mehr.';
    }
  } catch (e2) {
    t.checked = !t.checked;
    $('push-note').textContent = e2.message || 'Das hat leider nicht geklappt.';
  } finally { t.disabled = false; }
});

// ---------- Chat ----------
let openChat = null;        // id des offenen Chats
let chatMsgs = [];
let pollTimer = null;
const readKey = (id) => `goeren-read-${account?.person}-${id}`;
const lastRead = (id) => Number(store.get(readKey(id)) || 0);

function renderChats() {
  const chats = state.chats || [];
  // Ungelesen-Zähler unten in der Leiste
  const unread = chats.filter(c => c.last && c.last.from !== account.person && c.last.at > lastRead(c.id)).length;
  $('chat-badge').hidden = !unread;
  $('chat-badge').textContent = unread;
  const list = $('chat-list');
  list.innerHTML = '';
  for (const c of chats) {
    const li = document.createElement('li');
    const isNew = c.last && c.last.from !== account.person && c.last.at > lastRead(c.id);
    li.innerHTML = '<button type="button"><span class="c-name"></span><span class="c-last small muted"></span><span class="c-time small muted"></span></button>';
    li.querySelector('.c-name').textContent = c.name;
    li.querySelector('.c-last').textContent = c.last
      ? `${c.last.from === account.person ? 'Du' : displayName(c.last.from)}: ${c.last.text}`
      : c.id === 'all' ? 'Alle Gören' : c.members.map(displayName).join(', ');
    li.querySelector('.c-time').textContent = c.last ? timeLabel(c.last.at) : '';
    if (isNew) li.classList.add('new');
    li.querySelector('button').onclick = () => enterChat(c.id);
    list.appendChild(li);
  }
  if (openChat && !chats.some(c => c.id === openChat)) leaveChat();
}

function timeLabel(at) {
  const d = new Date(at), now = new Date();
  const hm = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (isoDay(d) === isoDay(now)) return hm;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (isoDay(d) === isoDay(y)) return `gestern ${hm}`;
  return `${d.getDate()}.${d.getMonth() + 1}. ${hm}`;
}

async function enterChat(id) {
  const c = state.chats.find(x => x.id === id);
  if (!c) return;
  openChat = id;
  chatMsgs = [];
  $('chat-home').hidden = true;
  $('chat-room').hidden = false;
  document.body.classList.add('in-room');
  $('room-name').textContent = c.name;
  $('room-members').textContent = c.members.map(displayName).join(', ');
  $('room-del').hidden = !(c.by === account.person && c.id !== 'all');
  $('msgs').innerHTML = '<p class="muted small center">Lädt …</p>';
  await fetchMsgs(true);
  startPolling();
}

function leaveChat() {
  openChat = null;
  stopPolling();
  $('chat-home').hidden = false;
  $('chat-room').hidden = true;
  document.body.classList.remove('in-room');
  if (state) renderChats();
}

async function fetchMsgs(first = false) {
  if (!openChat) return;
  const id = openChat;
  try {
    const since = chatMsgs.length ? chatMsgs[chatMsgs.length - 1].at : 0;
    const r = await api('/api/chat/messages', { chat: id, since });
    if (id !== openChat) return;
    state.chats = r.chats;
    const known = new Set(chatMsgs.map(m => m.id));
    const fresh = r.messages.filter(m => !known.has(m.id));
    if (first || fresh.length) {
      chatMsgs.push(...fresh);
      drawMsgs(first);
    }
    if (chatMsgs.length) store.set(readKey(id), chatMsgs[chatMsgs.length - 1].at);
    renderChats();
  } catch (e2) {
    if (first) $('msgs').innerHTML = '';
  }
}

function drawMsgs(jump) {
  const box = $('msgs');
  const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
  box.innerHTML = '';
  if (!chatMsgs.length) box.innerHTML = '<p class="muted small center">Noch keine Nachrichten. Schreib die erste!</p>';
  let lastDay = '', lastFrom = '';
  for (const m of chatMsgs) {
    const day = isoDay(new Date(m.at));
    if (day !== lastDay) {
      const d = document.createElement('p'); d.className = 'day-sep small muted';
      const [y, mo, dd] = day.split('-').map(Number);
      d.textContent = day === isoDay(new Date()) ? 'Heute' : `${dd}. ${MONTHS[mo - 1]}${y !== new Date().getFullYear() ? ' ' + y : ''}`;
      box.appendChild(d);
      lastDay = day; lastFrom = '';
    }
    const mine = m.from === account.person;
    const row = document.createElement('div');
    row.className = 'msg' + (mine ? ' mine' : '') + (m.from === lastFrom ? ' cont' : '');
    row.innerHTML = '<span class="avatar"></span><div class="bubble"><span class="from small"></span><span class="txt"></span><span class="t small"></span></div>';
    setAvatar(row.querySelector('.avatar'), m.from);
    row.querySelector('.from').textContent = displayName(m.from);
    row.querySelector('.txt').textContent = m.text;
    row.querySelector('.t').textContent = new Date(m.at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    box.appendChild(row);
    lastFrom = m.from;
  }
  if (jump || nearBottom) window.scrollTo(0, document.body.scrollHeight);
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(() => { if (!document.hidden) fetchMsgs(); }, 4000);
}
function stopPolling() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }
// Chat-Liste ab und zu auffrischen, damit der Zähler unten stimmt
setInterval(async () => {
  if (document.hidden || !account?.person || openChat) return;
  try { const r = await api('/api/state'); state.chats = r.chats; state.people = r.people; renderChats(); } catch {}
}, 30000);

$('room-back').onclick = leaveChat;
$('room-del').onclick = async () => {
  const c = state.chats.find(x => x.id === openChat);
  if (!c || !confirm(`Chat „${c.name}“ mit allen Nachrichten löschen?`)) return;
  try { const r = await api('/api/chats/delete', { chat: c.id }); state.chats = r.chats; leaveChat(); } catch (e2) { alert(e2.message); }
};
$('composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('msg-text').value.trim();
  if (!text || !openChat) return;
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const r = await api('/api/chat/send', { chat: openChat, text });
    $('msg-text').value = '';
    $('msg-text').style.height = '';
    if (!chatMsgs.some(m => m.id === r.message.id)) chatMsgs.push(r.message);
    store.set(readKey(openChat), r.message.at);
    drawMsgs(true);
  } catch (e2) { alert(e2.message); }
  finally { if (btn) btn.disabled = false; $('msg-text').focus(); }
});
// Enter schickt ab (am Computer), Umschalt+Enter macht eine neue Zeile
$('msg-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); $('composer').requestSubmit(); }
});
$('msg-text').addEventListener('input', (e) => {
  e.target.style.height = '';
  e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px';
});

// Neuer Chat
$('chat-new').onclick = () => {
  $('chat-form').hidden = false;
  $('chat-name').value = '';
  err('chat-error', '');
  const box = $('chat-members');
  box.innerHTML = '';
  for (const n of state.names) {
    if (n === account.person) continue;
    const l = document.createElement('label');
    l.innerHTML = '<input type="checkbox" checked><span class="avatar"></span><span class="nm"></span>';
    l.querySelector('input').value = n;
    setAvatar(l.querySelector('.avatar'), n);
    l.querySelector('.nm').textContent = displayName(n);
    box.appendChild(l);
  }
  // Schnell-Knöpfe: Geschenk-Chat für die nächsten Geburtstage
  const hint = $('chat-bday-hint');
  hint.innerHTML = '';
  const today = isoDay(new Date());
  const soon = allEvents().filter(e => e.bday && e.day >= today).slice(0, 3);
  const others = state.names.filter(n => n !== account.person);
  for (const ev of soon) {
    const person = ev.id.split('-').slice(1, -1).join('-');
    if (!others.includes(person)) continue;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip';
    b.textContent = `🎁 Geschenk für ${displayName(person)}`;
    b.onclick = () => {
      $('chat-name').value = `Geschenk für ${displayName(person)} 🎁`;
      box.querySelectorAll('input').forEach(i => { i.checked = i.value !== person; });
    };
    hint.appendChild(b);
  }
};
$('chat-cancel').onclick = () => { $('chat-form').hidden = true; };
$('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('chat-error', '');
  const members = [...$('chat-members').querySelectorAll('input:checked')].map(i => i.value);
  try {
    const r = await api('/api/chats/add', { name: $('chat-name').value, members });
    state.chats = r.chats;
    $('chat-form').hidden = true;
    renderChats();
    enterChat(r.id);
  } catch (e2) { err('chat-error', e2.message); }
});

// ---------- Anmelden / Registrieren ----------
$('go-login').onclick = () => { authView = 'login'; render(); setTimeout(() => $('login-user').focus(), 50); };
$('go-register').onclick = () => { authView = 'register'; render(); setTimeout(() => $('reg-user').focus(), 50); };
document.querySelectorAll('[data-auth-back]').forEach(b => b.onclick = () => {
  authView = 'start'; err('login-error', ''); err('reg-error', ''); $('forgot-text').hidden = true; render();
});

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('login-error', '');
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const r = await api('/api/login', { username: $('login-user').value, password: $('login-pw').value });
    setSession(r.token, r.account);
    $('login-pw').value = '';
    authView = 'start';
    await load();
    if (r.newPassword) setTimeout(() => window.alert?.('Dein neues Passwort ist gespeichert. Merk es dir gut! 🔑'), 300);
  } catch (e2) {
    err('login-error', e2.message);
  } finally { if (btn) btn.disabled = false; }
});

$('auth-forgot').onclick = async () => {
  const name = $('login-user').value.trim();
  const t = $('forgot-text');
  if (!name) { t.textContent = 'Gib oben zuerst deinen Namen ein.'; t.hidden = false; return; }
  try {
    const r = await api('/api/forgot', { username: name, notify: true });
    if (r.newpw) { t.textContent = 'Dein Passwort wurde zurückgesetzt. Denk dir einfach ein neues aus, tipp es oben ein und melde dich an.'; t.hidden = false; return; }
    t.textContent = (r.hint ? `Deine Merkhilfe: „${r.hint}“. ` : '')
      + `Wenn du es trotzdem nicht mehr weißt: ${r.admin} sieht jetzt, dass du ein neues Passwort brauchst, und kann dir eins geben. Deine Auslosung und Wünsche bleiben erhalten.`;
  } catch (e2) { t.textContent = e2.message; }
  t.hidden = false;
};

$('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('reg-error', '');
  if ($('reg-pw').value !== $('reg-pw2').value) { err('reg-error', 'Die beiden Passwörter sind nicht gleich.'); return; }
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const r = await api('/api/register', { username: $('reg-user').value, password: $('reg-pw').value, hint: $('reg-hint').value });
    setSession(r.token, r.account);
    for (const id of ['reg-user', 'reg-pw', 'reg-pw2', 'reg-hint']) $(id).value = '';
    authView = 'start';
    await load();
  } catch (e2) {
    err('reg-error', e2.message);
  } finally { if (btn) btn.disabled = false; }
});

async function claim(name) {
  err('pick-error', '');
  try {
    const r = await api('/api/claim', { person: name });
    account = r.account;
    await load();
  } catch (e2) { err('pick-error', e2.message); await load(); }
}

document.querySelectorAll('[data-logout]').forEach(b => b.onclick = async () => {
  // Wer sich abmeldet, bekommt auf diesem Gerät keine Benachrichtigungen mehr
  try {
    const sub = swReg && await swReg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    $('push-toggle').checked = false;
  } catch {}
  try { await api('/api/logout', {}); } catch {}
  setSession(null);
  authView = 'start';
  render();
});

// ---------- Umschlag ----------
$('open-go').onclick = async () => {
  $('open-go').disabled = true;
  try {
    const r = await api('/api/reveal', {});
    reveal(r);
    if (r.first) state.opened.push(account.person);
    render();
  } catch (e2) {
    err('ready-error', e2.message);
    if (!account) render();
  } finally { $('open-go').disabled = false; }
};

function reveal(r) {
  $('auth').hidden = true;
  $('ready').hidden = true;
  $('wichtel').hidden = true;
  $('reveal').hidden = false;
  $('who').textContent = r.to;
  const pills = $('pills');
  pills.innerHTML = '';
  const add = (label, value) => {
    if (!value) return;
    const s = document.createElement('span');
    s.className = 'pill';
    s.innerHTML = label + ': <b></b>';
    s.querySelector('b').textContent = value;
    pills.appendChild(s);
  };
  add('Größe', r.size);
  add('Budget', r.budget);
  add('Bescherung', r.bescherung);
  $('reveal-note').textContent = '';
  // Wünsche der gezogenen Person
  $('their-title').textContent = `${r.to}s Wünsche`;
  const dl = $('their-wishes');
  dl.innerHTML = '';
  const tw = r.theirWishes || {};
  for (const [k, label] of [['farbe', 'Farben'], ['schnitt', 'Schnitt'], ['sonst', 'Sonstiges']]) {
    if (!tw[k]) continue;
    const dt = document.createElement('dt'); dt.textContent = label;
    const dd = document.createElement('dd'); dd.textContent = tw[k];
    dl.append(dt, dd);
  }
  $('their-empty').hidden = dl.children.length > 0;
  $('their-empty').textContent = `${r.to} hat noch keine Wünsche eingetragen. Schau später noch mal rein.`;
  // Eigene Wünsche
  const mine = r.mine || {};
  $('w-farbe').value = mine.farbe || '';
  $('w-schnitt').value = mine.schnitt || '';
  $('w-sonst').value = mine.sonst || '';
  $('wish-status').textContent = '';

  const env = $('envelope');
  env.classList.remove('open');
  requestAnimationFrame(() => requestAnimationFrame(() => env.classList.add('open')));
  window.scrollTo(0, 0);
}

$('wish-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('wish-save').disabled = true;
  $('wish-status').textContent = '';
  try {
    await api('/api/wishes', { wishes: {
      farbe: $('w-farbe').value, schnitt: $('w-schnitt').value, sonst: $('w-sonst').value,
    } });
    $('wish-status').textContent = 'Gespeichert ✓';
  } catch (err) {
    $('wish-status').textContent = err.message;
  } finally {
    $('wish-save').disabled = false;
  }
});

$('close-reveal').onclick = () => {
  $('reveal').hidden = true;
  $('envelope').classList.remove('open');
  render();
  window.scrollTo(0, 0);
};

// ---------- Gastzugänge (nur Admin) ----------
let guestEditing = null;   // id des Gasts, dessen Rechte gerade geändert werden
const guestLink = (code) => `${location.origin}/#gast=${code}`;
function guestAreasBox(selected) {
  const box = $('guest-areas'); box.innerHTML = '';
  for (const [id, name, what] of GUEST_AREAS) {
    const l = el('label', 'check-row');
    const c = el('input'); c.type = 'checkbox'; c.value = id; c.checked = selected.includes(id);
    c.onchange = guestFormExtras;
    const t = el('span'); t.append(el('b', '', name), el('small', 'muted', ` · ${what}`));
    l.append(c, t);
    box.append(l);
  }
  guestFormExtras();
}
function guestFormExtras() {
  const w = !!$('guest-areas').querySelector('input[value="wichteln"]:checked');
  $('guest-size-row').hidden = !w;
  $('guest-wichtel-note').hidden = !w;
}
function openGuestForm(g) {
  guestEditing = g?.id || null;
  $('guest-form').hidden = false;
  $('guest-name').value = g?.name || '';
  $('guest-size').value = g?.size || '';
  guestAreasBox(g ? g.areas : ['wichteln']);
  $('guest-save').textContent = g ? 'Speichern' : 'Link erstellen';
  err('guest-error', '');
  $('guest-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => $('guest-name').focus({ preventScroll: true }), 300);
}
$('guest-new').onclick = () => openGuestForm(null);
$('guest-cancel').onclick = () => { $('guest-form').hidden = true; guestEditing = null; };
$('guest-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  err('guest-error', '');
  const areas = [...$('guest-areas').querySelectorAll('input:checked')].map(c => c.value);
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    const wasNew = !guestEditing;
    const r = await api('/api/admin/guest/save', { id: guestEditing, name: $('guest-name').value, areas, size: $('guest-size').value });
    $('guest-form').hidden = true;
    const id = guestEditing || r.guests[r.guests.length - 1]?.id;
    guestEditing = null;
    renderGuests(r, id, wasNew ? 'Link erstellt ✓ Schick ihn jetzt dem Gast.' : 'Gespeichert ✓');
  } catch (e2) { err('guest-error', e2.message); }
  finally { if (btn) btn.disabled = false; }
});
async function loadGuests() {
  try { renderGuests(await api('/api/admin/guests', {})); } catch (e2) { err('guest-list-error', e2.message); }
}
function renderGuests(r, okId = null, okText = '') {
  err('guest-list-error', '');
  const ul = $('guest-list'); ul.innerHTML = '';
  $('guest-empty').hidden = r.guests.length > 0;
  for (const g of r.guests) {
    const li = el('li');
    const head = el('div');
    head.append(el('span', 'who', `🎟️ ${g.name}`), el('span', 'user', g.used ? ' · war schon da' : ' · Link noch nicht geöffnet'));
    const chips = el('div', 'g-areas');
    for (const [id, name] of GUEST_AREAS) if (g.areas.includes(id)) chips.append(el('span', 'g-area', name));
    if (g.size && g.areas.includes('wichteln')) chips.append(el('span', 'g-area', `Größe ${g.size}`));
    const link = el('div', 'g-link');
    const inp = el('input'); inp.readOnly = true; inp.value = guestLink(g.code); inp.onclick = () => inp.select();
    const copy = el('button', 'small-btn', navigator.share ? '📤 Teilen' : '📋 Kopieren'); copy.type = 'button';
    copy.onclick = async () => {
      const text = `Hallo ${g.name}! Hier ist dein Gastzugang für die Gören-App 🎟️`;
      try {
        if (navigator.share) { await navigator.share({ title: 'Gören', text, url: inp.value }); return; }
        await navigator.clipboard.writeText(inp.value);
        copy.textContent = '✓ Kopiert';
      } catch { inp.select(); }
      setTimeout(() => { copy.textContent = navigator.share ? '📤 Teilen' : '📋 Kopieren'; }, 2000);
    };
    link.append(inp, copy);
    const acts = el('div', 'g-acts');
    const edit = el('button', 'link', '✏️ Rechte ändern'); edit.type = 'button'; edit.onclick = () => openGuestForm(g);
    const rev = el('button', 'link', '🚫 Zugang entziehen'); rev.type = 'button';
    rev.onclick = async () => {
      if (!confirm(`${g.name} den Zugang entziehen? Der Link funktioniert dann nicht mehr${g.inDraw ? ' und sie wichtelt nicht mehr mit' : ''}.`)) return;
      try { renderGuests(await api('/api/admin/guest/revoke', { id: g.id })); } catch (e2) { err('guest-list-error', e2.message); }
    };
    acts.append(edit, rev);
    li.append(head, chips, link, acts);
    if (g.id === okId && okText) li.append(el('p', 'ok', okText));
    ul.append(li);
  }
}

// Mit einem Gast-Link geöffnet (…/#gast=…): als Gast anmelden
async function start() {
  const m = /^#gast=([0-9a-f]{48})$/.exec(location.hash);
  if (!m) { load(); return; }
  history.replaceState(null, '', location.pathname + '#start');
  if (token) {
    try { const st = await api('/api/state'); if (st.account && !st.account.guest
      && !confirm('Das ist ein Gast-Link. Wenn du weitermachst, wirst du hier abgemeldet und bist als Gast drin. Weiter?')) { load(); return; } } catch {}
  }
  try { const r = await api('/api/guest/login', { code: m[1] }); setSession(r.token); }
  catch (e2) { alert(e2.message); }
  load();
}
start();
initPush();
