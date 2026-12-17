export const ROAD_WINDING_FACTOR = 1.35;

export function isValidLatitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -90 && value <= 90;
}

export function isValidLongitude(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= -180 && value <= 180;
}

export function haversineRoadKm(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  windingFactor = ROAD_WINDING_FACTOR
): number {
  if (
    !isValidLatitude(fromLat) ||
    !isValidLongitude(fromLng) ||
    !isValidLatitude(toLat) ||
    !isValidLongitude(toLng)
  ) {
    return 0;
  }

  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(toLat - fromLat);
  const dLng = toRad(toLng - fromLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(fromLat)) * Math.cos(toRad(toLat)) * Math.sin(dLng / 2) ** 2;
  const straightKm = 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(a)));
  return Math.max(0.1, Number((straightKm * windingFactor).toFixed(1)));
}

export function formatDistanceFriendly(km: number | null | undefined): string {
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) {
    return 'Jarak belum tersedia';
  }
  if (km < 1) {
    const meters = Math.max(50, Math.round((km * 1000) / 50) * 50);
    return `~${meters} m`;
  }
  return `~${km.toFixed(1).replace('.', ',')} km`;
}

export function getDistanceLabel(km: number | null | undefined, isNearest = false): string {
  if (typeof km !== 'number' || !Number.isFinite(km) || km < 0) {
    return 'Perkiraan';
  }
  if (isNearest || km <= 5) return 'Terdekat';
  if (km <= 10) return 'Dekat';
  if (km <= 18) return 'Sedang';
  return 'Agak Jauh';
}

export function buildSafeMapsUrl(lat?: number | null, lng?: number | null): string | null {
  if (!isValidLatitude(lat) || !isValidLongitude(lng)) {
    return null;
  }
  const safeLat = lat.toFixed(6);
  const safeLng = lng.toFixed(6);
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${safeLat},${safeLng}`)}`;
}

export function calculateTransportPerKg(opts: {
  distanceKm: number;
  basePerKg?: number;
  perKmPerKg?: number;
  fallbackPerKg?: number;
  deliveryMode: 'pickup' | 'self_dropoff';
}): number {
  if (opts.deliveryMode === 'self_dropoff') {
    return 0;
  }
  const safeKm = Number.isFinite(opts.distanceKm) && opts.distanceKm >= 0 ? opts.distanceKm : 0;
  const base = typeof opts.basePerKg === 'number' && Number.isFinite(opts.basePerKg) ? Math.max(0, opts.basePerKg) : null;
  const perKm =
    typeof opts.perKmPerKg === 'number' && Number.isFinite(opts.perKmPerKg) ? Math.max(0, opts.perKmPerKg) : null;

  if (base !== null && perKm !== null) {
    return Math.max(0, Math.round(base + safeKm * perKm));
  }
  return typeof opts.fallbackPerKg === 'number' && Number.isFinite(opts.fallbackPerKg)
    ? Math.max(0, Math.round(opts.fallbackPerKg))
    : 250;
}

export function calculateUmkmOrderShippingIdr(opts: {
  distanceKm: number;
  weightKg: number;
}): number {
  const km = Number.isFinite(opts.distanceKm) && opts.distanceKm > 0 ? opts.distanceKm : 8;
  const kg = Number.isFinite(opts.weightKg) && opts.weightKg > 0 ? opts.weightKg : 1;
  // Base delivery Rp 12.000 + Rp 1.500/km + Rp 200/kg, rounded to nearest Rp 500
  const raw = 12_000 + km * 1_500 + kg * 200;
  return Math.max(10_000, Math.round(raw / 500) * 500);
}
