import React, { useEffect, useState } from 'react';
import {
  CloudDownload,
  ExternalLink,
  Info,
  Loader2,
  MapPin,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { HomeLocation } from '../data/solar';

export type StatusOp = 'neq' | 'geq' | 'eq' | 'leq' | 'all';

export interface CloudflareFetchParams {
  zoneName: string;
  accountId: string;
  hours: number;
  limit: number;
  statusOp: StatusOp;
  statusCode: number;
  host: string;
  countries: string;
  token: string;
  saveAsDefault: boolean;
  homeCity: HomeLocation;
}

interface GeocodeSuggestion {
  name: string;
  label: string;
  lat: number;
  lng: number;
  timeZone: string;
}

interface CloudflareFetchModalProps {
  open: boolean;
  params: CloudflareFetchParams;
  hasServerToken: boolean;
  hasHomeCity: boolean;
  isFetching: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (params: CloudflareFetchParams) => void;
}

const CREATE_TOKEN_DOCS_URL =
  'https://developers.cloudflare.com/fundamentals/api/get-started/create-token/';
const FIND_IDS_DOCS_URL =
  'https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/';

const HOUR_PRESETS = [
  { label: '6h', value: 6 },
  { label: '12h', value: 12 },
  { label: '24h', value: 24 },
  { label: '48h', value: 48 },
  { label: '72h', value: 72 },
  { label: '7d', value: 168 },
];

const LIMIT_PRESETS = [500, 1000, 2000, 5000];

const STATUS_PRESETS: Array<{ label: string; op: StatusOp; code: number }> = [
  { label: '!= 200', op: 'neq', code: 200 },
  { label: '>= 400', op: 'geq', code: 400 },
  { label: '== 403', op: 'eq', code: 403 },
  { label: '>= 500', op: 'geq', code: 500 },
  { label: 'All', op: 'all', code: 200 },
];

export const CloudflareFetchModal: React.FC<CloudflareFetchModalProps> = ({
  open,
  params,
  hasServerToken,
  hasHomeCity,
  isFetching,
  error,
  onClose,
  onSubmit,
}) => {
  const [draft, setDraft] = useState<CloudflareFetchParams>(params);
  const [isLookingUp, setIsLookingUp] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([]);

  const needsInitialSetup = !hasServerToken || !hasHomeCity;

  useEffect(() => {
    if (open) {
      setDraft({
        ...params,
        homeCity: { ...params.homeCity },
        saveAsDefault: needsInitialSetup ? true : params.saveAsDefault,
      });
      setSuggestions([]);
      setLookupError(null);
    }
  }, [open, params, needsInitialSetup]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isFetching) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isFetching, onClose]);

  if (!open) return null;

  const handleLookupCity = async () => {
    const q = draft.homeCity.name.trim();
    if (!q) return;
    setIsLookingUp(true);
    setLookupError(null);
    setSuggestions([]);

    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setLookupError(data?.error || `Lookup failed (${res.status})`);
        return;
      }
      const results: GeocodeSuggestion[] = Array.isArray(data?.results) ? data.results : [];
      if (results.length === 0) {
        setLookupError(`No matches found for "${q}". You can enter latitude & longitude manually.`);
        return;
      }
      if (results.length === 1) {
        const hit = results[0];
        setDraft((d) => ({
          ...d,
          homeCity: {
            name: d.homeCity.name.trim() || hit.name,
            lat: hit.lat,
            lng: hit.lng,
            timeZone: hit.timeZone,
          },
        }));
      } else {
        setSuggestions(results);
      }
    } catch {
      setLookupError('City lookup unavailable - enter coordinates manually below.');
    } finally {
      setIsLookingUp(false);
    }
  };

  const applySuggestion = (hit: GeocodeSuggestion) => {
    setDraft((d) => ({
      ...d,
      homeCity: {
        name: hit.name,
        lat: hit.lat,
        lng: hit.lng,
        timeZone: hit.timeZone,
      },
    }));
    setSuggestions([]);
    setLookupError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit(draft);
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isFetching) onClose();
      }}
    >
      <div
        className="modal-card glass-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cf-modal-title"
      >
        <div className="modal-header">
          <div className="modal-title-row">
            <div className="brand-icon">
              <CloudDownload size={17} />
            </div>
            <div>
              <h2 id="cf-modal-title">Cloudflare & Home City</h2>
              <p className="modal-subtitle">Query httpRequestsAdaptive via GraphQL</p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn subtle"
            onClick={onClose}
            disabled={isFetching}
            aria-label="Close modal"
          >
            <X size={16} />
          </button>
        </div>

        {needsInitialSetup && (
          <div className="setup-banner">
            <Info size={15} className="setup-banner-icon" />
            <div>
              <strong>First-time setup:</strong> Configure your{' '}
              {!hasHomeCity && !hasServerToken
                ? 'Home City and Cloudflare credentials'
                : !hasHomeCity
                  ? 'Home City'
                  : 'Cloudflare API token'}{' '}
              below. Once verified, they will be saved to <code>.env</code> as defaults.
            </div>
          </div>
        )}

        <form className="modal-form" onSubmit={handleSubmit}>
          {/* Home City (Destination hub for arcs, orbit & local solar time) */}
          <div className="form-field">
            <div className="field-label-row">
              <label htmlFor="cf-home-city">
                <MapPin size={12} style={{ display: 'inline', verticalAlign: '-1px', marginRight: 4 }} />
                Home City (arc destination & local time)
              </label>
              {hasHomeCity && (
                <span className="server-token-badge">
                  <ShieldCheck size={12} />
                  <span>Saved in .env</span>
                </span>
              )}
            </div>
            <div className="city-lookup-row">
              <input
                id="cf-home-city"
                type="text"
                value={draft.homeCity.name}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    homeCity: { ...d.homeCity, name: e.target.value },
                  }))
                }
                placeholder="e.g. Hornsby, NSW or London, UK"
                required
              />
              <button
                type="button"
                className="lookup-btn"
                onClick={handleLookupCity}
                disabled={isLookingUp || !draft.homeCity.name.trim()}
                title="Look up coordinates & timezone"
              >
                {isLookingUp ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
                <span>Lookup</span>
              </button>
            </div>

            {suggestions.length > 0 && (
              <div className="city-suggestions" role="listbox" aria-label="Matching cities">
                {suggestions.map((hit, idx) => (
                  <button
                    key={`${hit.label}-${idx}`}
                    type="button"
                    className="city-suggestion-item"
                    onClick={() => applySuggestion(hit)}
                  >
                    <span className="city-suggestion-label">{hit.label}</span>
                    <span className="city-suggestion-coords">
                      {hit.lat}, {hit.lng} · {hit.timeZone}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {lookupError && <span className="field-hint error-hint">{lookupError}</span>}

            <div className="three-col-fields">
              <input
                type="number"
                step="0.0001"
                min={-90}
                max={90}
                value={Number.isFinite(draft.homeCity.lat) ? draft.homeCity.lat : ''}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    homeCity: { ...d.homeCity, lat: Number(e.target.value) },
                  }))
                }
                placeholder="Lat"
                aria-label="Home city latitude"
                required
              />
              <input
                type="number"
                step="0.0001"
                min={-180}
                max={180}
                value={Number.isFinite(draft.homeCity.lng) ? draft.homeCity.lng : ''}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    homeCity: { ...d.homeCity, lng: Number(e.target.value) },
                  }))
                }
                placeholder="Lng"
                aria-label="Home city longitude"
                required
              />
              <input
                type="text"
                value={draft.homeCity.timeZone}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    homeCity: { ...d.homeCity, timeZone: e.target.value },
                  }))
                }
                placeholder="Timezone (IANA)"
                aria-label="Home city timezone"
              />
            </div>
          </div>

          <hr className="modal-divider" />

          {/* API Token */}
          <div className="form-field">
            <div className="field-label-row">
              <label htmlFor="cf-token">
                API Token {hasServerToken ? '(optional override)' : '(required)'}
              </label>
              <div className="label-meta-group">
                {hasServerToken && (
                  <span className="server-token-badge">
                    <ShieldCheck size={12} />
                    <span>Saved in .env</span>
                  </span>
                )}
                <a
                  href={CREATE_TOKEN_DOCS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="docs-link"
                >
                  <span>Create token docs</span>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>
            <input
              id="cf-token"
              type="password"
              value={draft.token}
              onChange={(e) => setDraft((d) => ({ ...d, token: e.target.value }))}
              placeholder={
                hasServerToken
                  ? 'Leave blank to use saved .env token'
                  : 'Paste read-only Cloudflare API token'
              }
              required={!hasServerToken}
              autoComplete="off"
            />
            <span className="field-hint">
              Required permissions: <code>Zone → Zone: Read</code> and{' '}
              <code>Zone → Analytics: Read</code>.
            </span>
          </div>

          {/* Account ID & Zone Name */}
          <div className="two-col-fields">
            <div className="form-field">
              <div className="field-label-row">
                <label htmlFor="cf-account">Account ID</label>
                <a
                  href={FIND_IDS_DOCS_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="docs-link"
                >
                  <span>Find ID</span>
                  <ExternalLink size={11} />
                </a>
              </div>
              <input
                id="cf-account"
                type="text"
                value={draft.accountId}
                onChange={(e) => setDraft((d) => ({ ...d, accountId: e.target.value }))}
                placeholder="32-char Cloudflare Account ID"
                required={!hasServerToken}
              />
            </div>

            <div className="form-field">
              <label htmlFor="cf-zone">Zone Name</label>
              <input
                id="cf-zone"
                type="text"
                value={draft.zoneName}
                onChange={(e) => setDraft((d) => ({ ...d, zoneName: e.target.value }))}
                placeholder="example.com"
                required
              />
            </div>
          </div>

          {/* Save as Default Toggle */}
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.saveAsDefault}
              disabled={needsInitialSetup}
              onChange={(e) => setDraft((d) => ({ ...d, saveAsDefault: e.target.checked }))}
            />
            <span>Save Home City, token, Account ID & zone as default (.env)</span>
          </label>

          {/* Lookback Window (Hours) */}
          <div className="form-field">
            <div className="field-label-row">
              <label htmlFor="cf-hours">Lookback Window (hours)</label>
              <div className="preset-pills">
                {HOUR_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    className={draft.hours === p.value ? 'active' : ''}
                    onClick={() => setDraft((d) => ({ ...d, hours: p.value }))}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              id="cf-hours"
              type="number"
              min={1}
              max={168}
              value={draft.hours}
              onChange={(e) =>
                setDraft((d) => ({ ...d, hours: Math.max(1, Number(e.target.value) || 1) }))
              }
            />
          </div>

          {/* Max Records */}
          <div className="form-field">
            <div className="field-label-row">
              <label htmlFor="cf-limit">Max Records</label>
              <div className="preset-pills">
                {LIMIT_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={draft.limit === n ? 'active' : ''}
                    onClick={() => setDraft((d) => ({ ...d, limit: n }))}
                  >
                    {n.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>
            <input
              id="cf-limit"
              type="number"
              min={1}
              max={10000}
              value={draft.limit}
              onChange={(e) =>
                setDraft((d) => ({ ...d, limit: Math.max(1, Number(e.target.value) || 1) }))
              }
            />
          </div>

          {/* Status Filter */}
          <div className="form-field">
            <div className="field-label-row">
              <label htmlFor="cf-status-op">Edge Response Status</label>
              <div className="preset-pills">
                {STATUS_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={
                      draft.statusOp === p.op && (p.op === 'all' || draft.statusCode === p.code)
                        ? 'active'
                        : ''
                    }
                    onClick={() => setDraft((d) => ({ ...d, statusOp: p.op, statusCode: p.code }))}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="inline-inputs">
              <select
                id="cf-status-op"
                value={draft.statusOp}
                onChange={(e) => setDraft((d) => ({ ...d, statusOp: e.target.value as StatusOp }))}
              >
                <option value="neq">!= (Not equal)</option>
                <option value="geq">&gt;= (At least)</option>
                <option value="eq">== (Equals)</option>
                <option value="leq">&lt;= (At most)</option>
                <option value="all">All status codes</option>
              </select>
              {draft.statusOp !== 'all' && (
                <input
                  type="number"
                  min={100}
                  max={599}
                  value={draft.statusCode}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, statusCode: Number(e.target.value) || 200 }))
                  }
                  aria-label="HTTP status code"
                />
              )}
            </div>
          </div>

          {/* Optional Host & Countries Filters */}
          <div className="two-col-fields">
            <div className="form-field">
              <label htmlFor="cf-host">Host (optional)</label>
              <input
                id="cf-host"
                type="text"
                value={draft.host}
                onChange={(e) => setDraft((d) => ({ ...d, host: e.target.value }))}
                placeholder="e.g. home.example.com"
              />
            </div>

            <div className="form-field">
              <label htmlFor="cf-countries">Countries (optional)</label>
              <input
                id="cf-countries"
                type="text"
                value={draft.countries}
                onChange={(e) => setDraft((d) => ({ ...d, countries: e.target.value }))}
                placeholder="e.g. AU, US, SG"
              />
            </div>
          </div>

          {error && (
            <div className="modal-error" role="alert">
              {error}
            </div>
          )}

          <div className="modal-actions">
            <button type="button" className="secondary-btn" onClick={onClose} disabled={isFetching}>
              Cancel
            </button>
            <button type="submit" className="primary-btn" disabled={isFetching}>
              {isFetching ? (
                <>
                  <Loader2 size={15} className="spin" />
                  <span>Fetching…</span>
                </>
              ) : (
                <>
                  <CloudDownload size={15} />
                  <span>{needsInitialSetup ? 'Save & Fetch Logs' : 'Fetch Logs'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
