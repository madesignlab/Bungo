// app.js
// The page: screens, buttons, the timer. The rules live in game.js.

import * as G from './game.js';
import { connect } from './net.js';
import { loadDictionary } from './dict.js';
import { firebaseConfig, wordLists } from './config.js';

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
};

const S = {
  net: null, netError: '', online: true,
  dict: null, dictError: '',
  gameId: readGameId(), game: undefined,          // undefined = loading, null = not found
  name: store.get('bungo.name') || '',
  pending: { letter: null, side: 'back' },
  confirmChallenge: false,
  confirmEnd: false,
  hint: '',
  busy: false,
  seenSeq: -1,
  claim: { seq: -1, at: 0, delay: 0 },
  wasMember: false,
};

function readGameId() {
  const raw = new URLSearchParams(location.search).get('game') || '';
  return raw.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6) || null;
}

// ---------- startup ----------

async function init() {
  render();
  loadDict();
  try {
    S.net = await connect(firebaseConfig);
    S.net.onStatus((on) => { S.online = on; render(); });
    if (S.gameId) enter(S.gameId);
  } catch (e) {
    S.netError = explain(e);
  }
  render();
  setInterval(tick, 200);
}

async function loadDict() {
  S.dictError = '';
  render();
  try { S.dict = await loadDictionary(wordLists); }
  catch (e) { S.dictError = e.message || String(e); }
  render();
}

function enter(id) {
  S.gameId = id;
  S.game = undefined;
  S.net.watch(id, (g) => {
    S.game = g ? G.norm(g) : null;
    if (S.game && S.game.seq !== S.seenSeq) {         // a new turn: clear what I was about to do
      S.seenSeq = S.game.seq;
      S.pending = { letter: null, side: 'back' };
      S.confirmChallenge = false;
      S.hint = '';
    }
    if (S.game && S.game.status !== 'playing') S.confirmEnd = false;
    render();
  }, (e) => { S.netError = explain(e); render(); });
  S.net.presence(id);
}

function explain(e) {
  const msg = (e && (e.code || e.message)) || String(e);
  if (/configuration-not-found|operation-not-allowed|admin-restricted/.test(msg)) return 'Firebase sign-in is off. In the Firebase console, turn on Anonymous sign-in (README, Part 1, step 3).';
  if (/permission/i.test(msg)) return 'The database refused the request. Check that the database rules are published (README, Part 1, step 4).';
  if (/api-key|invalid-api/i.test(msg)) return 'Firebase did not accept the API key in config.js. Copy the config again.';
  if (/Failed to fetch|network|import/i.test(msg)) return 'Could not reach the game server. Check your connection and reload.';
  return msg;
}

// ---------- who am I in this game ----------

const me = () => S.net && S.net.uid;
const nameOf = (g, id) => esc((g.players[id] || g.watchers[id] || {}).name || 'Someone');
function role(g) {
  if (!g || !me()) return 'visitor';
  if (g.players[me()]) return 'player';
  if (g.watchers[me()]) return 'watcher';
  return 'visitor';
}
const isHost = (g) => G.effectiveHost(g) === me();
const isWord = (w) => !!S.dict && S.dict.has(w);
const shareUrl = () => location.origin + location.pathname + '?game=' + S.gameId;

// ---------- actions ----------

async function act(fn) {
  if (S.busy || !S.net) return false;
  S.busy = true; render();
  let ok = false;
  try { ok = await S.net.mutate(S.gameId, fn); }
  catch (e) { toast(explain(e)); }
  S.busy = false; render();
  return ok;
}

function needName() {
  const el = $('#name');
  if (el) S.name = el.value;
  S.name = S.name.trim() ? G.cleanName(S.name) : '';
  if (!S.name) { toast('Type your name first.'); if (el) el.focus(); return false; }
  store.set('bungo.name', S.name);
  return true;
}

async function createGame() {
  if (!S.net || S.busy || !needName()) return;
  S.busy = true; render();
  try {
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    for (let tries = 0; tries < 5; tries++) {
      let id = '';
      for (let i = 0; i < 6; i++) id += letters[Math.floor(Math.random() * letters.length)];
      if (await S.net.create(id, G.createGame(me(), S.name, S.net.now()))) {
        history.pushState(null, '', '?game=' + id);
        enter(id);
        break;
      }
    }
  } catch (e) { toast(explain(e)); }
  S.busy = false; render();
}

function joinGame() {
  if (!needName()) return;
  act((g) => G.join(g, { uid: me(), name: S.name, now: S.net.now() }));
}

function goHome() {
  location.href = location.pathname;
}

async function copyLink() {
  try { await navigator.clipboard.writeText(shareUrl()); toast('Link copied.'); }
  catch (e) { const el = $('#link'); if (el) { el.focus(); el.select(); } toast('Press and hold the link to copy it.'); }
}

function playLetter() {
  const g = S.game, p = S.pending;
  if (!p.letter || !S.dict) return;
  act((x) => G.play(x, { uid: me(), now: S.net.now(), letter: p.letter, side: g.frag ? p.side : 'back', isWord }));
}

function submitAnswer(giveUp) {
  const g = S.game;
  let word = '';
  if (!giveUp) {
    const el = $('#answer');
    word = ((el && el.value) || '').toUpperCase().replace(/[^A-Z]/g, '');
    // Catch typos before the answer is locked in. This never reveals
    // whether the word is in the dictionary.
    if (!word) { S.hint = 'Type a word first.'; return render(); }
    if (!word.includes(g.frag) || word.length <= g.frag.length) { S.hint = `Your word has to contain ${g.frag} and be longer than it.`; return render(); }
    if (word.length < G.MIN_WORD) { S.hint = `Words need ${G.MIN_WORD} or more letters.`; return render(); }
    if (!S.dict) { S.hint = 'The dictionary is still loading. Try again in a moment.'; return render(); }
  }
  act((x) => G.answer(x, { uid: me(), now: S.net.now(), word, isWord }));
}

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const g = S.game, a = el.dataset.act;
  if (a === 'create') createGame();
  else if (a === 'join' || a === 'seat') joinGame();
  else if (a === 'joincode') {
    const code = ($('#code').value || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (code.length !== 6) return toast('Game codes are 6 letters.');
    location.href = location.pathname + '?game=' + code;
  }
  else if (a === 'home') goHome();
  else if (a === 'rules') $('#rules').showModal();
  else if (a === 'closerules') $('#rules').close();
  else if (a === 'retrydict') loadDict();
  else if (a === 'copy') copyLink();
  else if (a === 'share') navigator.share({ title: 'Bungo!', text: 'Join my game of Bungo!', url: shareUrl() }).catch(() => {});
  else if (a === 'timer') act((x) => G.setTimer(x, { uid: me(), secs: Number(el.dataset.secs) }));
  else if (a === 'start') act((x) => G.start(x, { uid: me(), now: S.net.now() }));
  else if (a === 'leave') act((x) => G.leave(x, { uid: me() })).then(goHome);
  else if (a === 'kick') act((x) => G.kick(x, { uid: me(), target: el.dataset.id }));
  else if (a === 'key') { S.pending.letter = el.dataset.k; render(); }
  else if (a === 'side') { S.pending.side = el.dataset.side; render(); }
  else if (a === 'clear') { S.pending.letter = null; render(); }
  else if (a === 'play') playLetter();
  else if (a === 'challenge') { S.confirmChallenge = true; render(); }
  else if (a === 'challenge-no') { S.confirmChallenge = false; render(); }
  else if (a === 'challenge-yes') act((x) => G.challenge(x, { uid: me(), now: S.net.now() }));
  else if (a === 'answer') submitAnswer(false);
  else if (a === 'giveup') submitAnswer(true);
  else if (a === 'end') { S.confirmEnd = true; render(); }
  else if (a === 'end-no') { S.confirmEnd = false; render(); }
  else if (a === 'end-yes') { S.confirmEnd = false; act((x) => G.endGame(x, { uid: me() })); }
  else if (a === 'rematch') act((x) => G.rematch(x, { uid: me() }));
  void g;
});

document.addEventListener('keydown', (ev) => {
  const t = ev.target;
  if (t && t.tagName === 'INPUT') {
    if (ev.key !== 'Enter') return;
    if (t.id === 'answer') submitAnswer(false);
    else if (t.id === 'code') $('[data-act="joincode"]').click();
    else if (t.id === 'name') { const b = $('[data-act="join"]') || $('[data-act="create"]'); if (b) b.click(); }
    return;
  }
  const g = S.game;
  if (!g || ev.metaKey || ev.ctrlKey || ev.altKey || !myTurn(g) || $('#rules').open) return;
  if (/^[a-zA-Z]$/.test(ev.key)) { S.pending.letter = ev.key.toUpperCase(); render(); }
  else if (ev.key === 'ArrowLeft') { S.pending.side = 'front'; render(); }
  else if (ev.key === 'ArrowRight') { S.pending.side = 'back'; render(); }
  else if (ev.key === 'Backspace' || ev.key === 'Escape') { S.pending.letter = null; render(); }
  else if (ev.key === 'Enter') playLetter();
});

document.addEventListener('input', (ev) => {
  if (ev.target.id === 'name') S.name = ev.target.value;
  if (ev.target.id === 'answer' && S.hint) { S.hint = ''; render(); }
});

// ---------- the clock ----------

const myTurn = (g) => g.status === 'playing' && g.phase === 'turn' && g.turn === me() && timeLeft(g) > 0;
const timeLeft = (g) => (g.deadline ? g.deadline - S.net.now() : Infinity);
const phaseSecs = (g) => (g.phase === 'turn' ? g.turnSecs : g.phase === 'challenge' ? G.CHALLENGE_SECS : G.ROUND_END_SECS);

function tick() {
  const g = S.game;
  const bar = $('#tbar'), sec = $('#tsec');
  if (!g || !S.net || g.status !== 'playing' || !g.deadline) return;
  const left = timeLeft(g);
  if (bar) {
    bar.style.width = Math.max(0, Math.min(100, (left / (phaseSecs(g) * 1000)) * 100)) + '%';
    bar.parentElement.classList.toggle('low', g.phase !== 'roundEnd' && left < 5000);
  }
  if (sec) sec.textContent = Math.max(0, Math.ceil(left / 1000));
  if (left <= 0 && S.expiredSeq !== g.seq) { S.expiredSeq = g.seq; render(); }   // lock my buttons

  // The clock ran out. There is no referee server, so any connected player
  // reports it. The game checks the turn number, so double reports are harmless.
  if (left > 0 || S.busy || !S.online || role(g) === 'visitor') return;
  const c = S.claim;
  if (c.seq !== g.seq) {
    const involved = g.turn === me() || (g.challenge && g.challenge.target === me());
    S.claim = { seq: g.seq, at: 0, delay: involved ? 300 : 1200 + Math.random() * 1500 };
    return;
  }
  const now = Date.now();
  if (-left < c.delay || now - c.at < 3000) return;
  c.at = now;
  const seq = g.seq;
  S.net.mutate(S.gameId, (x) => G.timeout(x, { now: S.net.now(), seq })).catch(() => {});
}

// ---------- drawing ----------

let lastHtml = '';
let focusedAnswerSeq = -1;

function paint(html) {
  if (html === lastHtml) return;
  const root = $('#app');
  const keep = {};
  root.querySelectorAll('input[id]').forEach((el) => { keep[el.id] = el.value; });
  const active = document.activeElement && document.activeElement.id;
  root.innerHTML = html;
  lastHtml = html;
  for (const id in keep) { const el = document.getElementById(id); if (el && !el.readOnly) el.value = keep[id]; }
  if (active) { const el = document.getElementById(active); if (el) el.focus(); }
  const ans = $('#answer');
  if (ans && S.game && focusedAnswerSeq !== S.game.seq) { focusedAnswerSeq = S.game.seq; ans.focus(); }
}

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}

function render() {
  const g = S.game;
  let body;
  if (S.netError) body = viewMessage('Something is not set up yet', esc(S.netError));
  else if (!S.gameId) body = viewHome();
  else if (!S.net || g === undefined) body = viewMessage('Connecting…', '');
  else if (g === null) body = viewMessage('Game not found', 'That link does not match a game. Check the link, or start a new game.', true);
  else {
    const r = role(g);
    if (r !== 'visitor') S.wasMember = true;
    if (r === 'visitor' && S.wasMember) body = viewMessage('You left the game', 'You are no longer in this game.', true);
    else if (r === 'visitor') body = viewJoin(g);
    else if (g.status === 'lobby') body = viewLobby(g, r);
    else if (g.status === 'over') body = viewOver(g, r);
    else body = viewPlay(g, r);
  }
  paint(banners() + body);
  if (S.net) tick();
}

function banners() {
  let h = '';
  if (S.net && S.net.mode === 'local') h += '<div class="banner">Demo mode. Games only work between tabs of this browser until Firebase is set up in config.js.</div>';
  if (S.net && !S.online) h += '<div class="banner warn">Reconnecting…</div>';
  if (S.dictError) h += `<div class="banner warn">The dictionary did not load. <button class="link" data-act="retrydict">Try again</button></div>`;
  return h;
}

const logo = (small) => `<div class="logo${small ? ' small' : ''}" aria-label="Bungo!">${[...'BUNGO'].map((c) => `<span>${c}</span>`).join('')}<b>!</b></div>`;

function viewMessage(title, text, homeButton) {
  return `<main class="card center">${logo(true)}<h1>${title}</h1><p>${text}</p>${homeButton ? '<button class="btn primary" data-act="home">Start a new game</button>' : ''}</main>`;
}

const nameField = () => `<label class="field"><span>Your name</span><input id="name" maxlength="${G.NAME_MAX}" autocomplete="nickname" placeholder="Type your name" value="${esc(S.name)}"></label>`;

function viewHome() {
  return `<main class="card center">
    ${logo()}
    <p class="tag">Add a letter. Just don't finish the word.</p>
    ${nameField()}
    <button class="btn primary big" data-act="create" ${S.net && !S.busy ? '' : 'disabled'}>${S.net ? 'Create a game' : 'Connecting…'}</button>
    <div class="or"><span>or join with a code</span></div>
    <div class="row"><input id="code" maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="ABCDEF" aria-label="Game code"><button class="btn" data-act="joincode">Join</button></div>
    <button class="link" data-act="rules">How to play</button>
  </main>`;
}

function viewJoin(g) {
  const names = G.playersByJoin(g).map(([id]) => nameOf(g, id));
  const open = g.status === 'lobby' && names.length < G.MAX_PLAYERS;
  const why = g.status === 'lobby' ? 'This game is full. You can watch and join the next one.' : 'This game has already started. You can watch and join the next one.';
  return `<main class="card center">
    ${logo(true)}
    <h1>${open ? 'You\'re invited' : 'Game in progress'}</h1>
    <p>${open ? `Playing: ${names.join(', ') || 'nobody yet'}` : why}</p>
    ${nameField()}
    <button class="btn primary big" data-act="join" ${S.busy ? 'disabled' : ''}>${open ? 'Join game' : 'Watch game'}</button>
    <button class="link" data-act="rules">How to play</button>
  </main>`;
}

function viewLobby(g, r) {
  const host = isHost(g), hostId = G.effectiveHost(g);
  const list = G.playersByJoin(g);
  const n = list.length;
  const rows = list.map(([id]) => `<li class="${g.presence[id] ? '' : 'off'}">
      <span class="who">${nameOf(g, id)}${id === me() ? ' <em>you</em>' : ''}${id === hostId ? ' <em class="host">host</em>' : ''}${g.presence[id] ? '' : ' <em>offline</em>'}</span>
      ${host && id !== me() ? `<button class="link" data-act="kick" data-id="${esc(id)}">Remove</button>` : ''}
    </li>`).join('');
  const timers = G.TIMER_CHOICES.map((s) => `<button class="chip${g.turnSecs === s ? ' on' : ''}" data-act="timer" data-secs="${s}" ${host ? '' : 'disabled'}>${s}s</button>`).join('');
  let cta;
  if (r === 'watcher') cta = n < G.MAX_PLAYERS ? '<button class="btn primary big" data-act="seat">Take a seat</button>' : '<p class="muted">The game is full. You can watch.</p>';
  else if (!host) cta = `<p class="muted">Waiting for ${nameOf(g, hostId)} to start the game.</p>`;
  else if (n < G.MIN_PLAYERS) cta = '<button class="btn primary big" disabled>Waiting for players…</button>';
  else if (!S.dict) cta = `<button class="btn primary big" disabled>${S.dictError ? 'Dictionary not loaded' : 'Loading dictionary…'}</button>`;
  else cta = `<button class="btn primary big" data-act="start" ${S.busy ? 'disabled' : ''}>Start game</button>`;
  return `<main class="card">
    <header class="top">${logo(true)}<button class="link" data-act="rules">How to play</button></header>
    <h2>Invite players</h2>
    <p class="muted">Send this link to 1 to 5 friends. Game code: <b class="code">${S.gameId}</b></p>
    <div class="row"><input id="link" readonly value="${esc(shareUrl())}" aria-label="Game link"><button class="btn" data-act="copy">Copy</button>${navigator.share ? '<button class="btn" data-act="share">Share</button>' : ''}</div>
    <h2>Players <small>${n} of ${G.MAX_PLAYERS}</small></h2>
    <ul class="roster">${rows}</ul>
    <h2>Turn timer</h2>
    <div class="chips">${timers}</div>
    <p class="muted small">${host ? 'Seconds each player gets to add a letter.' : 'The host picks the timer.'} Answering a challenge always gets ${G.CHALLENGE_SECS} seconds.</p>
    ${cta}
    ${r === 'player' ? '<button class="link" data-act="leave">Leave game</button>' : ''}
  </main>`;
}

function board(g) {
  const hot = g.phase === 'turn' ? g.turn : g.phase === 'challenge' ? g.challenge.target : null;
  return `<ul class="board">${g.order.map((id) => {
    const p = g.players[id];
    const cls = [id === hot ? 'hot' : '', p.out ? 'out' : '', g.presence[id] ? '' : 'off', id === me() ? 'me' : ''].join(' ');
    const strikes = [...G.BUNGO].map((c, i) => `<i class="${i < p.strikes ? 'on' : ''}">${c}</i>`).join('');
    return `<li class="${cls}"><span class="who">${nameOf(g, id)}${id === me() ? ' <em>you</em>' : ''}${p.out ? ' <em>out</em>' : g.presence[id] ? '' : ' <em>offline</em>'}</span><span class="strikes" aria-label="${p.strikes} of 5 letters">${strikes}</span></li>`;
  }).join('')}</ul>`;
}

const tiles = (word, cls = '') => [...word].map((c) => `<span class="tile ${cls}">${c}</span>`).join('');

function viewPlay(g, r) {
  const mine = myTurn(g);
  const p = S.pending;
  let status, frag, action = '';

  if (g.phase === 'turn') {
    const slot = (side) => {
      const on = p.side === side || !g.frag;
      return `<button class="tile slot${on ? ' on' : ''}${on && p.letter ? ' filled' : ''}" data-act="${on && p.letter ? 'clear' : 'side'}" data-side="${side}" aria-label="${side === 'front' ? 'Add to the front' : 'Add to the end'}">${on && p.letter ? p.letter : '+'}</button>`;
    };
    if (mine) {
      status = g.frag ? 'Your turn. Add a letter to the front or the end.' : 'Your turn. Start the round with any letter.';
      frag = g.frag ? slot('front') + tiles(g.frag) + slot('back') : slot('back');
      const where = !g.frag ? `Start with ${p.letter}` : p.side === 'front' ? `Add ${p.letter} to the front` : `Add ${p.letter} to the end`;
      const keys = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].map((row) => `<div class="krow">${[...row].map((k) => `<button class="key${p.letter === k ? ' on' : ''}" data-act="key" data-k="${k}">${k}</button>`).join('')}</div>`).join('');
      const canCh = G.canChallenge(g, me());
      const target = canCh ? nameOf(g, g.lastMover) : '';
      action = S.confirmChallenge
        ? `<div class="confirm"><p>Challenge ${target}? If they name a real word containing <b>${g.frag}</b>, you take a letter.</p><div class="row"><button class="btn" data-act="challenge-no">Cancel</button><button class="btn danger" data-act="challenge-yes" ${S.busy ? 'disabled' : ''}>Yes, challenge</button></div></div>`
        : `<div class="keys${S.dict ? '' : ' wait'}">${keys}</div>
           <div class="row actions">
             ${canCh ? `<button class="btn danger" data-act="challenge">Challenge ${target}</button>` : ''}
             <button class="btn primary grow" data-act="play" ${p.letter && S.dict && !S.busy ? '' : 'disabled'}>${!S.dict ? 'Loading dictionary…' : p.letter ? where : 'Pick a letter'}</button>
           </div>`;
    } else {
      const timedOut = g.turn === me();
      status = timedOut ? 'Time is up.' : `${nameOf(g, g.turn)} is up.`;
      frag = g.frag ? tiles(g.frag) : '<span class="tile ghost">?</span>';
    }
  } else if (g.phase === 'challenge') {
    const { by, target } = g.challenge;
    frag = tiles(g.frag);
    if (target === me() && timeLeft(g) > 0) {
      status = `${nameOf(g, by)} challenged you!`;
      action = `<div class="confirm">
        <p>Name a real word that contains <b>${g.frag}</b>. You get one answer.</p>
        <input id="answer" class="answer" maxlength="30" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" placeholder="Your word">
        <p class="hint">${esc(S.hint)}</p>
        <div class="row"><button class="btn" data-act="giveup" ${S.busy ? 'disabled' : ''}>I was bluffing</button><button class="btn primary grow" data-act="answer" ${S.busy ? 'disabled' : ''}>Lock in my word</button></div>
      </div>`;
    } else {
      status = `${nameOf(g, by)} challenged ${target === me() ? 'you' : nameOf(g, target)}!`;
      action = `<p class="muted center">${target === me() ? 'Time is up.' : `${nameOf(g, target)} has to name a real word that contains <b>${g.frag}</b>.`}</p>`;
    }
  } else {
    status = 'Round over';
    frag = tiles(g.last.frag, g.last.type === 'word' ? 'bad' : '');
    action = result(g) + `<p class="muted center">${nameOf(g, g.next)} starts the next round.</p>`;
  }

  return `<main class="card play">
    <header class="top">${logo(true)}<span class="round">Round ${g.round}</span><button class="link" data-act="rules">Rules</button></header>
    ${board(g)}
    ${r === 'watcher' ? '<p class="watching">You are watching. You can join the next game.</p>' : ''}
    <section class="stage">
      <p class="status">${status}</p>
      <div class="frag" style="--n:${Math.max(4, g.frag.length + (mine ? 2 : 0))}">${frag}</div>
      <div class="timer"><div id="tbar"></div></div>
      <p class="secs"><span id="tsec"></span>s</p>
    </section>
    <section class="action">${action}</section>
    ${endControl(g)}
  </main>`;
}

// Host only: stop the game and send everyone back to the lobby.
function endControl(g) {
  if (!isHost(g)) return '';
  if (!S.confirmEnd) return '<button class="link" data-act="end">End game</button>';
  return `<div class="confirm"><p>End this game for everyone? Scores are cleared and all players go back to the lobby.</p><div class="row"><button class="btn grow" data-act="end-no">Keep playing</button><button class="btn danger" data-act="end-yes" ${S.busy ? 'disabled' : ''}>End game</button></div></div>`;
}

// What happened at the end of a round, plus real words that fit.
function result(g) {
  const L = g.last, who = nameOf(g, L.loser);
  const ex = (frag, skip) => (S.dict ? S.dict.examples(frag, 5, skip || '') : []);
  let line, extra = '';
  if (L.type === 'word') {
    line = `<b>${who}</b> completed <b>${L.word}</b>.`;
    const more = ex(L.word);
    if (more.length) extra = `It could have kept going: ${more.join(', ')}`;
  } else if (L.type === 'timeout') {
    line = `<b>${who}</b> ran out of time.`;
    const more = L.frag ? ex(L.frag) : [];
    if (more.length) extra = `Words with ${L.frag}: ${more.join(', ')}`;
  } else {
    const by = nameOf(g, L.by), target = nameOf(g, L.target);
    if (L.ok) {
      line = `${by} challenged ${target}, who answered <b>${L.word}</b>. It's a word!`;
      const more = ex(L.frag, L.word);
      if (more.length) extra = `Also works: ${more.join(', ')}`;
    } else {
      line = `${by} challenged ${target}. ` + (L.word ? `<b>${L.word}</b> is not in the dictionary.` : L.timedOut ? `${target} ran out of time.` : `${target} was bluffing.`);
      const more = ex(L.frag);
      extra = more.length ? `Words that would have worked: ${more.join(', ')}` : `No common word contains ${L.frag}. Good call.`;
    }
  }
  const penalty = L.out ? `<b>${who}</b> spelled BUNGO and is out.` : `<b>${who}</b> takes a letter: <span class="tile mini bad">${L.letter}</span>`;
  return `<div class="result"><p>${line}</p><p>${penalty}</p>${extra ? `<p class="muted small">${extra}</p>` : ''}</div>`;
}

function viewOver(g, r) {
  const host = isHost(g);
  const watchers = Object.keys(g.watchers).filter((id) => g.presence[id]).length;
  return `<main class="card play">
    <header class="top">${logo(true)}<span class="round">Game over</span><button class="link" data-act="rules">Rules</button></header>
    <section class="stage win">
      <p class="status">Winner</p>
      <div class="frag" style="--n:${Math.max(4, nameOf(g, g.winner).length)}"><span class="winner">${g.winner ? nameOf(g, g.winner) : 'Nobody'}</span></div>
    </section>
    ${board(g)}
    ${g.last ? result(g) : ''}
    ${watchers ? `<p class="muted center small">${watchers} watching. They get a seat in the next game if there is room.</p>` : ''}
    ${host ? `<button class="btn primary big" data-act="rematch" ${S.busy ? 'disabled' : ''}>Play again</button>` : `<p class="muted center">Waiting for ${nameOf(g, G.effectiveHost(g))} to start a rematch.</p>`}
    ${r === 'watcher' ? '<p class="watching">You are watching. You can join the next game.</p>' : ''}
    <button class="link" data-act="home">Leave</button>
  </main>`;
}

init();
