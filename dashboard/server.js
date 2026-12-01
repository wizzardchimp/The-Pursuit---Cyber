/* Pursuit dashboard: serves the room leaderboard (public/) and passes "funds seized" entries from players' phones to it.
   No dependencies. Stores only team name, hint count, wrong-answer count and arrival time.
   Settings (environment variables):
     FACILITATOR_KEY  required, at least 12 characters
     PORT             default 8787
     DATA_FILE        optional; keeps the current session across restarts */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEY = process.env.FACILITATOR_KEY || '';
const PORT = Number(process.env.PORT) || 8787;
const DATA_FILE = process.env.DATA_FILE || '';
const MAX_ENTRIES = 40;
const SESSION_HOURS = 12;
const LIMIT_PER_MINUTE = 90;        // per network: a whole room can share one address
if (KEY.length < 12) { console.error('Set FACILITATOR_KEY (12 characters or more).'); process.exit(1); }

let session = null;                 // { account, createdAt, nextId, entries: [] }
if (DATA_FILE) { try { session = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {} }
function persist() {
    if (!DATA_FILE) return;
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(session)); } catch (e) { console.error('Could not save session:', e.message); }
}
function current() {
    if (session && Date.now() - session.createdAt > SESSION_HOURS * 3600e3) { session = null; persist(); }
    return session;
}

const normTeam = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, '');
const newAccount = () => '00' + String(crypto.randomInt(0, 1e6)).padStart(6, '0');   // obviously not a real account
function isFacilitator(req) {
    const given = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, ''));
    const want = Buffer.from(KEY);
    return given.length === want.length && crypto.timingSafeEqual(given, want);
}

const hits = new Map();
function tooMany(req, bucket) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
    const id = bucket + '|' + (fwd || req.socket.remoteAddress);
    const now = Date.now();
    const list = (hits.get(id) || []).filter((t) => now - t < 60e3);
    list.push(now);
    hits.set(id, list);
    return list.length > LIMIT_PER_MINUTE;
}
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
const count = (n) => Number.isInteger(n) && n >= 0 && n <= 200;

/* The leaderboard page. Only these files are ever served. */
const PUBLIC = path.join(__dirname, 'public');
const FILES = {
    '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'],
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

const server = http.createServer(async (req, res) => {
    const route = req.url.split('?')[0];
    if (req.method === 'OPTIONS') return reply(res, 204);
    if (req.method === 'GET' && route === '/health') return reply(res, 200, { ok: true });
    if ((req.method === 'GET' || req.method === 'HEAD') && serveFile(req, res, route)) return;

    /* Players: public */
    if (req.method === 'POST' && route === '/api/seize') {
        if (tooMany(req, 'seize')) return reply(res, 429, { error: 'slow' });
        const b = await readJson(req);
        if (!b || typeof b.team !== 'string' || typeof b.runId !== 'string' || !/^[a-f0-9]{16,40}$/.test(b.runId) || !count(b.hints) || !count(b.wrong)) {
            return reply(res, 400, { error: 'bad' });
        }
        const team = b.team.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
        if (normTeam(team).length < 2) return reply(res, 400, { error: 'bad' });
        const s = current();
        if (!s || b.account !== s.account) return reply(res, 403, { error: 'account' });
        const mine = s.entries.find((e) => e.runId === b.runId);
        if (mine) return reply(res, 200, { ok: true, team: mine.team });       // pressed twice or retried: counted once
        if (s.entries.some((e) => normTeam(e.team) === normTeam(team))) return reply(res, 409, { error: 'name' });
        if (s.entries.length >= MAX_ENTRIES) return reply(res, 409, { error: 'full' });
        s.entries.push({ id: s.nextId++, team, hints: b.hints, wrong: b.wrong, runId: b.runId, at: Date.now() });
        persist();
        return reply(res, 200, { ok: true, team });
    }

    /* Facilitator: needs the key */
    if (route === '/api/session' || route === '/api/results') {
        if (!isFacilitator(req)) {
            if (tooMany(req, 'badkey')) return reply(res, 429, { error: 'slow' });
            return reply(res, 401, { error: 'key' });
        }
        if (route === '/api/session' && req.method === 'POST') {
            const b = await readJson(req);
            if (!b) return reply(res, 400, { error: 'bad' });
            // "restore" keeps the number already on screen if the service restarted
            const restore = typeof b.restore === 'string' && /^00\d{6}$/.test(b.restore) ? b.restore : null;
            if (!(restore && current() && current().account === restore)) {
                session = { account: restore || newAccount(), createdAt: Date.now(), nextId: 1, entries: [] };
                // ids must never repeat across restarts, so start from the clock
                session.nextId = Date.now();
                persist();
            }
            return reply(res, 200, { account: session.account });
        }
        if (route === '/api/results' && req.method === 'GET') {
            const s = current();
            if (!s) return reply(res, 200, { account: null, entries: [] });
            const now = Date.now();
            return reply(res, 200, {
                account: s.account,
                entries: s.entries.map((e) => ({ id: e.id, team: e.team, hints: e.hints, wrong: e.wrong, ageMs: now - e.at }))
            });
        }
    }
    return reply(res, 404, { error: 'not found' });
});

server.requestTimeout = 10e3;
server.listen(PORT, () => console.log('Pursuit leaderboard service on port ' + PORT));
