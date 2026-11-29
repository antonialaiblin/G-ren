import { DurableObject } from 'cloudflare:workers';
import { PEOPLE, BUDGET, BESCHERUNG, ROUND, RESET, NEUES_PASSWORT, ADMIN, FRIENDSMAS, FESTE_TERMINE } from './config.js';
import { draw, hashPin, addToPairs, removeFromPairs } from './draw.js';
import { pwHash, hashPw, pwOk, newToken, cleanUsername } from './auth.js';
import { newVapidKeys, sendPush, pushEndpointOk } from './push.js';

const MAX_TRIES = 5;          // falsche Passwörter, bevor gesperrt wird
const LOCK_MS = 10 * 60_000;  // 10 Minuten Sperre

// Gastzugänge: Bereiche, die die Admin einem Gast erlauben kann
export const GUEST_AREAS = ['wichteln', 'kalender', 'umfragen', 'chat'];
// Was ein Gast in welchem Bereich darf (alles andere ist für Gäste gesperrt)
const GUEST_PATHS = {
  wichteln: ['/api/reveal', '/api/wishes'],
  kalender: ['/api/events/add', '/api/events/delete', '/api/finds/answer'],
  umfragen: ['/api/polls/vote', '/api/polls/idea', '/api/forms/answer', '/api/img/upload'],
  chat: ['/api/chat/messages', '/api/chat/send'],
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

export class Wichtel extends DurableObject {
  async load() {
    let s = await this.ctx.storage.get('state');
    let changed = false;
    const names = PEOPLE.map(p => p.name);
    const sameNames = s && s.names && s.names.join('|') === names.join('|');
    if (!s || s.round !== ROUND || !sameNames) {
      // Neue Runde: neu auslosen. Accounts bleiben erhalten, nur Brief-Status und Wünsche starten neu.
      s = {
        round: ROUND, names, pairs: draw(names), pins: {}, opened: {}, wishes: {},
        accounts: s?.accounts || {}, sessions: s?.sessions || {}, fails: {}, resets: s?.resets || {},
        events: s?.events || [],
      };
      changed = true;
    }
    s.accounts ||= {};
    s.sessions ||= {};
    s.fails ||= {};
    s.wishes ||= {};
    s.resets ||= {};
    s.newpws ||= {};
    s.events ||= [];
    s.push ||= {};
    s.guests ||= {};   // Gastzugänge: id -> { id, name, code, areas, size, at, revoked }
    s.polls ||= [];
    s.chats ||= [];
    s.forms ||= [];
    // Bucket List: Kategorien und Einträge
    s.bucket ||= {
      cats: [
        { id: 'urlaub', name: 'Urlaub', emoji: '🏖️' },
        { id: 'berlin', name: 'Unternehmungen in Berlin', emoji: '🏙️' },
        { id: 'geschenke', name: 'Geburtstagsgeschenke', emoji: '🎁', gifts: true },
      ],
      // Erste Ideen von Toni (sieht die jeweilige Person nicht)
      items: [
        { id: newId(), cat: 'geschenke', text: 'Kart fahren 🏎️', for: 'Leo', by: ADMIN, at: Date.now(), likes: [ADMIN], done: null },
        { id: newId(), cat: 'geschenke', text: 'Escape Room 🔐', for: 'Lilly', by: ADMIN, at: Date.now(), likes: [ADMIN], done: null },
      ],
    };
    s.stammtisch ||= { day: 3, done: {} };
    s.seeded ||= {};
    // Stammtisch ist standardmäßig mittwochs (einmalig umstellen)
    if (!s.seeded['stammtisch-mi']) { s.stammtisch.day = 3; s.seeded['stammtisch-mi'] = true; changed = true; }
    s.imgs ||= {};    // hochgeladene Bilder (Umfragen, Fragebögen): id -> { by, at }; das Bild selbst liegt unter img:<id>   // Fragebögen (wie Google Forms)
    // Der große Gören-Chat mit allen
    const all = s.chats.find(c => c.id === 'all');
    if (!all) { s.chats.unshift({ id: 'all', name: 'Gören-Chat 💬', members: [...s.names], at: Date.now() }); changed = true; }
    else if (all.members.join('|') !== s.names.join('|')) { all.members = [...s.names]; changed = true; }
    s.finds ||= [];   // „Wann könnt ihr?“-Abstimmungen für den Kalender
    s.seeded ||= {};
    // Friendsmas steht automatisch im Kalender (nur einmal, danach kann Toni ihn wie jeden Termin löschen)
    if (FRIENDSMAS && !s.seeded[FRIENDSMAS]) {
      if (!s.events.some(e => e.day === FRIENDSMAS && /friendsmas/i.test(e.title))) {
        s.events.push({ id: `friendsmas-${FRIENDSMAS}`, day: FRIENDSMAS, title: 'Friendsmas 🎄🎁', by: ADMIN, at: Date.now() });
        s.events.sort((a, b) => a.day.localeCompare(b.day));
      }
      s.seeded[FRIENDSMAS] = true;
      changed = true;
    }
    // Weitere feste Termine aus config.js (jeder nur einmal)
    for (const t of FESTE_TERMINE || []) {
      const key = `${t.day}|${t.title}`;
      if (s.seeded[key] || !/^\d{4}-\d{2}-\d{2}$/.test(t.day)) continue;
      if (!s.events.some(e => e.day === t.day && e.title === t.title)) {
        s.events.push({ id: `fest-${t.day}-${Math.random().toString(36).slice(2, 6)}`, day: t.day, ...(t.end && t.end > t.day ? { end: t.end } : {}), title: t.title, by: ADMIN, at: Date.now() });
        s.events.sort((a, b) => a.day.localeCompare(b.day));
      }
      s.seeded[key] = true;
      changed = true;
    }
    // Stammtisch steht jede Woche automatisch am Stammtisch-Tag im Kalender (diese und nächste Woche),
    // die Abstimmung kann ihn dann noch auf einen anderen Tag verschieben
    if (s.stammtisch.day) {
      const now = berlinNow();
      const mon = addDays(now.day, 1 - now.wd);
      for (const week of [mon, addDays(mon, 7)]) {
        const st = s.stammtisch;
        st.done[week] ||= {};
        if (st.done[week].auto) continue;
        st.done[week].auto = true;
        changed = true;
        const day = addDays(week, st.day - 1);
        if (day < now.day) continue;
        if (s.events.some(e => /stammtisch/i.test(e.title) && e.day >= week && e.day <= addDays(week, 6))) continue;
        s.events.push({ id: `stammtisch-${week}`, day, title: 'Stammtisch 🍻', by: null, auto: true, at: Date.now() });
        s.events.sort((a, b) => a.day.localeCompare(b.day));
      }
    }

    // Account einer Person zurücksetzen (Passwort vergessen): Zahl in RESET in config.js erhöhen
    for (const [person, n] of Object.entries(RESET || {})) {
      if ((s.resets[person] || 0) >= n) continue;
      for (const [key, a] of Object.entries(s.accounts)) {
        if (a.person !== person) continue;
        delete s.accounts[key];
        for (const [t, sess] of Object.entries(s.sessions)) if (sess.user === key) delete s.sessions[t];
      }
      delete s.pins[person];
      s.resets[person] = n;
      changed = true;
    }
    // Passwort zurücksetzen (NEUES_PASSWORT in config.js): beim nächsten Anmelden wählt sie ein neues
    for (const [person, n] of Object.entries(NEUES_PASSWORT || {})) {
      if ((s.newpws[person] || 0) >= n) continue;
      for (const [key, a] of Object.entries(s.accounts)) {
        if (a.person !== person) continue;
        a.newpw = true;
        a.hash = null;
        a.forgot = null;
        for (const [t, sess] of Object.entries(s.sessions)) if (sess.user === key) delete s.sessions[t];
        delete s.fails[key];
      }
      delete s.fails[person.toLowerCase()];
      s.newpws[person] = n;
      changed = true;
    }
    if (changed) await this.ctx.storage.put('state', s);
    return s;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const s = await this.load();
    const save = () => this.ctx.storage.put('state', s);

    // Wer ist angemeldet?
    const token = request.headers.get('x-session') || '';
    const sess = /^[0-9a-f]{48}$/.test(token) ? s.sessions[token] : null;
    // Gast: mit Einladungslink angemeldet, darf nur die erlaubten Bereiche
    const guest = sess?.guest && s.guests[sess.guest] && !s.guests[sess.guest].revoked ? s.guests[sess.guest] : null;
    const acct = guest ? { username: guest.name, display: guest.name, person: guest.id, guest: true }
      : sess?.user ? s.accounts[sess.user] : null;
    const me = guest ? guest.id : acct?.person && s.names.includes(acct.person) ? acct.person : null;
    const may = (area) => !guest || guest.areas.includes(area);
    // Gäste mit Chat dürfen nur in den großen Gören-Chat
    const chatGuests = () => Object.values(s.guests).filter(g => !g.revoked && g.areas.includes('chat')).map(g => g.id);
    const inChat = (c) => guest ? c.id === 'all' && may('chat') : c.members.includes(me);
    const claimed = () => new Set(Object.values(s.accounts).map(a => a.person).filter(p => s.names.includes(p)));
    const findAcct = (name) => {
      const n = String(name || '').trim().toLowerCase();
      return s.accounts[n] || Object.values(s.accounts).find(a => a.person?.toLowerCase() === n) || null;
    };
    const startSession = (key) => {
      const t = newToken();
      s.sessions[t] = { user: key, at: Date.now() };
      return t;
    };
    const accountInfo = (a) => a?.guest ? {
      username: a.username, person: a.person, display: a.display, home: null, guest: true, areas: [...guest.areas],
    } : a ? {
      username: a.username,
      person: a.person && s.names.includes(a.person) ? a.person : null,
      display: a.display || null,   // selbst gewählter Name für „Hallo …“
      home: a.home || null,         // eigene Übersicht: { order: [...], hidden: [...] }
    } : null;
    // Benachrichtigung an alle anderen schicken, die sie angeschaltet haben
    // onlyFor: nur an diese Personen (z. B. die Mitglieder eines Chats)
    const notify = async (msg, onlyFor = null, link = '/#kalender', alarm = false) => {
      if (!s.vapid) return;
      const subs = Object.entries(s.push).filter(([, p]) => {
        const who = s.accounts[p.user]?.person;
        return who !== me && (!onlyFor || onlyFor.includes(who));
      });
      if (!subs.length) return;
      for (const [, p] of subs) p.msg = { text: msg, at: Date.now(), link, ...(alarm ? { alarm: true } : {}) };
      await save();
      const ok = await Promise.all(subs.map(([ep]) => sendPush(s.vapid, ep, s.origin || url.origin)));
      let gone = false;
      subs.forEach(([ep], i) => { if (!ok[i]) { delete s.push[ep]; gone = true; } });
      if (gone) await save();
    };

    // Adresse der App merken (für Benachrichtigungen, die der Zeitplan verschickt)
    if (path.startsWith('/api/') && s.origin !== url.origin) s.origin = url.origin;

    // ---------- Zeitplan (läuft jede Stunde, siehe wrangler.toml) ----------
    if (path === '/internal/cron') {
      await stammtischTick();
      return json({ ok: true });
    }

    // Stammtisch: am Stammtisch-Tag kommt die Abstimmung für nächste Woche,
    // am Sonntagabend werden alle erinnert, die noch nicht abgestimmt haben.
    async function stammtischTick() {
      const st = s.stammtisch;
      if (!st.day) return;
      const now = berlinNow();
      const nextMon = addDays(now.day, 8 - now.wd);
      const nextSun = addDays(nextMon, 6);
      const week = nextMon;
      st.done[week] ||= {};
      const fixed = s.events.some(e => !e.auto && /stammtisch/i.test(e.title) && e.day >= nextMon && e.day <= nextSun);
      // Abstimmung starten
      if (now.wd === st.day && now.hour >= 10 && !st.done[week].poll && !fixed) {
        const options = [];
        for (let i = 0; i < 7; i++) options.push({ day: addDays(nextMon, i), end: addDays(nextMon, i) });
        s.finds.unshift({ id: newId(), title: 'Stammtisch 🍻', kind: 'stammtisch', week, by: null, options, answers: {}, at: Date.now() });
        st.done[week].poll = now.day;
        await save();
        await notify('🍻 Wann ist nächste Woche Stammtisch und wer ist dabei? Stimm jetzt ab!');
      }
      // Erinnerung am Sonntag ab 18 Uhr
      const open = s.finds.find(f => f.kind === 'stammtisch' && !f.done && f.week === week);
      if (open && now.wd === 7 && now.hour >= 18 && !st.done[week].remind && st.done[week].poll && st.done[week].poll < now.day && !fixed) {
        const missing = s.names.filter(n => !open.answers[n]);
        st.done[week].remind = now.day;
        await save();
        if (missing.length) await notify('🍻 Erinnerung: Du hast noch nicht abgestimmt, wann nächste Woche Stammtisch ist.', missing);
      }
      // Alte Einträge aufräumen
      for (const w of Object.keys(st.done)) if (w < addDays(now.day, -60)) delete st.done[w];
    }

    if (path === '/api/state' && request.method === 'GET') {
      return json({
        names: s.names,
        opened: Object.keys(s.opened),
        claimed: [...claimed()],
        account: accountInfo(acct),
        events: me && may('kalender') ? s.events : [],
        polls: me && may('umfragen') ? s.polls : [],
        // Geschenkideen für eine Person sieht diese Person nicht
        bucket: me && !guest ? { cats: s.bucket.cats, items: s.bucket.items.filter(i => i.for !== me) } : null,
        forms: me && may('umfragen') ? s.forms.map(formView) : [],
        finds: me && may('kalender') ? s.finds : [],
        people: me ? people(may('kalender')) : {},
        chats: me && may('chat') ? myChats() : [],
        // Wer beim Wichteln mitmacht (die Gören und Gäste mit Wichteln)
        wichtlers: Object.keys(s.pairs),
        admin: ADMIN,
        isAdmin: me === ADMIN,   // Kalender sehen nur Angemeldete
        budget: BUDGET,
        bescherung: BESCHERUNG,
        friendsmas: FRIENDSMAS,
        stammtischDay: s.stammtisch.day,
        rings: me && !guest ? s.rings || [] : [],
      });
    }

    // Profil-Infos aller (Anzeigename, Geburtstag, ob es ein Profilbild gibt)
    function people(bdays = true) {
      const out = {};
      for (const a of Object.values(s.accounts)) {
        if (!a.person || !s.names.includes(a.person)) continue;
        // Geburtstage sehen Gäste nur mit Kalender
        out[a.person] = { display: a.display || a.person, birthday: bdays ? a.birthday || null : null, year: bdays ? a.year || null : null, avatar: a.avatar || 0 };
      }
      // Gäste (auch frühere), damit ihre Namen bei Nachrichten und Stimmen stehen
      for (const g of Object.values(s.guests)) out[g.id] = { display: g.name, birthday: null, year: null, avatar: 0, guest: true };
      return out;
    }
    // Fragebogen für die Anzeige: bei anonymen Fragebögen ohne Namen
    function formView(f) {
      const entries = Object.entries(f.responses || {});
      const answered = entries.map(([n]) => n);
      const open = !f.closed;
      // Ergebnisse sieht man, wenn man selbst geantwortet hat, wenn man den Fragebogen erstellt hat oder er beendet ist
      const canSee = !open || f.by === me || answered.includes(me);
      let responses = [];
      if (canSee) {
        responses = f.anonymous
          ? entries.map(([, r]) => ({ who: null, r })).sort(() => Math.random() - 0.5)
          : entries.map(([who, r]) => ({ who, r }));
      }
      return {
        id: f.id, title: f.title, desc: f.desc, by: f.by, at: f.at, closed: f.closed || null, anonymous: !!f.anonymous,
        questions: f.questions, answered, mine: f.responses?.[me] || null, canSee, responses,
      };
    }
    function myChats() {
      return s.chats.filter(inChat).map(c => ({
        id: c.id, name: c.name, members: c.id === 'all' ? [...c.members, ...chatGuests()] : c.members, by: c.by || null, last: c.last || null,
      })).sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0));
    }

    // ---------- Benachrichtigung abholen (fragt das Handy selbst, nachdem es geweckt wurde) ----------
    if (path === '/api/push/latest' && request.method === 'POST') {
      let b = {};
      try { b = await request.json(); } catch {}
      const p = s.push[String(b.endpoint || '')];
      const msg = p?.msg && Date.now() - p.msg.at < 2 * 86400_000 ? p.msg.text : null;
      return json({ text: msg || 'Es gibt Neuigkeiten bei den Gören.', link: p?.msg?.link || '/', alarm: !!(msg && p.msg.alarm) });
    }

    if (request.method !== 'POST') return json({ error: 'Nicht gefunden.' }, 404);
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Ungültige Anfrage.' }, 400); }

    // ---------- Registrieren ----------
    if (path === '/api/register') {
      const username = cleanUsername(body.username);
      if (username.length < 2) return json({ error: 'Bitte einen Namen mit mindestens 2 Zeichen angeben.' }, 400);
      if (!pwOk(body.password)) return json({ error: 'Das Passwort braucht mindestens 4 Zeichen.' }, 400);
      const key = username.toLowerCase();
      const takenPerson = Object.values(s.accounts).some(a => a.person?.toLowerCase() === key);
      if (s.accounts[key] || takenPerson) return json({ error: 'Diesen Namen gibt es schon. Bitte einen anderen wählen.' }, 400);
      const hint = typeof body.hint === 'string' ? body.hint.trim().slice(0, 100) : '';
      s.accounts[key] = { username, ...(await hashPw(body.password)), person: null, hint: hint || null, at: Date.now() };
      const t = startSession(key);
      await save();
      return json({ token: t, account: accountInfo(s.accounts[key]) });
    }

    // ---------- Anmelden ----------
    if (path === '/api/login') {
      const name = String(body.username || '').trim().toLowerCase();
      const f = s.fails[name] || { n: 0, until: 0 };
      if (f.until > Date.now()) {
        const min = Math.ceil((f.until - Date.now()) / 60_000);
        return json({ error: `Zu viele falsche Versuche. Probier es in ${min} Min. noch mal.` }, 429);
      }
      let a = findAcct(name);
      // Wer schon mit der alten PIN geschaut hat: Name + alte PIN funktioniert einmal als Passwort
      const legacy = !a && s.names.find(p => p.toLowerCase() === name);
      if (legacy && s.pins[legacy] && !claimed().has(legacy) && /^\d{4}$/.test(String(body.password))
          && (await hashPin(s.round, legacy, String(body.password))) === s.pins[legacy]) {
        a = { username: legacy, ...(await hashPw(String(body.password))), person: legacy, hint: null, at: Date.now() };
        s.accounts[legacy.toLowerCase()] = a;
        delete s.pins[legacy];
      }
      // Passwort wurde zurückgesetzt: das eingetippte wird ihr neues Passwort
      if (a?.newpw) {
        if (!pwOk(body.password)) return json({ error: 'Dein Passwort wurde zurückgesetzt. Denk dir ein neues aus (mindestens 4 Zeichen) und tipp es oben ein.' }, 400);
        Object.assign(a, await hashPw(body.password), { newpw: false, forgot: null });
        delete s.fails[name];
        const t = startSession(a.username.toLowerCase());
        await save();
        return json({ token: t, account: accountInfo(a), newPassword: true });
      }
      if (!a || typeof body.password !== 'string' || (await pwHash(body.password, a.salt)) !== a.hash) {
        f.n += 1;
        if (f.n >= MAX_TRIES) { f.n = 0; f.until = Date.now() + LOCK_MS; }
        s.fails[name] = f;
        await save();
        return json({ error: 'Name oder Passwort stimmt nicht.' }, 401);
      }
      delete s.fails[name];
      const t = startSession(a.username.toLowerCase());
      await save();
      return json({ token: t, account: accountInfo(a) });
    }

    // ---------- Passwort vergessen: Merkhilfe zeigen ----------
    if (path === '/api/forgot') {
      const a = findAcct(body.username);
      // Die Admin sieht dann in „Accounts verwalten“, wer ein neues Passwort braucht
      if (a && body.notify && !a.forgot) { a.forgot = Date.now(); await save(); }
      return json({ hint: a?.hint || null, admin: ADMIN, newpw: !!a?.newpw });
    }

    // ---------- Gast: mit Einladungslink anmelden ----------
    if (path === '/api/guest/login') {
      const code = String(body.code || '');
      const g = /^[0-9a-f]{48}$/.test(code) && Object.values(s.guests).find(x => x.code === code && !x.revoked);
      if (!g) return json({ error: 'Dieser Gast-Link gilt nicht (mehr). Frag bei den Gören nach einem neuen.' }, 404);
      const t = newToken();
      s.sessions[t] = { guest: g.id, at: Date.now() };
      g.used = Date.now();
      await save();
      return json({ token: t });
    }

    // Ab hier muss man angemeldet sein
    if (!acct) return json({ error: 'Bitte melde dich an.', auth: true }, 401);

    // Gäste dürfen nur, was die Admin erlaubt hat
    if (guest) {
      const ok = ['/api/logout', '/api/avatar', '/api/img'].includes(path)
        || guest.areas.some(a => (GUEST_PATHS[a] || []).includes(path));
      if (!ok) return json({ error: 'Das darfst du als Gast leider nicht.' }, 403);
    }

    if (path === '/api/logout') {
      delete s.sessions[token];
      await save();
      return json({ ok: true });
    }

    // ---------- Einstellungen: eigener Name ----------
    if (path === '/api/me/name') {
      const name = cleanUsername(body.name);
      if (name.length < 2) return json({ error: 'Der Name braucht mindestens 2 Zeichen.' }, 400);
      acct.display = name;
      await save();
      return json({ ok: true, account: accountInfo(acct) });
    }

    // ---------- Einstellungen: eigenes Passwort ----------
    if (path === '/api/me/password') {
      if (typeof body.old !== 'string' || (await pwHash(body.old, acct.salt)) !== acct.hash)
        return json({ error: 'Dein jetziges Passwort stimmt nicht.' }, 400);
      if (!pwOk(body.password)) return json({ error: 'Das neue Passwort braucht mindestens 4 Zeichen.' }, 400);
      Object.assign(acct, await hashPw(body.password), { forgot: null });
      // Auf anderen Geräten abmelden, hier angemeldet bleiben
      for (const [t, ss] of Object.entries(s.sessions)) if (ss.user === sess.user && t !== token) delete s.sessions[t];
      await save();
      return json({ ok: true });
    }

    // ---------- Einstellungen: Benachrichtigungen ----------
    if (path === '/api/push/key') {
      if (!s.vapid) { s.vapid = await newVapidKeys(); await save(); }
      return json({ key: s.vapid.publicKey });
    }
    if (path === '/api/push/subscribe') {
      const ep = String(body.subscription?.endpoint || '');
      if (!pushEndpointOk(ep)) return json({ error: 'Dieses Handy kann leider keine Benachrichtigungen empfangen.' }, 400);
      if (!s.push[ep] && Object.keys(s.push).length >= 100) return json({ error: 'Zu viele Geräte angemeldet.' }, 400);
      s.push[ep] = { user: sess.user, at: Date.now() };
      await save();
      return json({ ok: true });
    }
    if (path === '/api/push/unsubscribe') {
      const ep = String(body.endpoint || '');
      if (s.push[ep]?.user === sess.user) { delete s.push[ep]; await save(); }
      return json({ ok: true });
    }

    // ---------- Person wählen ("Wer bist du?") ----------
    if (path === '/api/claim') {
      if (me) return json({ error: 'Dein Account ist schon mit einer Person verbunden.' }, 400);
      if (!s.names.includes(body.person)) return json({ error: 'Diesen Namen gibt es nicht.' }, 404);
      if (claimed().has(body.person)) return json({ error: `${body.person} ist schon mit einem anderen Account verbunden.` }, 400);
      if (s.pins[body.person]) return json({ error: `${body.person} hat schon mit einer PIN geschaut. Bitte melde dich mit deinem Namen und der alten PIN als Passwort an.` }, 400);
      acct.person = body.person;
      await save();
      return json({ ok: true, account: accountInfo(acct) });
    }

    if (!me) return json({ error: 'Bitte wähl zuerst aus, wer du bist.' }, 403);

    // ---------- Profil: Geburtstag ----------
    // Eigene Übersicht: Reihenfolge und ausgeblendete Elemente
    if (path === '/api/me/home') {
      const clean = (x) => (Array.isArray(x) ? x : []).map(String).filter(v => /^[a-z0-9-]{1,30}$/.test(v)).slice(0, 30);
      acct.home = { order: clean(body.order), hidden: clean(body.hidden) };
      await save();
      return json({ ok: true, account: accountInfo(acct) });
    }
    if (path === '/api/me/profile') {
      const md = String(body.birthday || '');
      const m = /^(\d{2})-(\d{2})$/.exec(md);
      const ok = m && !isNaN(Date.parse(`2000-${md}`)) && new Date(`2000-${md}`).getUTCDate() === Number(m[2]);
      if (!ok) return json({ error: 'Bitte Tag und Monat von deinem Geburtstag wählen.' }, 400);
      const y = body.year ? Number(body.year) : null;
      if (y !== null && !(Number.isInteger(y) && y >= 1920 && y <= new Date().getFullYear())) return json({ error: 'Das Geburtsjahr stimmt nicht.' }, 400);
      acct.birthday = md;
      acct.year = y;
      await save();
      return json({ ok: true, people: people() });
    }

    // ---------- Profil: Profilbild ----------
    if (path === '/api/me/avatar') {
      const img = body.image;
      if (img === null) {
        await this.ctx.storage.delete(`avatar:${me}`);
        acct.avatar = 0;
      } else {
        if (typeof img !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 300_000)
          return json({ error: 'Das Bild ist zu groß oder kein Bild.' }, 400);
        await this.ctx.storage.put(`avatar:${me}`, img);
        acct.avatar = Date.now();
      }
      await save();
      return json({ ok: true, people: people() });
    }
    if (path === '/api/avatar') {
      const img = s.names.includes(body.person) ? await this.ctx.storage.get(`avatar:${body.person}`) : null;
      return json({ image: img || null });
    }

    // ---------- Chat ----------
    const chat = s.chats.find(c => c.id === body.chat && inChat(c));
    if (path === '/api/chats/add') {
      const name = String(body.name || '').trim().slice(0, 60);
      if (!name) return json({ error: 'Bitte gib dem Chat einen Namen.' }, 400);
      const members = [...new Set([me, ...(Array.isArray(body.members) ? body.members : [])])].filter(n => s.names.includes(n));
      if (members.length < 2) return json({ error: 'Bitte wähl mindestens eine weitere Person aus.' }, 400);
      if (s.chats.length >= 60) return json({ error: 'Es gibt schon zu viele Chats. Lösch erst einen alten.' }, 400);
      const c = { id: newId(), name, members: s.names.filter(n => members.includes(n)), by: me, at: Date.now() };
      s.chats.push(c);
      await save();
      await notify(`💬 ${acct.display || me} hat dich in den Chat „${name}“ geholt.`, c.members, '/#chat');
      return json({ ok: true, chats: myChats(), id: c.id });
    }
    if (path === '/api/chats/delete') {
      if (!chat || chat.id === 'all') return json({ error: 'Diesen Chat kann man nicht löschen.' }, 400);
      if (chat.by !== me) return json({ error: 'Nur wer den Chat erstellt hat, kann ihn löschen.' }, 403);
      s.chats = s.chats.filter(c => c.id !== chat.id);
      await this.ctx.storage.delete(`chat:${chat.id}`);
      await save();
      return json({ ok: true, chats: myChats() });
    }
    if (path === '/api/chat/messages') {
      if (!chat) return json({ error: 'Diesen Chat gibt es nicht (mehr).' }, 404);
      const msgs = (await this.ctx.storage.get(`chat:${chat.id}`)) || [];
      const since = Number(body.since) || 0;
      return json({ messages: msgs.filter(x => x.at > since), chats: myChats() });
    }
    if (path === '/api/chat/send') {
      if (!chat) return json({ error: 'Diesen Chat gibt es nicht (mehr).' }, 404);
      const text = String(body.text || '').trim().slice(0, 2000);
      if (!text) return json({ error: 'Schreib erst etwas.' }, 400);
      const msgs = (await this.ctx.storage.get(`chat:${chat.id}`)) || [];
      const last = msgs.length ? msgs[msgs.length - 1].at : 0;
      const msg = { id: newId(), from: me, text, at: Math.max(Date.now(), last + 1) };
      msgs.push(msg);
      if (msgs.length > 1000) msgs.splice(0, msgs.length - 1000);
      chat.last = { at: msg.at, from: me, text: text.slice(0, 80) };
      await this.ctx.storage.put(`chat:${chat.id}`, msgs);
      await save();
      const short = text.length > 80 ? text.slice(0, 80) + '…' : text;
      await notify(`💬 ${acct.display || me} (${chat.name}): ${short}`, chat.members, '/#chat');
      return json({ ok: true, message: msg });
    }

    // ---------- Umschlag öffnen ----------
    if (path === '/api/reveal') {
      const to = s.pairs[me];
      if (!to) return json({ error: 'Du bist bei dieser Wichtel-Runde nicht dabei.' }, 400);
      const first = !s.opened[me];
      if (first) s.opened[me] = Date.now();
      await save();
      const person = PEOPLE.find(p => p.name === to);
      const toGuest = s.guests[to];
      return json({
        first, to: toGuest ? toGuest.name : to,
        size: toGuest ? toGuest.size || '' : person ? person.size : '',
        theirWishes: s.wishes[to] || null,
        mine: s.wishes[me] || null,
        budget: BUDGET, bescherung: BESCHERUNG,
      });
    }

    // ---------- Eigene Wünsche speichern ----------
    if (path === '/api/wishes') {
      if (!s.opened[me]) return json({ error: 'Bitte zuerst den Umschlag öffnen.' }, 403);
      const w = body.wishes || {};
      const clean = (v) => String(v || '').trim().slice(0, 300);
      s.wishes[me] = { farbe: clean(w.farbe), schnitt: clean(w.schnitt), sonst: clean(w.sonst), at: Date.now() };
      await save();
      return json({ ok: true, mine: s.wishes[me] });
    }

    // ---------- Accounts verwalten (nur die Admin) ----------
    if (path.startsWith('/api/admin/')) {
      if (me !== ADMIN) return json({ error: 'Das darf nur die Admin.' }, 403);
      const list = () => json({
        accounts: Object.entries(s.accounts).map(([key, a]) => ({
          key, username: a.username, person: a.person && s.names.includes(a.person) ? a.person : null, forgot: !!a.forgot,
        })).sort((x, y) => (x.person || '~').localeCompare(y.person || '~')),
      });
      if (path === '/api/admin/accounts') return list();

      // ---------- Gastzugänge ----------
      const guestList = () => json({
        guests: Object.values(s.guests).filter(g => !g.revoked).sort((a, b) => a.at - b.at).map(g => ({
          id: g.id, name: g.name, code: g.code, areas: g.areas, size: g.size || '', used: g.used || null, inDraw: !!s.pairs[g.id],
        })),
      });
      // Wichteln an/aus: Gast in die Auslosung ein- oder ausbauen. Wessen Brief sich ändert, wird benachrichtigt.
      const changedLetter = [];
      const setDraw = (g, on) => {
        let x = null;
        if (on && !s.pairs[g.id]) x = addToPairs(s.pairs, g.id, s.opened);
        if (!on && s.pairs[g.id]) {
          x = removeFromPairs(s.pairs, g.id);
          delete s.opened[g.id];
          delete s.wishes[g.id];
        }
        if (x && s.opened[x]) { delete s.opened[x]; changedLetter.push(x); }
      };
      const tellChanged = async (g, on) => {
        const members = changedLetter.filter(x => s.names.includes(x));
        if (members.length) await notify(on
          ? `📬 Dein Wichtel-Brief hat sich geändert, weil ${g.name} jetzt mitwichtelt. Schau noch mal rein!`
          : `📬 Dein Wichtel-Brief hat sich geändert. Schau noch mal rein!`, members, '/');
      };
      if (path === '/api/admin/guests') return guestList();
      if (path === '/api/admin/guest/save') {
        const name = cleanUsername(body.name);
        if (name.length < 2) return json({ error: 'Bitte gib dem Gast einen Namen (mind. 2 Zeichen).' }, 400);
        const areas = GUEST_AREAS.filter(a => Array.isArray(body.areas) && body.areas.includes(a));
        if (!areas.length) return json({ error: 'Bitte wähl mindestens einen Bereich aus, den der Gast benutzen darf.' }, 400);
        let g = body.id ? s.guests[String(body.id)] : null;
        if (body.id && (!g || g.revoked)) return json({ error: 'Diesen Gast gibt es nicht mehr.' }, 404);
        const low = name.toLowerCase();
        if (s.names.some(n => n.toLowerCase() === low) || Object.values(s.guests).some(x => x !== g && !x.revoked && x.name.toLowerCase() === low))
          return json({ error: 'Diesen Namen gibt es schon. Nimm z. B. noch den Nachnamen dazu.' }, 400);
        if (!g) {
          if (Object.values(s.guests).filter(x => !x.revoked).length >= 20) return json({ error: 'Es gibt schon 20 Gäste. Entzieh erst einem alten den Zugang.' }, 400);
          g = { id: `gast_${newId()}`, code: newToken(), at: Date.now(), by: me };
          s.guests[g.id] = g;
        }
        g.name = name;
        g.areas = areas;
        g.size = String(body.size || '').trim().slice(0, 20);
        setDraw(g, areas.includes('wichteln'));
        await save();
        await tellChanged(g, areas.includes('wichteln'));
        return guestList();
      }
      if (path === '/api/admin/guest/revoke') {
        const g = s.guests[String(body.id || '')];
        if (!g || g.revoked) return json({ error: 'Diesen Gast gibt es nicht mehr.' }, 404);
        setDraw(g, false);
        // Name bleibt gespeichert (für alte Chat-Nachrichten), aber der Link gilt nicht mehr
        g.revoked = Date.now();
        g.code = null;
        g.areas = [];
        for (const [t, ss] of Object.entries(s.sessions)) if (ss.guest === g.id) delete s.sessions[t];
        await save();
        await tellChanged(g, false);
        return guestList();
      }

      const target = s.accounts[String(body.key || '')];
      if (!target) return json({ error: 'Diesen Account gibt es nicht.' }, 404);
      if (path === '/api/admin/password') {
        if (!pwOk(body.password)) return json({ error: 'Das Passwort braucht mindestens 4 Zeichen.' }, 400);
        Object.assign(target, await hashPw(body.password), { forgot: null });
        // Überall abmelden, wo sie mit dem alten Passwort angemeldet war
        for (const [t, ss] of Object.entries(s.sessions)) if (ss.user === body.key && t !== token) delete s.sessions[t];
        delete s.fails[body.key];
        if (target.person) delete s.fails[target.person.toLowerCase()];
        await save();
        return list();
      }
      return json({ error: 'Nicht gefunden.' }, 404);
    }

    // ---------- Kalender ----------
    if (path === '/api/events/add') {
      const day = String(body.day || '');
      const end = body.end ? String(body.end) : '';
      const title = String(body.title || '').trim().slice(0, 80);
      if (!isDay(day)) return json({ error: 'Bitte ein Datum wählen.' }, 400);
      if (end && (!isDay(end) || end < day)) return json({ error: 'Das Ende muss nach dem Anfang liegen.' }, 400);
      if (!title) return json({ error: 'Bitte schreib kurz, was los ist.' }, 400);
      if (s.events.length >= 500) return json({ error: 'Der Kalender ist voll.' }, 400);
      const id = newId();
      s.events.push({ id, day, ...(end && end !== day ? { end } : {}), title, by: me, at: Date.now() });
      s.events.sort((a, b) => a.day.localeCompare(b.day));
      // Stammtisch fest eingetragen? Dann braucht es keine Abstimmung (und keine Erinnerung) für diese Woche
      if (/stammtisch/i.test(title)) {
        s.finds = s.finds.filter(f => !(f.kind === 'stammtisch' && !f.done && day >= f.week && day <= addDays(f.week, 6)));
        const wk = addDays(day, 1 - berlinNow(new Date(`${day}T12:00:00Z`)).wd);
        s.events = s.events.filter(e => !(e.auto && e.day >= wk && e.day <= addDays(wk, 6)));
      }
      await save();
      const [, mm, dd] = day.split('-').map(Number);
      const who = acct.display || me;
      await notify(`📅 ${who} hat einen Termin eingetragen: ${dd}.${mm}. ${title}`);
      return json({ ok: true, events: s.events });
    }
    if (path === '/api/events/delete') {
      const ev = s.events.find(e => e.id === body.id);
      if (!ev) return json({ error: 'Diesen Termin gibt es nicht mehr.' }, 404);
      if (ev.by !== me && (!ev.auto || guest)) return json({ error: 'Nur wer den Termin eingetragen hat, kann ihn löschen.' }, 403);
      s.events = s.events.filter(e => e.id !== body.id);
      await save();
      return json({ ok: true, events: s.events });
    }

    // ---------- Bucket List ----------
    const bucketView = () => ({ cats: s.bucket.cats, items: s.bucket.items.filter(i => i.for !== me) });
    if (path === '/api/bucket/add') {
      const cat = s.bucket.cats.find(c => c.id === body.cat);
      if (!cat) return json({ error: 'Diese Kategorie gibt es nicht.' }, 404);
      const text = String(body.text || '').trim().replace(/\s+/g, ' ').slice(0, 140);
      if (!text) return json({ error: 'Schreib kurz, was ihr machen wollt.' }, 400);
      if (s.bucket.items.length >= 500) return json({ error: 'Die Bucket List ist voll.' }, 400);
      const forWho = cat.gifts && s.names.includes(body.for) && body.for !== me ? body.for : null;
      s.bucket.items.push({ id: newId(), cat: cat.id, text, by: me, at: Date.now(), likes: [me], done: null, ...(forWho ? { for: forWho } : {}) });
      await save();
      return json({ ok: true, bucket: bucketView() });
    }
    if (path === '/api/bucket/catdel') {
      const c = s.bucket.cats.find(x => x.id === body.id);
      if (!c) return json({ error: 'Diese Kategorie gibt es nicht mehr.' }, 404);
      if (s.bucket.cats.length <= 1) return json({ error: 'Eine Kategorie muss bleiben.' }, 400);
      if (s.bucket.items.some(i => i.cat === c.id)) return json({ error: 'In der Kategorie stehen noch Einträge. Lösch die zuerst.' }, 400);
      s.bucket.cats = s.bucket.cats.filter(x => x !== c);
      await save();
      return json({ ok: true, bucket: bucketView() });
    }
    if (path === '/api/bucket/cat') {
      const name = String(body.name || '').trim().slice(0, 40);
      const emoji = String(body.emoji || '').trim().slice(0, 8) || '⭐';
      if (!name) return json({ error: 'Bitte gib der Kategorie einen Namen.' }, 400);
      // Bestehende Kategorie bearbeiten (umbenennen, anderes Emoji)
      if (body.id) {
        const c = s.bucket.cats.find(x => x.id === body.id);
        if (!c) return json({ error: 'Diese Kategorie gibt es nicht mehr.' }, 404);
        if (s.bucket.cats.some(x => x !== c && x.name.toLowerCase() === name.toLowerCase())) return json({ error: 'Diese Kategorie gibt es schon.' }, 400);
        c.name = name; c.emoji = emoji;
        await save();
        return json({ ok: true, bucket: bucketView() });
      }
      if (s.bucket.cats.length >= 12) return json({ error: 'Es gibt schon genug Kategorien.' }, 400);
      if (s.bucket.cats.some(c => c.name.toLowerCase() === name.toLowerCase())) return json({ error: 'Diese Kategorie gibt es schon.' }, 400);
      s.bucket.cats.push({ id: newId(), name, emoji, by: me });
      await save();
      return json({ ok: true, bucket: bucketView() });
    }
    if (path.startsWith('/api/bucket/')) {
      const item = s.bucket.items.find(i => i.id === body.id && i.for !== me);
      if (!item) return json({ error: 'Diesen Eintrag gibt es nicht mehr.' }, 404);
      if (path === '/api/bucket/done') item.done = item.done ? null : { by: me, at: Date.now() };
      else if (path === '/api/bucket/like') item.likes = item.likes.includes(me) ? item.likes.filter(x => x !== me) : [...item.likes, me];
      else if (path === '/api/bucket/delete') {
        if (item.by !== me) return json({ error: 'Nur wer es eingetragen hat, kann es löschen.' }, 403);
        s.bucket.items = s.bucket.items.filter(i => i !== item);
      } else return json({ error: 'Nicht gefunden.' }, 404);
      await save();
      return json({ ok: true, bucket: bucketView() });
    }

    // ---------- Stammtisch-Tag einstellen (gilt für alle) ----------
    if (path === '/api/stammtisch') {
      const d = Number(body.day);
      if (!(Number.isInteger(d) && d >= 0 && d <= 7)) return json({ error: 'Bitte einen Wochentag wählen.' }, 400);
      s.stammtisch.day = d;
      await save();
      return json({ ok: true, stammtischDay: d });
    }

    // ---------- „Wann könnt ihr?“ ----------
    if (path === '/api/finds/add') {
      const title = String(body.title || '').trim().slice(0, 80);
      if (!title) return json({ error: 'Bitte schreib kurz, worum es geht.' }, 400);
      const opts = (Array.isArray(body.options) ? body.options : []).slice(0, 20)
        .map(o => ({ day: String(o?.day || ''), end: String(o?.end || o?.day || '') }))
        .filter(o => isDay(o.day) && isDay(o.end) && o.end >= o.day);
      if (opts.length < 2) return json({ error: 'Bitte mindestens zwei mögliche Termine angeben.' }, 400);
      if (s.finds.length >= 50) return json({ error: 'Es gibt schon zu viele Abstimmungen.' }, 400);
      s.finds.unshift({ id: newId(), title, by: me, options: opts, answers: {}, at: Date.now() });
      await save();
      await notify(`🗳️ ${acct.display || me} fragt: Wann könnt ihr? „${title}“`);
      return json({ ok: true, finds: s.finds, events: s.events });
    }
    if (path === '/api/finds/answer') {
      const f = s.finds.find(x => x.id === body.id);
      if (!f) return json({ error: 'Diese Abstimmung gibt es nicht mehr.' }, 404);
      if (f.done) return json({ error: 'Der Termin steht schon fest.' }, 400);
      const picks = [...new Set((Array.isArray(body.picks) ? body.picks : []).filter(i => Number.isInteger(i) && i >= 0 && i < f.options.length))];
      f.answers[me] = picks;
      // Haben alle geantwortet und gibt es einen Termin, an dem alle können? Dann ab in den Kalender.
      let added = null;
      if (s.names.every(n => f.answers[n])) {
        let i = f.options.findIndex((_, k) => s.names.every(n => f.answers[n].includes(k)));
        // Beim Stammtisch: wenn nicht alle können, gewinnt der Tag mit den meisten Stimmen (mindestens 2)
        if (i < 0 && f.kind === 'stammtisch') {
          const votes = f.options.map((_, k) => s.names.filter(n => f.answers[n].includes(k)).length);
          const best = Math.max(...votes);
          if (best >= 2) i = votes.indexOf(best);
        }
        // Stammtisch abgestimmt: der automatische Termin dieser Woche wird ersetzt
        if (f.kind === 'stammtisch') s.events = s.events.filter(e => !(e.auto && e.day >= f.week && e.day <= addDays(f.week, 6)));
        if (i >= 0) {
          const o = f.options[i];
          added = { id: newId(), day: o.day, ...(o.end !== o.day ? { end: o.end } : {}), title: f.title, by: f.by, ...(f.kind === 'stammtisch' ? { who: s.names.filter(n => f.answers[n].includes(i)) } : {}), at: Date.now() };
          s.events.push(added);
          s.events.sort((a, b) => a.day.localeCompare(b.day));
          f.done = { option: i, event: added.id };
        }
      }
      await save();
      if (added) {
        const [, mm, dd] = added.day.split('-').map(Number);
        const allCan = s.names.every(n => f.answers[n].includes(f.done.option));
        await notify(allCan ? `🎉 Alle können! „${f.title}“ steht jetzt am ${dd}.${mm}. im Kalender.`
          : `🎉 „${f.title}“ ist am ${dd}.${mm}. (da können die meisten). Steht im Kalender!`);
      }
      return json({ ok: true, finds: s.finds, events: s.events, added: !!added });
    }
    if (path === '/api/finds/delete') {
      const f = s.finds.find(x => x.id === body.id);
      if (!f) return json({ error: 'Diese Abstimmung gibt es nicht mehr.' }, 404);
      if (f.by && f.by !== me) return json({ error: 'Nur wer gefragt hat, kann die Abstimmung löschen.' }, 403);
      s.finds = s.finds.filter(x => x.id !== body.id);
      await save();
      return json({ ok: true, finds: s.finds, events: s.events });
    }

    // ---------- Bilder für Umfragen und Fragebögen ----------
    const imgOk = (id) => (typeof id === 'string' && s.imgs[id] ? id : null);
    const dropImgs = async (ids) => {
      for (const id of ids.filter(imgOk)) { delete s.imgs[id]; await this.ctx.storage.delete(`img:${id}`); }
    };
    // Antworten kommen als Text oder als { t, img }
    const optList = (arr) => {
      const seen = new Set(), out = [];
      for (const o of (Array.isArray(arr) ? arr : [])) {
        const t = String((o && typeof o === 'object' ? o.t : o) || '').trim().replace(/\s+/g, ' ').slice(0, 80);
        if (!t || seen.has(t.toLowerCase())) continue;
        seen.add(t.toLowerCase());
        out.push({ t, img: imgOk(o?.img) });
      }
      return out.slice(0, 20);
    };
    if (path === '/api/img/upload') {
      const img = body.image;
      if (typeof img !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 400_000)
        return json({ error: 'Das Bild ist zu groß oder kein Bild.' }, 400);
      if (Object.keys(s.imgs).length >= 500) return json({ error: 'Der Bilder-Speicher ist voll. Löscht erst alte Umfragen.' }, 400);
      const id = newId() + newId();
      await this.ctx.storage.put(`img:${id}`, img);
      s.imgs[id] = { by: me, at: Date.now() };
      await save();
      return json({ ok: true, id });
    }
    // ---------- Glocke: alle anderen bekommen einen Alarm ----------
    if (path === '/api/ring') {
      s.rings ||= [];
      const text = String(body.text || '').trim().slice(0, 300);
      const img = imgOk(body.img);
      const last = s.rings.find(r => r.by === me);
      if (last && Date.now() - last.at < 20_000) return json({ error: 'Nicht so schnell, die Glocke klingelt noch 🔔' }, 429);
      const ring = { id: newId(), by: me, text, ...(img ? { img } : {}), at: Date.now() };
      s.rings.unshift(ring);
      const old = s.rings.splice(20);
      await dropImgs(old.map(r => r.img));
      await save();
      const who = acct.display || me;
      await notify(`🔔 ${who} klingelt!${text ? ` ${text}` : ''}${img ? ' 📷' : ''}`, null, '/#glocke', true);
      return json({ ok: true, rings: s.rings });
    }
    if (path === '/api/ring/delete') {
      s.rings ||= [];
      const r = s.rings.find(x => x.id === body.id);
      if (!r) return json({ error: 'Das gibt es nicht mehr.' }, 404);
      if (r.by !== me) return json({ error: 'Nur wer geklingelt hat, kann das löschen.' }, 403);
      s.rings = s.rings.filter(x => x !== r);
      await dropImgs([r.img]);
      await save();
      return json({ ok: true, rings: s.rings });
    }
    if (path === '/api/img') {
      const img = imgOk(body.id) ? await this.ctx.storage.get(`img:${body.id}`) : null;
      return json({ image: img || null });
    }

    // ---------- Fragebögen ----------
    const QTYPES = ['short', 'long', 'single', 'multi', 'dropdown', 'scale', 'yesno', 'date'];
    if (path === '/api/forms/add') {
      const title = String(body.title || '').trim().slice(0, 120);
      if (!title) return json({ error: 'Bitte gib dem Fragebogen einen Titel.' }, 400);
      const qs = (Array.isArray(body.questions) ? body.questions : []).slice(0, 30).map(q => {
        const type = QTYPES.includes(q?.type) ? q.type : 'short';
        const ol = optList(q?.options);
        const max = Math.min(10, Math.max(3, Number(q?.max) || 5));
        return {
          id: newId(), type, text: String(q?.text || '').trim().slice(0, 200), required: !!q?.required, img: imgOk(q?.img),
          ...(['single', 'multi', 'dropdown'].includes(type) ? {
            options: ol.map(o => o.t), other: !!q?.other && type !== 'dropdown',
            ...(type !== 'dropdown' && ol.some(o => o.img) ? { optImgs: ol.map(o => o.img) } : {}),
          } : {}),
          ...(type === 'scale' ? { max, low: String(q?.low || '').slice(0, 30), high: String(q?.high || '').slice(0, 30) } : {}),
        };
      });
      if (!qs.length) return json({ error: 'Bitte mindestens eine Frage hinzufügen.' }, 400);
      const bad = qs.findIndex(q => !q.text || (q.options && q.options.length < 2));
      if (bad >= 0) return json({ error: `Frage ${bad + 1}: Bitte Fragetext und bei Auswahlfragen mindestens zwei Antworten eintragen.` }, 400);
      if (s.forms.length >= 30) return json({ error: 'Es gibt schon zu viele Fragebögen. Lösch erst einen alten.' }, 400);
      s.forms.unshift({ id: newId(), title, desc: String(body.desc || '').trim().slice(0, 500), by: me, at: Date.now(),
        anonymous: !!body.anonymous, questions: qs, responses: {} });
      await save();
      await notify(`📝 ${acct.display || me} hat einen Fragebogen erstellt: ${title}`, null, '/');
      return json({ ok: true, forms: s.forms.map(formView) });
    }
    const form = s.forms.find(x => x.id === body.id);
    if (path.startsWith('/api/forms/') && !form) return json({ error: 'Diesen Fragebogen gibt es nicht mehr.' }, 404);
    if (path === '/api/forms/answer') {
      if (form.closed) return json({ error: 'Der Fragebogen ist schon beendet.' }, 400);
      const a = body.answers || {};
      const out = {};
      for (const [i, q] of form.questions.entries()) {
        let v = a[q.id];
        if (q.type === 'short' || q.type === 'long' || q.type === 'date') {
          v = String(v ?? '').trim().slice(0, q.type === 'long' ? 2000 : 200);
          if (q.type === 'date' && v && !isDay(v)) v = '';
        } else if (q.type === 'single' || q.type === 'dropdown' || q.type === 'yesno') {
          const allowed = q.type === 'yesno' ? ['Ja', 'Nein'] : q.options;
          v = String(v ?? '');
          if (!allowed.includes(v)) v = q.other && v.startsWith('Sonstiges: ') ? v.slice(0, 200) : '';
        } else if (q.type === 'multi') {
          v = [...new Set((Array.isArray(v) ? v : []).map(String))]
            .filter(x => q.options.includes(x) || (q.other && x.startsWith('Sonstiges: '))).map(x => x.slice(0, 200));
        } else if (q.type === 'scale') {
          v = Number(v);
          if (!(Number.isInteger(v) && v >= 1 && v <= q.max)) v = null;
        }
        const empty = v === '' || v === null || (Array.isArray(v) && !v.length);
        if (q.required && empty) return json({ error: `Bitte beantworte Frage ${i + 1}: „${q.text}“.` }, 400);
        if (!empty) out[q.id] = v;
      }
      const first = !form.responses[me];
      form.responses[me] = out;
      await save();
      if (first && form.by !== me) {
        const n = Object.keys(form.responses).length;
        await notify(`📝 ${acct.display || me} hat „${form.title}“ ausgefüllt (${n} von ${s.names.length}).`, [form.by], '/');
      }
      return json({ ok: true, forms: s.forms.map(formView) });
    }
    if (path === '/api/forms/close' || path === '/api/forms/delete') {
      if (form.by !== me) return json({ error: 'Nur wer den Fragebogen erstellt hat, kann das.' }, 403);
      if (path === '/api/forms/close') form.closed = Date.now();
      else {
        s.forms = s.forms.filter(x => x.id !== form.id);
        await dropImgs(form.questions.flatMap(q => [q.img, ...(q.optImgs || [])]));
      }
      await save();
      return json({ ok: true, forms: s.forms.map(formView) });
    }

    // ---------- Umfragen ----------
    const cleanOpt = (t) => String(t || '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (path === '/api/polls/add') {
      const q = String(body.question || '').trim().slice(0, 120);
      if (!q) return json({ error: 'Bitte schreib deine Frage auf.' }, 400);
      const ideas = !!body.ideas;   // true: jede darf Ideen reintippen
      const opts = optList(body.options);
      if (!ideas && opts.length < 2) return json({ error: 'Bitte mindestens zwei Vorschläge eintragen.' }, 400);
      if (s.polls.length >= 50) return json({ error: 'Es gibt schon zu viele Umfragen. Lösch erst eine alte.' }, 400);
      s.polls.unshift({ id: newId(), q, img: imgOk(body.img), ideas, by: me,
        options: opts.map(o => ({ id: newId(), t: o.t, img: o.img, by: me, votes: [] })), at: Date.now() });
      await save();
      await notify(`📊 ${acct.display || me} fragt: ${q}`, null, '/');
      return json({ ok: true, polls: s.polls });
    }
    const poll = s.polls.find(x => x.id === body.id);
    if (path.startsWith('/api/polls/') && !poll) return json({ error: 'Diese Umfrage gibt es nicht mehr.' }, 404);
    if (path === '/api/polls/idea') {
      if (!poll.ideas && poll.by !== me) return json({ error: 'Bei dieser Umfrage kann man nur auswählen.' }, 400);
      if (poll.closed) return json({ error: 'Die Umfrage ist schon beendet.' }, 400);
      const t = cleanOpt(body.text);
      if (!t) return json({ error: 'Bitte schreib deine Idee auf.' }, 400);
      if (poll.options.length >= 30) return json({ error: 'Es gibt schon genug Ideen.' }, 400);
      if (!poll.options.some(o => o.t.toLowerCase() === t.toLowerCase())) poll.options.push({ id: newId(), t, img: imgOk(body.img), by: me, votes: [me] });
      await save();
      return json({ ok: true, polls: s.polls });
    }
    if (path === '/api/polls/vote') {
      if (poll.closed) return json({ error: 'Die Umfrage ist schon beendet.' }, 400);
      const o = poll.options.find(x => x.id === body.option);
      if (!o) return json({ error: 'Diese Antwort gibt es nicht mehr.' }, 404);
      const had = o.votes.includes(me);
      // Eine Stimme pro Person: Tippen auf die eigene Wahl nimmt sie zurück
      for (const x of poll.options) x.votes = x.votes.filter(v => v !== me);
      if (!had) o.votes.push(me);
      await save();
      return json({ ok: true, polls: s.polls });
    }
    if (path === '/api/polls/close' || path === '/api/polls/delete') {
      if (poll.by !== me) return json({ error: 'Nur wer die Umfrage gestartet hat, kann das.' }, 403);
      if (path === '/api/polls/close') poll.closed = Date.now();
      else {
        s.polls = s.polls.filter(x => x.id !== poll.id);
        await dropImgs([poll.img, ...poll.options.map(o => o.img)]);
      }
      await save();
      return json({ ok: true, polls: s.polls });
    }

    return json({ error: 'Nicht gefunden.' }, 404);
  }
}

// Heute in Berlin: Datum, Wochentag (1=Mo … 7=So) und Stunde
function berlinNow(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hour12: false,
  }).formatToParts(date).map(x => [x.type, x.value]));
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1;
  return { day: `${p.year}-${p.month}-${p.day}`, wd, hour: Number(p.hour) % 24 };
}
function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export { berlinNow, addDays };

const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d));
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const stub = env.WICHTEL.get(env.WICHTEL.idFromName('gruppe'));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
  // Zeitplan: jede Stunde (Stammtisch-Abstimmung und Erinnerung)
  async scheduled(event, env, ctx) {
    const stub = env.WICHTEL.get(env.WICHTEL.idFromName('gruppe'));
    ctx.waitUntil(stub.fetch('https://intern/internal/cron', { method: 'POST' }));
  },
};
