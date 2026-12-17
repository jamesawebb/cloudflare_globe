# Cloudflare DNS Globe

![Cloudflare DNS Globe](cloudflare_globe.png)

## 1. Overview

A React + Vite web app built on `react-globe.gl` to visualise Cloudflare HTTP request logs over time on a 3D globe.  It maps each log entry's `datetime` and `clientCountryName` fields onto animated arcs converging on your configured home city, alongside a real-time solar day/night terminator synced to the log timestamps.

Logs can be pulled directly from Cloudflare's GraphQL Analytics API (`httpRequestsAdaptive`) via the UI or CLI, or loaded from a local JSON export from the Cloudflare dashboard.

## 2. What it does

1.  Source-to-home arcs; traces animated paths from each active `clientCountryName` to your configured home city, scaled by request volume.
2.  Time playback & scrubbing; play, pause, adjust speed (`15m/s`..`2h/s`), or scrub across the activity histogram in either "Sliding Window" (`15m`..`2h`) or "Cumulative" mode.
3.  Day/night simulation; drives the ocean shader and continent lighting from the UTC `datetime` playhead, paired with a local time indicator for your home city.
4.  Home-centred camera sway; gently oscillates around your home city so it stays in frame while still surfacing arcs from neighbouring regions (dragging the globe or clicking a country hands control straight back to you).
5.  Live Cloudflare fetch; queries Cloudflare via a local Vite server middleware (`/api/cloudflare/logs`) so browser CORS isn't an issue and your API token stays on the server side in `.env`.

[Aside] Country landmasses are bundled offline via `world-atlas` (`countries-110m.json`), so there are no external globe texture dependencies.  Small regions omitted from 110m polygons (e.g. `SG`, `HK`) are still rendered via arcs, pulse rings, and labels.

## 3. Cloudflare API token & Account ID

To pull logs directly from Cloudflare you'll need a read-only API token and your Cloudflare Account ID.

1.  Create a scoped API token; follow Cloudflare's docs at:

    https://developers.cloudflare.com/fundamentals/api/get-started/create-token/

    The token only needs two read-only permissions on the target zone:
    *   `Zone` -> `Zone` -> `Read` (used to resolve zone name to zone ID)
    *   `Zone` -> `Analytics` -> `Read` (used to query `httpRequestsAdaptive` via GraphQL)

2.  Find your Account ID; cf. Cloudflare's guide at:

    https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/

    (You can also grab it straight from the dashboard URL; `https://dash.cloudflare.com/<ACCOUNT_ID>/...`.)

3.  Configure defaults; either copy `.env.example` to `.env` and fill in your Cloudflare settings plus `HOME_CITY_*`, _or_ leave `.env` unconfigured and the UI will prompt you on first launch (incl. built-in city lookup for coordinates and timezone) and save your verified defaults to `.env` automatically (gitignored, mode `0600`).

## 4. Running locally

Install dependencies and start the Vite dev server:

```bash
npm install
npm run dev
```

Open `http://localhost:5173`.  If you want to browse from another machine on your network, bind to `0.0.0.0`:

```bash
npm run dev -- --host 0.0.0.0
```

For a production build and preview (the `/api/cloudflare/*` middleware works in preview mode as well):

```bash
npm run build
npm run preview -- --host 0.0.0.0
```

Keyboard shortcuts; `Space` toggles play/pause, `Left`/`Right` arrows step 15 minutes, and `Esc` clears a focused country.

## 5. Fetching logs via CLI

If you'd rather pull logs from the terminal (e.g. on a cron), use the bundled Node script - it shares the same GraphQL client as the UI and writes to `public/logs.json` by default:

```bash
npm run fetch-logs
```

Optional flags let you customise the query:

```bash
node scripts/fetch-cloudflare-logs.mjs \
  --hours 48 \
  --limit 2000 \
  --zone example.com \
  --status-op neq \
  --status 200 \
  --out public/logs.json
```

Supported `--status-op` values are `neq`, `eq`, `geq`, `leq`, and `all` (you can also filter by `--host` and comma-separated `--countries`).  The UI auto-loads `public/logs.json` on startup if present, or you can load any local Cloudflare JSON export via the "Load Local JSON" button in the sidebar.
