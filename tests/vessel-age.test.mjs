/**
 * Conservation law for ships: the feed is `connected` only when a live source
 * answered AND the newest ship in view was heard less than 24 h ago.
 * Written after production served positions from 23 June 2026 as live in December.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getSharedCache } from '../functions/_lib/cache.mjs';
import { handleApiRequest } from '../functions/_lib/router.mjs';
import { trafficArchive } from '../src/services/trafficArchive.js';
import { annotateVesselAge } from '../src/services/vessels.js';

const realFetch = globalThis.fetch;
const HOUR = 3600 * 1000;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();
const OLD = '2026-06-23T01:05:01.576+00:00';

// Production has both keys bound; the VesselFinder fleet is empty.
process.env.AISSTREAM_API_KEY = 'test';
process.env.VESSELFINDER_FLEET_KEY = 'test';

const ship = (imo, timestamp) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [103.4, 1.2] },
    properties: { imo, mmsi: imo, name: `SHIP ${imo}`, speed: 13, course: 90, timestamp, source: 'axiom-overwatch.io' },
});

/** upstream: ships Axiom returns, or null when it is down. file: ships in the committed snapshot. */
const serve = async ({ upstream, file }) => {
    getSharedCache().clear();
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const snapshot = () => json({ features: file, meta: { source: 'axiom-overwatch.io', collectedAt: '2026-06-23T01:10:19.825Z' } });
    globalThis.fetch = async (input) => {
        const host = new URL(input.url ?? input).hostname;
        if (host === 'www.axiomoverwatch.io') return upstream ? json({ features: upstream, meta: {} }) : json({}, 503);
        if (host === 'api.vesselfinder.com') return json([]);
        return snapshot();
    };
    // The aisstream socket is not a Worker path; claim to be one so the test never dials out.
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Cloudflare-Workers' }, configurable: true });
    const response = await handleApiRequest(new Request('https://site.test/api/vessels?theater=indopacific'), {}, snapshot);
    return { status: response.headers.get('x-tech-status'), updatedAt: response.headers.get('x-tech-updated-at'), body: await response.json() };
};

afterEach(() => { globalThis.fetch = realFetch; });

// Axiom may not pass positions on, so none are kept in the repo or handed out from a file.
test('with the live source down the feed is empty, undated and not connected, even if a file exists', async () => {
    const { status, updatedAt, body } = await serve({ upstream: null, file: [ship('1', OLD)] });
    assert.deepEqual(body.features, []);
    assert.equal(body.meta.connected, false);
    assert.equal(body.meta.newestObservedAt, null);
    assert.equal(status, 'stale');
    assert.equal(updatedAt, '');
    assert.deepEqual(JSON.parse(readFileSync(new URL('../public/data/ais/ais-snapshot.json', import.meta.url))).features, []);

    // An empty answer is held briefly, so visitors do not each re-ask a source that said no.
    let asked = 0;
    globalThis.fetch = async () => { asked += 1; return new Response('{}', { status: 403 }); };
    await handleApiRequest(new Request('https://site.test/api/vessels?theater=indopacific'), {});
    assert.equal(asked, 0);
});

test('an upstream that answers with only old positions is not connected, and the map hides them', async () => {
    const { status, body } = await serve({ upstream: [ship('1', OLD)], file: [] });
    assert.equal(body.meta.connected, false);
    assert.equal(status, 'stale');
    const archive = trafficArchive('vessel', body.meta, Date.now());
    assert.equal(archive.hidden, true);
    assert.match(archive.label, /2026-06-23/);
});

test('sampling keeps the most recently heard ships', async () => {
    const upstream = Array.from({ length: 2400 }, (_, i) => ship(String(i), i % 2 ? OLD : ago(2)));
    const { status, body } = await serve({ upstream, file: [ship('file', OLD)] });
    assert.equal(body.meta.connected, true);
    assert.equal(status, 'live');
    assert.equal(body.meta.heardWithin24h, 1200);
    assert.equal(body.features.length, 1200);
    assert.ok(body.features.every((f) => f.properties.timestamp !== OLD));
    assert.equal(trafficArchive('vessel', body.meta, Date.now()), null);
});

test('a ship with no observation time is not counted as recently heard', () => {
    const { ageSummary } = annotateVesselAge({ features: [ship('1', null), ship('2', ago(1))] });
    assert.equal(ageSummary.fresh, 1);
});
