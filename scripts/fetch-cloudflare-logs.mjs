#!/usr/bin/env node
/**
 * Fetch the latest Cloudflare HTTP request logs via GraphQL (`httpRequestsAdaptive`).
 *
 * Usage:
 *   node scripts/fetch-cloudflare-logs.mjs [options]
 *
 * Options:
 *   --hours <n>        Lookback window in hours (default: 48)
 *   --limit <n>        Maximum records to fetch (default: 2000)
 *   --zone <name>      Cloudflare zone name (default: CLOUDFLARE_ZONE_NAME from .env)
 *   --zone-id <id>     Cloudflare zone ID (optional; auto-resolved if omitted)
 *   --status-op <op>   neq | eq | geq | leq | all (default: neq)
 *   --status <code>    HTTP status code (default: 200)
 *   --host <hostname>  Optional host filter (e.g. app.example.com)
 *   --countries <list> Optional comma-separated ISO-2 codes (e.g. AU,US)
 *   --out <path>       Output JSON path (default: public/logs.json)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchCloudflareLogs, loadDotEnv } from './cloudflareClient.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    hours: 48,
    limit: 2000,
    zoneName: process.env.CLOUDFLARE_ZONE_NAME || '',
    zoneId: process.env.CLOUDFLARE_ZONE_ID || '',
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
    statusOp: 'neq',
    statusCode: 200,
    host: '',
    countries: '',
    savePath: path.join(PROJECT_ROOT, 'public', 'logs.json'),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--hours' && next) {
      opts.hours = Number(next);
      i++;
    } else if (arg === '--limit' && next) {
      opts.limit = Number(next);
      i++;
    } else if (arg === '--zone' && next) {
      opts.zoneName = next;
      i++;
    } else if (arg === '--zone-id' && next) {
      opts.zoneId = next;
      i++;
    } else if (arg === '--account-id' && next) {
      opts.accountId = next;
      i++;
    } else if (arg === '--status-op' && next) {
      opts.statusOp = next;
      i++;
    } else if (arg === '--status' && next) {
      opts.statusCode = Number(next);
      i++;
    } else if (arg === '--host' && next) {
      opts.host = next;
      i++;
    } else if (arg === '--countries' && next) {
      opts.countries = next;
      i++;
    } else if (arg === '--out' && next) {
      opts.savePath = path.resolve(process.cwd(), next);
      i++;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node scripts/fetch-cloudflare-logs.mjs [--hours 48] [--limit 2000] [--zone example.com] [--status-op neq] [--status 200] [--host ...] [--countries AU,US] [--out public/logs.json]'
      );
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  loadDotEnv(path.join(PROJECT_ROOT, '.env'));
  const opts = parseArgs(process.argv.slice(2));
  const { records, meta } = await fetchCloudflareLogs(opts);

  const countries = new Set(records.map((r) => r.clientCountryName).filter(Boolean));
  const minDt = records.length ? records[records.length - 1].datetime : 'n/a';
  const maxDt = records.length ? records[0].datetime : 'n/a';

  console.log(`Fetched ${records.length} records for ${meta.zoneName} (${meta.zoneId})`);
  console.log(`Window: ${meta.startIso} -> ${meta.endIso} (${meta.hours}h)`);
  console.log(`Saved to ${opts.savePath}`);
  console.log(`Range: ${minDt} -> ${maxDt} | Countries: ${countries.size} (${[...countries].sort().join(', ')})`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
