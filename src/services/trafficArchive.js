const DAY = 24 * 60 * 60 * 1000;

const age = (ms) => (ms < 3_600_000 ? `${Math.max(0, Math.floor(ms / 60_000))} min` : `${Math.floor(ms / 3_600_000)} h`);

export function trafficArchive(kind, meta, now) {
    // A feed can answer today with ships last heard months ago: judge the ships, not the fetch.
    const heard = kind === 'vessel' && meta?.newestObservedAt ? Date.parse(meta.newestObservedAt) : NaN;
    if (now - heard >= DAY) {
        const what = meta.staticSnapshot ? 'Archived snapshot ·' : 'Last ship heard';
        return { hidden: true, label: `${what} ${new Date(heard).toISOString().slice(0, 10)} · not shown` };
    }
    const snapshot = kind === 'aircraft'
        ? /snapshot/i.test(meta?.source ?? '')
        : meta?.aisSource === 'static-snapshot' || (!meta?.aisSource && meta?.staticSnapshot === true);
    if (!snapshot) return null;
    const at = kind === 'aircraft' ? meta.collectedAt : meta.staticSnapshotAt;
    const time = typeof at === 'string' ? Date.parse(at) : NaN;
    // The caller's clock updates once per minute, not on every map frame.
    if (!Number.isFinite(time) || time > now + 60_000) return { hidden: true, label: 'Snapshot date unknown · not shown' };
    const date = new Date(time).toISOString().slice(0, 10);
    return now - time >= DAY
        ? { hidden: true, label: `Archived snapshot · ${date} · not shown` }
        : { hidden: false, label: `Snapshot · ${date} ${new Date(time).toISOString().slice(11, 16)} UTC · ${age(now - time)} old` };
}
