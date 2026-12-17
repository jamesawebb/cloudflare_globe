import React, { useRef, useState } from 'react';
import { Play, Pause, RotateCcw, SkipForward, Sun, Sunrise, Moon } from 'lucide-react';
import {
  ProcessedDataset,
  SnapshotResult,
  TimeMode,
  formatUtcDate,
  formatUtcShort,
  formatUtcTime,
} from '../data/logProcessor';
import {
  HomeLocation,
  formatLocalTime,
  getDaylightPhaseAt,
  shortCityName,
} from '../data/solar';

interface TimelinePanelProps {
  dataset: ProcessedDataset;
  snapshot: SnapshotResult;
  homeCity: HomeLocation;
  currentTimeMs: number;
  isPlaying: boolean;
  speedMinutesPerSec: number;
  mode: TimeMode;
  windowMinutes: number;
  selectedCountry: string | null;
  onTogglePlay: () => void;
  onSeek: (timeMs: number) => void;
  onReset: () => void;
  onJumpToEnd: () => void;
  onSpeedChange: (speed: number) => void;
  onModeChange: (mode: TimeMode) => void;
  onWindowMinutesChange: (mins: number) => void;
}

const SPEED_OPTIONS = [
  { label: '15m/s', value: 15 },
  { label: '30m/s', value: 30 },
  { label: '1h/s', value: 60 },
  { label: '2h/s', value: 120 },
];

const WINDOW_OPTIONS = [
  { label: '15m', value: 15 },
  { label: '30m', value: 30 },
  { label: '1h', value: 60 },
  { label: '2h', value: 120 },
];

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  dataset,
  snapshot,
  homeCity,
  currentTimeMs,
  isPlaying,
  speedMinutesPerSec,
  mode,
  windowMinutes,
  selectedCountry,
  onTogglePlay,
  onSeek,
  onReset,
  onJumpToEnd,
  onSpeedChange,
  onModeChange,
  onWindowMinutesChange,
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{ xPct: number; timeMs: number; count: number } | null>(null);

  const { minTime, maxTime, buckets, maxBucketCount } = dataset;
  const span = Math.max(maxTime - minTime, 1);
  const homePhase = getDaylightPhaseAt(homeCity.lat, homeCity.lng, currentTimeMs);
  const homeTimeStr = formatLocalTime(currentTimeMs, homeCity.timeZone);
  const homeShort = shortCityName(homeCity.name);

  const clampRatio = (r: number) => Math.max(0, Math.min(1, r));
  const playheadPct = clampRatio((currentTimeMs - minTime) / span) * 100;
  const windowStartPct = clampRatio((snapshot.windowStartMs - minTime) / span) * 100;

  const clientXToTime = (clientX: number): { timeMs: number; ratio: number } => {
    const rect = chartRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { timeMs: currentTimeMs, ratio: 0 };
    const ratio = clampRatio((clientX - rect.left) / rect.width);
    return { timeMs: minTime + ratio * span, ratio };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDragging(true);
    const { timeMs } = clientXToTime(e.clientX);
    onSeek(timeMs);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { timeMs, ratio } = clientXToTime(e.clientX);
    const bucketIdx = Math.min(buckets.length - 1, Math.max(0, Math.floor(ratio * buckets.length)));
    const bucket = buckets[bucketIdx];
    const count = selectedCountry
      ? (bucket?.byCountry[selectedCountry] ?? 0)
      : (bucket?.total ?? 0);
    setHoverInfo({ xPct: ratio * 100, timeMs, count });

    if (isDragging) {
      onSeek(timeMs);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDragging) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setIsDragging(false);
    }
  };

  // Compute max for chart scaling (either total or selected country)
  const chartMax = selectedCountry
    ? Math.max(1, ...buckets.map((b) => b.byCountry[selectedCountry] ?? 0))
    : maxBucketCount;

  // Generate 7 evenly spaced tick labels along the timeline (include date when span > 26h)
  const isMultiDay = span > 26 * 3600 * 1000;
  const ticks = Array.from({ length: 7 }, (_, i) => {
    const ratio = i / 6;
    const ms = minTime + ratio * span;
    const iso = new Date(ms).toISOString();
    const label = isMultiDay ? `${iso.slice(5, 10)} ${iso.slice(11, 16)}` : formatUtcShort(ms);
    return { ratio: ratio * 100, label };
  });

  return (
    <div className="timeline-panel glass-panel">
      <div className="timeline-top-row">
        <div className="transport-controls">
          <button
            type="button"
            className="icon-btn"
            onClick={onReset}
            title="Reset to start"
            aria-label="Reset to start"
          >
            <RotateCcw size={15} />
          </button>

          <button
            type="button"
            className="play-btn"
            onClick={onTogglePlay}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <Pause size={16} /> : <Play size={16} />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onJumpToEnd}
            title="Jump to end (full 24h)"
            aria-label="Jump to end"
          >
            <SkipForward size={15} />
          </button>
        </div>

        <div className="clock-readout">
          <span className="clock-date">{formatUtcDate(currentTimeMs)}</span>
          <span className="clock-time">{formatUtcTime(currentTimeMs)}</span>
          <span
            className={`sydney-solar-pill ${homePhase}`}
            title={`Local time in ${homeCity.name} (${homePhase}, ${homeCity.timeZone})`}
          >
            {homePhase === 'day' ? (
              <Sun size={12} />
            ) : homePhase === 'twilight' ? (
              <Sunrise size={12} />
            ) : (
              <Moon size={12} />
            )}
            <span>
              {homeShort} {homeTimeStr}
            </span>
          </span>
          <span className="clock-window-tag">
            {mode === 'cumulative'
              ? `Cumulative · ${snapshot.activeTotal.toLocaleString()} reqs`
              : `Last ${windowMinutes >= 60 ? `${windowMinutes / 60}h` : `${windowMinutes}m`} · ${snapshot.activeTotal.toLocaleString()} reqs`}
          </span>
        </div>

        <div className="mode-controls">
          <div className="segmented-control" role="group" aria-label="Time aggregation mode">
            <button
              type="button"
              className={mode === 'window' ? 'active' : ''}
              onClick={() => onModeChange('window')}
            >
              Sliding Window
            </button>
            <button
              type="button"
              className={mode === 'cumulative' ? 'active' : ''}
              onClick={() => onModeChange('cumulative')}
            >
              Cumulative
            </button>
          </div>

          {mode === 'window' && (
            <div className="segmented-control compact" role="group" aria-label="Window duration">
              {WINDOW_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={windowMinutes === opt.value ? 'active' : ''}
                  onClick={() => onWindowMinutesChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="segmented-control compact" role="group" aria-label="Playback speed">
            {SPEED_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={speedMinutesPerSec === opt.value ? 'active' : ''}
                onClick={() => onSpeedChange(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Interactive 24h Bar Chart Scrubber */}
      <div
        ref={chartRef}
        className="timeline-chart"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setHoverInfo(null)}
        role="slider"
        aria-label="Timeline scrubber"
        aria-valuemin={minTime}
        aria-valuemax={maxTime}
        aria-valuenow={currentTimeMs}
        tabIndex={0}
      >
        {/* Active window highlight band */}
        <div
          className="window-band"
          style={{
            left: `${windowStartPct}%`,
            width: `${Math.max(0.4, playheadPct - windowStartPct)}%`,
          }}
        />

        {/* Histogram bars */}
        <svg className="bars-svg" viewBox={`0 0 ${buckets.length} 44`} preserveAspectRatio="none">
          {buckets.map((bucket, idx) => {
            const val = selectedCountry
              ? (bucket.byCountry[selectedCountry] ?? 0)
              : bucket.total;
            const h = val > 0 ? Math.max(2, (val / chartMax) * 40) : 0;
            const inWindow =
              bucket.endMs >= snapshot.windowStartMs && bucket.startMs <= snapshot.windowEndMs;
            return (
              <rect
                key={idx}
                x={idx + 0.12}
                y={44 - h}
                width={0.76}
                height={h}
                rx={0.25}
                fill={
                  inWindow
                    ? selectedCountry
                      ? '#38bdf8'
                      : '#f97316'
                    : 'rgba(148, 163, 184, 0.28)'
                }
              />
            );
          })}
        </svg>

        {/* Playhead needle */}
        <div className="playhead-line" style={{ left: `${playheadPct}%` }}>
          <div className="playhead-handle" />
        </div>

        {/* Hover preview tooltip */}
        {hoverInfo && (
          <div
            className="chart-hover-tip"
            style={{
              left: `${Math.min(92, Math.max(8, hoverInfo.xPct))}%`,
            }}
          >
            {formatUtcShort(hoverInfo.timeMs)} UTC · {hoverInfo.count} req
            {hoverInfo.count === 1 ? '' : 's'}
            {selectedCountry ? ` (${selectedCountry})` : ''}
          </div>
        )}
      </div>

      <div className="timeline-ticks">
        {ticks.map((t, idx) => (
          <span key={idx}>{t.label}</span>
        ))}
      </div>
    </div>
  );
};
