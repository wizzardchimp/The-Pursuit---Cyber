// End-to-end checks for the dashboard service. Run: node test.js
'use strict';
const { spawn } = require('child_process');
const assert = require('assert');
const PORT = 8799, OWNER = 'owner-test-key-123456', base = 'http://127.0.0.1:' + PORT;
const srv = spawn(process.execPath, [__dirname + '/server.js'], { env: { PORT, FACILITATOR_KEY: OWNER }, stdio: 'ignore' });
const call = async (method, path, body, token, extra = {}) => {
    const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return [r.status, await r.json().catch(() => null)];
};
const post = (p, b, t) => call('POST', p, b, t);
const entry = (account, team, run) => ({ account, team, hints: 2, wrong: 1, runId: run.repeat(24) });
(async () => {
    for (let i = 0; i < 50; i++) { try { await fetch(base + '/health'); break; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }

    /* both lobbies start free; the list reveals nothing else */
    let [, list] = await call('GET', '/api/lobbies');
    assert.deepStrictEqual(list, { lobbies: [{ id: 1, inUse: false }, { id: 2, inUse: false }] });
    assert.strictEqual((await post('/api/seize', entry('00123456', 'Blue Team', 'a')))[0], 403, 'no lobby yet');

    /* codes: 4 characters minimum */
    assert.strictEqual((await post('/api/lobbies/1/create', { code: 'abc' }))[0], 400, 'too short');
    assert.strictEqual((await post('/api/lobbies/1/create', { code: '   ab  ' }))[0], 400, 'spaces do not count');
    assert.strictEqual((await post('/api/lobbies/3/create', { code: 'abcd' }))[0], 404, 'only two lobbies');
    const [s1, l1] = await post('/api/lobbies/1/create', { code: 'Alpha' });
    assert.strictEqual(s1, 201); assert.match(l1.account, /^00\d{6}$/);
    assert.strictEqual((await post('/api/lobbies/1/create', { code: 'other-code' }))[0], 409, 'lobby 1 is taken');
    const [s2, l2] = await post('/api/lobbies/2/create', { code: 'beta99' });
    assert.strictEqual(s2, 201); assert.notStrictEqual(l1.account, l2.account, 'separate account numbers');
    [, list] = await call('GET', '/api/lobbies');
    assert.deepStrictEqual(list.lobbies.map((l) => l.inUse), [true, true]);
    assert.ok(!JSON.stringify(list).includes('Alpha') && !JSON.stringify(list).includes(l1.account), 'list leaks nothing');

    /* joining: right code (any capitals) works, wrong code does not, one lobby's code is useless on the other */
    assert.strictEqual((await post('/api/lobbies/1/join', { code: 'ALPHA' }))[1].account, l1.account);
    assert.strictEqual((await post('/api/lobbies/1/join', { code: '  alpha ' }))[0], 200);
    assert.strictEqual((await post('/api/lobbies/1/join', { code: 'beta99' }))[0], 403, 'other lobby code');
    assert.strictEqual((await post('/api/lobbies/1/join', {}))[0], 403);
    assert.strictEqual((await call('GET', '/api/lobbies/1/results'))[0], 403, 'results need the code');
    assert.strictEqual((await call('GET', '/api/lobbies/1/results', undefined, 'beta99'))[0], 403);
    assert.strictEqual((await post('/api/lobbies/1/account', {}, 'wrong'))[0], 403);
    assert.strictEqual((await post('/api/lobbies/1/close', {}, 'wrong'))[0], 403);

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
    let [, r1] = await call('GET', '/api/lobbies/1/results', undefined, 'alpha');
    let [, r2] = await call('GET', '/api/lobbies/2/results', undefined, 'BETA99');
    assert.deepStrictEqual(r1.entries.map((e) => e.team), ['Blue Team']);
    assert.deepStrictEqual(r2.entries.map((e) => e.team), ['Blue Team', 'Green Team']);
    assert.deepStrictEqual(Object.keys(r1.entries[0]).sort(), ['ageMs', 'hints', 'id', 'team', 'wrong']);

    /* new account for the next group: the old number stops working, the other lobby is untouched */
    const [, fresh] = await post('/api/lobbies/1/account', {}, 'alpha');
    assert.notStrictEqual(fresh.account, l1.account);
    assert.strictEqual((await post('/api/seize', entry(l1.account, 'Late Phone', '1')))[0], 403, 'old number rejected');
    assert.strictEqual((await call('GET', '/api/lobbies/1/results', undefined, 'alpha'))[1].entries.length, 0);
    assert.strictEqual((await call('GET', '/api/lobbies/2/results', undefined, 'beta99'))[1].entries.length, 2, 'lobby 2 untouched');

    /* closing: a lobby can be freed by its own code or the owner key, and then re-used */
    assert.strictEqual((await post('/api/lobbies/1/close', {}, 'alpha'))[0], 200);
    assert.strictEqual((await post('/api/lobbies/1/join', { code: 'alpha' }))[0], 404, 'freed');
    assert.strictEqual((await post('/api/seize', entry(fresh.account, 'Blue Team', '2')))[0], 403, 'freed lobby takes no entries');
    assert.strictEqual((await post('/api/lobbies/1/create', { code: 'gamma' }))[0], 201, 're-used with a new code');
    assert.strictEqual((await post('/api/lobbies/1/join', { code: 'alpha' }))[0], 403, 'old code is dead');
    assert.strictEqual((await post('/api/lobbies/2/close', {}, OWNER))[0], 200, 'owner key frees a lobby');
    assert.strictEqual((await post('/api/lobbies/1/close', {}, OWNER.slice(1)))[0], 403);
    /* after a restart the room screen re-opens its lobby with the same code and account number */
    const [, back] = await post('/api/lobbies/2/create', { code: 'beta99', restore: l2.account });
    assert.strictEqual(back.account, l2.account, 'restore keeps the number');
    assert.strictEqual((await post('/api/lobbies/1/create', { code: 'x' }))[0], 400);

    /* welcome page: one code decides the lobby */
    await post('/api/lobbies/1/close', {}, OWNER); await post('/api/lobbies/2/close', {}, OWNER);
    const as = (n) => ({ 'X-Forwarded-For': '10.0.0.' + n });       // a different "network" per scenario, so the limiter never interferes
    const enter = async (body, n) => { const r = await fetch(base + '/api/enter', { method: 'POST', headers: { 'Content-Type': 'application/json', ...as(n) }, body: JSON.stringify(body) }); return [r.status, await r.json().catch(() => null)]; };
    assert.deepStrictEqual(await enter({ code: 'Sunrise' }, 1), [404, { error: 'new' }], 'new code asks first');
    assert.deepStrictEqual((await call('GET', '/api/lobbies')) [1].lobbies.map((l) => l.inUse), [false, false], 'asking creates nothing');
    assert.strictEqual((await enter({ code: 'abc' }, 1))[0], 400, 'too short to start a lobby');
    assert.strictEqual((await enter({ code: '' }, 1))[0], 400);
    const [c1, e1] = await enter({ code: 'Sunrise', confirm: true }, 1);
    assert.strictEqual(c1, 201); assert.strictEqual(e1.lobby, 1); assert.strictEqual(e1.created, true);
    const [c2, e2] = await enter({ code: '  SUNRISE ' }, 1);
    assert.strictEqual(c2, 200); assert.strictEqual(e2.lobby, 1); assert.strictEqual(e2.created, false); assert.strictEqual(e2.account, e1.account, 'same code, same lobby, any capitals');
    const [c3, e3] = await enter({ code: 'Moonlight', confirm: true }, 2);
    assert.strictEqual(c3, 201); assert.strictEqual(e3.lobby, 2); assert.notStrictEqual(e3.account, e1.account);
    assert.strictEqual((await enter({ code: 'sunrise' }, 3))[1].lobby, 1);
    assert.strictEqual((await enter({ code: 'moonlight' }, 3))[1].lobby, 2);
    assert.deepStrictEqual(await enter({ code: 'Third-code', confirm: true }, 3), [403, { error: 'code' }], 'both in use: unknown code refused');
    assert.deepStrictEqual(await enter({ code: 'Third-code' }, 3), [403, { error: 'code' }]);
    assert.strictEqual((await post('/api/lobbies/1/join', { code: 'sunrise' }))[1].account, e1.account, 'lobby page can still join');
    await post('/api/lobbies/2/close', {}, 'moonlight');
    assert.deepStrictEqual((await enter({ code: 'Another1', confirm: true }, 4))[1].lobby, 2, 'a freed lobby is used next');
    let limitedEnter = false;
    for (let i = 0; i < 30; i++) if ((await enter({ code: 'guess' + i }, 9))[0] === 429) { limitedEnter = true; break; }
    assert.ok(limitedEnter, 'one-code guesses are rate limited');

    /* pages */
    const welcome = await fetch(base + '/'); assert.strictEqual(welcome.status, 200); assert.match(await welcome.text(), /Facilitator access/);
    for (const p of ['/lobby/1', '/lobby/2', '/lobby/1/']) { const r = await fetch(base + p); assert.strictEqual(r.status, 200, p); assert.match(await r.text(), /Law Enforcement Seizure Account/); }
    for (const f of ['Bio.png', 'qr-bio.png', 'qr-panel.png', 'Win.mp4', 'sound.mp3', 'lock.mp3', 'welldone.mp3']) assert.strictEqual((await fetch(base + '/' + f, { method: 'HEAD' })).status, 200, f);
    const part = await fetch(base + '/Win.mp4', { headers: { Range: 'bytes=0-99' } });
    assert.strictEqual(part.status, 206); assert.strictEqual((await part.arrayBuffer()).byteLength, 100);
    for (const p of ['/server.js', '/..%2Fserver.js', '/public/index.html', '/index.html', '/welcome.html', '/constructor', '/test.js', '/Dockerfile', '/lobby/3', '/api/lobbies/1']) {
        const r = await fetch(base + p); assert.ok(r.status === 404 || r.status === 400 || (p === '/api/lobbies/1' && r.status === 404), p + ' ' + r.status);
    }

    /* wrong codes are rate limited, so a short code can't simply be guessed */
    let limited = false;
    for (let i = 0; i < 30; i++) if ((await post('/api/lobbies/1/join', { code: 'guess' + i }))[0] === 429) { limited = true; break; }
    assert.ok(limited, 'wrong-code limit');
    console.log('dashboard: all checks passed');
})().then(() => { srv.kill(); }, (e) => { srv.kill(); console.error(e.stack.split('\n').slice(0, 3).join('\n')); process.exit(1); });
