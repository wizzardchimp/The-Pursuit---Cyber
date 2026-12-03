/* Pursuit dashboard: a facilitator welcome page (one code, then a choice of two lobbies), the room leaderboard
   (public/), and the service that passes "funds seized" entries from players' phones to the right lobby.
   No dependencies. Stores only team name, hint count, wrong-answer count and arrival time, in memory.
   Settings (environment variables, all optional):
     PORT              default 8787
     FACILITATOR_CODE  the code facilitators type on the welcome page (default ROCU)
     FACILITATOR_KEY   owner key (12+ characters). Lets you free a lobby from "Owner options" on the welcome page.
     DATA_FILE         keeps the lobbies across restarts */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8787;
const ACCESS_CODE = (process.env.FACILITATOR_CODE || 'ROCU').trim();
const OWNER_KEY = (process.env.FACILITATOR_KEY || '').length >= 12 ? process.env.FACILITATOR_KEY : '';
const DATA_FILE = process.env.DATA_FILE || '';
const LOBBIES = 2;
const MAX_ENTRIES = 40;
const IDLE_MS = 3 * 3600e3;          // a lobby whose room screen has been closed for 3 hours is freed
const LIMIT_PER_MINUTE = 90;         // per network: a whole room can share one address
const BAD_CODES_PER_MINUTE = 12;     // wrong codes per network
const PHASES = ['waiting', 'running', 'paused', 'ended'];

/* lobbies: id -> null | { account, createdAt, lastSeen, nextId, entries: [], status: null | { phase, rem, teams, at } } */
const lobbies = {};
for (let i = 1; i <= LOBBIES; i++) lobbies[i] = null;
if (DATA_FILE) {
    try {
        const saved = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        for (let i = 1; i <= LOBBIES; i++) if (saved && saved[i] && saved[i].account) lobbies[i] = { ...saved[i], status: saved[i].status || null };
    } catch (e) {}
}
function persist() {
    if (!DATA_FILE) return;
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(lobbies)); } catch (e) { console.error('Could not save lobbies:', e.message); }
}
function lobby(id) {
    const l = lobbies[id];
    if (l && Date.now() - l.lastSeen > IDLE_MS) { lobbies[id] = null; persist(); return null; }
    return l;
}
const allLobbies = () => Object.keys(lobbies).map((id) => ({ id: Number(id), l: lobby(id) }));

const normTeam = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const normCode = (c) => String(c).trim().toLowerCase();          // capitals and stray spaces never lock anyone out
function same(a, b) {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const isFacilitator = (token) => typeof token === 'string' && token !== '' && same(normCode(token), normCode(ACCESS_CODE));
const isOwner = (token) => !!OWNER_KEY && typeof token === 'string' && same(token, OWNER_KEY);
const bearer = (req) => String(req.headers.authorization || '').replace(/^Bearer /, '');

function accountInUse(acct) { return allLobbies().some(({ l }) => l && l.account === acct); }
function newAccount() {
    for (;;) {
        const a = '00' + String(crypto.randomInt(0, 1e6)).padStart(6, '0');   // obviously not a real account
        if (!accountInUse(a)) return a;
    }
}
function makeLobby(restoreAccount) {
    const account = restoreAccount && /^00\d{6}$/.test(restoreAccount) && !accountInUse(restoreAccount) ? restoreAccount : newAccount();
    return { account, createdAt: Date.now(), lastSeen: Date.now(), nextId: Date.now(), entries: [], status: null };
}

const hits = new Map();
function count(req, bucket) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    const id = bucket + '|' + (fwd || req.socket.remoteAddress);
    const now = Date.now();
    const list = (hits.get(id) || []).filter((t) => now - t < 60e3);
    list.push(now);
    hits.set(id, list);
    return list.length;
}
const blocked = (req, bucket, max) => {      // look without adding
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    const list = (hits.get(bucket + '|' + (fwd || req.socket.remoteAddress)) || []).filter((t) => Date.now() - t < 60e3);
    return list.length >= max;
};
setInterval(() => { for (const [k, v] of hits) if (Date.now() - v[v.length - 1] > 60e3) hits.delete(k); }, 60e3).unref();

function reply(res, status, body) {
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Max-Age': '600',
        'X-Content-Type-Options': 'nosniff'
    });
    res.end(body === undefined ? '' : JSON.stringify(body));
}
function readJson(req) {
    return new Promise((resolve) => {
        let data = '';
        let over = false;
        req.on('data', (c) => { if (over) return; data += c; if (data.length > 2000) { over = true; data = ''; } });
        req.on('end', () => {
            if (over) return resolve(null);
            try { const j = JSON.parse(data || '{}'); resolve(j && typeof j === 'object' ? j : null); } catch (e) { resolve(null); }
        });
        req.on('error', () => resolve(null));
    });
}
const small = (n) => Number.isInteger(n) && n >= 0 && n <= 200;

/* The pages. Only these files are ever served. */
const PUBLIC = path.join(__dirname, 'public');
const HTML = 'text/html; charset=utf-8';
const FILES = {
    '/': ['welcome.html', HTML], '/lobby/1': ['index.html', HTML], '/lobby/2': ['index.html', HTML],
    '/Bio.png': ['Bio.png', 'image/png'], '/qr-bio.png': ['qr-bio.png', 'image/png'], '/qr-panel.png': ['qr-panel.png', 'image/png'],
    '/Win.mp4': ['Win.mp4', 'video/mp4'], '/sound.mp3': ['sound.mp3', 'audio/mpeg'],
    '/lock.mp3': ['lock.mp3', 'audio/mpeg'], '/welldone.mp3': ['welldone.mp3', 'audio/mpeg']
};
function serveFile(req, res, route) {
    if (!Object.prototype.hasOwnProperty.call(FILES, route)) return false;
    const [name, type] = FILES[route];
    const file = path.join(PUBLIC, name);
    fs.stat(file, (err, st) => {
        if (err) return reply(res, 404, { error: 'not found' });
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');      // Safari needs this for video and sound
        const start = range ? Number(range[1]) : 0;
        const end = range && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
        const headers = {
            'Content-Type': type, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff',
            'Cache-Control': name.endsWith('.html') || name.startsWith('qr-') ? 'no-cache' : 'public, max-age=3600'
        };
        if (range) headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
        res.writeHead(range ? 206 : 200, headers);
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(file, { start, end }).pipe(res);
    });
    return true;
}

/* What the welcome page shows for each lobby. The room screen reports its state on every check. */
function lobbyCard(id, l, now) {
    if (!l) return { id, inUse: false };
    const s = l.status;
    return {
        id, inUse: true, startedAt: l.createdAt, startedAgoMs: now - l.createdAt,
        room: s ? { phase: s.phase, rem: s.rem, teams: s.teams, beatAgeMs: now - s.at } : null,
        teams: s ? s.teams : l.entries.length
    };
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = url.pathname.replace(/(.)\/$/, '$1');
    if (req.method === 'OPTIONS') return reply(res, 204);
    if (req.method === 'GET' && route === '/health') return reply(res, 200, { ok: true });
    if ((req.method === 'GET' || req.method === 'HEAD') && serveFile(req, res, route)) return;

    /* Players: public. The account number on the room screen decides which lobby gets the entry. */
    if (req.method === 'POST' && route === '/api/seize') {
        if (count(req, 'seize') > LIMIT_PER_MINUTE) return reply(res, 429, { error: 'slow' });
        const b = await readJson(req);
        if (!b || typeof b.team !== 'string' || typeof b.runId !== 'string' || !/^[a-f0-9]{16,40}$/.test(b.runId) || !small(b.hints) || !small(b.wrong)) {
            return reply(res, 400, { error: 'bad' });
        }
        const team = b.team.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
        if (normTeam(team).length < 2) return reply(res, 400, { error: 'bad' });
        const found = allLobbies().find(({ l }) => l && l.account === b.account);
        if (!found) return reply(res, 403, { error: 'account' });
        const l = found.l;
        const mine = l.entries.find((e) => e.runId === b.runId);
        if (mine) return reply(res, 200, { ok: true, team: mine.team });       // pressed twice or retried: counted once
        if (l.entries.some((e) => normTeam(e.team) === normTeam(team))) return reply(res, 409, { error: 'name' });
        if (l.entries.length >= MAX_ENTRIES) return reply(res, 409, { error: 'full' });
        l.entries.push({ id: l.nextId++, team, hints: b.hints, wrong: b.wrong, runId: b.runId, at: Date.now() });
        persist();
        return reply(res, 200, { ok: true, team });
    }

    /* Facilitators: everything below needs the facilitator code */
    const m = /^\/api\/lobbies(?:\/([12])\/(create|join|results|account|close))?$/.exec(route);
    if (route !== '/api/access' && !m) return reply(res, 404, { error: 'not found' });
    if (blocked(req, 'badcode', BAD_CODES_PER_MINUTE)) return reply(res, 429, { error: 'slow' });
    const deny = () => { count(req, 'badcode'); return reply(res, 403, { error: 'code' }); };

    if (route === '/api/access') {                   // the welcome page checks the code here
        if (req.method !== 'POST') return reply(res, 405, { error: 'bad' });
        const b = await readJson(req);
        if (!b || !isFacilitator(typeof b.code === 'string' ? b.code : '')) return deny();
        return reply(res, 200, { ok: true });
    }

    const token = bearer(req);
    if (!m[1]) {                                     // the two lobbies and their status
        if (req.method !== 'GET') return reply(res, 405, { error: 'bad' });
        if (!isFacilitator(token)) return deny();
        const now = Date.now();
        return reply(res, 200, { lobbies: allLobbies().map(({ id, l }) => lobbyCard(id, l, now)) });
    }

    const id = Number(m[1]), action = m[2];
    if (req.method !== (action === 'results' ? 'GET' : 'POST')) return reply(res, 405, { error: 'bad' });
    const b = req.method === 'POST' ? await readJson(req) : {};
    if (!b) return reply(res, 400, { error: 'bad' });
    const l = lobby(id);

    if (action === 'close' && isOwner(token)) {      // the owner key can free any lobby
        if (!l) return reply(res, 404, { error: 'empty' });
        lobbies[id] = null; persist();
        return reply(res, 200, { ok: true });
    }
    if (!isFacilitator(token)) return deny();

    if (action === 'create') {
        if (l) return reply(res, 409, { error: 'taken' });
        lobbies[id] = makeLobby(b.restore);          // "restore" re-opens a lobby the service forgot, with its old number
        persist();
        return reply(res, 201, { account: lobbies[id].account, startedAt: lobbies[id].createdAt });
    }
    if (!l) return reply(res, 404, { error: 'empty' });
    l.lastSeen = Date.now();

    if (action === 'join') return reply(res, 200, { account: l.account, startedAt: l.createdAt });
    if (action === 'results') {
        const now = Date.now(), q = url.searchParams;
        const phase = q.get('phase'), rem = Number(q.get('rem')), teams = Number(q.get('teams'));
        if (PHASES.includes(phase) && q.has('rem') && q.has('teams') && Number.isInteger(rem) && Math.abs(rem) <= 86400 && Number.isInteger(teams) && teams >= 0 && teams <= 99) {
            l.status = { phase, rem, teams, at: now };      // the room screen's own report of where the game is
        }
        return reply(res, 200, { account: l.account, entries: l.entries.map((e) => ({ id: e.id, team: e.team, hints: e.hints, wrong: e.wrong, ageMs: now - e.at })) });
    }
    if (action === 'account') {          // a fresh seizure account for the next group; teams already on the board stay on the screen
        l.account = newAccount(); l.entries = []; l.nextId = Date.now();
        persist();
        return reply(res, 200, { account: l.account });
    }
    if (action === 'close') { lobbies[id] = null; persist(); return reply(res, 200, { ok: true }); }
});

server.requestTimeout = 10e3;
server.listen(PORT, () => console.log('Pursuit dashboard on port ' + PORT));
