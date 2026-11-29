import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleApiRequest } from '../functions/_lib/router.mjs';
import { getSharedCache, useCached } from '../functions/_lib/cache.mjs';
import { fetchGdeltSentiment } from '../server/lib/gdelt.mjs';

const request = () => new Request('https://flagship.invalid/api/sentiment?theater=middleeast');
const key = 'gdelt:middleeast';

test('Pages returns an honest unavailable response on cold upstream timeout, with no invented age', async t => {
    const cache = getSharedCache();
    cache.delete(key);
    t.after(() => cache.delete(key));
    t.mock.method(globalThis, 'fetch', async url => {
        assert.equal(new URL(url).hostname, 'api.gdeltproject.org');
        throw new DOMException('fixture timeout', 'TimeoutError');
    });
    const res = await handleApiRequest(request(), {});
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('X-Tech-Status'), 'unavailable');
    assert.equal(res.headers.get('X-Tech-Updated-At'), '');
    assert.equal(res.headers.get('X-Tech-Source'), 'gdelt');
    assert.equal(res.headers.get('Retry-After'), '60');
    assert.equal((await res.json()).reason, 'provider-timeout');
});

test('the real cache keeps the old series and date on upstream timeout', async t => {
    const cache = getSharedCache();
    const updatedAt = '2026-11-29T00:00:00.000Z';
    const payload = { timeline: [{ date: '20261128', tone: 1 }] };
    cache.set(key, { payload, updatedAt, expiresAt: 0 });
    t.after(() => cache.delete(key));
    t.mock.method(globalThis, 'fetch', async () => { throw new DOMException('fixture timeout', 'TimeoutError'); });
    const result = await useCached(key, 1000, fetchGdeltSentiment, Boolean);
    assert.deepEqual(result.payload, payload);
    assert.equal(result.meta.updatedAt, updatedAt);
    assert.equal(result.meta.status, 'stale');
});

test('429 remains distinguishable from timeout and keeps bounded retry guidance', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response(null, {
        status: 429, headers: { 'Retry-After': '1500' }
    }));
    const res = await handleApiRequest(request(), {});
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('Retry-After'), '900');
    assert.equal((await res.json()).reason, 'provider-rate-limit');
});
