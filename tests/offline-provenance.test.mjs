import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { isStaleReading, readingTime, resolveStatus } from '../src/services/readingStatus.js';

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const origin = 'https://globe.invalid';
const observedAt = '2026-11-28T03:00:00.000Z';

function worker({ cached, online }) {
    const listeners = new Map();
    let stored = 0;
    const caches = {
        match: async () => cached?.clone(),
        open: async () => ({ put: async () => { stored++; } })
    };
    vm.runInNewContext(source, {
        self: { location: { origin }, addEventListener: (name, callback) => listeners.set(name, callback) },
        caches, URL, Response, Headers,
        fetch: async () => {
            if (!online) throw new TypeError('Network unavailable');
            return online.clone();
        }
    });
    return {
        request: (path, mode) => {
            let response;
            const request = new Request(origin + path);
            if (mode) Object.defineProperty(request, 'mode', { value: mode });
            listeners.get('fetch')({
                request,
                respondWith: result => { response = result; }
            });
            return response;
        },
        stored: () => stored
    };
}

const reading = (status, dated = true) => new Response(JSON.stringify({ timeline: [1] }), {
    headers: { 'Content-Type': 'application/json', 'X-Tech-Source': 'fixture', 'X-Tech-Status': status,
        ...(dated ? { 'X-Tech-Updated-At': observedAt } : {}) }
});

test('offline replay cannot present an originally live reading as live', async () => {
    const result = await worker({ cached: reading('live') }).request('/api/sentiment');
    assert.equal(result.headers.get('X-Tech-Status'), 'stale');
    assert.equal(result.headers.get('X-Tech-Cache'), 'offline');
    assert.equal(result.headers.get('X-Tech-Source'), 'fixture');
    assert.equal(result.headers.get('X-Tech-Updated-At'), observedAt);
    assert.deepEqual(await result.json(), { timeline: [1] });
});

test('offline replay preserves a sample classification and does not invent an observation time', async () => {
    const result = await worker({ cached: reading('sample', false) }).request('/api/acled');
    assert.equal(result.headers.get('X-Tech-Status'), 'sample');
    assert.equal(result.headers.get('X-Tech-Cache'), 'offline');
    assert.equal(result.headers.get('X-Tech-Updated-At'), null);
});

test('offline health never replays a green check and missing readings return explicit unavailable JSON', async () => {
    for (const [path, cached] of [['/api/health', reading('live')], ['/api/sentiment', null]]) {
        const result = await worker({ cached }).request(path);
        assert.equal(result?.status, 503);
        assert.equal(result.headers.get('X-Tech-Status'), 'unavailable');
        assert.match((await result.json()).error, /offline/i);
    }
    assert.equal((await worker({ cached: reading('live') }).request('/api/health', 'navigate')).status, 503);
});

test('headerless replay keeps its tier unknown instead of asserting current data', async () => {
    const cached = new Response(JSON.stringify({ source: 'curated-demo' }));
    const replay = await worker({ cached }).request('/api/acled');
    assert.equal(replay.headers.get('X-Tech-Status'), 'unknown');
    assert.equal((await replay.json()).source, 'curated-demo');
});

test('online readings keep their original metadata and health is not cached', async () => {
    const site = worker({ online: reading('live') });
    const result = await site.request('/api/sentiment');
    assert.equal(result.headers.get('X-Tech-Status'), 'live');
    assert.equal(result.headers.get('X-Tech-Updated-At'), observedAt);
    assert.equal(site.stored(), 1);
    await site.request('/api/health');
    assert.equal(site.stored(), 1);
});

test('a replay is stale, keeps its own date and is given none when it has none', () => {
    const replay = { status: 'unknown', cache: 'offline', source: 'gdelt' };
    assert.equal(resolveStatus({}, replay), 'unknown');
    assert.equal(isStaleReading(replay), true);
    assert.equal(readingTime(replay, 'now'), null);
    assert.equal(readingTime({ ...replay, updatedAt: observedAt }, 'now'), observedAt);
    assert.equal(readingTime({ status: 'live', cache: 'miss' }, 'now'), 'now');
    assert.equal(resolveStatus({ source: 'curated-demo' }, { status: 'unknown', cache: 'offline' }), 'sample');
});

test('the second health route is not replayed either', async () => {
    const result = await worker({ cached: reading('live') }).request('/api/supabase-health');
    assert.equal(result.status, 503);
});
