export interface SolarCoords {
  lat: number;
  lng: number;
}

export interface HomeLocation {
  name: string;
  lat: number;
  lng: number;
  timeZone: string;
}

export const FALLBACK_HOME_CITY: HomeLocation = {
  name: 'Hornsby, NSW',
  lat: -33.7025,
  lng: 151.0994,
  timeZone: 'Australia/Sydney',
};

const DEG2RAD = Math.PI / 180;

/**
 * Compute the approximate subsolar point (latitude & longitude where the sun
 * is directly overhead) for a given UTC epoch timestamp.
 */
export function getSubsolarPoint(timestampMs: number): SolarCoords {
  const date = new Date(timestampMs);

  // Day of year (1..366) in UTC
  const startOfYear = Date.UTC(date.getUTCFullYear(), 0, 1);
  const dayOfYear = (timestampMs - startOfYear) / 86_400_000 + 1;

  // Approximate solar declination in degrees (accurate to ~0.5° across the year)
  const declRad = -23.44 * DEG2RAD * Math.cos(((2 * Math.PI) / 365) * (dayOfYear + 10));
  const lat = declRad / DEG2RAD;

  // Fractional UTC hours -> subsolar longitude
  const utcHours =
    date.getUTCHours() +
    date.getUTCMinutes() / 60 +
    date.getUTCSeconds() / 3600 +
    date.getUTCMilliseconds() / 3_600_000;

  let lng = (12 - utcHours) * 15;
  while (lng > 180) lng -= 360;
  while (lng < -180) lng += 360;

  return { lat, lng };
}

/**
 * Convert (lat, lng) to a unit 3D vector using three-globe's exact coordinate frame:
 *   phi = (90 - lat) * DEG2RAD, theta = (90 - lng) * DEG2RAD
 *   x = sin(phi) * cos(theta) = cos(lat) * sin(lng)
 *   y = cos(phi)              = sin(lat)
 *   z = sin(phi) * sin(theta) = cos(lat) * cos(lng)
 */
export function latLngToUnitVector(lat: number, lng: number): { x: number; y: number; z: number } {
  const latRad = lat * DEG2RAD;
  const lngRad = lng * DEG2RAD;
  const cosLat = Math.cos(latRad);
  return {
    x: cosLat * Math.sin(lngRad),
    y: Math.sin(latRad),
    z: cosLat * Math.cos(lngRad),
  };
}

export type DaylightPhase = 'day' | 'twilight' | 'night';

export function getDaylightPhaseAt(
  lat: number,
  lng: number,
  timestampMs: number
): DaylightPhase {
  const sun = getSubsolarPoint(timestampMs);
  const p = latLngToUnitVector(lat, lng);
  const s = latLngToUnitVector(sun.lat, sun.lng);
  const cosZenith = p.x * s.x + p.y * s.y + p.z * s.z;
  if (cosZenith > 0.08) return 'day';
  if (cosZenith > -0.14) return 'twilight';
  return 'night';
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

export function formatLocalTime(timestampMs: number, timeZone: string): string {
  const tz = timeZone || 'UTC';
  let fmt = formatterCache.get(tz);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-AU', {
        timeZone: tz,
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      fmt = new Intl.DateTimeFormat('en-AU', {
        timeZone: 'UTC',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
    formatterCache.set(tz, fmt);
  }
  return fmt.format(new Date(timestampMs));
}

export function shortCityName(fullName: string): string {
  const first = fullName.split(',')[0]?.trim();
  return first || fullName || 'Home';
}
