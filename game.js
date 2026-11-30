// game.js
// The rules of Bungo. Pure functions only: no network, no page code.
// Every action takes the game object, changes it in place, and returns
// true if something changed (false means "not allowed, ignore").

export const BUNGO = 'BUNGO';
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const MIN_WORD = 4;            // shortest string that counts as a word
export const TIMER_CHOICES = [10, 15, 30];
export const DEFAULT_TIMER = 15;      // seconds per turn
export const CHALLENGE_SECS = 30;     // seconds to answer a challenge
export const ROUND_END_SECS = 8;      // pause between rounds
export const NAME_MAX = 16;
const MAX_FRAG = 30;

// The database drops empty lists and blank fields, so fill them back in.
export function norm(g) {
  if (!g) return g;
  g.players = g.players || {};
  g.watchers = g.watchers || {};
  g.presence = g.presence || {};
  if (!Array.isArray(g.order)) g.order = g.order ? Object.values(g.order) : [];
  g.frag = g.frag || '';
  g.seq = g.seq || 0;
  g.turnSecs = g.turnSecs || DEFAULT_TIMER;
  return g;
}

export function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  return n || 'Player';
}

export function playersByJoin(g) {
  return Object.entries(g.players).sort((a, b) => (a[1].at - b[1].at) || (a[0] < b[0] ? -1 : 1));
}

// The host is whoever created the game. If they are offline, the role
// passes to the next connected player in join order.
export function effectiveHost(g) {
  if (g.players[g.host] && g.presence[g.host]) return g.host;
  const list = playersByJoin(g);
  const online = list.find(([id]) => g.presence[id]);
  if (online) return online[0];
  if (g.players[g.host]) return g.host;
  return list.length ? list[0][0] : null;
}

export function nextActive(g, uid) {
  const n = g.order.length;
  const i = g.order.indexOf(uid);
  for (let k = 1; k <= n; k++) {
    const id = g.order[(i + k) % n];
    if (g.players[id] && !g.players[id].out) return id;
  }
  return null;
}

export function createGame(uid, name, now) {
  return {
    v: 1, createdAt: now, status: 'lobby', host: uid,
    turnSecs: DEFAULT_TIMER, seq: 0, frag: '',
    players: { [uid]: { name: cleanName(name), at: now, strikes: 0, out: false } },
  };
}

export function join(g, { uid, name, now }) {
  norm(g);
  name = cleanName(name);
  if (g.players[uid]) {
    if (g.players[uid].name === name) return false;
    g.players[uid].name = name;
    return true;
  }
  if (g.status === 'lobby' && Object.keys(g.players).length < MAX_PLAYERS) {
    delete g.watchers[uid];
    g.players[uid] = { name, at: now, strikes: 0, out: false };
    return true;
  }
  if (g.watchers[uid] && g.watchers[uid].name === name) return false;
  g.watchers[uid] = { name, at: (g.watchers[uid] && g.watchers[uid].at) || now };
  return true;
}

export function leave(g, { uid }) {
  norm(g);
  if (g.watchers[uid]) { delete g.watchers[uid]; return true; }
  if (g.status === 'lobby' && g.players[uid]) { delete g.players[uid]; return true; }
  return false;
}

export function kick(g, { uid, target }) {
  norm(g);
  if (g.status !== 'lobby' || effectiveHost(g) !== uid) return false;
  if (target === uid || !g.players[target]) return false;
  delete g.players[target];
  return true;
}

export function setTimer(g, { uid, secs }) {
  norm(g);
  if (g.status !== 'lobby' || effectiveHost(g) !== uid) return false;
  if (!TIMER_CHOICES.includes(secs) || g.turnSecs === secs) return false;
  g.turnSecs = secs;
  return true;
}

export function start(g, { uid, now, rand = Math.random }) {
  norm(g);
  if (g.status !== 'lobby' || effectiveHost(g) !== uid) return false;
  const ids = playersByJoin(g).map(([id]) => id);
  if (ids.length < MIN_PLAYERS || ids.length > MAX_PLAYERS) return false;
  for (let i = ids.length - 1; i > 0; i--) {          // shuffle turn order
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  for (const id of ids) { g.players[id].strikes = 0; g.players[id].out = false; }
  g.order = ids;
  g.status = 'playing';
  g.round = 1;
  g.frag = '';
  g.lastMover = null;
  g.challenge = null;
  g.last = null;
  g.winner = null;
  g.next = null;
  g.phase = 'turn';
  g.turn = ids[0];
  g.deadline = now + g.turnSecs * 1000;
  g.seq++;
  return true;
}

// Add a letter to the front or the end. No legality check here on purpose:
// bluffing is allowed. The only check is "did this complete a word?"
export function play(g, { uid, now, letter, side, isWord }) {
  norm(g);
  if (g.status !== 'playing' || g.phase !== 'turn' || g.turn !== uid) return false;
  if (!/^[A-Z]$/.test(letter) || g.frag.length >= MAX_FRAG) return false;
  g.frag = side === 'front' ? letter + g.frag : g.frag + letter;
  g.lastMover = uid;
  if (g.frag.length >= MIN_WORD && isWord(g.frag)) {
    award(g, uid, { type: 'word', word: g.frag }, now);
    return true;
  }
  g.turn = nextActive(g, uid);
  g.deadline = now + g.turnSecs * 1000;
  g.seq++;
  return true;
}

export function canChallenge(g, uid) {
  return g.status === 'playing' && g.phase === 'turn' && g.turn === uid &&
    g.frag.length >= 2 && !!g.lastMover && g.lastMover !== uid &&
    !!g.players[g.lastMover] && !g.players[g.lastMover].out;
}

// Only the player whose turn it is can challenge, and only the player
// who added the last letter can be challenged.
export function challenge(g, { uid, now }) {
  norm(g);
  if (!canChallenge(g, uid)) return false;
  g.phase = 'challenge';
  g.challenge = { by: uid, target: g.lastMover };
  g.deadline = now + CHALLENGE_SECS * 1000;
  g.seq++;
  return true;
}

export function validAnswer(frag, word, isWord) {
  return word.length >= MIN_WORD && word.length > frag.length && word.includes(frag) && isWord(word);
}

// The challenged player names a word (or '' to admit the bluff).
export function answer(g, { uid, now, word, isWord }) {
  norm(g);
  if (g.status !== 'playing' || g.phase !== 'challenge' || !g.challenge || g.challenge.target !== uid) return false;
  word = String(word || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 40);
  const ok = !!word && validAnswer(g.frag, word, isWord);
  const { by, target } = g.challenge;
  award(g, ok ? by : target, { type: 'challenge', by, target, word, ok }, now);
  return true;
}

// Any connected player can report that the clock ran out. The seq check
// makes sure a late report can never hit a newer turn.
export function timeout(g, { now, seq }) {
  norm(g);
  if (g.status !== 'playing' || g.seq !== seq || !g.deadline || now < g.deadline) return false;
  if (g.phase === 'turn') {
    award(g, g.turn, { type: 'timeout' }, now);
  } else if (g.phase === 'challenge') {
    const { by, target } = g.challenge;
    award(g, target, { type: 'challenge', by, target, word: '', ok: false, timedOut: true }, now);
  } else if (g.phase === 'roundEnd') {
    g.round++;
    g.frag = '';
    g.lastMover = null;
    g.phase = 'turn';
    g.turn = g.next;
    g.next = null;
    g.deadline = now + g.turnSecs * 1000;
    g.seq++;
  } else {
    return false;
  }
  return true;
}

// Give a point (a letter of BUNGO) and end the round.
function award(g, loser, info, now) {
  const p = g.players[loser];
  p.strikes = Math.min(BUNGO.length, (p.strikes || 0) + 1);
  if (p.strikes >= BUNGO.length) p.out = true;
  g.last = { ...info, loser, frag: g.frag, round: g.round, letter: BUNGO[p.strikes - 1], out: p.out };
  g.challenge = null;
  g.turn = null;
  g.seq++;
  const alive = g.order.filter((id) => !g.players[id].out);
  if (alive.length <= 1) {
    g.status = 'over';
    g.phase = 'over';
    g.winner = alive[0] || null;
    g.deadline = null;
    g.next = null;
    return;
  }
  g.phase = 'roundEnd';
  g.next = p.out ? nextActive(g, loser) : loser;   // whoever took the point starts
  g.deadline = now + ROUND_END_SECS * 1000;
}

// Back to the lobby with the same group. People who were watching and are
// still connected get a seat if there is room.
export function rematch(g, { uid }) {
  norm(g);
  if (g.status !== 'over' || effectiveHost(g) !== uid) return false;
  toLobby(g);
  return true;
}

// The host can stop a game that is under way. Nobody wins; everyone goes
// back to the lobby, where the host can start a fresh game.
export function endGame(g, { uid }) {
  norm(g);
  if (g.status !== 'playing' || effectiveHost(g) !== uid) return false;
  toLobby(g);
  return true;
}

function toLobby(g) {
  for (const id in g.players) { g.players[id].strikes = 0; g.players[id].out = false; }
  const waiting = Object.entries(g.watchers).filter(([id]) => g.presence[id]).sort((a, b) => a[1].at - b[1].at);
  for (const [id, w] of waiting) {
    if (Object.keys(g.players).length >= MAX_PLAYERS) break;
    g.players[id] = { name: w.name, at: w.at, strikes: 0, out: false };
    delete g.watchers[id];
  }
  g.status = 'lobby';
  g.phase = null;
  g.order = [];
  g.frag = '';
  g.turn = null;
  g.lastMover = null;
  g.challenge = null;
  g.last = null;
  g.winner = null;
  g.next = null;
  g.deadline = null;
  g.seq++;
}
