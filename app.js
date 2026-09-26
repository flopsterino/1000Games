import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
    getFirestore, collection, doc, addDoc, getDoc, setDoc, updateDoc, deleteDoc,
    onSnapshot, runTransaction, increment, arrayUnion,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
import { getAuth, signInAnonymously, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
    deriveGame, gameSettings, bommenScore, BOMMEN_PRESET, BOMMEN_CARDS, DICE, CONDITIONS, END_RULES,
} from './logic.js';

// --- Firebase ---
const firebaseConfig = {
    apiKey: 'AIzaSyDlB0PII1L5M8ojUXXsQ5kkJB8jUACkyK0',
    authDomain: 'gametracker-45957.firebaseapp.com',
    projectId: 'gametracker-45957',
    storageBucket: 'gametracker-45957.appspot.com',
    messagingSenderId: '960845458759',
    appId: '1:960845458759:web:9b0e89be74d09910337062',
};
const appId = 'gametracker-45957';
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

const base = `artifacts/${appId}/public/data`;
const gamesCol = collection(db, `${base}/games`);
const playersCol = collection(db, `${base}/players`);
const sessionsCol = collection(db, `${base}/sessions`);
const statsCol = collection(db, `${base}/gameStats`);

// --- Helpers ---
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n || 0).toLocaleString('en-US').replace(/,/g, ' ');
const signed = (n) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '0');
const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const parsePoints = (str) => {
    const cleaned = String(str).replace(/[\s.]/g, '').replace('−', '-');
    if (!/^-?\d+$/.test(cleaned)) return NaN;
    return parseInt(cleaned, 10);
};

let toastTimer;
function toast(message, isError = false) {
    const el = $('toast');
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 4500 : 2500);
}

function confirmDialog(text, okLabel = 'OK') {
    return new Promise(resolve => {
        const dlg = $('dlg-confirm');
        $('confirm-text').textContent = text;
        $('confirm-yes').textContent = okLabel;
        const done = (v) => { dlg.close(); resolve(v); };
        $('confirm-yes').onclick = () => done(true);
        $('confirm-no').onclick = () => done(false);
        dlg.oncancel = () => resolve(false);
        dlg.showModal();
    });
}

async function guard(fn, errorMessage = 'Something went wrong. Please try again.') {
    try { return await fn(); }
    catch (err) {
        console.error(err);
        toast(err?.userMessage || errorMessage, true);
    }
}
class UserError extends Error { constructor(m) { super(m); this.userMessage = m; } }

// --- State ---
const state = {
    userId: null,
    games: [],
    players: [],
    session: null,     // { id, ...data }
    match: null,       // session.currentGame when valid
    derived: null,
    unsubSession: null,
    lastTurnCount: -1,
    endShownFor: null,
    wakeLock: null,
};
const playerName = (id) => state.match?.playerNames?.[id] || state.players.find(p => p.id === id)?.name || 'Unknown';

// --- Screens ---
function show(screen) {
    for (const s of ['home', 'lobby', 'game']) $(`screen-${s}`).classList.toggle('hidden', s !== screen);
    $('code-chip').classList.toggle('hidden', screen === 'home');
    if (screen === 'game') requestWakeLock(); else releaseWakeLock();
}

// --- Boot ---
const bootTimeout = setTimeout(() => {
    $('loading-message').textContent = 'Could not connect. Check your internet connection and refresh.';
}, 12000);

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        try { await signInAnonymously(auth); }
        catch (err) {
            console.error(err);
            $('loading-message').textContent = 'Could not sign in. Please refresh.';
        }
        return;
    }
    if (state.userId) return;
    state.userId = user.uid;
    clearTimeout(bootTimeout);
    start();
});

async function start() {
    setupStaticUi();
    onSnapshot(gamesCol, snap => {
        state.games = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.name).localeCompare(String(b.name)));
        renderGameList();
        renderRecordsSelect();
        if (state.session) renderLobby();
    }, err => { console.error(err); toast('Could not load games.', true); });

    onSnapshot(playersCol, snap => {
        state.players = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(p => p.name).sort((a, b) => a.name.localeCompare(b.name));
        renderPlayerList();
        if (state.session) render();
    }, err => { console.error(err); toast('Could not load players.', true); });

    // Rejoin the last game night after a refresh.
    const saved = store.get('sessionCode');
    if (saved) {
        const snap = await getDoc(doc(sessionsCol, saved)).catch(() => null);
        if (snap?.exists() && (snap.data().participants || []).some(p => p.userId === state.userId)) {
            subscribe(saved);
        } else {
            store.set('sessionCode', null);
            show('home');
        }
    } else {
        show('home');
    }
    $('loading').classList.add('hidden');
}

// --- Static UI wiring ---
function setupStaticUi() {
    $('name-input').value = store.get('myName') || '';
    $('name-input').addEventListener('change', e => store.set('myName', e.target.value.trim()));
    $('join-code-input').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
    $('join-code-input').addEventListener('keydown', e => { if (e.key === 'Enter') joinSession(); });
    $('join-btn').addEventListener('click', joinSession);
    $('create-btn').addEventListener('click', createSession);

    // Dialog open/close
    document.addEventListener('click', e => {
        const opener = e.target.closest('[data-open]');
        if (opener) openDialog(opener.dataset.open);
        const closer = e.target.closest('[data-close]');
        if (closer) closer.closest('dialog').close();
    });
    document.querySelectorAll('dialog.sheet').forEach(d => d.addEventListener('click', e => {
        if (e.target === d && d.id !== 'dlg-end') d.close(); // tap on backdrop
    }));

    $('code-chip').addEventListener('click', shareCode);
    $('share-btn').addEventListener('click', shareCode);
    $('leave-btn').addEventListener('click', leaveSession);

    // Lobby
    $('game-select').addEventListener('change', e => updateSession({ selectedGameId: e.target.value || null }));
    $('available-players').addEventListener('click', e => {
        const id = e.target.closest('[data-id]')?.dataset.id;
        if (id) setLobbyPlayers([...lobbyIds(), id]);
    });
    $('selected-players').addEventListener('click', e => {
        const btn = e.target.closest('button[data-act]');
        if (!btn) return;
        const ids = lobbyIds();
        const i = ids.indexOf(btn.dataset.id);
        if (btn.dataset.act === 'remove') ids.splice(i, 1);
        if (btn.dataset.act === 'up' && i > 0) [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
        if (btn.dataset.act === 'down' && i < ids.length - 1) [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]];
        setLobbyPlayers(ids);
    });
    $('shuffle-btn').addEventListener('click', () => {
        const ids = lobbyIds();
        for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
        setLobbyPlayers(ids);
    });
    $('quick-player-form').addEventListener('submit', async e => {
        e.preventDefault();
        const id = await addPlayer($('quick-player-input').value);
        if (id) { $('quick-player-input').value = ''; setLobbyPlayers([...lobbyIds(), id]); }
    });
    $('start-btn').addEventListener('click', startMatch);

    // Players dialog
    $('add-player-form').addEventListener('submit', async e => {
        e.preventDefault();
        if (await addPlayer($('add-player-input').value)) $('add-player-input').value = '';
    });
    $('player-list').addEventListener('click', async e => {
        const btn = e.target.closest('button[data-id]');
        if (!btn) return;
        const p = state.players.find(x => x.id === btn.dataset.id);
        if (btn.dataset.act === 'rename') {
            const name = prompt('New name', p.name)?.trim();
            if (name && name !== p.name) guard(() => updateDoc(doc(playersCol, p.id), { name }));
        } else if (await confirmDialog(`Delete ${p.name}? Their stats will be lost.`, 'Delete')) {
            guard(() => deleteDoc(doc(playersCol, p.id)));
        }
    });

    setupGameForm();
    setupTurnPanel();

    // Game screen
    $('undo-btn').addEventListener('click', undoLastTurn);
    $('end-game-btn').addEventListener('click', async () => {
        if (await confirmDialog('End this game now? The current leader wins.', 'End game')) {
            guard(() => updateSession({ 'currentGame.forcedEnd': true }));
        }
    });
    $('history-table').addEventListener('click', e => {
        const td = e.target.closest('td[data-turn]');
        if (td) openEditTurn(Number(td.dataset.turn));
    });
    $('edit-form').addEventListener('submit', saveEditTurn);

    // End dialog
    $('end-save').addEventListener('click', saveResult);
    $('end-undo').addEventListener('click', async () => {
        $('dlg-end').close();
        if (state.match?.forcedEnd) await guard(() => updateSession({ 'currentGame.forcedEnd': false }));
        else await undoLastTurn();
    });
    $('end-discard').addEventListener('click', async () => {
        if (await confirmDialog('Discard this game? Nothing will be saved.', 'Discard')) {
            $('dlg-end').close();
            guard(() => updateSession({ currentGame: null }));
        }
    });
    $('dlg-end').addEventListener('cancel', e => e.preventDefault());

    $('records-game-select').addEventListener('change', e => { store.set('recordsGameId', e.target.value); renderRecords(e.target.value); });

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !$('screen-game').classList.contains('hidden')) requestWakeLock();
    });
    setInterval(renderTimer, 1000);
}

function openDialog(id) {
    if (id === 'dlg-session') renderSessionStats();
    if (id === 'dlg-records') renderRecords($('records-game-select').value);
    if (id === 'dlg-games') resetGameForm();
    $(id).showModal();
}

// --- Sessions ---
function myName() {
    const name = $('name-input').value.trim();
    if (!name) { toast('Enter your name first.', true); $('name-input').focus(); return null; }
    store.set('myName', name);
    return name;
}

async function createSession() {
    const name = myName();
    if (!name) return;
    await guard(async () => {
        let code;
        for (let tries = 0; tries < 20; tries++) {
            code = String(Math.floor(1000 + Math.random() * 9000));
            const snap = await getDoc(doc(sessionsCol, code));
            // Reuse codes of sessions abandoned for more than a day.
            if (!snap.exists() || Date.now() - (snap.data().updatedAt || snap.data().createdAt || 0) > 864e5) break;
            code = null;
        }
        if (!code) throw new UserError('Could not find a free code, try again.');
        await setDoc(doc(sessionsCol, code), {
            participants: [{ userId: state.userId, name }],
            createdAt: Date.now(), updatedAt: Date.now(),
            selectedGameId: store.get('lastGameId') || null,
            lobbySelectedPlayerIds: [],
            currentGame: null,
            results: [],
        });
        subscribe(code);
    }, 'Could not create the game night.');
}

async function joinSession() {
    const name = myName();
    if (!name) return;
    const code = $('join-code-input').value;
    if (!/^\d{4}$/.test(code)) { toast('The code has 4 digits.', true); return; }
    await guard(async () => {
        await runTransaction(db, async tx => {
            const ref = doc(sessionsCol, code);
            const snap = await tx.get(ref);
            if (!snap.exists()) throw new UserError('No game night found with that code.');
            const participants = (snap.data().participants || []).filter(p => p.userId !== state.userId);
            participants.push({ userId: state.userId, name });
            tx.update(ref, { participants });
        });
        subscribe(code);
    }, 'Could not join.');
}

function subscribe(code) {
    state.unsubSession?.();
    store.set('sessionCode', code);
    state.unsubSession = onSnapshot(doc(sessionsCol, code), snap => {
        if (!snap.exists()) {
            toast('This game night has ended.');
            resetToHome();
            return;
        }
        state.session = { id: snap.id, ...snap.data() };
        const cg = state.session.currentGame;
        state.match = cg && Array.isArray(cg.turns) && Array.isArray(cg.playerIds) ? cg : null;
        render();
    }, err => { console.error(err); toast('Lost connection to the game night.', true); });
}

async function leaveSession() {
    if (!(await confirmDialog('Leave this game night?', 'Leave'))) return;
    const code = state.session?.id;
    resetToHome();
    if (!code) return;
    await guard(() => runTransaction(db, async tx => {
        const ref = doc(sessionsCol, code);
        const snap = await tx.get(ref);
        if (!snap.exists()) return;
        const participants = (snap.data().participants || []).filter(p => p.userId !== state.userId);
        if (participants.length === 0) tx.delete(ref);
        else tx.update(ref, { participants });
    }));
}

function resetToHome() {
    state.unsubSession?.();
    state.unsubSession = null;
    state.session = null;
    state.match = null;
    store.set('sessionCode', null);
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    show('home');
}

function updateSession(updates) {
    if (!state.session) return Promise.resolve();
    return updateDoc(doc(sessionsCol, state.session.id), { ...updates, updatedAt: Date.now() });
}

// Runs a read-modify-write on the current match. Aborts when another device
// changed the match in the meantime, so two phones can't enter the same turn.
async function mutateMatch(fn, { expectTurns } = {}) {
    const ref = doc(sessionsCol, state.session.id);
    await runTransaction(db, async tx => {
        const snap = await tx.get(ref);
        const cg = snap.data()?.currentGame;
        if (!cg || !Array.isArray(cg.turns) || cg.startTime !== state.match?.startTime) throw new UserError('This game is no longer active.');
        if (expectTurns !== undefined && cg.turns.length !== expectTurns) throw new UserError('Someone else just entered a score — check the board and try again.');
        const turns = fn(cg.turns.map(t => ({ ...t })), cg);
        tx.update(ref, { 'currentGame.turns': turns, updatedAt: Date.now() });
    });
}

async function shareCode() {
    const code = state.session?.id;
    if (!code) return;
    const text = `Join our game night with code ${code}`;
    const url = location.origin + location.pathname;
    try {
        if (navigator.share) await navigator.share({ title: 'Game Night', text, url });
        else { await navigator.clipboard.writeText(`${text}: ${url}`); toast('Invite copied!'); }
    } catch { /* user cancelled */ }
}

// --- Players & games ---
async function addPlayer(rawName) {
    const name = rawName.trim();
    if (!name) return null;
    if (state.players.some(p => p.name.toLowerCase() === name.toLowerCase())) {
        toast('A player with this name already exists.', true);
        return null;
    }
    return guard(async () => (await addDoc(playersCol, { name, totalWins: 0, totalGamesPlayed: 0 })).id, 'Could not add the player.');
}

function renderPlayerList() {
    const list = $('player-list');
    if (!state.players.length) { list.innerHTML = '<li class="empty">No players yet.</li>'; return; }
    list.innerHTML = state.players.map(p => `
        <li>
            <div class="grow">
                <div class="title">${esc(p.name)}</div>
                <div class="sub">${p.totalWins || 0} wins · ${p.totalGamesPlayed || 0} games</div>
            </div>
            <button class="btn btn-ghost" data-act="rename" data-id="${p.id}">Rename</button>
            <button class="btn btn-danger" data-act="delete" data-id="${p.id}">Delete</button>
        </li>`).join('');
}

let editingGameId = null;
function setupGameForm() {
    $('gf-condition').innerHTML = Object.entries(CONDITIONS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    $('gf-end').innerHTML = Object.entries(END_RULES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    $('gf-condition').addEventListener('change', syncGameForm);
    $('gf-cancel').addEventListener('click', resetGameForm);
    $('add-preset-btn').addEventListener('click', () => guard(async () => {
        await addDoc(gamesCol, { ...BOMMEN_PRESET, winCounts: {} });
        toast('Game added!');
    }));
    $('game-form').addEventListener('submit', async e => {
        e.preventDefault();
        const winningScore = parseInt($('gf-score').value, 10);
        const name = $('gf-name').value.trim();
        if (!name || !(winningScore > 0)) { toast('Enter a name and a target above 0.', true); return; }
        const data = {
            name, winningScore,
            description: $('gf-description').value.trim(),
            imageUrl: $('gf-image').value.trim(),
            condition: $('gf-condition').value,
            endRule: $('gf-end').value,
            floorZero: $('gf-floor').checked,
            ruleset: $('gf-bommen').checked ? 'bommen' : 'generic',
        };
        await guard(async () => {
            if (editingGameId) await updateDoc(doc(gamesCol, editingGameId), data);
            else await addDoc(gamesCol, { ...data, winCounts: {} });
            toast(editingGameId ? 'Game saved!' : 'Game added!');
            resetGameForm();
        }, 'Could not save the game.');
    });
    $('game-list').addEventListener('click', async e => {
        const btn = e.target.closest('button[data-id]');
        if (!btn) return;
        const game = state.games.find(g => g.id === btn.dataset.id);
        if (!game) return;
        if (btn.dataset.act === 'delete') {
            if (await confirmDialog(`Delete “${game.name}”?`, 'Delete')) guard(() => deleteDoc(doc(gamesCol, game.id)));
            return;
        }
        fillGameForm(game);
        editingGameId = btn.dataset.act === 'edit' ? game.id : null;
        if (!editingGameId) $('gf-name').value = `${game.name} (copy)`;
        $('game-form-heading').textContent = editingGameId ? `Edit “${game.name}”` : 'Duplicate game';
        $('gf-save').textContent = editingGameId ? 'Save changes' : 'Add game';
        $('gf-name').focus();
    });
}

function fillGameForm(game) {
    const s = gameSettings(game);
    $('gf-name').value = s.name;
    $('gf-description').value = game.description || '';
    $('gf-image').value = game.imageUrl || '';
    $('gf-score').value = s.winningScore || '';
    $('gf-condition').value = s.condition;
    $('gf-end').value = s.endRule;
    $('gf-floor').checked = s.floorZero;
    $('gf-bommen').checked = s.ruleset === 'bommen';
    syncGameForm();
}

function resetGameForm() {
    editingGameId = null;
    $('game-form').reset();
    $('gf-end').value = 'finishRound';
    $('game-form-heading').textContent = 'New game';
    $('gf-save').textContent = 'Add game';
    syncGameForm();
}

function syncGameForm() {
    const bestOf = $('gf-condition').value === 'bestOf';
    $('gf-score-label').textContent = bestOf ? 'Number of tickets' : 'Target score';
    $('gf-end-wrap').classList.toggle('hidden', bestOf);
}

function describeGame(game) {
    const s = gameSettings(game);
    if (s.condition === 'bestOf') return `${s.winningScore} tickets`;
    return `${fmt(s.winningScore)} pts · ${CONDITIONS[s.condition].replace(' score wins', '')}`;
}

function renderGameList() {
    const list = $('game-list');
    $('add-preset-btn').classList.toggle('hidden', state.games.some(g => g.ruleset === 'bommen'));
    if (!state.games.length) { list.innerHTML = '<li class="empty">No games yet — add one below.</li>'; return; }
    list.innerHTML = state.games.map(g => `
        <li>
            <div class="grow">
                <div class="title">${esc(g.name)}</div>
                <div class="sub">${esc(describeGame(g))}</div>
            </div>
            <button class="btn btn-ghost" data-act="edit" data-id="${g.id}">Edit</button>
            <button class="btn btn-ghost" data-act="dup" data-id="${g.id}" title="Duplicate">⧉</button>
            <button class="btn btn-danger" data-act="delete" data-id="${g.id}" title="Delete">✕</button>
        </li>`).join('');
}

// --- Render ---
function render() {
    if (!state.session) return;
    $('code-chip').textContent = state.session.id;
    if (state.match) {
        show('game');
        renderGame();
    } else {
        state.endShownFor = null;
        if ($('dlg-end').open) $('dlg-end').close();
        show('lobby');
        renderLobby();
    }
}

const lobbyIds = () => (state.session?.lobbySelectedPlayerIds || []).filter(id => state.players.some(p => p.id === id));
function setLobbyPlayers(ids) { return guard(() => updateSession({ lobbySelectedPlayerIds: [...new Set(ids)] })); }

function renderLobby() {
    const s = state.session;
    if (!s || state.match) return;
    $('lobby-code').textContent = s.id;
    $('lobby-devices').innerHTML = (s.participants || []).map(p =>
        `<span class="chip ${p.userId === state.userId ? 'me' : ''}">📱 ${esc(p.name)}</span>`).join('');

    // Game select
    const sel = $('game-select');
    sel.innerHTML = '<option value="">Choose a game…</option>' +
        state.games.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
    const game = state.games.find(g => g.id === s.selectedGameId);
    sel.value = game ? game.id : '';
    const info = $('game-info');
    if (game) {
        const st = gameSettings(game);
        const tags = [describeGame(game)];
        if (st.condition !== 'bestOf') tags.push({ immediate: 'Instant win', finishRound: 'Finish round', holdLead: 'Last turn for all' }[st.endRule]);
        if (st.ruleset === 'bommen') tags.push('Dice calculator');
        info.innerHTML = `${game.imageUrl ? `<img src="${esc(game.imageUrl)}" alt="" onerror="this.remove()">` : ''}
            <div>${game.description ? `<p>${esc(game.description)}</p>` : ''}
            <div class="tags">${tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div></div>`;
        info.classList.remove('hidden');
    } else {
        info.classList.add('hidden');
    }

    // Players
    const ids = lobbyIds();
    $('player-count').textContent = ids.length ? `(${ids.length})` : '';
    $('selected-players').innerHTML = ids.length ? ids.map((id, i) => `
        <li><span>${esc(playerName(id))}</span>
            <button class="mini" data-act="up" data-id="${id}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
            <button class="mini" data-act="down" data-id="${id}" ${i === ids.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
            <button class="mini" data-act="remove" data-id="${id}" aria-label="Remove">✕</button>
        </li>`).join('') : '<li class="empty">Tap players below to add them</li>';
    $('available-players').innerHTML = state.players.filter(p => !ids.includes(p.id))
        .map(p => `<button class="chip" data-id="${p.id}">${esc(p.name)}</button>`).join('');
    $('start-btn').disabled = !game || ids.length < 1;
}

async function startMatch() {
    const game = state.games.find(g => g.id === state.session.selectedGameId);
    const ids = lobbyIds();
    if (!game || !ids.length) { toast('Choose a game and at least one player.', true); return; }
    store.set('lastGameId', game.id);
    store.set('recordsGameId', game.id);
    await guard(() => updateSession({
        currentGame: {
            ...gameSettings(game),
            playerIds: ids,
            playerNames: Object.fromEntries(ids.map(id => [id, playerName(id)])),
            turns: [],
            startTime: Date.now(),
            forcedEnd: false,
        },
    }), 'Could not start the game.');
}

function renderGame() {
    const m = state.match;
    const d = state.derived = deriveGame(m);
    const bestOf = m.condition === 'bestOf';

    $('game-title').textContent = m.name;
    $('game-round').textContent = d.round;
    $('game-target-label').textContent = bestOf ? 'Tickets' : 'Target';
    $('game-target').textContent = bestOf
        ? `${m.playerIds.reduce((s, id) => s + d.scores[id], 0)} / ${m.winningScore}`
        : fmt(m.winningScore);
    renderTimer();

    // Status banner
    const banner = $('status-banner');
    let text = '';
    if (d.status?.type === 'holding') {
        text = d.status.turnsLeft > 0
            ? `🔥 ${playerName(d.status.leaderId)} leads with ${fmt(d.scores[d.status.leaderId])}! ${d.status.turnsLeft} more ${d.status.turnsLeft === 1 ? 'turn' : 'turns'} to overtake.`
            : `🔥 ${playerName(d.status.leaderId)} holds the lead!`;
    } else if (d.status?.type === 'tied') {
        text = '⚔️ Tied for the lead — keep playing until someone holds the lead for a full round.';
    } else if (d.status?.type === 'lastRound') {
        text = `🏁 Last round! ${d.status.turnsLeft} ${d.status.turnsLeft === 1 ? 'turn' : 'turns'} left.`;
    }
    banner.textContent = text;
    banner.classList.toggle('hidden', !text);

    // Scoreboard, in turn order
    const lastTurn = m.turns[d.turnCount - 1];
    const lastByPlayer = {};
    m.turns.slice(0, d.turnCount).forEach(t => { lastByPlayer[t.p] = t; });
    const rankOf = Object.fromEntries(d.ranking.map((id, i) => [id, i]));
    let rank = 0;
    d.ranking.forEach((id, i) => { if (i > 0 && d.scores[id] !== d.scores[d.ranking[i - 1]]) rank = i; rankOf[id] = rank; });
    $('scoreboard').innerHTML = m.playerIds.map(id => {
        const score = d.scores[id];
        const pct = bestOf || !m.winningScore ? 0 : Math.max(0, Math.min(100, score / m.winningScore * 100));
        const last = lastByPlayer[id];
        let lastText = '';
        if (last && !bestOf) lastText = `Last: <span class="${last.pts > 0 ? 'pos' : last.pts < 0 ? 'neg' : ''}">${signed(last.pts)}</span>${last.card ? ` · ${esc(last.card)}` : ''}`;
        if (lastTurn?.fx?.[id]) lastText += ` <span class="neg">☠ ${signed(lastTurn.fx[id])}</span>`;
        const anyScore = m.turns.length > 0;
        return `<li class="score-row ${id === d.activePlayerId ? 'active' : ''} ${anyScore && rankOf[id] === 0 ? 'leader' : ''}">
            <span class="rank">${anyScore ? rankOf[id] + 1 : '·'}</span>
            <div class="who"><div class="name">${esc(playerName(id))}</div><div class="last">${lastText || '&nbsp;'}</div></div>
            <span class="score">${fmt(score)}</span>
            ${bestOf && !d.finished ? `<button class="btn btn-secondary ticket-btn" data-ticket="${id}">🎟 +1</button>` : ''}
            ${pct ? `<span class="progress" style="width:${pct}%"></span>` : ''}
        </li>`;
    }).join('');
    $('scoreboard').querySelectorAll('[data-ticket]').forEach(b => b.onclick = () => submitTurn({ p: b.dataset.ticket, pts: 1 }));

    // Turn panel
    const panel = $('turn-panel');
    const active = d.activePlayerId;
    panel.classList.toggle('hidden', !active);
    if (active) {
        $('turn-player').textContent = playerName(active);
        const bommen = m.ruleset === 'bommen';
        $('entry-tabs').classList.toggle('hidden', !bommen);
        if (!bommen) selectTab('manual');
        if (state.lastTurnCount !== d.turnCount) {
            resetTurnInputs();
            state.lastTurnCount = d.turnCount;
        }
    }
    $('undo-btn').disabled = m.turns.length === 0;

    renderHistory();

    // End of game
    const endKey = `${m.startTime}:${d.turnCount}:${!!m.forcedEnd}`;
    if (d.finished && state.endShownFor !== endKey) {
        state.endShownFor = endKey;
        showEndDialog();
    } else if (!d.finished && $('dlg-end').open) {
        $('dlg-end').close();
        state.endShownFor = null;
    }
}

function renderTimer() {
    const m = state.match;
    if (!m?.startTime) return;
    const s = Math.max(0, Math.floor((Date.now() - m.startTime) / 1000));
    const h = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60, ss = s % 60;
    $('game-timer').textContent = `${h ? `${h}:` : ''}${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function renderHistory() {
    const m = state.match, d = state.derived;
    const table = $('history-table');
    const bestOf = m.condition === 'bestOf';
    if (!m.turns.length) { table.innerHTML = '<tr><td class="muted">No scores yet.</td></tr>'; return; }
    const head = `<thead><tr><th>${bestOf ? '#' : 'Round'}</th>${m.playerIds.map(id => `<th>${esc(playerName(id))}</th>`).join('')}</tr></thead>`;
    const body = d.rounds.map((r, i) => `<tr><td>${i + 1}</td>${m.playerIds.map(id => {
        const c = r[id];
        if (!c) return '<td></td>';
        const own = c.turnIndex !== null ? signed(c.pts) : '';
        const fx = c.fx ? `<span class="fx">☠ ${signed(c.fx)}</span>` : '';
        return `<td ${c.turnIndex !== null ? `class="editable" data-turn="${c.turnIndex}"` : ''}>${own}${fx}</td>`;
    }).join('')}</tr>`).join('');
    const foot = `<tfoot><tr><td>Total</td>${m.playerIds.map(id => `<td>${fmt(d.scores[id])}</td>`).join('')}</tr></tfoot>`;
    table.innerHTML = head + `<tbody>${body}</tbody>` + foot;
}

// --- Turn entry ---
const DIE_ICONS = { skull: '💀', parrot: '🦜', monkey: '🐒', sword: '⚔️', coin: '🪙', diamond: '💎' };
const calc = { dice: {}, card: 'none', island: false };

function setupTurnPanel() {
    $('entry-tabs').addEventListener('click', e => {
        const tab = e.target.closest('[data-tab]');
        if (tab) selectTab(tab.dataset.tab);
    });
    const input = $('points-input');
    input.addEventListener('input', () => { input.value = input.value.replace(/[^\d−-]/g, ''); });
    input.addEventListener('keydown', e => { if (e.key === 'Enter') submitManual(); });
    document.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => {
        const negative = /^[-−]/.test(input.value.trim());
        const cur = Math.abs(parsePoints(input.value) || 0) + Number(b.dataset.add);
        input.value = String(negative ? -cur : cur);
    }));
    $('clear-points').addEventListener('click', () => { input.value = ''; });
    $('sign-btn').addEventListener('click', () => {
        const cur = parsePoints(input.value);
        input.value = isNaN(cur) ? '-' : String(-cur);
    });
    $('bust-btn').addEventListener('click', () => submitTurn({ p: state.derived.activePlayerId, pts: 0 }));
    $('submit-points').addEventListener('click', submitManual);

    // Calculator
    $('card-select').innerHTML = Object.entries(BOMMEN_CARDS).map(([k, c]) => `<option value="${k}">${esc(c.label)}</option>`).join('');
    $('card-select').addEventListener('change', e => { calc.card = e.target.value; renderCalc(); });
    $('skull-island').addEventListener('change', e => { calc.island = e.target.checked; renderCalc(); });
    $('dice-grid').innerHTML = DICE.map(k => `
        <div class="die"><div class="sym">${DIE_ICONS[k]}</div><div class="nm">${k}</div>
            <div class="ctl"><button data-die="${k}" data-d="-1" aria-label="less">−</button><strong id="die-${k}">0</strong><button data-die="${k}" data-d="1" aria-label="more">+</button></div>
        </div>`).join('');
    $('dice-grid').addEventListener('click', e => {
        const b = e.target.closest('[data-die]');
        if (!b) return;
        const k = b.dataset.die;
        const total = DICE.reduce((s, x) => s + (calc.dice[x] || 0), 0);
        const next = (calc.dice[k] || 0) + Number(b.dataset.d);
        if (next < 0 || (Number(b.dataset.d) > 0 && total >= 8)) return;
        calc.dice[k] = next;
        renderCalc();
    });
    $('calc-submit').addEventListener('click', () => {
        const res = bommenScore(calc.card, calc.dice, { skullIsland: calc.island });
        const p = state.derived.activePlayerId;
        const turn = { p, pts: res.pts };
        const card = BOMMEN_CARDS[calc.card].short;
        if (card) turn.card = card;
        if (res.penaltyOthers) {
            turn.fx = Object.fromEntries(state.match.playerIds.filter(id => id !== p).map(id => [id, -res.penaltyOthers]));
            turn.card = `${turn.card ? `${turn.card} · ` : ''}Skull Island`;
        }
        submitTurn(turn);
    });
}

function selectTab(tab) {
    document.querySelectorAll('#entry-tabs .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    $('tab-manual').classList.toggle('hidden', tab !== 'manual');
    $('tab-calc').classList.toggle('hidden', tab !== 'calc');
    if (tab === 'calc') renderCalc();
}

function resetTurnInputs() {
    $('points-input').value = '';
    calc.dice = {};
    calc.card = 'none';
    calc.island = false;
    $('card-select').value = 'none';
    $('skull-island').checked = false;
    renderCalc();
}

function renderCalc() {
    DICE.forEach(k => { $(`die-${k}`).textContent = calc.dice[k] || 0; });
    const res = bommenScore(calc.card, calc.dice, { skullIsland: calc.island });
    const total = res.penaltyOthers ? `−${fmt(res.penaltyOthers)} for others` : signed(res.pts);
    $('calc-result').innerHTML = `<div class="total">${total}</div>${res.lines.map(l => `<div>${esc(l)}</div>`).join('') || '<div>Add the dice that count.</div>'}`;
    $('calc-submit').textContent = res.penaltyOthers ? 'Apply Skull Island' : `Add ${signed(res.pts)} points`;
}

function submitManual() {
    const raw = $('points-input').value.trim();
    if (!raw) { toast('Enter the points first (or tap 0 points).', true); return; }
    const pts = parsePoints(raw);
    if (isNaN(pts)) { toast('That is not a valid number.', true); return; }
    submitTurn({ p: state.derived.activePlayerId, pts });
}

let submitting = false;
async function submitTurn(turn) {
    if (submitting || !state.match || state.derived.finished) return;
    submitting = true;
    const expect = state.match.turns.length;
    await guard(() => mutateMatch(turns => [...turns, { ...turn, ts: Date.now() }], { expectTurns: expect }), 'Could not save the score.');
    submitting = false;
    navigator.vibrate?.(15);
}

async function undoLastTurn() {
    if (!state.match?.turns.length) return;
    const last = state.match.turns[state.match.turns.length - 1];
    await guard(() => mutateMatch(turns => turns.slice(0, -1), { expectTurns: state.match.turns.length }));
    toast(`Undid ${signed(last.pts)} for ${playerName(last.p)}`);
}

let editingTurn = null;
function openEditTurn(index) {
    const t = state.match.turns[index];
    if (!t) return;
    editingTurn = index;
    $('edit-title').textContent = `${playerName(t.p)} — ${state.match.condition === 'bestOf' ? `ticket ${index + 1}` : `round ${Math.floor(index / state.match.playerIds.length) + 1}`}`;
    $('edit-input').value = t.pts;
    $('dlg-edit').showModal();
    $('edit-input').select();
}

async function saveEditTurn(e) {
    e.preventDefault();
    const pts = parsePoints($('edit-input').value);
    if (isNaN(pts)) { toast('That is not a valid number.', true); return; }
    const i = editingTurn;
    $('dlg-edit').close();
    await guard(() => mutateMatch(turns => {
        if (!turns[i]) throw new UserError('That score no longer exists.');
        turns[i].pts = pts;
        return turns;
    }));
}

// --- End of game ---
function showEndDialog() {
    const m = state.match, d = state.derived;
    const names = d.winnerIds.map(playerName);
    $('end-title').textContent = names.length > 1 ? `Tie: ${names.join(' & ')}!` : `${names[0]} wins!`;
    $('end-scores').innerHTML = d.ranking.map(id =>
        `<li class="${d.winnerIds.includes(id) ? 'win' : ''}"><span>${esc(playerName(id))}</span><span>${fmt(d.scores[id])}${m.condition === 'bestOf' ? ' 🎟' : ''}</span></li>`).join('');
    $('end-undo').textContent = m.forcedEnd ? '↶ Continue playing' : '↶ Undo last score';
    if (!$('dlg-end').open) $('dlg-end').showModal();
    navigator.vibrate?.([30, 60, 30]);
}

const roundsPlayed = (m, d) => m.condition === 'bestOf' ? d.turnCount : Math.ceil(d.turnCount / m.playerIds.length);

let saving = false;
async function saveResult() {
    if (saving) return;
    saving = true;
    const m = state.match, d = state.derived;
    const result = {
        gameId: m.gameId, gameName: m.name, winnerIds: d.winnerIds,
        scores: d.scores, playerNames: m.playerNames, rounds: roundsPlayed(m, d), startTime: m.startTime, endTime: Date.now(),
    };
    // Only the device that clears currentGame records stats, so they are
    // counted exactly once even when several phones press "Save".
    let recorded = false;
    await guard(() => runTransaction(db, async tx => {
        const ref = doc(sessionsCol, state.session.id);
        const snap = await tx.get(ref);
        if (snap.data()?.currentGame?.startTime !== m.startTime) return;
        tx.update(ref, { currentGame: null, results: arrayUnion(result), updatedAt: Date.now() });
        recorded = true;
    }), 'Could not save the result.');
    $('dlg-end').close();
    if (recorded) await guard(() => recordStats(m, d), 'The game was saved, but records could not be updated.');
    saving = false;
}

async function recordStats(m, d) {
    // updateDoc (not setDoc) so players or games deleted meanwhile aren't recreated.
    const writes = m.playerIds.map(id => updateDoc(doc(playersCol, id), {
        totalGamesPlayed: increment(1),
        totalWins: increment(d.winnerIds.includes(id) ? 1 : 0),
    }));
    if (m.gameId) {
        writes.push(updateDoc(doc(gamesCol, m.gameId), Object.fromEntries(d.winnerIds.map(id => [`winCounts.${id}`, increment(1)]))));
    }
    await Promise.allSettled(writes);

    if (!m.gameId || m.forcedEnd && !m.turns.length) return;
    const now = new Date().toISOString();
    const rec = (value, playerId) => ({ value, playerId, playerName: playerName(playerId), date: now });
    const candidates = {};
    const best = Object.entries(d.bestTurn).filter(([, v]) => v !== null).sort((a, b) => b[1] - a[1])[0];
    if (best && m.condition !== 'bestOf') candidates.highestSingleRoundScore = [rec(best[1], best[0]), (c, v) => v > c];
    if (d.winnerIds.length === 1 && !m.forcedEnd) {
        const w = d.winnerIds[0];
        const runnerUp = d.ranking[1];
        candidates.quickestVictory = [rec(Math.round((Date.now() - m.startTime) / 1000), w), (c, v) => v < c];
        candidates.fewestRounds = [rec(roundsPlayed(m, d), w), (c, v) => v < c];
        if (m.condition !== 'bestOf') candidates.highestWinningScore = [rec(d.scores[w], w), (c, v) => v > c];
        if (runnerUp) candidates.mostDecisiveVictory = [rec(Math.abs(d.scores[w] - d.scores[runnerUp]), w), (c, v) => v > c];
    }
    await runTransaction(db, async tx => {
        const ref = doc(statsCol, m.gameId);
        const snap = await tx.get(ref);
        const current = snap.exists() ? snap.data() : {};
        const updates = {};
        for (const [key, [record, better]] of Object.entries(candidates)) {
            if (!current[key] || better(current[key].value, record.value)) updates[key] = record;
        }
        if (Object.keys(updates).length) tx.set(ref, updates, { merge: true });
    });
}

// --- Tonight & records ---
function renderSessionStats() {
    const results = state.session?.results || [];
    const el = $('session-content');
    if (!results.length) {
        el.innerHTML = '<div class="king"><div class="crown">👑</div><div class="names">The throne is empty</div><p>Finish a game to crown a king.</p></div>';
        return;
    }
    const names = {};
    const wins = {};
    const perGame = {};
    results.forEach(r => {
        Object.assign(names, r.playerNames || {});
        r.winnerIds.forEach(id => {
            wins[id] = (wins[id] || 0) + 1;
            ((perGame[r.gameName] ||= {})[id] = (perGame[r.gameName][id] || 0) + 1);
        });
    });
    const nameOf = id => names[id] || playerName(id);
    const topOf = obj => {
        const max = Math.max(...Object.values(obj));
        return [Object.keys(obj).filter(id => obj[id] === max), max];
    };
    const [kings, kingWins] = topOf(wins);
    const table = Object.entries(wins).sort((a, b) => b[1] - a[1]);
    el.innerHTML = `
        <div class="king"><div class="crown">👑</div><div class="names">${esc(kings.map(nameOf).join(' & '))}</div><p>${kingWins} ${kingWins === 1 ? 'win' : 'wins'} tonight</p></div>
        <h4>Wins tonight</h4>
        <ul class="list">${table.map(([id, w]) => `<li><span class="grow title">${esc(nameOf(id))}</span><strong>${w}</strong></li>`).join('')}</ul>
        <h4>Games played</h4>
        <ul class="list">${[...results].reverse().map(r => {
            const time = new Date(r.endTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            return `<li><div class="grow"><div class="title">${esc(r.gameName)}</div><div class="sub">${time} · won by ${esc(r.winnerIds.map(nameOf).join(' & ') || '—')}</div></div></li>`;
        }).join('')}</ul>
        ${Object.keys(perGame).length > 1 ? `<h4>Champions per game</h4><ul class="list">${Object.entries(perGame).map(([g, w]) => {
            const [ids, n] = topOf(w);
            return `<li><div class="grow"><div class="title">${esc(g)}</div><div class="sub">${esc(ids.map(nameOf).join(' & '))}</div></div><strong>${n}</strong></li>`;
        }).join('')}</ul>` : ''}`;
}

function renderRecordsSelect() {
    const sel = $('records-game-select');
    const current = sel.value || store.get('recordsGameId') || '';
    sel.innerHTML = '<option value="">Choose a game…</option>' + state.games.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
    sel.value = state.games.some(g => g.id === current) ? current : '';
}

const RECORD_TYPES = [
    { key: 'highestSingleRoundScore', title: 'Best single turn', f: v => `${fmt(v)} pts` },
    { key: 'highestWinningScore', title: 'Highest winning score', f: v => `${fmt(v)} pts` },
    { key: 'mostDecisiveVictory', title: 'Biggest margin', f: v => `${fmt(v)} pts` },
    { key: 'fewestRounds', title: 'Fewest rounds', f: v => `${v} rounds` },
    { key: 'quickestVictory', title: 'Quickest victory', f: v => v >= 3600 ? `${Math.floor(v / 3600)}h ${Math.floor(v / 60) % 60}m` : `${Math.floor(v / 60)}m ${v % 60}s` },
];

async function renderRecords(gameId) {
    const el = $('records-content');
    if (!gameId) { el.innerHTML = '<p class="muted">Choose a game to see its records.</p>'; return; }
    el.innerHTML = '<div class="spinner" style="margin:20px auto"></div>';
    const snap = await getDoc(doc(statsCol, gameId)).catch(() => null);
    const data = snap?.exists() ? snap.data() : {};
    const game = state.games.find(g => g.id === gameId);
    const wins = Object.entries(game?.winCounts || {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
    el.innerHTML = RECORD_TYPES.map(t => {
        const r = data[t.key];
        return `<div class="record"><div><div class="t">${t.title}</div><div class="v">${r ? t.f(r.value) : '—'}</div></div>
            <div class="who">${r ? `${esc(r.playerName)}<small>${new Date(r.date).toLocaleDateString()}</small>` : '<small>No record yet</small>'}</div></div>`;
    }).join('') + (wins.length ? `<h4>Most wins</h4><ul class="list">${wins.map(([id, n]) =>
        `<li><span class="grow title">${esc(playerName(id))}</span><strong>${n}</strong></li>`).join('')}</ul>` : '');
}

// --- Screen wake lock (keep the phone awake during a game) ---
async function requestWakeLock() {
    if (state.wakeLock || !('wakeLock' in navigator)) return;
    try {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
    } catch { /* not allowed right now */ }
}
function releaseWakeLock() { state.wakeLock?.release(); state.wakeLock = null; }

// --- Service worker ---
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW registration failed', err)));
}
