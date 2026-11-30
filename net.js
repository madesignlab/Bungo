// net.js
// Everything that talks to the outside world. Two versions with the same
// shape:
//   firebase  the real thing: players on different devices
//   local     demo mode, used until config.js is filled in. It only syncs
//             between tabs of one browser, which is enough to try the game.

const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';

export function isConfigured(cfg) {
  return !!(cfg && cfg.apiKey && !/^PASTE/.test(cfg.apiKey));
}

export async function connect(cfg) {
  return isConfigured(cfg) ? firebaseNet(cfg) : localNet();
}

async function firebaseNet(cfg) {
  if (!cfg.databaseURL || /your-project/.test(cfg.databaseURL)) {
    throw new Error('config.js is missing databaseURL. Create the Realtime Database first, then copy the config again.');
  }
  const [appMod, authMod, db] = await Promise.all([
    import(SDK + 'firebase-app.js'),
    import(SDK + 'firebase-auth.js'),
    import(SDK + 'firebase-database.js'),
  ]);
  const app = appMod.initializeApp(cfg);
  const cred = await authMod.signInAnonymously(authMod.getAuth(app));
  const uid = cred.user.uid;
  const database = db.getDatabase(app);
  const gameRef = (id) => db.ref(database, 'games/' + id);

  let offset = 0;
  db.onValue(db.ref(database, '.info/serverTimeOffset'), (s) => { offset = s.val() || 0; });

  let online = false;
  let presenceRef = null;
  const statusSubs = new Set();
  const markPresent = () => {
    if (!presenceRef || !online) return;
    db.onDisconnect(presenceRef).remove().then(() => db.set(presenceRef, true)).catch(() => {});
  };
  db.onValue(db.ref(database, '.info/connected'), (s) => {
    online = !!s.val();
    markPresent();
    statusSubs.forEach((cb) => cb(online));
  });

  return {
    mode: 'firebase',
    uid,
    now: () => Date.now() + offset,
    async create(id, game) {
      const res = await db.runTransaction(gameRef(id), (cur) => (cur === null ? game : undefined));
      return res.committed;
    },
    async mutate(id, fn) {
      const res = await db.runTransaction(gameRef(id), (cur) => {
        if (cur === null) return cur;
        return fn(cur) ? cur : undefined;
      });
      return res.committed && res.snapshot.exists();
    },
    watch(id, cb, onError) {
      return db.onValue(gameRef(id), (s) => cb(s.val()), (e) => onError && onError(e));
    },
    presence(id) {
      presenceRef = db.ref(database, 'games/' + id + '/presence/' + uid);
      markPresent();
    },
    onStatus(cb) { statusSubs.add(cb); cb(online); },
  };
}

function localNet() {
  let uid = sessionStorage.getItem('bungo.uid');
  if (!uid) {
    uid = 'local-' + Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem('bungo.uid', uid);
  }
  const PREFIX = 'bungo.game.';
  const subs = new Map();
  const read = (id) => { try { return JSON.parse(localStorage.getItem(PREFIX + id)); } catch (e) { return null; } };
  const notify = (id) => (subs.get(id) || []).forEach((cb) => cb(read(id)));
  const write = (id, g) => { localStorage.setItem(PREFIX + id, JSON.stringify(strip(g))); notify(id); };
  window.addEventListener('storage', (e) => {
    if (e.key && e.key.startsWith(PREFIX)) notify(e.key.slice(PREFIX.length));
  });
  const setPresent = (id, on) => {
    const g = read(id);
    if (!g) return;
    g.presence = g.presence || {};
    if (on) g.presence[uid] = true; else delete g.presence[uid];
    write(id, g);
  };
  return {
    mode: 'local',
    uid,
    now: () => Date.now(),
    async create(id, game) { if (read(id)) return false; write(id, game); return true; },
    async mutate(id, fn) {
      const g = read(id);
      if (!g || !fn(g)) return false;
      write(id, g);
      return true;
    },
    watch(id, cb) {
      if (!subs.has(id)) subs.set(id, new Set());
      subs.get(id).add(cb);
      queueMicrotask(() => cb(read(id)));
      return () => subs.get(id).delete(cb);
    },
    presence(id) {
      setPresent(id, true);
      window.addEventListener('pagehide', () => setPresent(id, false));
    },
    onStatus(cb) { cb(true); },
  };
}

// The real database drops blank values, so demo mode does the same.
function strip(v) {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k in v) {
      const x = strip(v[k]);
      if (x === null || x === undefined) continue;
      if (typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 0) continue;
      out[k] = x;
    }
    return out;
  }
  return v;
}
