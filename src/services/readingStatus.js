/**
 * What a reading may claim about itself. Pure, so the rules run under `npm test`.
 * The backend marks demo / sample / curated / fallback payloads with
 * X-Tech-Status: sample (functions/_lib/cache.mjs); the service worker marks an
 * offline replay with X-Tech-Cache: offline (public/sw.js).
 */
const NON_LIVE_SOURCE = /sample|fallback|curated|mock|demo|unconfigured|no_[a-z_]*key/i;

export const resolveSource = (result, responseMeta) =>
    responseMeta?.source || result?.meta?.source || result?.source || null;

export const resolveStatus = (result, responseMeta) => {
    if (responseMeta?.status && responseMeta.status !== 'unknown') return responseMeta.status;
    const source = resolveSource(result, responseMeta);
    if (source && NON_LIVE_SOURCE.test(String(source))) return 'sample';
    return responseMeta?.status || 'live';
};

export const isOfflineReplay = (responseMeta) => responseMeta?.cache === 'offline';

export const isStaleReading = (responseMeta) =>
    isOfflineReplay(responseMeta) || responseMeta?.status === 'stale';

/** When the reading was made; null when a replay does not say. Never invented. */
export const readingTime = (responseMeta, receivedAt) =>
    responseMeta?.updatedAt || (isOfflineReplay(responseMeta) ? null : receivedAt);
