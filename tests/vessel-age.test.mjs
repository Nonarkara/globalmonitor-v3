/**
 * Conservation law for ships: every ship shown carries the time it was heard, a
 * snapshot file is never `connected`, and nothing heard 24 h ago or more is drawn.
 * Written after production served positions from 23 June 2026 as live in December.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getSharedCache } from '../functions/_lib/cache.mjs';
import { SHARED_SNAPSHOT_URL } from '../functions/_lib/vessels.mjs';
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

// The World Console's file: aisstream positions, no per-ship time, one capture time.
const ship = (mmsi) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [103.4, 1.2] },
    properties: { mmsi, name: `SHIP ${mmsi}`, speed: 13, course: 90, source: 'aisstream.io' },
});

/** file: what the shared snapshot URL answers, or null when it is down. */
const serve = async (file, theater = 'indopacific') => {
    getSharedCache().clear();
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    globalThis.fetch = async (input) => {
        const url = String(input.url ?? input);
        if (url === SHARED_SNAPSHOT_URL) return file ? json(file) : json({}, 503);
        if (new URL(url).hostname === 'api.vesselfinder.com') return json([]);
        throw new Error(`unexpected request: ${url}`);
    };
    // The aisstream socket is not a Worker path; claim to be one so the test never dials out.
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Cloudflare-Workers' }, configurable: true });
    const response = await handleApiRequest(new Request(`https://site.test/api/vessels?theater=${theater}`), {});
    return { status: response.headers.get('x-tech-status'), updatedAt: response.headers.get('x-tech-updated-at'), body: await response.json() };
};
const snapshot = (collectedAt, features = [ship('1'), ship('2')], source = 'aisstream.io') => ({ features, meta: { source, collectedAt } });

afterEach(() => { globalThis.fetch = realFetch; });

test('a recent snapshot is shown with its capture time, and is never called live', async () => {
    const capturedAt = ago(3);
    const { status, updatedAt, body } = await serve(snapshot(capturedAt));
    assert.equal(body.features.length, 2);
    assert.ok(body.features.every((f) => f.properties.timestamp === capturedAt));
    assert.equal(body.meta.staticSnapshotAt, capturedAt);
    assert.equal(body.meta.connected, false);
    assert.equal(status, 'stale');
    assert.equal(updatedAt, capturedAt);
    const archive = trafficArchive('vessel', body.meta, Date.now());
    assert.equal(archive.hidden, false);
    assert.match(archive.label, /UTC · 3 h old$/);
});

test('a snapshot a day old or more is named by date and not drawn', async () => {
    const { body } = await serve(snapshot(OLD));
    const archive = trafficArchive('vessel', body.meta, Date.now());
    assert.equal(archive.hidden, true);
    assert.match(archive.label, /2026-06-23/);
});

test('a theater the snapshot does not cover is empty but still says how old the snapshot is', async () => {
    const { body } = await serve(snapshot(ago(3)), 'middleeast');
    assert.deepEqual(body.features, []);
    assert.equal(body.meta.aisGlobalCount, 2);
    assert.ok(body.meta.staticSnapshotAt);
    assert.equal(body.meta.newestObservedAt, null);
});

// Axiom may not pass positions on, so none are kept in the repo or handed out from a file.
test('positions from any other provider, an undated file or no file leave the feed empty', async () => {
    for (const file of [snapshot(ago(1), [ship('1')], 'axiom-overwatch.io'), snapshot(undefined), null]) {
        const { status, updatedAt, body } = await serve(file);
        assert.deepEqual(body.features, []);
        assert.equal(body.meta.connected, false);
        assert.equal(body.meta.staticSnapshot, false);
        assert.equal(status, 'stale');
        assert.equal(updatedAt, '');
    }
    assert.deepEqual(JSON.parse(readFileSync(new URL('../public/data/ais/ais-snapshot.json', import.meta.url))).features, []);

    // An empty answer is held briefly, so visitors do not each re-ask a source that said no.
    let asked = 0;
    globalThis.fetch = async () => { asked += 1; return new Response('{}', { status: 503 }); };
    await handleApiRequest(new Request('https://site.test/api/vessels?theater=indopacific'), {});
    assert.equal(asked, 0);
});

test('sampling keeps the most recently heard ships', async () => {
    const features = Array.from({ length: 2400 }, (_, i) => {
        const feature = ship(String(i));
        feature.properties.timestamp = i % 2 ? OLD : ago(2);
        return feature;
    });
    const { body } = await serve(snapshot(ago(2), features));
    assert.equal(body.meta.heardWithin24h, 1200);
    assert.equal(body.features.length, 1200);
    assert.ok(body.features.every((f) => f.properties.timestamp !== OLD));
});

test('a ship with no observation time is not counted as recently heard', () => {
    const { ageSummary } = annotateVesselAge({ features: [ship('1'), { ...ship('2'), properties: { timestamp: ago(1) } }] });
    assert.equal(ageSummary.fresh, 1);
});
