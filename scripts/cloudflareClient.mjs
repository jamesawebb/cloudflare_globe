import fs from 'node:fs';
import path from 'node:path';

export function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

/**
 * Persist key/value pairs into a .env file (preserving comments & unrelated keys)
 * and update process.env immediately so the running server picks them up.
 */
export function saveDotEnv(envPath, updates) {
  const entries = Object.entries(updates).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return;

  const existingLines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
    : [];

  const remaining = new Map(
    entries.map(([k, v]) => [k, String(v).replace(/[\r\n]+/g, '').trim()])
  );

  const nextLines = existingLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eq = trimmed.indexOf('=');
    if (eq === -1) return line;
    const key = trimmed.slice(0, eq).trim();
    if (remaining.has(key)) {
      const val = remaining.get(key);
      remaining.delete(key);
      return `${key}=${val}`;
    }
    return line;
  });

  // Remove trailing blank lines before appending new keys
  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
    nextLines.pop();
  }

  for (const [key, val] of remaining.entries()) {
    nextLines.push(`${key}=${val}`);
  }

  fs.writeFileSync(envPath, nextLines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(envPath, 0o600);
  } catch {
    // Ignore on filesystems that do not support POSIX chmod
  }

  for (const [k, v] of entries) {
    process.env[k] = String(v).replace(/[\r\n]+/g, '').trim();
  }
}

const zoneIdCache = new Map();

export async function resolveZoneId(token, zoneName, accountId = '') {
  const cacheKey = `${accountId}:${zoneName}`;
  if (zoneIdCache.has(cacheKey)) {
    return zoneIdCache.get(cacheKey);
  }

  const params = new URLSearchParams({ name: zoneName });
  if (accountId) params.set('account.id', accountId);

  const res = await fetch(`https://api.cloudflare.com/client/v4/zones?${params.toString()}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Zone lookup failed (${res.status}): ${text}`);
  }

  const json = await res.json();
  if (!json.success || !Array.isArray(json.result) || json.result.length === 0) {
    throw new Error(`Could not find zone "${zoneName}": ${JSON.stringify(json.errors || json)}`);
  }

  const id = json.result[0].id;
  zoneIdCache.set(cacheKey, id);
  return id;
}

function buildGraphQLQuery({ statusOp, statusCode, host, countries }) {
  const varDefs = [
    '$zoneTag: String!',
    '$start: Time!',
    '$end: Time!',
    '$limit: Int!',
  ];
  const filterLines = [
    'datetime_geq: $start',
    'datetime_leq: $end',
  ];

  if (statusOp && statusOp !== 'all') {
    const code = Math.trunc(Number(statusCode));
    if (!Number.isFinite(code) || code < 100 || code > 599) {
      throw new Error(`Invalid statusCode: ${statusCode}`);
    }
    if (statusOp === 'neq') filterLines.push(`edgeResponseStatus_neq: ${code}`);
    else if (statusOp === 'eq') filterLines.push(`edgeResponseStatus: ${code}`);
    else if (statusOp === 'geq') filterLines.push(`edgeResponseStatus_geq: ${code}`);
    else if (statusOp === 'leq') filterLines.push(`edgeResponseStatus_leq: ${code}`);
  }

  if (host && host.trim()) {
    varDefs.push('$host: String!');
    filterLines.push('clientRequestHTTPHost: $host');
  }

  if (Array.isArray(countries) && countries.length > 0) {
    varDefs.push('$countries: [String!]');
    filterLines.push('clientCountryName_in: $countries');
  }

  return `
    query FetchHttpLogs(${varDefs.join(', ')}) {
      viewer {
        zones(filter: { zoneTag: $zoneTag }) {
          httpRequestsAdaptive(
            limit: $limit
            orderBy: [datetime_DESC]
            filter: {
              ${filterLines.join('\n              ')}
            }
          ) {
            datetime
            clientRequestHTTPMethodName
            clientRequestHTTPHost
            clientRequestPath
            edgeResponseStatus
            cacheStatus
            clientIP
            clientCountryName
            originResponseStatus
          }
        }
      }
    }
  `;
}

async function queryGraphQLBatch(token, query, variables) {
  const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Cloudflare GraphQL request failed (${res.status}): ${text}`);
  }

  const json = await res.json();
  if (json.errors && json.errors.length > 0) {
    throw new Error(`Cloudflare GraphQL errors: ${JSON.stringify(json.errors, null, 2)}`);
  }

  const zones = json?.data?.viewer?.zones;
  if (!Array.isArray(zones) || zones.length === 0) {
    throw new Error(`No zone data returned for zoneTag=${variables.zoneTag}`);
  }

  return zones[0].httpRequestsAdaptive ?? [];
}

/**
 * Fetch Cloudflare HTTP request logs with configurable parameters.
 */
export async function fetchCloudflareLogs(options = {}) {
  const token = (options.token || process.env.CLOUDFLARE_API_TOKEN || '').trim();
  if (!token) {
    throw new Error('Missing Cloudflare API token (set CLOUDFLARE_API_TOKEN in .env or provide a token).');
  }

  const zoneName = (options.zoneName || process.env.CLOUDFLARE_ZONE_NAME || '').trim();
  const accountId = (options.accountId || process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  if (!zoneName && !(options.zoneId || process.env.CLOUDFLARE_ZONE_ID)) {
    throw new Error('Missing Cloudflare zone name (set CLOUDFLARE_ZONE_NAME in .env or provide a zone name).');
  }
  const hours = Math.max(1, Math.min(168, Number(options.hours) || 48));
  const limit = Math.max(1, Math.min(10000, Math.trunc(Number(options.limit) || 2000)));
  const statusOp = options.statusOp || 'neq';
  const statusCode = options.statusCode !== undefined ? Number(options.statusCode) : 200;
  const host = (options.host || '').trim();
  const countries = Array.isArray(options.countries)
    ? options.countries.map((c) => String(c).toUpperCase().trim()).filter(Boolean)
    : typeof options.countries === 'string'
      ? options.countries
          .split(/[,\s]+/)
          .map((c) => c.toUpperCase().trim())
          .filter(Boolean)
      : [];

  const zoneId =
    (options.zoneId || process.env.CLOUDFLARE_ZONE_ID || '').trim() ||
    (await resolveZoneId(token, zoneName, accountId));

  const endMs = Date.now();
  const startMs = endMs - hours * 3600 * 1000;
  const startIso = new Date(startMs).toISOString();
  const endIso = new Date(endMs).toISOString();

  const query = buildGraphQLQuery({ statusOp, statusCode, host, countries });
  const PAGE_SIZE = Math.min(limit, 2000);
  const collected = [];
  const seenKeys = new Set();
  let cursorEndIso = endIso;

  while (collected.length < limit) {
    const remaining = limit - collected.length;
    const batchLimit = Math.min(PAGE_SIZE, remaining);

    const variables = {
      zoneTag: zoneId,
      start: startIso,
      end: cursorEndIso,
      limit: batchLimit,
    };
    if (host) variables.host = host;
    if (countries.length > 0) variables.countries = countries;

    const rows = await queryGraphQLBatch(token, query, variables);
    if (rows.length === 0) break;

    let added = 0;
    for (const row of rows) {
      const key = `${row.datetime}|${row.clientIP}|${row.clientRequestHTTPHost}|${row.clientRequestPath}|${row.edgeResponseStatus}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        collected.push(row);
        added++;
      }
    }

    if (rows.length < batchLimit || added === 0) break;

    const oldestTs = Date.parse(rows[rows.length - 1].datetime);
    if (Number.isNaN(oldestTs) || oldestTs <= startMs) break;
    cursorEndIso = new Date(oldestTs - 1).toISOString();
  }

  if (options.savePath) {
    fs.mkdirSync(path.dirname(options.savePath), { recursive: true });
    fs.writeFileSync(options.savePath, JSON.stringify(collected, null, 2) + '\n', 'utf8');
  }

  return {
    records: collected,
    meta: {
      zoneName,
      zoneId,
      hours,
      limit,
      count: collected.length,
      startIso,
      endIso,
      statusOp,
      statusCode,
      host: host || null,
      countries,
    },
  };
}
