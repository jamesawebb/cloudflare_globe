import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ProcessedDataset,
  RawCloudflareLog,
  TimeMode,
  computeTimeSnapshot,
  processCloudflareLogs,
} from './data/logProcessor';
import { FALLBACK_HOME_CITY, HomeLocation } from './data/solar';
import { GlobeView } from './components/GlobeView';
import { TimelinePanel } from './components/TimelinePanel';
import { SidebarPanel } from './components/SidebarPanel';
import {
  CloudflareFetchModal,
  CloudflareFetchParams,
} from './components/CloudflareFetchModal';

export const App: React.FC = () => {
  const [fileName, setFileName] = useState<string>('No logs loaded');
  const [dataset, setDataset] = useState<ProcessedDataset>(() => processCloudflareLogs([]));
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Playback & visualization state
  const [mode, setMode] = useState<TimeMode>('window');
  const [windowMinutes, setWindowMinutes] = useState<number>(60);
  const [speedMinutesPerSec, setSpeedMinutesPerSec] = useState<number>(60);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [currentTimeMs, setCurrentTimeMs] = useState<number>(() =>
    Math.min(dataset.maxTime, dataset.minTime + 2 * 60 * 60 * 1000)
  );

  // Globe view state
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [autoRotate, setAutoRotate] = useState<boolean>(true);
  const [dayNight, setDayNight] = useState<boolean>(true);
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [showPulses, setShowPulses] = useState<boolean>(true);

  // Cloudflare & Home City state (hydrated from server .env via /api/cloudflare/config)
  const [fetchModalOpen, setFetchModalOpen] = useState<boolean>(false);
  const [hasServerToken, setHasServerToken] = useState<boolean>(false);
  const [hasHomeCity, setHasHomeCity] = useState<boolean>(false);
  const [homeCity, setHomeCity] = useState<HomeLocation>(FALLBACK_HOME_CITY);
  const [isFetching, setIsFetching] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [cfParams, setCfParams] = useState<CloudflareFetchParams>({
    zoneName: '',
    accountId: '',
    hours: 48,
    limit: 2000,
    statusOp: 'neq',
    statusCode: 200,
    host: '',
    countries: '',
    token: '',
    saveAsDefault: false,
    homeCity: FALLBACK_HOME_CITY,
  });

  const lastFrameRef = useRef<number | null>(null);

  // Hydrate Cloudflare & Home City defaults from server .env; prompt on first run if missing
  useEffect(() => {
    fetch('/api/cloudflare/config', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((cfg) => {
        if (!cfg) return;
        const tokenPresent = Boolean(cfg.hasServerToken);
        const cityPresent = Boolean(cfg.hasHomeCity && cfg.homeCity);
        setHasServerToken(tokenPresent);
        setHasHomeCity(cityPresent);

        const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        const hydratedCity: HomeLocation = cityPresent
          ? cfg.homeCity
          : { name: '', lat: Number.NaN, lng: Number.NaN, timeZone: browserTz };

        if (cityPresent) {
          setHomeCity(cfg.homeCity);
        }

        setCfParams((prev) => ({
          ...prev,
          zoneName: typeof cfg.defaultZoneName === 'string' ? cfg.defaultZoneName : prev.zoneName,
          accountId:
            typeof cfg.defaultAccountId === 'string' ? cfg.defaultAccountId : prev.accountId,
          homeCity: hydratedCity,
          saveAsDefault: !tokenPresent || !cityPresent,
        }));

        if (!tokenPresent || !cityPresent) {
          setFetchModalOpen(true);
        }
      })
      .catch(() => {
        // Static build without Vite middleware
      });
  }, []);

  // Auto-load public/logs.json (written by `npm run fetch-logs`) if available
  useEffect(() => {
    let cancelled = false;
    fetch('/logs.json', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((rows) => {
        if (cancelled || !Array.isArray(rows) || rows.length === 0) return;
        const processed = processCloudflareLogs(rows as RawCloudflareLog[]);
        if (processed.totalCount === 0) return;
        setDataset(processed);
        setFileName('logs.json (Cloudflare API)');
        setCurrentTimeMs(Math.min(processed.maxTime, processed.minTime + 2 * 60 * 60 * 1000));
      })
      .catch(() => {
        // Fall back silently to bundled log file
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Smooth requestAnimationFrame playback loop
  useEffect(() => {
    if (!isPlaying) {
      lastFrameRef.current = null;
      return;
    }

    let rafId = 0;
    const step = (now: number) => {
      if (lastFrameRef.current === null) {
        lastFrameRef.current = now;
      } else {
        const elapsedMs = now - lastFrameRef.current;
        if (elapsedMs >= 50) {
          const dtSec = Math.min(0.2, elapsedMs / 1000);
          const deltaMs = dtSec * speedMinutesPerSec * 60 * 1000;
          lastFrameRef.current = now;
          setCurrentTimeMs((prev) => {
            const next = prev + deltaMs;
            if (next >= dataset.maxTime) {
              return dataset.minTime; // loop cleanly over the 24h range
            }
            return next;
          });
        }
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, speedMinutesPerSec, dataset.minTime, dataset.maxTime]);

  // Keyboard shortcuts: Space to play/pause, ArrowLeft / ArrowRight to step 15 minutes
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (fetchModalOpen) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        setIsPlaying(false);
        setCurrentTimeMs((t) => Math.min(dataset.maxTime, t + 15 * 60 * 1000));
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        setIsPlaying(false);
        setCurrentTimeMs((t) => Math.max(dataset.minTime, t - 15 * 60 * 1000));
      } else if (e.code === 'Escape') {
        setSelectedCountry(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dataset.minTime, dataset.maxTime, fetchModalOpen]);

  const snapshot = useMemo(
    () =>
      computeTimeSnapshot(
        dataset,
        currentTimeMs,
        mode,
        windowMinutes * 60 * 1000,
        Math.min(18 * 60 * 1000, Math.max(6 * 60 * 1000, (windowMinutes * 60 * 1000) / 4))
      ),
    [dataset, currentTimeMs, mode, windowMinutes]
  );

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((prev) => {
      if (!prev && currentTimeMs >= dataset.maxTime) {
        setCurrentTimeMs(dataset.minTime);
      }
      return !prev;
    });
  }, [currentTimeMs, dataset.minTime, dataset.maxTime]);

  const handleSeek = useCallback((timeMs: number) => {
    setCurrentTimeMs(timeMs);
  }, []);

  const handleReset = useCallback(() => {
    setCurrentTimeMs(dataset.minTime);
    setIsPlaying(false);
  }, [dataset.minTime]);

  const handleJumpToEnd = useCallback(() => {
    setMode('cumulative');
    setCurrentTimeMs(dataset.maxTime);
    setIsPlaying(false);
  }, [dataset.maxTime]);

  const handleFetchCloudflare = useCallback(async (params: CloudflareFetchParams) => {
    setCfParams(params);
    setIsFetching(true);
    setFetchError(null);
    setUploadError(null);

    try {
      const res = await fetch('/api/cloudflare/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });

      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = payload?.error || `Request failed (${res.status})`;
        setFetchError(msg);
        if (!fetchModalOpen) setUploadError(msg);
        return;
      }

      // Apply updated home city immediately in the UI
      if (
        params.homeCity?.name &&
        Number.isFinite(params.homeCity.lat) &&
        Number.isFinite(params.homeCity.lng)
      ) {
        setHomeCity(params.homeCity);
      }

      // Sync hydrated server defaults if saved to .env (and clear in-memory token input if persisted)
      if (payload?.config) {
        setHasServerToken(Boolean(payload.config.hasServerToken));
        setHasHomeCity(Boolean(payload.config.hasHomeCity));
        if (payload.config.hasHomeCity && payload.config.homeCity) {
          setHomeCity(payload.config.homeCity);
        }
        setCfParams((prev) => ({
          ...prev,
          zoneName: payload.config.defaultZoneName || prev.zoneName,
          accountId: payload.config.defaultAccountId || prev.accountId,
          homeCity: payload.config.homeCity || prev.homeCity,
          token: payload.savedDefaults ? '' : prev.token,
          saveAsDefault: false,
        }));
      }

      const records: RawCloudflareLog[] = Array.isArray(payload?.records) ? payload.records : [];
      if (records.length === 0) {
        const msg = 'Query succeeded, but 0 matching records were returned for those filters.';
        setFetchError(msg);
        if (!fetchModalOpen) setUploadError(msg);
        return;
      }

      const processed = processCloudflareLogs(records);
      const statusLabel =
        params.statusOp === 'all'
          ? 'all statuses'
          : `${params.statusOp === 'neq' ? '!=' : params.statusOp === 'geq' ? '>=' : params.statusOp === 'leq' ? '<=' : '=='} ${params.statusCode}`;

      setDataset(processed);
      setFileName(`${params.zoneName} · ${params.hours}h (${statusLabel})`);
      setSelectedCountry(null);
      setCurrentTimeMs(Math.min(processed.maxTime, processed.minTime + 2 * 60 * 60 * 1000));
      setIsPlaying(true);
      setFetchModalOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to reach local Cloudflare API middleware.';
      setFetchError(msg);
      if (!fetchModalOpen) setUploadError(msg);
    } finally {
      setIsFetching(false);
    }
  }, [fetchModalOpen]);

  const handleUploadFile = useCallback((file: File) => {
    setUploadError(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const rows: RawCloudflareLog[] = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.data)
            ? parsed.data
            : [];
        if (rows.length === 0) {
          setUploadError('JSON file must be an array of Cloudflare log objects with datetime and clientCountryName.');
          return;
        }
        const processed = processCloudflareLogs(rows);
        if (processed.totalCount === 0) {
          setUploadError('No valid rows containing a parseable datetime field were found.');
          return;
        }
        setDataset(processed);
        setFileName(file.name);
        setSelectedCountry(null);
        setCurrentTimeMs(processed.minTime);
        setIsPlaying(true);
      } catch {
        setUploadError('Failed to parse JSON file.');
      }
    };
    reader.readAsText(file);
  }, []);

  return (
    <div className="app-shell">
      {/* Subtle radial starfield / space backdrop */}
      <div className="space-backdrop" aria-hidden="true" />

      {/* 3D Interactive Globe */}
      <GlobeView
        snapshot={snapshot}
        currentTimeMs={currentTimeMs}
        homeCity={homeCity}
        selectedCountry={selectedCountry}
        onSelectCountry={setSelectedCountry}
        autoRotate={autoRotate}
        onAutoRotateChange={setAutoRotate}
        dayNight={dayNight}
        showLabels={showLabels}
        showPulses={showPulses}
      />

      {/* Upload error toast */}
      {uploadError && (
        <div className="error-toast glass-panel" role="alert">
          <span>{uploadError}</span>
          <button type="button" onClick={() => setUploadError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {/* Left HUD: Country Breakdown & Display Toggles */}
      <SidebarPanel
        dataset={dataset}
        snapshot={snapshot}
        homeCityName={homeCity.name}
        fileName={fileName}
        mode={mode}
        selectedCountry={selectedCountry}
        collapsed={sidebarCollapsed}
        autoRotate={autoRotate}
        dayNight={dayNight}
        showLabels={showLabels}
        showPulses={showPulses}
        isFetching={isFetching}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        onSelectCountry={setSelectedCountry}
        onToggleAutoRotate={() => setAutoRotate((r) => !r)}
        onToggleDayNight={() => setDayNight((d) => !d)}
        onToggleLabels={() => setShowLabels((l) => !l)}
        onTogglePulses={() => setShowPulses((p) => !p)}
        onOpenFetchModal={() => {
          setFetchError(null);
          setFetchModalOpen(true);
        }}
        onQuickRefresh={() => {
          if (!hasServerToken || !cfParams.zoneName.trim()) {
            setFetchError(null);
            setFetchModalOpen(true);
            return;
          }
          handleFetchCloudflare(cfParams);
        }}
        onUploadFile={handleUploadFile}
      />

      {/* Cloudflare Live Fetch Parameters Modal */}
      <CloudflareFetchModal
        open={fetchModalOpen}
        params={cfParams}
        hasServerToken={hasServerToken}
        hasHomeCity={hasHomeCity}
        isFetching={isFetching}
        error={fetchError}
        onClose={() => setFetchModalOpen(false)}
        onSubmit={handleFetchCloudflare}
      />

      {/* Bottom HUD: Playback & 24h Activity Histogram Scrubber */}
      <TimelinePanel
        dataset={dataset}
        snapshot={snapshot}
        homeCity={homeCity}
        currentTimeMs={currentTimeMs}
        isPlaying={isPlaying}
        speedMinutesPerSec={speedMinutesPerSec}
        mode={mode}
        windowMinutes={windowMinutes}
        selectedCountry={selectedCountry}
        onTogglePlay={handleTogglePlay}
        onSeek={handleSeek}
        onReset={handleReset}
        onJumpToEnd={handleJumpToEnd}
        onSpeedChange={setSpeedMinutesPerSec}
        onModeChange={setMode}
        onWindowMinutesChange={setWindowMinutes}
      />
    </div>
  );
};

export default App;
