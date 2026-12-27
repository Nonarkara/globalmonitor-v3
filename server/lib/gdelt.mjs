/**
 * GDELT Sentiment — fetches tone/sentiment timeline for the requested theater.
 */
import { getTheater, resolveTheater } from './theaters.mjs';

export class GdeltUnavailable extends Error {
    constructor(reason, retryAfter) {
        super(`GDELT unavailable: ${reason}`);
        this.reason = reason;
        this.retryAfter = retryAfter;
    }
}

export class GdeltRateLimit extends GdeltUnavailable {
    constructor(retryAfter) {
        super('provider-rate-limit', /^\d{1,9}$/.test(retryAfter ?? '')
            ? Math.max(1, Math.min(900, Number(retryAfter)))
            : 60);
    }
}

export const fetchGdeltSentiment = async (theater = 'middleeast') => {
    // Query terms come from the shared theater registry; 'global' uses broad
    // conflict terms (see theaters.mjs).
    const query = getTheater(resolveTheater(theater)).gdeltQuery;

    const url = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(query)}&mode=timelinetone&timespan=7d&format=json`;

    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
        if (res.status === 429) throw new GdeltRateLimit(res.headers.get('Retry-After'));
        if (!res.ok) throw new Error(`GDELT ${res.status}`);

        const data = await res.json();
        const timeline = (data.timeline || []).find(t => t.series)?.data || [];

        if (!timeline.length) throw new GdeltUnavailable('provider-no-data', 60);

        return {
            timeline: timeline.map(point => ({
                date: point.date,
                tone: point.value
            })).slice(-50),
            query,
            fetchedAt: new Date().toISOString()
        };
    } catch (err) {
        // Used to swallow every failure into a fake-successful empty timeline —
        // useCached's isUsable check (Array.isArray) passed on an empty array,
        // so a dead GDELT request got cached and served with status:'live'.
        // Throw instead so useCached can serve its real stale-fallback.
        if (err instanceof GdeltUnavailable) throw err;
        if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
            throw new GdeltUnavailable('provider-timeout', 60);
        }
        // Refusals also arrive as plain text, not JSON: unavailable, not a 500.
        console.error('GDELT error:', err.message);
        throw new GdeltUnavailable('provider-error', 60);
    }
};
