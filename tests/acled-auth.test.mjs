import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getAcledToken, resetAcledTokenCache } from '../server/lib/acledAuth.mjs';

test('ACLED signs in with the account and reuses the token', async () => {
    process.env.ACLED_EMAIL = 'test@example.com';
    process.env.ACLED_PASSWORD = 'test-only';
    resetAcledTokenCache();
    let calls = 0;
    const fetchImpl = async () => { calls += 1; return { ok: true, json: async () => ({ access_token: 't', expires_in: 86400 }) }; };
    assert.equal(await getAcledToken({ fetchImpl }), 't');
    assert.equal(await getAcledToken({ fetchImpl }), 't');
    assert.equal(calls, 1);
    delete process.env.ACLED_EMAIL;
    delete process.env.ACLED_PASSWORD;
    assert.equal(await getAcledToken({ fetchImpl }), null);
});
