const test = require('node:test');
const assert = require('node:assert');
const { createMomenceAuth, parseCookies } = require('../src/momence-auth');

const creds = { clientId: 'id', clientSecret: 'secret', username: 'u', password: 'p' };

function fakeHttp(responses) {
    const calls = [];
    return {
        calls,
        async post(url, body) {
            calls.push({ url, body });
            const next = responses[url].shift();
            if (next instanceof Error) throw next;
            return { data: next };
        }
    };
}

test('parseCookies accepts common n8n response shapes', () => {
    assert.strictEqual(parseCookies('a=1; b=2'), 'a=1; b=2');
    assert.strictEqual(parseCookies({ cookies: 'a=1' }), 'a=1');
    assert.strictEqual(parseCookies([{ allCookies: 'a=1' }]), 'a=1');
    assert.strictEqual(parseCookies([{ name: 'a', value: '1' }, { name: 'b', value: '2' }]), 'a=1; b=2');
    assert.strictEqual(parseCookies('{"cookie":"x=9"}'), 'x=9');
    assert.strictEqual(parseCookies({}), '');
});

test('static env values are used without any network call', async () => {
    const http = fakeHttp({});
    const auth = createMomenceAuth({ accessToken: 'tok', allCookies: 'c=1', momenceV2: {} }, http);
    assert.strictEqual(await auth.getAccessToken(), 'tok');
    assert.strictEqual(await auth.getCookies(), 'c=1');
    assert.strictEqual(auth.canRefresh, false);
    assert.strictEqual(http.calls.length, 0);
});

test('fetches token via password grant and cookies via webhook, then caches', async () => {
    const hook = 'https://n8n.example/webhook/x';
    const http = fakeHttp({
        'https://api.momence.com/api/v2/auth/token': [{ access_token: 'T1', refresh_token: 'R1' }, { access_token: 'T2' }],
        [hook]: [{ cookies: 'sid=1' }, { cookies: 'sid=2' }]
    });
    const auth = createMomenceAuth({ locationId: 'kenkere', momenceV2: creds, cookieWebhookUrl: hook }, http);
    assert.strictEqual(await auth.getAccessToken(), 'T1');
    assert.strictEqual(await auth.getAccessToken(), 'T1');
    assert.strictEqual(await auth.getCookies(), 'sid=1');
    assert.strictEqual(await auth.getCookies(), 'sid=1');
    assert.match(http.calls[0].body, /grant_type=password/);

    await auth.refresh();
    assert.strictEqual(await auth.getAccessToken(), 'T2');
    assert.strictEqual(await auth.getCookies(), 'sid=2');
    assert.match(http.calls.find((c, i) => i > 0 && c.url.includes('auth/token')).body, /grant_type=refresh_token/);
});

test('webhook that only reports "Workflow was started" is an error', async () => {
    const hook = 'https://n8n.example/webhook/x';
    const http = fakeHttp({ [hook]: [{ message: 'Workflow was started' }] });
    const auth = createMomenceAuth({ locationId: 'kenkere', accessToken: 't', momenceV2: {}, cookieWebhookUrl: hook }, http);
    await assert.rejects(auth.getCookies(), /returned no cookies/);
});
