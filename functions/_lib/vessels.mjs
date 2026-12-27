import { fetchFleetVessels, getVesselFinderConfig } from '../../server/lib/vesselFinder.mjs';
import { AIS_BOXES_BY_THEATER, fetchAisSnapshotWithRetry } from './aisSnapshot.mjs';
import { observedAtMs, summarizeObservations } from '../../server/lib/vesselAge.mjs';
import { getSharedCache } from './cache.mjs';

const MAX_CLIENT_VESSELS = 1200;
const FLEET_SOURCE = 'vesselfinder-fleet';

const sampleForClient = (features, max = MAX_CLIENT_VESSELS) => {
    if (features.length <= max) return features;

    const pinned = features.filter((feature) => feature.properties?.source === FLEET_SOURCE);
    if (pinned.length >= max) return pinned.slice(0, max);

    // Most recently heard first. An even stride over Axiom's last-known list
    // delivered ~200 ships heard today out of 1,200 while 2,800 were available.
    const now = Date.now();
    const recent = features
        .filter((feature) => feature.properties?.source !== FLEET_SOURCE)
        .sort((a, b) => observedAtMs(b, now) - observedAtMs(a, now))
        .slice(0, max - pinned.length);
    return [...pinned, ...recent];
};
const AIS_CACHE_TTL_MS = 15 * 60 * 1000;
const AIS_STALE_HOLD_MS = 30 * 60 * 1000;
const SNAPSHOT_TIMEOUT_MS = 8_000;
/**
 * The only ship source this edge can read: the aisstream.io capture published by
 * the owner's World Console (global.nonarkara.org). It is a file with a capture
 * time, not a feed, and it covers only what aisstream received then.
 */
export const SHARED_SNAPSHOT_URL = 'https://globalmonitor-me.pages.dev/data/ais/ais-snapshot.json';
/** CF Pages Workers open AIS WebSocket but receive zero frames. Workers do define `navigator`. */
const isCfWorker = () => globalThis.navigator?.userAgent === 'Cloudflare-Workers';

const THEATER_BBOXES = {
    thailand: [95, 0.5, 108, 22],
    indopacific: [90, -10, 135, 25],
    eastasia: [100, 18, 148, 47],
    southasia: [60, 5, 92, 37],
    middleeast: [24, 10, 65, 42],
};

const filterByTheater = (features, theater) => {
    const bbox = THEATER_BBOXES[theater];
    if (!bbox || theater === 'global') return features;

    const [minLon, minLat, maxLon, maxLat] = bbox;
    return features.filter((feature) => {
        const coords = feature.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return false;
        const [lon, lat] = coords;
        return lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat;
    });
};

const mergeFeatures = (primary, supplement) => {
    const byMmsi = new Map();
    for (const feature of primary) {
        const mmsi = feature.properties?.mmsi;
        if (mmsi) byMmsi.set(mmsi, feature);
    }
    for (const feature of supplement) {
        const mmsi = feature.properties?.mmsi;
        if (!mmsi || byMmsi.has(mmsi)) continue;
        byMmsi.set(mmsi, feature);
    }
    return [...byMmsi.values()];
};

async function fetchSharedSnapshot() {
    try {
        const response = await fetch(SHARED_SNAPSHOT_URL, {
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS),
        });
        if (!response.ok) return { features: [], error: `snapshot_http_${response.status}` };
        const { features, meta } = await response.json();
        const at = Date.parse(meta?.collectedAt);
        // aisstream only: that file has carried other providers' positions before.
        if (meta?.source !== 'aisstream.io' || !Number.isFinite(at) || !features?.length) {
            return { features: [], error: 'snapshot_unusable' };
        }
        const capturedAt = new Date(at).toISOString();
        return {
            capturedAt,
            // Heard during the 30 s collect that ended at capturedAt.
            features: features.map((feature) => ({
                ...feature,
                properties: { ...feature.properties, timestamp: feature.properties?.timestamp || capturedAt },
            })),
        };
    } catch (error) {
        return { features: [], error: error.name === 'TimeoutError' ? 'snapshot_timeout' : error.message };
    }
}

const cacheAisResult = (cache, cacheKey, now, features, aisSource, capturedAt) => {
    cache.set(cacheKey, {
        features,
        error: null,
        expiresAt: now + AIS_CACHE_TTL_MS,
        staleHoldUntil: now + AIS_STALE_HOLD_MS,
        aisSource,
        capturedAt,
    });
};

/** One AIS collect per cache TTL: the shared snapshot, then the socket (Node only). */
async function getAisFeatures(theater, apiKey) {
    const cache = getSharedCache();
    const cacheKey = 'vessels:ais:v5'; // one world file; theaters are cut from it afterwards
    const now = Date.now();
    const hit = cache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
        return {
            features: hit.features || [],
            error: hit.error || null,
            cache: 'hit',
            aisSource: hit.aisSource || null,
            capturedAt: hit.capturedAt || null,
        };
    }

    let features = [];
    let error = null;
    let aisSource = null;
    let aisAttempt = null;

    let capturedAt = null;
    const snapshot = await fetchSharedSnapshot();
    if (snapshot.features.length > 0) {
        features = snapshot.features;
        capturedAt = snapshot.capturedAt;
        aisSource = 'static-snapshot';
    } else {
        error = snapshot.error;
    }

    if (features.length === 0 && !isCfWorker() && apiKey) {
        const aisResult = await fetchAisSnapshotWithRetry(apiKey, {
            boundingBoxes: AIS_BOXES_BY_THEATER.global,
            timeoutMs: 22000,
            maxVessels: 8000,
            maxAttempts: 2,
        });
        aisAttempt = aisResult.attempt;
        if (aisResult.features?.length > 0) {
            features = aisResult.features;
            aisSource = 'live-ws';
            error = null;
        } else if (!error) {
            error = aisResult.error || 'empty_ais_snapshot';
        }
    }

    if (features.length > 0) {
        cacheAisResult(cache, cacheKey, now, features, aisSource, capturedAt);
        return {
            features,
            capturedAt,
            error: null,
            cache: 'miss',
            aisAttempt,
            aisSource,
        };
    }

    if (hit?.features?.length > 0 && (hit.staleHoldUntil ?? hit.expiresAt) > now) {
        return {
            features: hit.features,
            error,
            cache: 'stale-hold',
            aisAttempt,
            aisSource: hit.aisSource || null,
            capturedAt: hit.capturedAt || null,
        };
    }

    return { features: [], error, cache: 'bypass', aisAttempt, aisSource: null };
}

/** Worker-safe vessel feed — AIS one-shot snapshot + VesselFinder fleet REST. */
export async function fetchVesselsPayload(theater = 'global') {
    const vfConfig = getVesselFinderConfig();
    const aisKey = process.env.AISSTREAM_API_KEY || '';
    const hasAisKey = Boolean(aisKey);

    const [fleetResult, aisResult] = await Promise.all([
        vfConfig.fleetKey ? fetchFleetVessels() : { vessels: [], fleetSize: 0, error: null },
        getAisFeatures(theater, aisKey).catch((err) => ({ features: [], error: err.message })),
    ]);
    const fleet = fleetResult.vessels || [];

    const aisFeatures = aisResult.features;
    const aisError = aisResult.error;
    const aisCache = aisResult.cache ?? null;
    const aisAttempt = aisResult.aisAttempt ?? null;
    const aisSource = aisResult.aisSource ?? null;

    const merged = mergeFeatures(fleet, aisFeatures);
    const filtered = filterByTheater(merged, theater);
    const clientFeatures = sampleForClient(filtered);
    const observed = summarizeObservations(filtered);
    const theaterAisCount = filterByTheater(aisFeatures, theater).length;
    const isSnapshot = aisSource === 'static-snapshot';
    const sources = [];
    if (theaterAisCount > 0) sources.push(isSnapshot ? 'aisstream.io snapshot' : 'aisstream.io');
    if (vfConfig.fleetKey) sources.push('vesselfinder-fleet');
    const fleetEmpty = vfConfig.fleetKey && fleet.length === 0;

    return {
        type: 'FeatureCollection',
        features: clientFeatures,
        meta: {
            count: filtered.length,
            deliveredCount: clientFeatures.length,
            sampled: clientFeatures.length < filtered.length,
            fetchedAt: new Date().toISOString(),
            source: sources.length ? sources.join('+') : 'none',
            sources,
            // `connected` means a live source answered AND a ship in view was heard
            // in the last 24 h. A snapshot file is not a live source; nor is an
            // empty fleet that answered without error.
            connected: observed.heardWithin24h > 0 && (!isSnapshot || fleet.length > 0),
            ...observed,
            staticSnapshot: isSnapshot,
            staticSnapshotAt: aisResult.capturedAt || null,
            coverage: (hasAisKey || isSnapshot)
                ? (vfConfig.fleetKey ? 'ais-snapshot+fleet' : 'ais-snapshot')
                : (vfConfig.fleetKey ? 'fleet-only' : 'none'),
            requiresKey: !hasAisKey && !vfConfig.fleetKey && aisFeatures.length === 0,
            runtime: 'cloudflare-pages',
            aisGlobalCount: aisFeatures.length,
            aisCache,
            aisSource,
            aisNote: isSnapshot
                ? 'aisstream.io capture published by global.nonarkara.org. Positions are as old as staticSnapshotAt and cover only what aisstream received then'
                : hasAisKey
                    ? 'Global AIS snapshot (15 min cache, 22s+8s collect + stale hold) filtered by theater bbox'
                    : null,
            aisError,
            aisKeyPresent: hasAisKey,
            aisAttempt,
            vesselfinder: {
                fleetKey: vfConfig.fleetKey,
                apiKey: vfConfig.apiKey,
                fleetCount: fleet.length,
                fleetEmpty,
                fleetHint: fleetEmpty
                    ? 'Add vessels to your VesselFinder fleet (up to 10 on free plan) for tracked overlay'
                    : null,
                livedataNote: 'Worldwide area queries (LiveData) require paid VesselFinder subscription',
            },
            keyHint: (hasAisKey || vfConfig.fleetKey) ? null
                : 'Set AISSTREAM_API_KEY (aisstream.io) and/or VESSELFINDER_FLEET_KEY (vesselfinder.com)',
        },
    };
}
