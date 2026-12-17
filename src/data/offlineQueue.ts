import type {
  HarvestBatch,
  OfflineHarvestDraft,
  PlantationBlock,
  PublicUser,
  UmkmLocationProfile,
  WarehouseFacility,
} from '../domain/models.ts';

const SESSION_CACHE_KEY = 'teastock_cached_session_v1';
const DESTINATIONS_CACHE_KEY = 'teastock_cached_destinations_v1';

function safeReadJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    throw new Error('Penyimpanan offline browser penuh. Kosongkan sebagian data atau kirim antrean.');
  }
}

export function readCachedDestinations(): {
  warehouses: WarehouseFacility[];
  umkm_destinations: UmkmLocationProfile[];
  updated_at: string | null;
} {
  const parsed = safeReadJson<{
    warehouses?: WarehouseFacility[];
    umkm_destinations?: UmkmLocationProfile[];
    updated_at?: string;
  }>(DESTINATIONS_CACHE_KEY);
  return {
    warehouses: Array.isArray(parsed?.warehouses) ? parsed.warehouses : [],
    umkm_destinations: Array.isArray(parsed?.umkm_destinations) ? parsed.umkm_destinations : [],
    updated_at: typeof parsed?.updated_at === 'string' ? parsed.updated_at : null,
  };
}

export function writeCachedDestinations(
  warehouses: WarehouseFacility[],
  umkmDestinations: UmkmLocationProfile[] = []
): void {
  try {
    safeWriteJson(DESTINATIONS_CACHE_KEY, {
      warehouses,
      umkm_destinations: umkmDestinations,
      updated_at: new Date().toISOString(),
    });
  } catch {
    // Ignore quota error for destination cache
  }
}

export function readCachedSession(): { user: PublicUser; blocks: PlantationBlock[] } | null {
  const parsed = safeReadJson<{ user?: PublicUser; blocks?: PlantationBlock[] }>(SESSION_CACHE_KEY);
  if (!parsed?.user) return null;
  return {
    user: parsed.user,
    blocks: Array.isArray(parsed.blocks) ? parsed.blocks : [],
  };
}

export function writeCachedSession(user: PublicUser, blocks: PlantationBlock[]): void {
  try {
    safeWriteJson(SESSION_CACHE_KEY, { user, blocks });
  } catch {
    // Ignore quota error for profile display cache
  }
}

export function clearCachedSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_CACHE_KEY);
  } catch {
    // Ignore
  }
}

function queueKey(userId: string): string {
  return `teastock_offline_queue_${userId}`;
}

export function readOfflineQueue(userId: string): OfflineHarvestDraft[] {
  const list = safeReadJson<OfflineHarvestDraft[]>(queueKey(userId));
  return Array.isArray(list) ? list : [];
}

export function enqueueOfflineHarvest(draft: OfflineHarvestDraft, userId: string): OfflineHarvestDraft[] {
  const current = readOfflineQueue(userId);
  const filtered = current.filter((d) => d.client_offline_id !== draft.client_offline_id);
  const next = [draft, ...filtered];
  safeWriteJson(queueKey(userId), next);
  return next;
}

export function removeOfflineHarvest(clientOfflineId: string, userId: string): OfflineHarvestDraft[] {
  const current = readOfflineQueue(userId);
  const next = current.filter((d) => d.client_offline_id !== clientOfflineId);
  safeWriteJson(queueKey(userId), next);
  return next;
}

export function updateOfflineHarvestStatus(
  clientOfflineId: string,
  patch: Partial<Pick<OfflineHarvestDraft, 'sync_status' | 'last_error'>>,
  userId: string
): OfflineHarvestDraft[] {
  const current = readOfflineQueue(userId);
  const next = current.map((d) => (d.client_offline_id === clientOfflineId ? { ...d, ...patch } : d));
  safeWriteJson(queueKey(userId), next);
  return next;
}

function batchesCacheKey(userId: string): string {
  return `teastock_cached_batches_${userId}`;
}

export function readCachedBatches(userId: string): HarvestBatch[] {
  const list = safeReadJson<HarvestBatch[]>(batchesCacheKey(userId));
  return Array.isArray(list) ? list : [];
}

export function writeCachedBatches(userId: string, batches: HarvestBatch[]): void {
  try {
    safeWriteJson(batchesCacheKey(userId), batches.slice(0, 60));
  } catch {
    // Ignore quota error for cache
  }
}

export function readCachedPayload<T>(namespace: string, userId: string): T | null {
  return safeReadJson<T>(`teastock_cache_${namespace}_${userId}`);
}

export function writeCachedPayload<T>(namespace: string, userId: string, payload: T): void {
  try {
    safeWriteJson(`teastock_cache_${namespace}_${userId}`, payload);
  } catch {
    // Ignore quota error for cache
  }
}
