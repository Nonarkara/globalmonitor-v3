import assert from 'node:assert/strict';
import test from 'node:test';
import { getAirlabsEnrichment } from '../server/lib/airlabs.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('failed and empty enrichment attempts share the same cooldown as successful ones', async (t) => {
    const previousKey = process.env.AIRLABS_API_KEY;
    process.env.AIRLABS_API_KEY = 'local-test-only';
    t.after(() => {
        if (previousKey === undefined) delete process.env.AIRLABS_API_KEY;
        else process.env.AIRLABS_API_KEY = previousKey;
    });
    let now = 1_700_000_000_000;
    let attempts = 0;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(globalThis, 'fetch', async () => {
        attempts++;
        if (attempts === 1) return new Response('{}', { status: 429 });
        if (attempts === 2) return Response.json({ response: [] });
        return Response.json({ response: [{ hex: 'abcdef', flight_iata: 'TEST1' }] });
    });
    const interval = 6 * 60 * 60 * 1000;
    for (const expected of [1, 2, 3]) {
        getAirlabsEnrichment('global');
        getAirlabsEnrichment('global');
        await settle();
        now++;
        getAirlabsEnrichment('global');
        await settle();
        now += interval - 2;
        getAirlabsEnrichment('global');
        await settle();
        assert.equal(attempts, expected);
        now++;
    }
    now--;
    assert.equal(getAirlabsEnrichment('global')?.get('abcdef')?.flightIata, 'TEST1');
    assert.equal(attempts, 3);
});
