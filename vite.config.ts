import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { fetchCloudflareLogs, loadDotEnv, saveDotEnv } from './scripts/cloudflareClient.mjs';

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function getHydratedConfig() {
  const cityName = (process.env.HOME_CITY_NAME || '').trim();
  const latNum = Number(process.env.HOME_CITY_LAT);
  const lngNum = Number(process.env.HOME_CITY_LNG);
  const timeZone = (process.env.HOME_CITY_TZ || '').trim();

  const hasHomeCity =
    Boolean(cityName) &&
    Number.isFinite(latNum) &&
    Number.isFinite(lngNum) &&
    process.env.HOME_CITY_LAT !== undefined &&
    process.env.HOME_CITY_LAT !== '' &&
    process.env.HOME_CITY_LNG !== undefined &&
    process.env.HOME_CITY_LNG !== '';

  return {
    hasServerToken: Boolean(process.env.CLOUDFLARE_API_TOKEN?.trim()),
    defaultAccountId: (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim(),
    defaultZoneName: (process.env.CLOUDFLARE_ZONE_NAME || '').trim(),
    hasHomeCity,
    homeCity: hasHomeCity
      ? {
          name: cityName,
          lat: latNum,
          lng: lngNum,
          timeZone: timeZone || 'UTC',
        }
      : null,
  };
}

interface GeocodeRawResult {
  name: string;
  admin1?: string;
  country?: string;
  country_code?: string;
  latitude: number;
  longitude: number;
  timezone?: string;
}

async function geocodeCity(rawQuery: string) {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  // Open-Meteo geocoding matches best on the city token before any comma (e.g. "Hornsby, NSW" -> "Hornsby")
  const parts = trimmed.split(',').map((s) => s.trim()).filter(Boolean);
  const searchTerm = parts[0] || trimmed;
  const qualifiers = parts.slice(1).map((q) => q.toLowerCase());

  const params = new URLSearchParams({
    name: searchTerm,
    count: '10',
    language: 'en',
    format: 'json',
  });

  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`City lookup failed (${res.status})`);
  }

  const json = (await res.json()) as { results?: GeocodeRawResult[] };
  const rawResults = Array.isArray(json.results) ? json.results : [];

  const mapped = rawResults.map((r) => {
    const labelParts = [r.name, r.admin1, r.country].filter(Boolean);
    const shortName = r.admin1 ? `${r.name}, ${r.admin1}` : r.country ? `${r.name}, ${r.country}` : r.name;
    const haystack = labelParts.concat(r.country_code ? [r.country_code] : []).join(' ').toLowerCase();

    // Score qualifier matches (e.g. "NSW", "TX", "Australia")
    let score = 0;
    for (const q of qualifiers) {
      if (haystack.includes(q)) score += 10;
      // Handle common Australian state abbreviations if admin1 is full name ("New South Wales")
      if (q === 'nsw' && haystack.includes('new south wales')) score += 10;
      if (q === 'vic' && haystack.includes('victoria')) score += 10;
      if (q === 'qld' && haystack.includes('queensland')) score += 10;
      if (q === 'wa' && haystack.includes('western australia')) score += 10;
      if (q === 'sa' && haystack.includes('south australia')) score += 10;
      if (q === 'tas' && haystack.includes('tasmania')) score += 10;
      if (q === 'act' && haystack.includes('australian capital territory')) score += 10;
      if (q === 'nt' && haystack.includes('northern territory')) score += 10;
    }

    return {
      name: shortName,
      label: labelParts.join(', '),
      lat: Number(r.latitude.toFixed(4)),
      lng: Number(r.longitude.toFixed(4)),
      timeZone: r.timezone || 'UTC',
      _score: score,
    };
  });

  mapped.sort((a, b) => b._score - a._score);
  return mapped.slice(0, 6).map(({ _score: _, ...rest }) => rest);
}

function extractHomeCityUpdates(body: Record<string, unknown>): Record<string, string> {
  const hc = body.homeCity as Record<string, unknown> | undefined;
  if (!hc || typeof hc !== 'object') return {};
  const name = typeof hc.name === 'string' ? hc.name.trim() : '';
  const lat = Number(hc.lat);
  const lng = Number(hc.lng);
  const timeZone = typeof hc.timeZone === 'string' ? hc.timeZone.trim() : '';

  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return {};
  return {
    HOME_CITY_NAME: name,
    HOME_CITY_LAT: String(lat),
    HOME_CITY_LNG: String(lng),
    HOME_CITY_TZ: timeZone || 'UTC',
  };
}

function cloudflareApiPlugin(): Plugin {
  const rootDir = __dirname;
  const envPath = path.join(rootDir, '.env');
  loadDotEnv(envPath);

  const attachMiddleware = (
    middlewares: {
      use: (
        fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void
      ) => void;
    }
  ) => {
    middlewares.use(async (req, res, next) => {
      const fullUrl = new URL(req.url || '/', 'http://localhost');
      const pathname = fullUrl.pathname;

      if (pathname === '/api/cloudflare/config' && req.method === 'GET') {
        loadDotEnv(envPath);
        sendJson(res, 200, getHydratedConfig());
        return;
      }

      if (pathname === '/api/cloudflare/config' && req.method === 'POST') {
        try {
          loadDotEnv(envPath);
          const body = await readJsonBody(req);
          const envUpdates: Record<string, string> = {
            ...extractHomeCityUpdates(body),
          };
          if (typeof body.token === 'string' && body.token.trim()) {
            envUpdates.CLOUDFLARE_API_TOKEN = body.token.trim();
          }
          if (typeof body.accountId === 'string' && body.accountId.trim()) {
            envUpdates.CLOUDFLARE_ACCOUNT_ID = body.accountId.trim();
          }
          if (typeof body.zoneName === 'string' && body.zoneName.trim()) {
            envUpdates.CLOUDFLARE_ZONE_NAME = body.zoneName.trim();
          }
          if (Object.keys(envUpdates).length > 0) {
            saveDotEnv(envPath, envUpdates);
          }
          sendJson(res, 200, { saved: true, config: getHydratedConfig() });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { error: message });
        }
        return;
      }

      if (pathname === '/api/geocode' && req.method === 'GET') {
        try {
          const q = fullUrl.searchParams.get('q') || '';
          const results = await geocodeCity(q);
          sendJson(res, 200, { results });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { error: message });
        }
        return;
      }

      if (pathname === '/api/cloudflare/logs' && req.method === 'POST') {
        try {
          loadDotEnv(envPath);
          const body = await readJsonBody(req);
          const currentCfg = getHydratedConfig();

          const providedToken = typeof body.token === 'string' ? body.token.trim() : '';
          const providedAccountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
          const providedZoneName = typeof body.zoneName === 'string' ? body.zoneName.trim() : '';
          const saveAsDefault = Boolean(body.saveAsDefault);

          const result = await fetchCloudflareLogs({
            zoneName: providedZoneName || undefined,
            accountId: providedAccountId || undefined,
            hours: body.hours !== undefined ? Number(body.hours) : 48,
            limit: body.limit !== undefined ? Number(body.limit) : 2000,
            statusOp: typeof body.statusOp === 'string' ? body.statusOp : 'neq',
            statusCode: body.statusCode !== undefined ? Number(body.statusCode) : 200,
            host: typeof body.host === 'string' ? body.host : '',
            countries:
              Array.isArray(body.countries) || typeof body.countries === 'string'
                ? body.countries
                : '',
            token: providedToken || undefined,
            savePath: path.join(rootDir, 'public', 'logs.json'),
          });

          // Persist validated credentials & home city defaults to .env when missing or requested
          const envUpdates: Record<string, string> = {};
          if (providedToken && (!currentCfg.hasServerToken || saveAsDefault)) {
            envUpdates.CLOUDFLARE_API_TOKEN = providedToken;
          }
          if (providedAccountId && (!currentCfg.defaultAccountId || saveAsDefault)) {
            envUpdates.CLOUDFLARE_ACCOUNT_ID = providedAccountId;
          }
          if (providedZoneName && (!currentCfg.defaultZoneName || saveAsDefault)) {
            envUpdates.CLOUDFLARE_ZONE_NAME = providedZoneName;
          }

          const homeCityUpdates = extractHomeCityUpdates(body);
          if (
            Object.keys(homeCityUpdates).length > 0 &&
            (!currentCfg.hasHomeCity || saveAsDefault)
          ) {
            Object.assign(envUpdates, homeCityUpdates);
          }

          let savedDefaults = false;
          if (Object.keys(envUpdates).length > 0) {
            saveDotEnv(envPath, envUpdates);
            savedDefaults = true;
          }

          sendJson(res, 200, {
            ...result,
            savedDefaults,
            config: getHydratedConfig(),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, 400, { error: message });
        }
        return;
      }

      next();
    });
  };

  return {
    name: 'cloudflare-logs-api',
    configureServer(server) {
      attachMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddleware(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [react(), cloudflareApiPlugin()],
  server: {
    port: 5173,
    fs: {
      allow: ['.'],
    },
  },
});
