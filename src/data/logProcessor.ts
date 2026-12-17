import { COUNTRIES, CountryGeo, getCountryGeo } from './countries';

export interface RawCloudflareLog {
  datetime: string;
  clientCountryName: string;
  clientRequestHTTPHost?: string;
  edgeResponseStatus?: number;
  [key: string]: unknown;
}

export interface NormalizedLogEvent {
  timestamp: number; // epoch ms
  datetime: string;
  countryCode: string;
}

export interface TimelineBucket {
  startMs: number;
  endMs: number;
  total: number;
  byCountry: Record<string, number>;
}

export interface ProcessedDataset {
  events: NormalizedLogEvent[];
  minTime: number;
  maxTime: number;
  totalCount: number;
  countries: CountryGeo[];
  countryTotals: Record<string, number>;
  buckets: TimelineBucket[];
  bucketSizeMs: number;
  maxBucketCount: number;
}

export interface CountrySnapshot {
  code: string;
  name: string;
  lat: number;
  lng: number;
  numericId?: string;
  count: number;
  recentCount: number; // events in short pulse tail behind playhead
  total24h: number;
  share: number; // 0..1 of active total
  intensity: number; // 0..1 normalized against max count
}

export type TimeMode = 'window' | 'cumulative';

export function processCloudflareLogs(raw: RawCloudflareLog[]): ProcessedDataset {
  const events: NormalizedLogEvent[] = [];
  const countryTotals: Record<string, number> = {};

  for (const row of raw) {
    if (!row || typeof row.datetime !== 'string') continue;
    const ts = Date.parse(row.datetime);
    if (Number.isNaN(ts)) continue;
    const code = (row.clientCountryName || 'XX').toUpperCase().trim();
    events.push({
      timestamp: ts,
      datetime: row.datetime,
      countryCode: code,
    });
    countryTotals[code] = (countryTotals[code] ?? 0) + 1;
  }

  events.sort((a, b) => a.timestamp - b.timestamp);

  const minTime = events.length > 0 ? events[0].timestamp : Date.now() - 86_400_000;
  const maxTime = events.length > 0 ? events[events.length - 1].timestamp : Date.now();
  const span = Math.max(maxTime - minTime, 60_000);

  // Build 96 evenly-spaced buckets across the time range (~15 min for a 24h log)
  const numBuckets = 96;
  const bucketSizeMs = span / numBuckets;
  const buckets: TimelineBucket[] = Array.from({ length: numBuckets }, (_, i) => ({
    startMs: minTime + i * bucketSizeMs,
    endMs: minTime + (i + 1) * bucketSizeMs,
    total: 0,
    byCountry: {},
  }));

  for (const ev of events) {
    const idx = Math.min(numBuckets - 1, Math.max(0, Math.floor((ev.timestamp - minTime) / bucketSizeMs)));
    const bucket = buckets[idx];
    bucket.total += 1;
    bucket.byCountry[ev.countryCode] = (bucket.byCountry[ev.countryCode] ?? 0) + 1;
  }

  const maxBucketCount = buckets.reduce((max, b) => Math.max(max, b.total), 1);

  const countries = Object.keys(countryTotals)
    .sort((a, b) => countryTotals[b] - countryTotals[a])
    .map((code) => COUNTRIES[code] ?? getCountryGeo(code));

  return {
    events,
    minTime,
    maxTime,
    totalCount: events.length,
    countries,
    countryTotals,
    buckets,
    bucketSizeMs,
    maxBucketCount,
  };
}

function lowerBound(events: NormalizedLogEvent[], targetMs: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].timestamp < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBound(events: NormalizedLogEvent[], targetMs: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].timestamp <= targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface SnapshotResult {
  activeTotal: number;
  recentTotal: number;
  windowStartMs: number;
  windowEndMs: number;
  countries: CountrySnapshot[];
  byCode: Record<string, CountrySnapshot>;
}

/**
 * Compute country counts at a given playhead timestamp.
 * - In 'cumulative' mode, counts all events in [minTime, currentTimeMs].
 * - In 'window' mode, counts all events in [currentTimeMs - windowMs, currentTimeMs].
 * - Also computes `recentCount` over the trailing `pulseMs` window so newly-arriving
 *   requests trigger animated rings on the globe.
 */
export function computeTimeSnapshot(
  dataset: ProcessedDataset,
  currentTimeMs: number,
  mode: TimeMode,
  windowMs: number,
  pulseMs: number = 12 * 60 * 1000
): SnapshotResult {
  const { events, minTime, countryTotals } = dataset;
  const windowStartMs = mode === 'cumulative' ? minTime : Math.max(minTime, currentTimeMs - windowMs);
  const windowEndMs = currentTimeMs;

  const startIdx = lowerBound(events, windowStartMs);
  const endIdx = upperBound(events, windowEndMs);

  const counts: Record<string, number> = {};
  for (let i = startIdx; i < endIdx; i++) {
    const code = events[i].countryCode;
    counts[code] = (counts[code] ?? 0) + 1;
  }

  const pulseStartIdx = lowerBound(events, Math.max(minTime, currentTimeMs - pulseMs));
  const recentCounts: Record<string, number> = {};
  let recentTotal = 0;
  for (let i = pulseStartIdx; i < endIdx; i++) {
    const code = events[i].countryCode;
    recentCounts[code] = (recentCounts[code] ?? 0) + 1;
    recentTotal += 1;
  }

  const activeTotal = endIdx - startIdx;
  let maxCount = 0;
  for (const c of Object.values(counts)) {
    if (c > maxCount) maxCount = c;
  }

  // Reference scale: in cumulative mode scale against global max country total for smooth steady growth;
  // in window mode scale against maxCount (with a sensible floor so single requests don't look massive).
  const maxGlobalCountry = Math.max(...Object.values(countryTotals), 1);
  const scaleDenominator =
    mode === 'cumulative' ? maxGlobalCountry : Math.max(maxCount, 25);

  const snapshots: CountrySnapshot[] = [];
  const byCode: Record<string, CountrySnapshot> = {};

  for (const geo of dataset.countries) {
    const count = counts[geo.code] ?? 0;
    const recentCount = recentCounts[geo.code] ?? 0;
    const snap: CountrySnapshot = {
      code: geo.code,
      name: geo.name,
      lat: geo.lat,
      lng: geo.lng,
      numericId: geo.numericId,
      count,
      recentCount,
      total24h: countryTotals[geo.code] ?? 0,
      share: activeTotal > 0 ? count / activeTotal : 0,
      intensity: count > 0 ? Math.min(1, Math.pow(count / scaleDenominator, 0.55)) : 0,
    };
    snapshots.push(snap);
    byCode[geo.code] = snap;
  }

  snapshots.sort((a, b) => b.count - a.count || b.total24h - a.total24h);

  return {
    activeTotal,
    recentTotal,
    windowStartMs,
    windowEndMs,
    countries: snapshots,
    byCode,
  };
}

export function formatUtcTime(ms: number): string {
  const d = new Date(ms);
  return d.toISOString().slice(11, 19) + ' UTC';
}

export function formatUtcShort(ms: number): string {
  const d = new Date(ms);
  return d.toISOString().slice(11, 16);
}

export function formatUtcDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
