export const VESSEL_FRESH_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Epoch ms of the ship's own fix, or 0 when unknown or impossibly in the future. */
export const observedAtMs = (feature, now = Date.now()) => {
    const at = Date.parse(feature?.properties?.timestamp ?? '');
    return at <= now + CLOCK_SKEW_MS ? at : 0;
};

/** When the ships were heard — which is not when we fetched them. */
export const summarizeObservations = (features, now = Date.now()) => {
    let newest = 0;
    let heardWithin24h = 0;
    for (const feature of features) {
        const at = observedAtMs(feature, now);
        if (at > newest) newest = at;
        if (now - at < VESSEL_FRESH_MS) heardWithin24h += 1;
    }
    return { newestObservedAt: newest ? new Date(newest).toISOString() : null, heardWithin24h };
};
