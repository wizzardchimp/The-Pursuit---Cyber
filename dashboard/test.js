// End-to-end checks for the dashboard service. Run: node test.js
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const PORT = 8799, OWNER = 'owner-test-key-123456', base = 'http://127.0.0.1:' + PORT;
const srv = spawn(process.execPath, [__dirname + '/server.js'], { env: { PORT, FACILITATOR_KEY: OWNER, FACILITATOR_CODE: '' }, stdio: 'ignore' });
let net = 0;                                   // each scenario uses its own "network" so the wrong-code limit never interferes
const call = async (method, path, body, token, ip) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.0.' + (ip || 1), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return [r.status, await r.json().catch(() => null)];
};
const post = (p, b, t, ip) => call('POST', p, b, t, ip);
const get = (p, t, ip) => call('GET', p, undefined, t, ip);
const entry = (account, team, run) => ({ account, team, hints: 2, wrong: 1, runId: run.repeat(24) });
const FAC = 'ROCU';
(async () => {
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/health'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }

    /* the facilitator code gates everything: ROCU is the default */
    assert.strictEqual((await post('/api/access', { code: 'nope' }, undefined, 2))[0], 403);
    assert.strictEqual((await post('/api/access', {}, undefined, 2))[0], 403);
    assert.strictEqual((await post('/api/access', { code: 'ROCU' }, undefined, 2))[0], 200);
    assert.strictEqual((await post('/api/access', { code: '  rocu ' }, undefined, 2))[0], 200, 'capitals and spaces do not matter');
    assert.strictEqual((await get('/api/lobbies', undefined, 3))[0], 403, 'no code, no lobby list');
    assert.strictEqual((await get('/api/lobbies', 'wrong', 3))[0], 403);
    assert.strictEqual((await post('/api/lobbies/1/create', {}, 'wrong', 3))[0], 403, 'cannot start a lobby without the code');
    assert.strictEqual((await post('/api/lobbies/3/create', {}, FAC))[0], 404, 'only two lobbies');

    /* two lobbies, both free */
    let [, list] = await get('/api/lobbies', FAC);
    assert.deepStrictEqual(list, { lobbies: [{ id: 1, inUse: false }, { id: 2, inUse: false }] });
    assert.strictEqual((await post('/api/seize', entry('00123456', 'Blue Team', 'a')))[0], 403, 'no lobby yet');

    /* starting lobbies */
    const [s1, l1] = await post('/api/lobbies/1/create', {}, FAC);
    assert.strictEqual(s1, 201); assert.match(l1.account, /^00\d{6}$/); assert.ok(l1.startedAt > 0);
    assert.strictEqual((await post('/api/lobbies/1/create', {}, FAC))[0], 409, 'lobby 1 is taken');
    const [s2, l2] = await post('/api/lobbies/2/create', {}, FAC);
    assert.strictEqual(s2, 201); assert.notStrictEqual(l1.account, l2.account, 'separate account numbers');

    /* status: starts as "room screen not open", then shows what the room screen reports */
    [, list] = await get('/api/lobbies', FAC);
    assert.strictEqual(list.lobbies[0].inUse, true); assert.strictEqual(list.lobbies[0].room, null); assert.strictEqual(list.lobbies[0].startedAt, l1.startedAt);
    assert.ok(!JSON.stringify(list).includes(l1.account), 'the list never shows seizure account numbers');
    let [, r1] = await get('/api/lobbies/1/results?phase=running&rem=1500&teams=2', FAC);
    assert.strictEqual(r1.account, l1.account);
    [, list] = await get('/api/lobbies', FAC);
    assert.deepStrictEqual({ ...list.lobbies[0].room, beatAgeMs: 0 }, { phase: 'running', rem: 1500, teams: 2, beatAgeMs: 0 });
    assert.ok(list.lobbies[0].room.beatAgeMs >= 0 && list.lobbies[0].room.beatAgeMs < 3000);
    assert.strictEqual(list.lobbies[1].room, null, 'lobby 2 unaffected');
    for (const bad of ['phase=bogus&rem=1&teams=1', 'phase=running&rem=abc&teams=1', 'phase=running&rem=999999&teams=1', 'phase=running&rem=1&teams=-4', 'phase=ended']) {
        await get('/api/lobbies/1/results?' + bad, FAC);
        assert.strictEqual((await get('/api/lobbies', FAC))[1].lobbies[0].room.phase, 'running', 'bad report ignored: ' + bad);
    }
    await get('/api/lobbies/1/results?phase=ended&rem=-30&teams=3', FAC);
    assert.deepStrictEqual((await get('/api/lobbies', FAC))[1].lobbies[0].room.phase, 'ended');

    /* joining */
    assert.deepStrictEqual((await post('/api/lobbies/1/join', {}, 'rocu'))[1], { account: l1.account, startedAt: l1.startedAt });
    assert.strictEqual((await post('/api/lobbies/1/join', {}, 'wrong'))[0], 403);
    assert.strictEqual((await get('/api/lobbies/1/results'))[0], 403, 'results need the code');

    /* phones: the account number picks the lobby, and each lobby only ever sees its own teams */
    assert.strictEqual((await post('/api/seize', entry(l1.account, 'Blue Team', 'a')))[0], 200);
    assert.strictEqual((await post('/api/seize', entry(l1.account, 'Blue Team', 'a')))[0], 200, 'double press counted once');
    assert.strictEqual((await post('/api/seize', entry(l1.account, 'blue-team', 'b')))[0], 409, 'duplicate name in a lobby');
    assert.strictEqual((await post('/api/seize', entry(l2.account, 'Blue Team', 'c')))[0], 200, 'same name is fine in the other lobby');
    assert.strictEqual((await post('/api/seize', entry(l2.account, 'Green Team', 'd')))[0], 200);
    assert.strictEqual((await post('/api/seize', entry('00000000', 'Red Team', 'e')))[0], 403, 'unknown account');
    for (const bad of [{ ...entry(l1.account, 'X', 'f'), hints: -1 }, { ...entry(l1.account, 'X', 'f'), wrong: '1' }, { ...entry(l1.account, ' ! ', 'f') }, { ...entry(l1.account, 'Red Team', 'x') }]) {
        assert.strictEqual((await post('/api/seize', bad))[0], 400);
    }
    assert.strictEqual((await post('/api/seize', 'not json'))[0], 400);
    assert.strictEqual((await post('/api/seize', 'x'.repeat(5000)))[0], 400, 'oversized');
    r1 = (await get('/api/lobbies/1/results', FAC))[1]; const r2 = (await get('/api/lobbies/2/results', FAC))[1];
    assert.deepStrictEqual(r1.entries.map((e) => e.team), ['Blue Team']);
    assert.deepStrictEqual(r2.entries.map((e) => e.team), ['Blue Team', 'Green Team']);
    assert.deepStrictEqual(Object.keys(r1.entries[0]).sort(), ['ageMs', 'hints', 'id', 'team', 'wrong']);

    /* new account for the next group: the old number stops working, the other lobby is untouched */
    const [, fresh] = await post('/api/lobbies/1/account', {}, FAC);
    assert.notStrictEqual(fresh.account, l1.account);
    assert.strictEqual((await post('/api/seize', entry(l1.account, 'Late Phone', '1')))[0], 403, 'old number rejected');
    assert.strictEqual((await get('/api/lobbies/1/results', FAC))[1].entries.length, 0);
    assert.strictEqual((await get('/api/lobbies/2/results', FAC))[1].entries.length, 2, 'lobby 2 untouched');

    /* closing: by a facilitator or the owner key; a freed lobby can be started again */
    assert.strictEqual((await post('/api/lobbies/1/close', {}, 'wrong'))[0], 403);
    assert.strictEqual((await post('/api/lobbies/1/close', {}, FAC))[0], 200);
    assert.strictEqual((await post('/api/lobbies/1/join', {}, FAC))[0], 404, 'freed');
    assert.strictEqual((await post('/api/seize', entry(fresh.account, 'Blue Team', '2')))[0], 403, 'freed lobby takes no entries');
    assert.strictEqual((await get('/api/lobbies', FAC))[1].lobbies[0].inUse, false);
    assert.strictEqual((await post('/api/lobbies/1/create', {}, FAC))[0], 201, 'started again');
    assert.strictEqual((await post('/api/lobbies/2/close', {}, OWNER))[0], 200, 'the owner key frees a lobby');
    assert.strictEqual((await post('/api/lobbies/2/close', {}, OWNER))[0], 404);
    assert.strictEqual((await post('/api/lobbies/1/close', {}, OWNER.slice(1)))[0], 403);
    assert.strictEqual((await post('/api/lobbies/1/results', {}, FAC))[0], 405);
    /* after a restart the room screen re-opens its lobby with the same account number */
    const [, back] = await post('/api/lobbies/2/create', { restore: l2.account }, FAC);
    assert.strictEqual(back.account, l2.account, 'restore keeps the number');

    /* pages */
    const welcome = await fetch(base + '/'); assert.strictEqual(welcome.status, 200);
    const wtext = await welcome.text(); assert.match(wtext, /Facilitator code/); assert.match(wtext, /two lobbies/);
    assert.ok(!wtext.includes('ROCU'), 'the code is not in the page');
    for (const p of ['/lobby/1', '/lobby/2', '/lobby/1/']) { const r = await fetch(base + p); assert.strictEqual(r.status, 200, p); assert.match(await r.text(), /Law Enforcement Seizure Account/); }
    for (const f of ['Bio.png', 'qr-bio.png', 'qr-panel.png', 'Win.mp4', 'sound.mp3', 'lock.mp3', 'welldone.mp3']) assert.strictEqual((await fetch(base + '/' + f, { method: 'HEAD' })).status, 200, f);
    const part = await fetch(base + '/Win.mp4', { headers: { Range: 'bytes=0-99' } });
    assert.strictEqual(part.status, 206); assert.strictEqual((await part.arrayBuffer()).byteLength, 100);
    for (const p of ['/server.js', '/..%2Fserver.js', '/public/index.html', '/index.html', '/welcome.html', '/constructor', '/test.js', '/Dockerfile', '/lobby/3', '/api/enter']) {
        const r = await fetch(base + p); assert.ok(r.status === 404, p + ' ' + r.status);
    }

    /* wrong codes are rate limited, so a short code like ROCU can't simply be guessed */
    let limited = false;
    for (let i = 0; i < 30; i++) if ((await post('/api/access', { code: 'guess' + i }, undefined, 9))[0] === 429) { limited = true; break; }
    assert.ok(limited, 'wrong-code limit');
    assert.strictEqual((await post('/api/access', { code: FAC }, undefined, 9))[0], 429, 'even the right code waits while limited');
    assert.strictEqual((await post('/api/access', { code: FAC }, undefined, 10))[0], 200, 'other networks are not affected');
    console.log('dashboard: all checks passed');
})().then(() => { srv.kill(); }, (e) => { srv.kill(); console.error(e.stack.split('\n').slice(0, 3).join('\n')); process.exit(1); });
