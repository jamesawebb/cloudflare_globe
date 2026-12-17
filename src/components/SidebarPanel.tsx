import React, { useRef } from 'react';
import {
  Globe2,
  Upload,
  CloudDownload,
  RefreshCw,
  Eye,
  EyeOff,
  Radio,
  RotateCw,
  Sun,
  Moon,
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react';
import { ProcessedDataset, SnapshotResult, TimeMode } from '../data/logProcessor';
import { intensityToColor } from './GlobeView';

interface SidebarPanelProps {
  dataset: ProcessedDataset;
  snapshot: SnapshotResult;
  homeCityName: string;
  fileName: string;
  mode: TimeMode;
  selectedCountry: string | null;
  collapsed: boolean;
  autoRotate: boolean;
  dayNight: boolean;
  showLabels: boolean;
  showPulses: boolean;
  isFetching: boolean;
  onToggleCollapse: () => void;
  onSelectCountry: (code: string | null) => void;
  onToggleAutoRotate: () => void;
  onToggleDayNight: () => void;
  onToggleLabels: () => void;
  onTogglePulses: () => void;
  onOpenFetchModal: () => void;
  onQuickRefresh: () => void;
  onUploadFile: (file: File) => void;
}

export const SidebarPanel: React.FC<SidebarPanelProps> = ({
  dataset,
  snapshot,
  homeCityName,
  fileName,
  mode,
  selectedCountry,
  collapsed,
  autoRotate,
  dayNight,
  showLabels,
  showPulses,
  isFetching,
  onToggleCollapse,
  onSelectCountry,
  onToggleAutoRotate,
  onToggleDayNight,
  onToggleLabels,
  onTogglePulses,
  onOpenFetchModal,
  onQuickRefresh,
  onUploadFile,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeCountriesCount = snapshot.countries.filter((c) => c.count > 0).length;
  const topCountry = snapshot.countries.find((c) => c.count > 0);
  const maxActiveCount = topCountry?.count ?? 1;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadFile(file);
      e.target.value = '';
    }
  };

  if (collapsed) {
    return (
      <button
        type="button"
        className="sidebar-expand-btn glass-panel"
        onClick={onToggleCollapse}
        title="Show country breakdown"
      >
        <ChevronRight size={16} />
        <span>Countries ({activeCountriesCount})</span>
      </button>
    );
  }

  return (
    <aside className="sidebar-panel glass-panel">
      <div className="sidebar-header">
        <div className="brand-row">
          <div className="brand-icon">
            <Globe2 size={18} />
          </div>
          <div>
            <h1>Cloudflare DNS Failures</h1>
            <p className="file-subtitle" title={fileName}>
              {fileName}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="icon-btn subtle"
          onClick={onToggleCollapse}
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
        >
          <ChevronLeft size={16} />
        </button>
      </div>

      {/* KPI Cards */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <span className="kpi-label">
            {mode === 'cumulative' ? 'Requests So Far' : 'In Active Window'}
          </span>
          <strong className="kpi-value">{snapshot.activeTotal.toLocaleString()}</strong>
          <span className="kpi-sub">of {dataset.totalCount.toLocaleString()} total</span>
        </div>
        <div className="kpi-card">
          <span className="kpi-label">Active Countries</span>
          <strong className="kpi-value">{activeCountriesCount}</strong>
          <span className="kpi-sub">of {dataset.countries.length} observed</span>
        </div>
      </div>

      {/* Globe Display Toggles */}
      <div className="toggles-row">
        <button
          type="button"
          className={`toggle-chip ${autoRotate ? 'active' : ''}`}
          onClick={onToggleAutoRotate}
          title={`Toggle slow rotation centred on ${homeCityName}`}
        >
          <RotateCw size={13} />
          <span>Home Orbit</span>
        </button>
        <button
          type="button"
          className={`toggle-chip ${dayNight ? 'active' : ''}`}
          onClick={onToggleDayNight}
          title="Toggle solar day/night lighting"
        >
          {dayNight ? <Sun size={13} /> : <Moon size={13} />}
          <span>Day / Night</span>
        </button>
        <button
          type="button"
          className={`toggle-chip ${showPulses ? 'active' : ''}`}
          onClick={onTogglePulses}
          title="Toggle live pulse rings"
        >
          <Radio size={13} />
          <span>Pulses</span>
        </button>
        <button
          type="button"
          className={`toggle-chip ${showLabels ? 'active' : ''}`}
          onClick={onToggleLabels}
          title="Toggle country labels"
        >
          {showLabels ? <Eye size={13} /> : <EyeOff size={13} />}
          <span>Labels</span>
        </button>
      </div>

      {/* Selected Country Filter Pill */}
      {selectedCountry && (
        <div className="selected-banner">
          <span>
            Focused: <strong>{snapshot.byCode[selectedCountry]?.name ?? selectedCountry}</strong> (
            {selectedCountry})
          </span>
          <button
            type="button"
            className="clear-btn"
            onClick={() => onSelectCountry(null)}
            aria-label="Clear selected country"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Ranked Country List */}
      <div className="country-list-header">
        <span>Country</span>
        <span>Requests</span>
      </div>

      <div className="country-list">
        {snapshot.countries.map((c) => {
          const isSelected = c.code === selectedCountry;
          const barWidth = c.count > 0 ? Math.max(4, (c.count / maxActiveCount) * 100) : 0;
          const color = c.count > 0 ? intensityToColor(c.intensity) : '#334155';

          return (
            <button
              key={c.code}
              type="button"
              className={`country-row ${isSelected ? 'selected' : ''} ${c.count === 0 ? 'inactive' : ''}`}
              onClick={() => onSelectCountry(isSelected ? null : c.code)}
            >
              <div className="country-row-top">
                <div className="country-identity">
                  <span
                    className="country-dot"
                    style={{
                      backgroundColor: color,
                      boxShadow: c.recentCount > 0 ? `0 0 8px ${color}` : 'none',
                    }}
                  />
                  <span className="country-code">{c.code}</span>
                  <span className="country-name">{c.name}</span>
                </div>
                <div className="country-counts">
                  <span className="count-active">{c.count.toLocaleString()}</span>
                  <span className="count-total">/ {c.total24h.toLocaleString()}</span>
                </div>
              </div>
              <div className="country-bar-track">
                <div
                  className="country-bar-fill"
                  style={{
                    width: `${barWidth}%`,
                    backgroundColor: color,
                  }}
                />
              </div>
            </button>
          );
        })}
      </div>

      {/* Heat Legend + Upload Other Logs */}
      <div className="sidebar-footer">
        <div className="legend">
          <span>Low</span>
          <div className="legend-bar" />
          <span>High</span>
        </div>

        <div className="footer-actions">
          <button
            type="button"
            className="fetch-btn"
            onClick={onOpenFetchModal}
            disabled={isFetching}
            title="Configure parameters and pull latest logs from Cloudflare"
          >
            <CloudDownload size={14} />
            <span>{isFetching ? 'Fetching…' : 'Fetch Cloudflare'}</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onQuickRefresh}
            disabled={isFetching}
            title="Quick refresh with current Cloudflare parameters"
            aria-label="Quick refresh Cloudflare logs"
          >
            <RefreshCw size={14} className={isFetching ? 'spin' : ''} />
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleFileChange}
          style={{ display: 'none' }}
        />
        <button
          type="button"
          className="upload-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          <Upload size={14} />
          <span>Load Local JSON</span>
        </button>
      </div>
    </aside>
  );
};
