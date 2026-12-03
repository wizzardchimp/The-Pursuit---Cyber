/* Runs the whole finale on this Mac so it can be tried before release.  node test-locally.js
   - Game:        shared on your Wi-Fi, so an iPhone can open it
   - Service:     shared on your Wi-Fi, protected by a new test key each run
   - Dashboard:   the service serves the welcome page and lobbies itself
   Press Control+C to stop everything. */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const GAME = path.resolve(__dirname, '..');
const GAME_PORT = 8931, SERVICE_PORT = 8787;   // the game expects the service on 8787
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4' };

// only web files are served: no hidden files, and nothing outside the folder
function serve(root, port, host) {
    const server = http.createServer((req, res) => {
        const notFound = () => { res.writeHead(404); res.end('Not found'); };
        let rel;
        try { rel = decodeURIComponent(req.url.split('?')[0]); } catch (e) { return notFound(); }
        if (rel.endsWith('/')) rel += 'index.html';
        const file = path.join(root, rel);
        const type = TYPES[path.extname(file).toLowerCase()];
        if (!type || !file.startsWith(root + path.sep) || path.relative(root, file).split(path.sep).some((p) => p.startsWith('.'))) return notFound();
        fs.stat(file, (err, st) => {
            if (err || !st.isFile()) return notFound();
            const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');      // Safari needs this for video
            const start = range ? Number(range[1]) : 0;
            const end = range && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
            if (start > end) return notFound();
            const headers = { 'Content-Type': type, 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1 };
            if (range) headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
            res.writeHead(range ? 206 : 200, headers);
            fs.createReadStream(file, { start, end }).pipe(res);
        });
    });
    server.on('error', (e) => { console.error(`Port ${port} problem: ${e.message}`); stop(1); });
    server.listen(port, host);
}

const key = 'test-' + crypto.randomBytes(8).toString('hex');
const service = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT: String(SERVICE_PORT), FACILITATOR_KEY: key }, stdio: ['ignore', 'ignore', 'inherit']
});
function stop(code) { service.kill(); process.exit(code); }
service.on('exit', (c) => { if (c) { console.error(`The service stopped. Is port ${SERVICE_PORT} already in use?`); process.exit(1); } });
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

serve(GAME, GAME_PORT, '0.0.0.0');

const lan = Object.values(os.networkInterfaces()).flat()
    .filter((n) => n.family === 'IPv4' && !n.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address))
    .map((n) => n.address);

setTimeout(() => console.log(`
PURSUIT FINALE - LOCAL TEST (nothing here is live)

1. Room screen (on this Mac)
   http://127.0.0.1:${SERVICE_PORT}/
   Enter the facilitator code (ROCU unless you changed it), then choose Lobby 1 or Lobby 2 and press START GAME.
   A second browser window (use http://localhost instead of 127.0.0.1) can take the other lobby.
   Owner key, if you want to free a lobby: ${key}

2. Players' game
   On this Mac:   http://127.0.0.1:${GAME_PORT}/
${lan.length ? lan.map((a) => `   On an iPhone:  http://${a}:${GAME_PORT}/`).join('\n') : '   No Wi-Fi address found: connect this Mac to Wi-Fi for iPhone testing.'}
   (iPhone and Mac on the same Wi-Fi. If macOS asks about incoming connections, that is this test.)

Jump straight to the finale: add CashHub/cashgrab-admin.html to the game address.
Start again as a new team: go to the game address and enter the passphrase.

Press Control+C to stop.
`), 600);
