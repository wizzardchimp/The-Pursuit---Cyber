// End-to-end checks for the service. Run: node test.js
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const PORT = 8799, KEY = 'test-only-key-123456', base = 'http://127.0.0.1:' + PORT;
const srv = spawn(process.execPath, [__dirname + '/server.js'], { env: { PORT, FACILITATOR_KEY: KEY }, stdio: 'ignore' });
const call = async (path, opts = {}, key) => {
    const r = await fetch(base + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) } });
    return [r.status, await r.json().catch(() => null)];
};
const post = (path, body, key) => call(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) }, key);
(async () => {
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/health'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
    const entry = { team: 'Blue Team', hints: 2, wrong: 1, runId: 'a'.repeat(24) };
    assert.strictEqual((await post('/api/seize', { ...entry, account: '00123456' }))[0], 403, 'no session yet');
    assert.strictEqual((await post('/api/session', {}))[0], 401, 'session needs key');
    assert.strictEqual((await post('/api/session', {}, 'wrong-key-wrong-key!'))[0], 401);
    assert.strictEqual((await call('/api/results'))[0], 401, 'results need key');
    const [, s1] = await post('/api/session', {}, KEY);
    assert.match(s1.account, /^00\d{6}$/);
    assert.strictEqual((await post('/api/seize', { ...entry, account: '00000000' === s1.account ? '00000001' : '00000000' }))[0], 403, 'wrong account');
    assert.strictEqual((await post('/api/seize', { ...entry, account: s1.account }))[0], 200);
    assert.strictEqual((await post('/api/seize', { ...entry, account: s1.account }))[0], 200, 'double press accepted');
    assert.strictEqual((await post('/api/seize', { ...entry, team: 'blue-team', runId: 'b'.repeat(24), account: s1.account }))[0], 409, 'duplicate name');
    for (const bad of [{ ...entry, hints: -1 }, { ...entry, wrong: '1' }, { ...entry, team: ' ! ' }, { ...entry, runId: 'x' }]) {
        assert.strictEqual((await post('/api/seize', { ...bad, account: s1.account }))[0], 400);
    }
    assert.strictEqual((await post('/api/seize', 'not json'))[0], 400);
    assert.strictEqual((await post('/api/seize', 'x'.repeat(5000)))[0], 400, 'oversized');
    let [, r] = await call('/api/results', {}, KEY);
    assert.strictEqual(r.entries.length, 1, 'counted once');
    assert.deepStrictEqual(Object.keys(r.entries[0]).sort(), ['ageMs', 'hints', 'id', 'team', 'wrong']);
    const [, same] = await post('/api/session', { restore: s1.account }, KEY);
    assert.strictEqual(same.account, s1.account);
    assert.strictEqual((await call('/api/results', {}, KEY))[1].entries.length, 1, 'restore keeps entries');
    const [, s2] = await post('/api/session', {}, KEY);
    assert.strictEqual((await post('/api/seize', { ...entry, runId: 'c'.repeat(24), account: s1.account }))[0], s1.account === s2.account ? 200 : 403, 'old account rejected');
    assert.strictEqual((await call('/api/results', {}, KEY))[1].entries.length, 0, 'new session is empty');
    let limited = false;
    for (let i = 0; i < 100; i++) if ((await post('/api/seize', { ...entry, account: 'x' }))[0] === 429) { limited = true; break; }
    assert.ok(limited, 'rate limit');
    const page = await fetch(base + '/');
    assert.strictEqual(page.status, 200, 'leaderboard page'); assert.match(await page.text(), /Law Enforcement Seizure Account/);
    for (const f of ['Bio.png', 'qr-bio.png', 'qr-panel.png', 'Win.mp4', 'sound.mp3', 'lock.mp3', 'welldone.mp3']) {
        const r = await fetch(base + '/' + f, { method: 'HEAD' }); assert.strictEqual(r.status, 200, f);
    }
    const part = await fetch(base + '/Win.mp4', { headers: { Range: 'bytes=0-99' } });
    assert.strictEqual(part.status, 206); assert.strictEqual((await part.arrayBuffer()).byteLength, 100);
    for (const p of ['/server.js', '/..%2Fserver.js', '/public/index.html', '/constructor', '/test.js', '/Dockerfile']) {
        assert.strictEqual((await fetch(base + p)).status, 404, p);
    }
    console.log('service: all checks passed');
})().then(() => { srv.kill(); }, (e) => { srv.kill(); console.error(e.message); process.exit(1); });
