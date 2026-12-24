import { fetchAxiomGlobalSnapshot } from './axiomOverwatch.mjs';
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
const STATIC_SNAPSHOT_PATH = '/data/ais/ais-snapshot.json';
const AIS_CACHE_TTL_MS = 15 * 60 * 1000;
const AIS_STALE_HOLD_MS = 30 * 60 * 1000;
const AXIOM_TIMEOUT_MS = 25_000; // the browser gives up on this route at 30 s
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

/** Static snapshot baked into dist/ — last resort. A file is never a live provider, whoever filled it. */
async function loadStaticAisSnapshot(origin, next) {
    if (!origin) return { features: [], meta: null, error: 'no_origin' };

    const cache = getSharedCache();
    const staticKey = 'vessels:ais:static:v1';
    const cached = cache.get(staticKey);
    if (cached?.features?.length > 0) {
        return { features: cached.features, meta: cached.meta || null, cache: 'static-hit' };
    }

    try {
        const url = new URL(STATIC_SNAPSHOT_PATH, origin).href;
        const request = new Request(url, { headers: { accept: 'application/json' } });
        const resp = next
            ? await next(request)
            : await fetch(request, { cf: { cacheTtl: 300 } });
        if (!resp.ok) {
            return { features: [], meta: null, error: `static_fetch_${resp.status}` };
        }
        const contentType = resp.headers.get('content-type') || '';
        if (!contentType.includes('json')) {
            return { features: [], meta: null, error: 'static_fetch_not_json' };
        }
        const payload = await resp.json();
        const features = Array.isArray(payload?.features) ? payload.features : [];
        const meta = payload?.meta || null;
        if (features.length > 0) {
            cache.set(staticKey, { features, meta, loadedAt: Date.now() });
        }
        return { features, meta, cache: 'static-miss' };
    } catch (err) {
        return { features: [], meta: null, error: err.message || 'static_fetch_failed' };
    }
}

const cacheAisResult = (cache, cacheKey, now, features, aisSource, staticMeta, error, aisAttempt) => {
    cache.set(cacheKey, {
        features,
        error: error || null,
        expiresAt: now + AIS_CACHE_TTL_MS,
        staleHoldUntil: now + AIS_STALE_HOLD_MS,
        collectedAt: now,
        aisSource,
        staticMeta,
    });
};

/** One AIS collect per theater per cache TTL: live REST, then the socket (Node only), then the file. */
async function getAisFeatures(theater, apiKey, origin, next) {
    const cache = getSharedCache();
    const bbox = THEATER_BBOXES[theater]; // undefined = the whole planet
    const cacheKey = `vessels:ais:${bbox ? theater : 'global'}:v4`; // an unknown theater name must not buy its own pull
    const now = Date.now();
    const hit = cache.get(cacheKey);
    if (hit && hit.expiresAt > now) {
        return {
            features: hit.features || [],
            error: hit.error || null,
            cache: 'hit',
            aisSource: hit.aisSource || null,
            staticMeta: hit.staticMeta || null,
        };
    }

    let features = [];
    let error = null;
    let aisSource = null;
    let staticMeta = null;
    let staticCache = null;
    let aisAttempt = null;

    const axiomResult = await fetchAxiomGlobalSnapshot({ timeoutMs: AXIOM_TIMEOUT_MS, bbox });
    if (axiomResult.features.length > 0) {
        features = axiomResult.features;
        aisSource = 'axiom-overwatch';
    } else {
        error = axiomResult.error;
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
        cacheAisResult(cache, cacheKey, now, features, aisSource, staticMeta, null, aisAttempt);
        return {
            features,
            error: null,
            cache: 'miss',
            aisAttempt,
            aisSource,
            staticMeta,
            staticCache,
        };
    }

    if (hit?.features?.length > 0 && (hit.staleHoldUntil ?? hit.expiresAt) > now) {
        return {
            features: hit.features,
            error,
            cache: 'stale-hold',
            aisAttempt,
            aisSource: hit.aisSource || null,
            staticMeta: hit.staticMeta || null,
        };
    }

    // Not cached here: an old file must not block the next try at a live source.
    const staticResult = await loadStaticAisSnapshot(origin, next);
    staticCache = staticResult.cache;
    staticMeta = staticResult.meta;
    return {
        features: staticResult.features,
        error,
        cache: staticResult.features.length > 0 ? 'static-fallback' : 'bypass',
        aisAttempt,
        aisSource: staticResult.features.length > 0 ? 'static-snapshot' : null,
        staticMeta,
        staticCache,
    };
}

/** Worker-safe vessel feed — AIS one-shot snapshot + VesselFinder fleet REST. */
export async function fetchVesselsPayload(theater = 'global', { origin, next } = {}) {
    const vfConfig = getVesselFinderConfig();
    const aisKey = process.env.AISSTREAM_API_KEY || '';
    const hasAisKey = Boolean(aisKey);

    const [fleetResult, aisResult] = await Promise.all([
        vfConfig.fleetKey ? fetchFleetVessels() : { vessels: [], fleetSize: 0, error: null },
        getAisFeatures(theater, aisKey, origin, next).catch((err) => ({ features: [], error: err.message })),
    ]);
    const fleet = fleetResult.vessels || [];

    const aisFeatures = aisResult.features;
    const aisError = aisResult.error;
    const aisCache = aisResult.cache ?? null;
    const aisAttempt = aisResult.aisAttempt ?? null;
    const aisSource = aisResult.aisSource ?? null;
    const staticMeta = aisResult.staticMeta ?? null;

    const merged = mergeFeatures(fleet, aisFeatures);
    const filtered = filterByTheater(merged, theater);
    const clientFeatures = sampleForClient(filtered);
    const observed = summarizeObservations(filtered);
    const theaterAisCount = filterByTheater(aisFeatures, theater).length;
    const sources = [];
    // A committed snapshot file is credited as a snapshot, never as the live
    // provider whose data happened to be in it. The provenance of a file's
    // contents is not the provenance of the file.
    const fromStaticSnapshot = aisSource === 'static-snapshot';
    if (aisSource === 'axiom-overwatch' && theaterAisCount > 0) sources.push('axiom-overwatch.io');
    else if (fromStaticSnapshot && theaterAisCount > 0) sources.push('ais-snapshot');
    else if (hasAisKey && theaterAisCount > 0) sources.push('aisstream.io');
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
            // in the last 24 h. A file is not a feed; nor is a fetch that returned
            // only old positions; nor an empty fleet that answered without error.
            connected: !fromStaticSnapshot && observed.heardWithin24h > 0,
            ...observed,
            staticSnapshot: fromStaticSnapshot,
            coverage: (hasAisKey || aisSource === 'static-snapshot' || aisSource === 'axiom-overwatch')
                ? (vfConfig.fleetKey ? 'ais-snapshot+fleet' : 'ais-snapshot')
                : (vfConfig.fleetKey ? 'fleet-only' : 'none'),
            requiresKey: !hasAisKey && !vfConfig.fleetKey && aisFeatures.length === 0,
            runtime: 'cloudflare-pages',
            aisGlobalCount: aisFeatures.length,
            aisCache,
            aisSource,
            staticSnapshotAt: staticMeta?.collectedAt ?? null,
            aisNote: aisSource === 'axiom-overwatch'
                ? 'Axiom Overwatch REST (CC-BY 4.0, axiomoverwatch.io) — 15 min cache, no API key. Last known position per ship: read each timestamp'
                : hasAisKey
                    ? (aisSource === 'static-snapshot'
                        ? 'Committed snapshot file — the live source did not answer, see aisError'
                        : 'Global AIS snapshot (15 min cache, 22s+8s collect + stale hold) filtered by theater bbox')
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
