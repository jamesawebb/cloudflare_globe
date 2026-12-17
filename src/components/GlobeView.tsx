import React, { useEffect, useMemo, useRef, useState } from 'react';
import Globe, { GlobeMethods } from 'react-globe.gl';
import * as THREE from 'three';
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import countriesAtlas from 'world-atlas/countries-110m.json';
import { NUMERIC_ID_TO_CODE } from '../data/countries';
import { SnapshotResult } from '../data/logProcessor';
import {
  HomeLocation,
  getSubsolarPoint,
  latLngToUnitVector,
  shortCityName,
} from '../data/solar';

interface GlobeViewProps {
  snapshot: SnapshotResult;
  currentTimeMs: number;
  homeCity: HomeLocation;
  selectedCountry: string | null;
  onSelectCountry: (code: string | null) => void;
  autoRotate: boolean;
  onAutoRotateChange: (enabled: boolean) => void;
  dayNight: boolean;
  showLabels: boolean;
  showPulses: boolean;
}

interface CountryFeature {
  type: 'Feature';
  id?: string | number;
  properties: {
    name?: string;
    [key: string]: unknown;
  };
  geometry: unknown;
}

interface ArcDatum {
  code: string;
  name: string;
  startLat: number;
  startLng: number;
  endLat: number;
  endLng: number;
  count: number;
  recentCount: number;
  total24h: number;
  share: number;
  intensity: number;
}

interface LabelDatum {
  lat: number;
  lng: number;
  text: string;
  size: number;
  color: string;
  code: string | null;
  isDestination?: boolean;
}

export function intensityToColor(t: number, alpha = 1): string {
  const clamped = Math.max(0, Math.min(1, t));
  // Gradient: sky-400 (#38bdf8) -> amber-400 (#fbbf24) -> orange-500 (#f97316) -> red-500 (#ef4444)
  let r: number;
  let g: number;
  let b: number;

  if (clamped < 0.35) {
    const k = clamped / 0.35;
    r = Math.round(56 + (251 - 56) * k);
    g = Math.round(189 + (191 - 189) * k);
    b = Math.round(248 + (36 - 248) * k);
  } else if (clamped < 0.7) {
    const k = (clamped - 0.35) / 0.35;
    r = Math.round(251 + (249 - 251) * k);
    g = Math.round(191 + (115 - 191) * k);
    b = Math.round(36 + (22 - 36) * k);
  } else {
    const k = (clamped - 0.7) / 0.3;
    r = Math.round(249 + (239 - 249) * k);
    g = Math.round(115 + (68 - 115) * k);
    b = Math.round(22 + (68 - 22) * k);
  }

  return alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alpha})` : `rgb(${r}, ${g}, ${b})`;
}

const OCEAN_VERTEX_SHADER = `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const OCEAN_FRAGMENT_SHADER = `
  uniform vec3 uSunDir;
  uniform float uDayNight;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    float ndotl = dot(N, L);
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

    // Night ocean palette (deep midnight navy with subtle rim)
    vec3 nightColor = mix(vec3(0.018, 0.043, 0.098), vec3(0.042, 0.095, 0.19), fresnel * 0.85);

    if (uDayNight < 0.5) {
      vec3 flatColor = mix(vec3(0.028, 0.075, 0.15), vec3(0.06, 0.14, 0.27), fresnel * 0.7);
      gl_FragColor = vec4(flatColor, 1.0);
      return;
    }

    // Day ocean palette (sunlit cobalt/cerulean ocean brightening toward subsolar zenith)
    float dayFactor = smoothstep(-0.12, 0.22, ndotl);
    float zenithBoost = pow(max(ndotl, 0.0), 0.75);
    vec3 dayColor = mix(vec3(0.045, 0.165, 0.32), vec3(0.11, 0.34, 0.58), zenithBoost);

    // Subtle ocean solar specular glint on the sunlit side
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 48.0) * smoothstep(0.0, 0.25, ndotl);
    dayColor += vec3(0.95, 0.92, 0.82) * spec * 0.28;

    // Warm golden-amber twilight band along the solar terminator
    float twilightBand = exp(-pow((ndotl + 0.015) / 0.11, 2.0));
    vec3 twilightTint = vec3(0.72, 0.34, 0.16);

    vec3 color = mix(nightColor, dayColor, dayFactor);
    color = mix(color, color + twilightTint * 0.38, twilightBand);

    // Subtle atmospheric horizon rim on the day side
    color += vec3(0.22, 0.62, 0.96) * fresnel * (0.08 + 0.22 * dayFactor);

    gl_FragColor = vec4(color, 1.0);
  }
`;

export const GlobeView: React.FC<GlobeViewProps> = ({
  snapshot,
  currentTimeMs,
  homeCity,
  selectedCountry,
  onSelectCountry,
  autoRotate,
  onAutoRotateChange,
  dayNight,
  showLabels,
  showPulses,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const globeRef = useRef<GlobeMethods | undefined>(undefined);
  const [dimensions, setDimensions] = useState({ width: window.innerWidth, height: window.innerHeight });
  const [hoveredPolygonCode, setHoveredPolygonCode] = useState<string | null>(null);

  // Refs for smooth sun lighting & AU-centered swaying orbit
  const sunLightRef = useRef<THREE.DirectionalLight | null>(null);
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const orbitPhaseRef = useRef<number>(0);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  // Extract GeoJSON features from bundled world-atlas TopoJSON
  const landPolygons = useMemo<CountryFeature[]>(() => {
    const topology = countriesAtlas as unknown as Topology<{
      countries: GeometryCollection;
    }>;
    const fc = feature(topology, topology.objects.countries);
    return (fc.features as unknown as CountryFeature[]).filter(
      (f) => f.properties?.name !== 'Antarctica'
    );
  }, []);

  // Custom Day/Night ocean shader material (works offline with zero external image dependencies)
  const globeMaterial = useMemo(() => {
    return new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.5, -0.35, -0.8).normalize() },
        uDayNight: { value: 1.0 },
      },
      vertexShader: OCEAN_VERTEX_SHADER,
      fragmentShader: OCEAN_FRAGMENT_SHADER,
    });
  }, []);

  // Track container dimensions smoothly
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      setDimensions({ width: el.clientWidth, height: el.clientHeight });
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const homeShortName = useMemo(() => shortCityName(homeCity.name), [homeCity.name]);

  // Configure initial camera position, OrbitControls, and custom Sun + Ambient lights
  useEffect(() => {
    const globe = globeRef.current;
    if (!globe) return;

    const initialLat = Math.max(-35, Math.min(35, homeCity.lat * 0.45));
    const initialLng = homeCity.lng - 8;
    globe.pointOfView({ lat: initialLat, lng: initialLng, altitude: 2.35 }, 0);
    const controls = globe.controls();
    if (controls) {
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.minDistance = 130;
      controls.maxDistance = 650;
      controls.autoRotate = false; // managed by our home-centred sway loop below
    }

    const ambient = new THREE.AmbientLight(0x476491, 0.75);
    const sun = new THREE.DirectionalLight(0xfff5e4, 3.1);
    sun.position.set(200, -140, -320);

    ambientLightRef.current = ambient;
    sunLightRef.current = sun;
    globe.lights([ambient, sun]);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync solar terminator (shader uniform + Three.js DirectionalLight) to currentTimeMs & dayNight toggle
  useEffect(() => {
    const subsolar = getSubsolarPoint(currentTimeMs);
    const dir = latLngToUnitVector(subsolar.lat, subsolar.lng);

    globeMaterial.uniforms.uSunDir.value.set(dir.x, dir.y, dir.z);
    globeMaterial.uniforms.uDayNight.value = dayNight ? 1.0 : 0.0;

    if (sunLightRef.current && ambientLightRef.current) {
      if (dayNight) {
        sunLightRef.current.position.set(dir.x * 420, dir.y * 420, dir.z * 420);
        sunLightRef.current.intensity = 3.1;
        ambientLightRef.current.intensity = 0.72;
        ambientLightRef.current.color.setHex(0x3b5885);
      } else {
        sunLightRef.current.intensity = 0.6;
        ambientLightRef.current.intensity = 2.6;
        ambientLightRef.current.color.setHex(0xffffff);
      }
    }
  }, [currentTimeMs, dayNight, globeMaterial]);

  // Pause slow AU-focused sway immediately when the user drags the globe
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onPointerDown = (e: PointerEvent) => {
      pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!pointerDownPosRef.current || !autoRotate) return;
      const dx = e.clientX - pointerDownPosRef.current.x;
      const dy = e.clientY - pointerDownPosRef.current.y;
      if (dx * dx + dy * dy > 36) {
        pointerDownPosRef.current = null;
        onAutoRotateChange(false);
      }
    };
    const onPointerUp = () => {
      pointerDownPosRef.current = null;
    };

    el.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      el.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [autoRotate, onAutoRotateChange]);

  // Slow home-centred swaying orbit: keeps the configured home city in frame while sweeping gently east/west
  useEffect(() => {
    if (!autoRotate) return;
    const globe = globeRef.current;
    if (!globe) return;

    let rafId = 0;
    let lastTs: number | null = null;
    const CENTER_LNG = homeCity.lng - 8;
    const CENTER_LAT = Math.max(-35, Math.min(35, homeCity.lat * 0.45));
    const LNG_AMPLITUDE = 44;
    const LAT_AMPLITUDE = 8;
    const CYCLE_SECONDS = 48;

    const tick = (now: number) => {
      if (lastTs !== null) {
        const dt = Math.min(0.1, (now - lastTs) / 1000);
        orbitPhaseRef.current += dt * ((Math.PI * 2) / CYCLE_SECONDS);

        const targetLng = CENTER_LNG + Math.sin(orbitPhaseRef.current) * LNG_AMPLITUDE;
        const targetLat = CENTER_LAT + Math.cos(orbitPhaseRef.current * 0.7) * LAT_AMPLITUDE;

        const currentPov = globe.pointOfView();
        // Smooth shortest-angle longitude interpolation so resuming Orbit eases gently without snapping
        let lngDiff = targetLng - currentPov.lng;
        while (lngDiff > 180) lngDiff -= 360;
        while (lngDiff < -180) lngDiff += 360;

        const lerpFactor = 1 - Math.exp(-dt * 2.2);
        const nextLat = currentPov.lat + (targetLat - currentPov.lat) * lerpFactor;
        const nextLng = currentPov.lng + lngDiff * lerpFactor;

        globe.pointOfView(
          {
            lat: nextLat,
            lng: nextLng,
            altitude: currentPov.altitude,
          },
          0
        );
      }
      lastTs = now;
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [autoRotate, homeCity.lat, homeCity.lng]);

  // Smoothly pan camera when a country is selected (and pause sway so it stays focused)
  useEffect(() => {
    if (!selectedCountry || !globeRef.current) return;
    const snap = snapshot.byCode[selectedCountry];
    if (!snap) return;
    onAutoRotateChange(false);
    globeRef.current.pointOfView({ lat: snap.lat, lng: snap.lng, altitude: 1.95 }, 850);
  }, [selectedCountry]); // intentionally only fly on selection change, not every tick

  const arcObjectsRef = useRef<Map<string, ArcDatum>>(new Map());
  const labelObjectsRef = useRef<Map<string, LabelDatum>>(new Map());
  const ringObjectsRef = useRef<
    Map<
      string,
      {
        lat: number;
        lng: number;
        code: string;
        recentCount: number;
        intensity: number;
        maxRadius: number;
        propagationSpeed: number;
        repeatPeriod: number;
      }
    >
  >(new Map());

  // Signature of visible counts + selection + destination so Three.js layer digests only when values change
  const activeSignature = useMemo(() => {
    const parts: string[] = [
      selectedCountry ?? '',
      `${homeCity.lat.toFixed(4)},${homeCity.lng.toFixed(4)}`,
    ];
    for (const c of snapshot.countries) {
      if (c.count > 0) parts.push(`${c.code}:${c.count}`);
    }
    return parts.join('|');
  }, [snapshot.countries, selectedCountry, homeCity.lat, homeCity.lng]);

  // Animated 3D arcs from each active source country to the configured home city
  const activeArcs = useMemo(() => {
    const map = arcObjectsRef.current;
    const list: ArcDatum[] = [];
    for (const c of snapshot.countries) {
      if (c.count <= 0) continue;
      let existing = map.get(c.code);
      if (!existing) {
        existing = {
          code: c.code,
          name: c.name,
          startLat: c.lat,
          startLng: c.lng,
          endLat: homeCity.lat,
          endLng: homeCity.lng,
          count: c.count,
          recentCount: c.recentCount,
          total24h: c.total24h,
          share: c.share,
          intensity: c.intensity,
        };
        map.set(c.code, existing);
      } else {
        existing.endLat = homeCity.lat;
        existing.endLng = homeCity.lng;
        existing.count = c.count;
        existing.recentCount = c.recentCount;
        existing.total24h = c.total24h;
        existing.share = c.share;
        existing.intensity = c.intensity;
      }
      list.push(existing);
    }
    return list;
  }, [activeSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  // Single low-profile destination beacon at the configured home city
  const destinationPoints = useMemo(
    () => [
      {
        name: homeCity.name,
        lat: homeCity.lat,
        lng: homeCity.lng,
        activeTotal: snapshot.activeTotal,
        recentTotal: snapshot.recentTotal,
      },
    ],
    [homeCity.name, homeCity.lat, homeCity.lng, snapshot.activeTotal, snapshot.recentTotal]
  );

  // Keep ring object references stable per country code so expanding ripple animations never reset mid-pulse
  const pulseKey = useMemo(() => {
    if (!showPulses) return '';
    return snapshot.countries
      .filter((c) => c.recentCount > 0)
      .map((c) => c.code)
      .sort()
      .join(',');
  }, [snapshot.countries, showPulses]);

  // Update dynamic ring parameters in-place without triggering a dataMapper teardown
  useEffect(() => {
    const map = ringObjectsRef.current;
    for (const c of snapshot.countries) {
      const existing = map.get(c.code);
      if (existing && c.recentCount > 0) {
        existing.recentCount = c.recentCount;
        existing.intensity = c.intensity;
        existing.maxRadius = Math.min(9, 2.4 + Math.log2(c.recentCount + 1) * 1.4);
        existing.propagationSpeed = 1.8 + Math.min(2.2, c.recentCount * 0.06);
        existing.repeatPeriod = Math.max(550, 1450 - c.recentCount * 22);
      }
    }
  }, [snapshot.countries]);

  const pulseRings = useMemo(() => {
    if (!showPulses) return [];
    const map = ringObjectsRef.current;
    const list: Array<{
      lat: number;
      lng: number;
      code: string;
      recentCount: number;
      intensity: number;
      maxRadius: number;
      propagationSpeed: number;
      repeatPeriod: number;
    }> = [];
    for (const c of snapshot.countries) {
      if (c.recentCount <= 0) continue;
      let existing = map.get(c.code);
      if (!existing) {
        existing = {
          lat: c.lat,
          lng: c.lng,
          code: c.code,
          recentCount: c.recentCount,
          intensity: c.intensity,
          maxRadius: Math.min(9, 2.4 + Math.log2(c.recentCount + 1) * 1.4),
          propagationSpeed: 1.8 + Math.min(2.2, c.recentCount * 0.06),
          repeatPeriod: Math.max(550, 1450 - c.recentCount * 22),
        };
        map.set(c.code, existing);
      }
      list.push(existing);
    }
    return list;
  }, [pulseKey, showPulses]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeLabels = useMemo(() => {
    if (!showLabels) return [];
    const map = labelObjectsRef.current;
    const list: LabelDatum[] = [];

    // Destination label at the configured home city
    let homeLbl = map.get('__HOME__');
    const homeLabelText = homeShortName.toUpperCase();
    if (!homeLbl) {
      homeLbl = {
        lat: homeCity.lat,
        lng: homeCity.lng,
        text: homeLabelText,
        size: 1.15,
        color: '#38bdf8',
        code: null,
        isDestination: true,
      };
      map.set('__HOME__', homeLbl);
    } else {
      homeLbl.lat = homeCity.lat;
      homeLbl.lng = homeCity.lng;
      homeLbl.text = homeLabelText;
    }
    list.push(homeLbl);

    for (const arc of activeArcs) {
      let lbl = map.get(arc.code);
      const isSelected = arc.code === selectedCountry;
      const text = `${arc.code} · ${arc.count}`;
      const size = isSelected ? 1.55 : 1.0 + arc.intensity * 0.35;
      const color = isSelected ? '#ffffff' : 'rgba(248, 250, 252, 0.92)';
      if (!lbl) {
        lbl = {
          lat: arc.startLat,
          lng: arc.startLng,
          text,
          size,
          color,
          code: arc.code,
        };
        map.set(arc.code, lbl);
      } else {
        lbl.text = text;
        lbl.size = size;
        lbl.color = color;
      }
      list.push(lbl);
    }
    return list;
  }, [activeArcs, selectedCountry, showLabels, homeCity.lat, homeCity.lng, homeShortName]);

  const getPolygonCode = (d: object): string | undefined => {
    const feat = d as CountryFeature;
    if (feat.id === undefined || feat.id === null) return undefined;
    const idStr = String(feat.id);
    return NUMERIC_ID_TO_CODE[idStr] ?? NUMERIC_ID_TO_CODE[idStr.padStart(3, '0')];
  };

  return (
    <div ref={containerRef} className="globe-container">
      <Globe
        ref={globeRef}
        width={dimensions.width}
        height={dimensions.height}
        backgroundColor="rgba(0,0,0,0)"
        globeMaterial={globeMaterial}
        showAtmosphere={true}
        atmosphereColor="#38bdf8"
        atmosphereAltitude={0.18}
        showGraticules={true}
        // 1. Country Landmass Polygons (choropleth tinting)
        polygonsData={landPolygons}
        polygonAltitude={(d) => {
          const code = getPolygonCode(d);
          const snap = code ? snapshot.byCode[code] : undefined;
          if (!snap || snap.count === 0) return 0.005;
          if (code === selectedCountry) return 0.032;
          return 0.01 + snap.intensity * 0.018;
        }}
        polygonCapColor={(d) => {
          const code = getPolygonCode(d);
          const snap = code ? snapshot.byCode[code] : undefined;
          if (snap && snap.count > 0) {
            const isHighlighted = code === selectedCountry || code === hoveredPolygonCode;
            return intensityToColor(snap.intensity, isHighlighted ? 0.72 : 0.42);
          }
          if (code && code === hoveredPolygonCode) {
            return 'rgba(56, 189, 248, 0.34)';
          }
          return dayNight ? 'rgba(52, 82, 114, 0.94)' : 'rgba(20, 35, 58, 0.92)';
        }}
        polygonSideColor={(d) => {
          const code = getPolygonCode(d);
          const snap = code ? snapshot.byCode[code] : undefined;
          if (snap && snap.count > 0) {
            return intensityToColor(snap.intensity, 0.25);
          }
          return 'rgba(15, 28, 48, 0.5)';
        }}
        polygonStrokeColor={(d) => {
          const code = getPolygonCode(d);
          const snap = code ? snapshot.byCode[code] : undefined;
          if (code === selectedCountry) return '#ffffff';
          if (snap && snap.count > 0) return intensityToColor(snap.intensity, 0.85);
          return 'rgba(56, 189, 248, 0.14)';
        }}
        polygonsTransitionDuration={140}
        onPolygonHover={(poly) => {
          setHoveredPolygonCode(poly ? getPolygonCode(poly) ?? null : null);
        }}
        onPolygonClick={(poly) => {
          const code = getPolygonCode(poly);
          if (code && snapshot.byCode[code]) {
            onSelectCountry(code === selectedCountry ? null : code);
          }
        }}
        polygonLabel={(d) => {
          const feat = d as CountryFeature;
          const code = getPolygonCode(d);
          const snap = code ? snapshot.byCode[code] : undefined;
          const title = snap ? `${snap.name} (${snap.code})` : (feat.properties?.name ?? 'Unknown');
          if (!snap || snap.count === 0) {
            return `<div class="globe-tooltip"><div class="gt-title">${title}</div><div class="gt-muted">No failed DNS requests in window</div></div>`;
          }
          const pct = (snap.share * 100).toFixed(1);
          return `
            <div class="globe-tooltip">
              <div class="gt-header">
                <span class="gt-code">${snap.code}</span>
                <span class="gt-title">${snap.name}</span>
              </div>
              <div class="gt-metric">${snap.count.toLocaleString()} <span>requests (${pct}%)</span></div>
              <div class="gt-sub">Total: ${snap.total24h.toLocaleString()}${snap.recentCount > 0 ? ` · +${snap.recentCount} recent` : ''}</div>
            </div>
          `;
        }}
        // 2. Animated 3D Arcs from each active source country to Sydney, Australia
        arcsData={activeArcs}
        arcStartLat={(d) => (d as ArcDatum).startLat}
        arcStartLng={(d) => (d as ArcDatum).startLng}
        arcEndLat={(d) => (d as ArcDatum).endLat}
        arcEndLng={(d) => (d as ArcDatum).endLng}
        arcAltitudeAutoScale={0.38}
        arcStroke={(d) => {
          const arc = d as ArcDatum;
          if (selectedCountry && arc.code !== selectedCountry) {
            return 0.25 + arc.intensity * 0.35;
          }
          return arc.code === selectedCountry ? 1.35 : 0.38 + arc.intensity * 0.95;
        }}
        arcColor={(d: object) => {
          const arc = d as ArcDatum;
          if (selectedCountry && arc.code !== selectedCountry) {
            return [intensityToColor(arc.intensity, 0.25), 'rgba(56, 189, 248, 0.18)'];
          }
          if (arc.code === selectedCountry) {
            return ['#ffffff', '#38bdf8'];
          }
          return [intensityToColor(arc.intensity, 0.92), 'rgba(56, 189, 248, 0.85)'];
        }}
        arcDashLength={0.45}
        arcDashGap={0.22}
        arcDashAnimateTime={2000}
        arcsTransitionDuration={300}
        onArcClick={(a) => {
          const arc = a as ArcDatum;
          onSelectCountry(arc.code === selectedCountry ? null : arc.code);
        }}
        arcLabel={(d) => {
          const arc = d as ArcDatum;
          const pct = (arc.share * 100).toFixed(1);
          return `
            <div class="globe-tooltip">
              <div class="gt-header">
                <span class="gt-code">${arc.code}</span>
                <span class="gt-title">${arc.name} → ${homeShortName}</span>
              </div>
              <div class="gt-metric">${arc.count.toLocaleString()} <span>requests (${pct}%)</span></div>
              <div class="gt-sub">Total: ${arc.total24h.toLocaleString()}${arc.recentCount > 0 ? ` · +${arc.recentCount} active pulse` : ''}</div>
            </div>
          `;
        }}
        // 3. Low-profile destination beacon at the configured home city
        pointsData={destinationPoints}
        pointLat="lat"
        pointLng="lng"
        pointAltitude={0.01}
        pointRadius={0.6}
        pointColor={() => '#38bdf8'}
        pointResolution={18}
        pointsTransitionDuration={0}
        pointLabel={(d) => {
          const dest = d as { name: string; activeTotal: number; recentTotal: number };
          return `
            <div class="globe-tooltip">
              <div class="gt-header">
                <span class="gt-code" style="background: rgba(56, 189, 248, 0.22); color: #7dd3fc;">HOME</span>
                <span class="gt-title">${dest.name}</span>
              </div>
              <div class="gt-metric">${dest.activeTotal.toLocaleString()} <span>incoming requests</span></div>
              <div class="gt-sub">Destination hub${dest.recentTotal > 0 ? ` · +${dest.recentTotal} recent` : ''}</div>
            </div>
          `;
        }}
        // 4. Animated Pulse Rings for live burst activity around the playhead
        ringsData={pulseRings}
        ringLat={(d) => (d as { lat: number }).lat}
        ringLng={(d) => (d as { lng: number }).lng}
        ringAltitude={0.015}
        ringMaxRadius={(d) => (d as { maxRadius: number }).maxRadius}
        ringPropagationSpeed={(d) => (d as { propagationSpeed: number }).propagationSpeed}
        ringRepeatPeriod={(d) => (d as { repeatPeriod: number }).repeatPeriod}
        ringColor={(d: object) => {
          const intensity = (d as { intensity: number }).intensity;
          return (t: number) => intensityToColor(Math.max(0.35, intensity), Math.max(0, 1 - t));
        }}
        // 5. Floating Country & Sydney Badges
        labelsData={activeLabels}
        labelLat={(d) => (d as LabelDatum).lat}
        labelLng={(d) => (d as LabelDatum).lng}
        labelText={(d) => (d as LabelDatum).text}
        labelSize={(d) => (d as LabelDatum).size}
        labelDotRadius={(d) => ((d as LabelDatum).isDestination ? 0.42 : 0.3)}
        labelColor={(d) => (d as LabelDatum).color}
        labelAltitude={0.025}
        labelResolution={2}
        labelsTransitionDuration={120}
        onLabelClick={(lbl) => {
          const item = lbl as LabelDatum;
          if (item.code) {
            onSelectCountry(item.code === selectedCountry ? null : item.code);
          } else if (item.isDestination) {
            onSelectCountry(null);
            globeRef.current?.pointOfView({ lat: homeCity.lat, lng: homeCity.lng, altitude: 1.85 }, 850);
          }
        }}
      />
    </div>
  );
};
