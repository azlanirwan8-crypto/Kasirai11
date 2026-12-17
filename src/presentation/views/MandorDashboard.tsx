import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  CloudOff,
  Edit3,
  ExternalLink,
  Loader2,
  MapPin,
  Navigation,
  QrCode,
  RefreshCw,
  Store,
  Trash2,
  Truck,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, apiClient } from '../../data/apiClient.ts';
import {
  enqueueOfflineHarvest,
  readCachedBatches,
  readCachedDestinations,
  readCachedPayload,
  readOfflineQueue,
  removeOfflineHarvest,
  updateOfflineHarvestStatus,
  writeCachedBatches,
  writeCachedDestinations,
  writeCachedPayload,
} from '../../data/offlineQueue.ts';
import {
  buildSafeMapsUrl,
  calculateTransportPerKg,
  formatDistanceFriendly,
  getDistanceLabel,
  haversineRoadKm,
  isValidLatitude,
  isValidLongitude,
} from '../../domain/geo.ts';
import {
  BATCH_STATUS_LABELS,
  GRADE_LABELS,
  formatDateTimeId,
  formatIdr,
  type DeliveryMode,
  type DestinationType,
  type DistanceSource,
  type HarvestBatch,
  type LeafInspectionResult,
  type OfflineHarvestDraft,
  type PlantationBlock,
  type PublicUser,
  type RoleFinanceSummary,
  type TeaGrade,
  type UmkmLocationProfile,
  type WarehouseFacility,
} from '../../domain/models.ts';
import { LeafPhotoAssistant } from '../components/LeafPhotoAssistant.tsx';
import { NumericWeightPad } from '../components/NumericWeightPad.tsx';
import { QrScannerSheet } from '../components/QrScannerSheet.tsx';

export type MandorTab = 'record' | 'history' | 'guide';

interface MandorDashboardProps {
  user: PublicUser;
  blocks: PlantationBlock[];
  activeTab: MandorTab;
  onChangeTab: (tab: MandorTab) => void;
  onOfflineQueueCountChange?: (count: number) => void;
}

interface DestinationOption {
  key: string;
  id: string;
  type: DestinationType;
  name: string;
  areaLabel: string;
  landmarkNote?: string;
  isOpen: boolean;
  remainingQuotaKg: number | null;
  acceptsSelfDropoff: boolean;
  distanceKm: number;
  distanceSource: DistanceSource;
  unitPriceIdr: number;
  transportPerKg: number;
  transportTotalIdr: number;
  grossIdr: number;
  netPayoutIdr: number;
  mapsUrl: string | null;
  notes?: string;
}

export function MandorDashboard({
  user,
  blocks,
  activeTab,
  onChangeTab,
  onOfflineQueueCountChange,
}: MandorDashboardProps) {
  const [recordStep, setRecordStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [editingOfflineId, setEditingOfflineId] = useState<string | null>(null);

  const [selectedBlock, setSelectedBlock] = useState(
    user.default_block_code || blocks[0]?.block_code || 'BLK-A1'
  );
  const [weightInput, setWeightInput] = useState('');
  const [confirmHighWeight, setConfirmHighWeight] = useState(false);
  const [selectedGrade, setSelectedGrade] = useState<TeaGrade>('grade_a_peko');
  const [overrideReason, setOverrideReason] = useState('');
  const [analysis, setAnalysis] = useState<LeafInspectionResult | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);

  // Destination, Delivery & Geolocation state
  const initialDestCache = useMemo(() => readCachedDestinations(), []);
  const [warehouses, setWarehouses] = useState<WarehouseFacility[]>(initialDestCache.warehouses);
  const [umkmDestinations, setUmkmDestinations] = useState<UmkmLocationProfile[]>(
    initialDestCache.umkm_destinations
  );
  const [destCacheUpdatedAt, setDestCacheUpdatedAt] = useState<string | null>(
    initialDestCache.updated_at
  );
  const [selectedDestKey, setSelectedDestKey] = useState<string>('');
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>('pickup');
  const [destSort, setDestSort] = useState<'net_payout' | 'nearest'>('net_payout');
  const [gpsCoords, setGpsCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'locating' | 'ready' | 'fallback'>('idle');

  const [stepError, setStepError] = useState<string | null>(null);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  const [browserOnline, setBrowserOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const isOfflineMode = !browserOnline;

  const [offlineQueue, setOfflineQueue] = useState<OfflineHarvestDraft[]>(() =>
    readOfflineQueue(user.id)
  );
  const [batches, setBatches] = useState<HarvestBatch[]>(() => readCachedBatches(user.id));
  const [financeSummary, setFinanceSummary] = useState<RoleFinanceSummary['mandor'] | null>(() =>
    readCachedPayload<RoleFinanceSummary>('mandor_finance', user.id)?.mandor ?? null
  );
  const [loadingBatches, setLoadingBatches] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);

  const [batchToDelete, setBatchToDelete] = useState<HarvestBatch | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);
  const [offlineDraftToDelete, setOfflineDraftToDelete] = useState<OfflineHarvestDraft | null>(null);

  const refreshQueueState = useCallback(
    (next: OfflineHarvestDraft[]) => {
      setOfflineQueue(next);
      onOfflineQueueCountChange?.(next.length);
    },
    [onOfflineQueueCountChange]
  );

  useEffect(() => {
    const initial = readOfflineQueue(user.id);
    refreshQueueState(initial);
  }, [user.id, refreshQueueState]);

  const requestDeviceGps = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsStatus('fallback');
      return;
    }
    setGpsStatus('locating');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        if (isValidLatitude(latitude) && isValidLongitude(longitude)) {
          setGpsCoords({ lat: latitude, lng: longitude });
          setGpsStatus('ready');
        } else {
          setGpsStatus('fallback');
        }
      },
      () => {
        setGpsStatus('fallback');
      },
      {
        enableHighAccuracy: false,
        timeout: 4000,
        maximumAge: 300_000,
      }
    );
  }, []);

  const loadBatches = useCallback(async () => {
    try {
      const [res, finRes, whRes] = await Promise.all([
        apiClient.getHarvestBatches(),
        apiClient.getFinanceSummary().catch(() => null),
        apiClient.getWarehouses().catch(() => null),
      ]);
      setBatches(res.batches);
      writeCachedBatches(user.id, res.batches);
      if (finRes?.summary?.mandor) {
        setFinanceSummary(finRes.summary.mandor);
        writeCachedPayload('mandor_finance', user.id, finRes.summary);
      }
      if (whRes) {
        setWarehouses(whRes.warehouses || []);
        setUmkmDestinations(whRes.umkm_destinations || []);
        writeCachedDestinations(whRes.warehouses || [], whRes.umkm_destinations || []);
        setDestCacheUpdatedAt(new Date().toISOString());
      }
    } catch {
      const cached = readCachedBatches(user.id);
      if (cached.length > 0) setBatches(cached);
      const cachedDest = readCachedDestinations();
      if (cachedDest.warehouses.length > 0) {
        setWarehouses(cachedDest.warehouses);
        setUmkmDestinations(cachedDest.umkm_destinations);
        setDestCacheUpdatedAt(cachedDest.updated_at);
      }
    } finally {
      setLoadingBatches(false);
    }
  }, [user.id]);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const syncOfflineQueue = useCallback(
    async (includeFailed = false) => {
      if (isOfflineMode || syncingRef.current) return;
      const queue = readOfflineQueue(user.id);
      const targets = includeFailed
        ? queue
        : queue.filter((d) => d.sync_status !== 'failed');
      if (targets.length === 0) return;

      syncingRef.current = true;
      setSyncing(true);
      let syncedCount = 0;
      let failedCount = 0;

      for (const draft of targets) {
        try {
          await apiClient.createHarvestBatch(draft);
          const next = removeOfflineHarvest(draft.client_offline_id, user.id);
          refreshQueueState(next);
          syncedCount += 1;
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429) {
            const next = updateOfflineHarvestStatus(
              draft.client_offline_id,
              { sync_status: 'failed', last_error: err.message },
              user.id
            );
            refreshQueueState(next);
            failedCount += 1;
            continue;
          }
          break;
        }
      }

      if (syncedCount > 0) {
        await loadBatches();
        setFeedback({
          type: 'success',
          text: `${syncedCount} catatan panen dari HP berhasil terkirim ke server.`,
        });
      } else if (failedCount > 0) {
        setFeedback({
          type: 'error',
          text: `${failedCount} antrean perlu diperiksa karena ditolak server. Ketuk "Perbaiki Draf" di Riwayat.`,
        });
      }

      syncingRef.current = false;
      setSyncing(false);
    },
    [isOfflineMode, loadBatches, refreshQueueState, user.id]
  );

  useEffect(() => {
    const hasWaiting = offlineQueue.some((d) => d.sync_status !== 'failed');
    if (!isOfflineMode && hasWaiting) {
      void syncOfflineQueue(false);
    }
  }, [isOfflineMode, offlineQueue, syncOfflineQueue]);

  const numericWeight = Number(weightInput);
  const weightIsValid = weightInput.trim() !== '' && Number.isFinite(numericWeight) && numericWeight >= 0.5 && numericWeight <= 500;
  const requiresHighWeightConfirm = weightIsValid && numericWeight > 150;

  const handleWeightChange = (next: string) => {
    setWeightInput(next);
    setStepError(null);
    const num = Number(next);
    if (!Number.isFinite(num) || num <= 150) {
      setConfirmHighWeight(false);
    }
  };

  const handleQrDetected = useCallback(
    (rawPayload: string) => {
      const normalized = rawPayload.trim().toUpperCase().replace('TEASTOCK:', '');
      const matched = blocks.find((b) => b.block_code.toUpperCase() === normalized);
      if (!matched) {
        setQrError(`Kode "${rawPayload}" tidak cocok dengan blok kebun terdaftar.`);
        return;
      }
      setQrError(null);
      setSelectedBlock(matched.block_code);
      setShowQrScanner(false);
      setFeedback({ type: 'success', text: `Blok aktif pindah ke ${matched.block_code} (${matched.block_name}).` });
    },
    [blocks]
  );

  const currentBlockObj = blocks.find((b) => b.block_code === selectedBlock);

  const destinationOptions: DestinationOption[] = useMemo(() => {
    const wKg = weightIsValid ? Number(numericWeight.toFixed(1)) : 10;
    const originCoords =
      gpsCoords && isValidLatitude(gpsCoords.lat) && isValidLongitude(gpsCoords.lng)
        ? { lat: gpsCoords.lat, lng: gpsCoords.lng, source: 'gps' as DistanceSource }
        : currentBlockObj &&
            isValidLatitude(currentBlockObj.lat) &&
            isValidLongitude(currentBlockObj.lng)
          ? { lat: currentBlockObj.lat, lng: currentBlockObj.lng, source: 'block_fallback' as DistanceSource }
          : null;

    const list: DestinationOption[] = [];

    for (const wh of warehouses) {
      const hasCoords = originCoords && isValidLatitude(wh.lat) && isValidLongitude(wh.lng);
      const distanceKm = hasCoords
        ? haversineRoadKm(originCoords.lat, originCoords.lng, wh.lat!, wh.lng!)
        : wh.distance_km;
      const distanceSource: DistanceSource = hasCoords ? originCoords.source : 'cached_default';
      const unitPriceIdr = wh.buying_prices[selectedGrade] || 0;
      const transportPerKg = calculateTransportPerKg({
        distanceKm,
        basePerKg: wh.base_transport_per_kg ?? 150,
        perKmPerKg: wh.transport_per_km_per_kg ?? 25,
        fallbackPerKg: wh.transport_cost_per_kg,
        deliveryMode,
      });
      const grossIdr = Math.round(wKg * unitPriceIdr);
      const transportTotalIdr = Math.round(wKg * transportPerKg);
      const netPayoutIdr = Math.max(0, grossIdr - transportTotalIdr);

      list.push({
        key: `wh:${wh.id}`,
        id: wh.id,
        type: 'warehouse',
        name: wh.name,
        areaLabel: wh.area_label || wh.region,
        isOpen: wh.is_open,
        remainingQuotaKg: Math.max(0, Number((wh.daily_quota_kg - wh.today_intake_kg).toFixed(1))),
        acceptsSelfDropoff: wh.accepts_self_dropoff ?? true,
        distanceKm,
        distanceSource,
        unitPriceIdr,
        transportPerKg,
        transportTotalIdr,
        grossIdr,
        netPayoutIdr,
        mapsUrl: buildSafeMapsUrl(wh.lat, wh.lng),
        notes: wh.notes,
      });
    }

    for (const umkm of umkmDestinations) {
      if (!umkm.accepts_direct_harvest) continue;
      const hasCoords = originCoords && isValidLatitude(umkm.lat) && isValidLongitude(umkm.lng);
      const distanceKm = hasCoords
        ? haversineRoadKm(originCoords.lat, originCoords.lng, umkm.lat, umkm.lng)
        : 12;
      const distanceSource: DistanceSource = hasCoords ? originCoords.source : 'cached_default';
      const unitPriceIdr = umkm.buying_prices[selectedGrade] || 0;
      const transportPerKg = calculateTransportPerKg({
        distanceKm,
        basePerKg: umkm.base_transport_per_kg ?? 200,
        perKmPerKg: umkm.transport_per_km_per_kg ?? 28,
        deliveryMode,
      });
      const grossIdr = Math.round(wKg * unitPriceIdr);
      const transportTotalIdr = Math.round(wKg * transportPerKg);
      const netPayoutIdr = Math.max(0, grossIdr - transportTotalIdr);

      list.push({
        key: `umkm:${umkm.umkm_user_id}`,
        id: umkm.umkm_user_id,
        type: 'umkm',
        name: umkm.organization_name,
        areaLabel: umkm.area_label,
        landmarkNote: umkm.landmark_note,
        isOpen: true,
        remainingQuotaKg: null,
        acceptsSelfDropoff: true,
        distanceKm,
        distanceSource,
        unitPriceIdr,
        transportPerKg,
        transportTotalIdr,
        grossIdr,
        netPayoutIdr,
        mapsUrl: buildSafeMapsUrl(umkm.lat, umkm.lng),
      });
    }

    return list.sort((a, b) => {
      if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
      if (destSort === 'nearest') {
        if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
        return b.netPayoutIdr - a.netPayoutIdr;
      }
      if (b.netPayoutIdr !== a.netPayoutIdr) return b.netPayoutIdr - a.netPayoutIdr;
      return a.distanceKm - b.distanceKm;
    });
  }, [
    currentBlockObj,
    deliveryMode,
    destSort,
    gpsCoords,
    numericWeight,
    selectedGrade,
    umkmDestinations,
    warehouses,
    weightIsValid,
  ]);

  const nearestDistanceKm = useMemo(() => {
    const openOpts = destinationOptions.filter((d) => d.isOpen);
    if (openOpts.length === 0) return null;
    return Math.min(...openOpts.map((d) => d.distanceKm));
  }, [destinationOptions]);

  const selectedDestination = useMemo(() => {
    if (selectedDestKey) {
      const found = destinationOptions.find((d) => d.key === selectedDestKey);
      if (found) return found;
    }
    return destinationOptions.find((d) => d.isOpen) ?? destinationOptions[0] ?? null;
  }, [destinationOptions, selectedDestKey]);

  const resetWizard = () => {
    setEditingOfflineId(null);
    setWeightInput('');
    setConfirmHighWeight(false);
    setPhotoPreview(null);
    setAnalysis(null);
    setOverrideReason('');
    setDeliveryMode('pickup');
    setSelectedDestKey('');
    setStepError(null);
    setRecordStep(1);
  };

  const handleEditOfflineDraft = (draft: OfflineHarvestDraft) => {
    setEditingOfflineId(draft.client_offline_id);
    setSelectedBlock(draft.block_code);
    setWeightInput(String(draft.weight_kg));
    setConfirmHighWeight(Boolean(draft.confirm_high_weight));
    setSelectedGrade(draft.final_grade);
    setOverrideReason(draft.override_reason ?? '');
    setPhotoPreview(draft.photo_storage_path);
    setDeliveryMode(draft.delivery_mode ?? 'pickup');
    if (draft.target_warehouse_id) {
      const prefix = draft.target_destination_type === 'umkm' ? 'umkm:' : 'wh:';
      setSelectedDestKey(`${prefix}${draft.target_warehouse_id}`);
    } else {
      setSelectedDestKey('');
    }
    setAnalysis(null);
    setStepError(null);
    setRecordStep(1);
    onChangeTab('record');
    setFeedback({
      type: 'info',
      text: 'Draf antrean HP dibuka kembali. Periksa lalu simpan ulang.',
    });
  };

  const handleSubmitHarvest = async () => {
    setFeedback(null);
    setStepError(null);

    if (!weightIsValid) {
      setStepError('Masukkan berat timbangan antara 0.5 kg hingga 500 kg.');
      return;
    }

    if (requiresHighWeightConfirm && !confirmHighWeight) {
      setStepError('Centang konfirmasi berat di atas 150 kg.');
      return;
    }

    const isManualOverride = analysis !== null && analysis.suggested_grade !== selectedGrade;
    const draft: OfflineHarvestDraft = {
      client_offline_id:
        editingOfflineId || `off-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      block_code: selectedBlock,
      target_destination_type: selectedDestination?.type ?? 'warehouse',
      target_warehouse_id: selectedDestination?.id ?? null,
      target_warehouse_name: selectedDestination?.name ?? 'Gudang Pabrik Malabar Utama',
      delivery_mode: deliveryMode,
      distance_km_snapshot: selectedDestination?.distanceKm ?? null,
      distance_source: selectedDestination?.distanceSource ?? 'block_fallback',
      client_unit_price_idr: selectedDestination?.unitPriceIdr ?? null,
      estimated_unit_price_idr: selectedDestination?.unitPriceIdr ?? null,
      estimated_transport_cost_idr: selectedDestination?.transportTotalIdr ?? null,
      estimated_net_payout_idr: selectedDestination?.netPayoutIdr ?? null,
      weight_kg: Number(numericWeight.toFixed(1)),
      confirm_high_weight: confirmHighWeight,
      suggested_grade: analysis?.suggested_grade ?? null,
      final_grade: selectedGrade,
      manual_override: isManualOverride,
      override_reason: isManualOverride && overrideReason.trim() ? overrideReason.trim() : null,
      moisture_estimate_pct: analysis?.estimated_moisture_pct ?? null,
      ai_confidence: analysis?.confidence_score ?? null,
      ai_notes: analysis?.assistant_summary ?? null,
      photo_storage_path: photoPreview ?? null,
      device_recorded_at: new Date().toISOString(),
      sync_status: 'waiting',
      last_error: null,
    };

    if (isOfflineMode) {
      try {
        const updated = enqueueOfflineHarvest(draft, user.id);
        refreshQueueState(updated);
        resetWizard();
        setFeedback({
          type: 'info',
          text: `Catatan ${draft.weight_kg} kg ke ${draft.target_warehouse_name} tersimpan di HP (Menunggu Sinyal). Otomatis terkirim saat sinyal kembali.`,
        });
      } catch (err) {
        setStepError(err instanceof Error ? err.message : 'Penyimpanan HP penuh.');
      }
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.createHarvestBatch(draft);
      if (editingOfflineId) {
        const nextQueue = removeOfflineHarvest(editingOfflineId, user.id);
        refreshQueueState(nextQueue);
      }
      const nextBatches = [res.batch, ...batches.filter((b) => b.id !== res.batch.id)];
      setBatches(nextBatches);
      writeCachedBatches(user.id, nextBatches);
      resetWizard();
      setFeedback({
        type: 'success',
        text: `Berhasil! Panen ${res.batch.batch_code} (${res.batch.weight_kg} kg · ${GRADE_LABELS[res.batch.final_grade].short}) dikirim ke ${res.batch.target_warehouse_name || 'Gudang'}.`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429) {
        setStepError(err.message);
      } else {
        try {
          const updated = enqueueOfflineHarvest(draft, user.id);
          refreshQueueState(updated);
          resetWizard();
          setFeedback({
            type: 'info',
            text: 'Sinyal terputus saat mengirim. Catatan aman disimpan di HP (Menunggu Sinyal).',
          });
        } catch (storageErr) {
          setStepError(storageErr instanceof Error ? storageErr.message : 'Gagal menyimpan antrean offline.');
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDeleteSubmittedBatch = async () => {
    if (!batchToDelete) return;
    setDeletingBatch(true);
    setFeedback(null);
    try {
      await apiClient.deleteHarvestBatch(batchToDelete.id);
      const next = batches.filter((b) => b.id !== batchToDelete.id);
      setBatches(next);
      writeCachedBatches(user.id, next);
      setBatchToDelete(null);
      setFeedback({ type: 'success', text: `Setoran ${batchToDelete.batch_code} berhasil dibatalkan.` });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal membatalkan setoran panen.',
      });
    } finally {
      setDeletingBatch(false);
    }
  };

  const todayWibKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  const todayBatches = batches.filter(
    (b) =>
      b.status !== 'rejected' &&
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(
        new Date(b.device_recorded_at || b.server_received_at)
      ) === todayWibKey
  );
  const myTotalTodayKg = todayBatches.reduce((sum, b) => sum + (b.verified_weight_kg ?? b.weight_kg), 0);

  return (
    <div className="space-y-3.5 sm:space-y-5">
      {/* Compact unboxed page header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-lg font-bold tracking-tight text-[#17211B] sm:text-2xl">
            {activeTab === 'record'
              ? editingOfflineId
                ? 'Perbaiki Catatan Panen'
                : 'Catat Timbangan Panen'
              : activeTab === 'history'
                ? 'Riwayat & Antrean HP'
                : 'Target Blok Hari Ini'}
          </h1>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[#526056] sm:text-sm">
            <span className="truncate max-w-[140px] sm:max-w-none">{user.full_name}</span>
            <span aria-hidden="true">·</span>
            <span>{selectedBlock}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num font-semibold text-[#1B4D3E]">{myTotalTodayKg.toFixed(1)} kg</span>
          </div>
        </div>

        <div
          className={`inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold whitespace-nowrap ${
            isOfflineMode
              ? 'border-amber-300 bg-amber-50 text-amber-900'
              : 'border-[#DCE2D7] bg-white text-[#1B4D3E]'
          }`}
        >
          {isOfflineMode ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
          <span>{isOfflineMode ? 'Offline (HP)' : 'Online'}</span>
        </div>
      </div>

      {/* Offline queue reminder banner */}
      {offlineQueue.length > 0 && activeTab !== 'history' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <div className="flex items-center gap-2">
            <CloudOff className="h-4 w-4 shrink-0 text-amber-700" />
            <span>
              Ada <span className="font-mono-num font-bold">{offlineQueue.length}</span> catatan di HP belum terkirim.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onChangeTab('history')}
            className="min-h-[42px] rounded-xl bg-amber-900 px-3.5 text-sm font-semibold text-white hover:bg-amber-950 whitespace-nowrap"
          >
            Lihat Antrean
          </button>
        </div>
      )}

      {feedback && (
        <div
          className={`flex items-start justify-between gap-2.5 rounded-2xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : feedback.type === 'error'
                ? 'border-red-200 bg-red-50 text-red-800'
                : 'border-amber-200 bg-amber-50 text-amber-900'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg hover:bg-black/5 text-[#526056]"
            aria-label="Tutup pemberitahuan"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {activeTab === 'record' && (
        <div className="mx-auto max-w-2xl space-y-4 rounded-2xl border border-[#DCE2D7] bg-white p-4 sm:p-6">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs font-semibold text-[#526056] sm:text-sm">
              <span>{editingOfflineId ? 'Perbaiki Catatan Antrean' : 'Pencatatan Panen'}</span>
              <span>Langkah {recordStep} / 5</span>
            </div>
            <div className="grid grid-cols-5 gap-1.5">
              {[1, 2, 3, 4, 5].map((stepNum) => (
                <div
                  key={stepNum}
                  className={`h-1.5 rounded-full transition-colors ${
                    recordStep >= stepNum ? 'bg-[#1B4D3E]' : 'bg-[#E2E6DC]'
                  }`}
                />
              ))}
            </div>
          </div>

          {recordStep === 1 && (
            <div className="space-y-3.5">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#17211B] sm:text-xl">
                  Di blok kebun mana Anda memetik?
                </h2>
                <p className="text-xs text-[#526056] sm:text-sm">Pilih blok tempat setoran keranjang teh dikumpulkan.</p>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {blocks.map((block) => {
                  const active = selectedBlock === block.block_code;
                  return (
                    <button
                      key={block.block_code}
                      type="button"
                      onClick={() => setSelectedBlock(block.block_code)}
                      className={`flex min-h-[52px] items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                        active
                          ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                          : 'border-[#DCE2D7] bg-[#F9FAF7] text-[#17211B] hover:bg-[#EDF2EE]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold sm:text-base">{block.block_name}</div>
                        <div className={`text-xs ${active ? 'text-white/85' : 'text-[#526056]'}`}>
                          {block.block_code} · {block.area_label || block.region_name} ({block.elevation_m} m)
                        </div>
                      </div>
                      {active && <Check className="h-4 w-4 shrink-0" />}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => {
                  setQrError(null);
                  setShowQrScanner(true);
                }}
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#1B4D3E] bg-white px-4 text-sm font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE]"
              >
                <QrCode className="h-4 w-4" />
                <span>Scan QR Papan Blok</span>
              </button>

              <div className="flex justify-end gap-2 pt-1">
                {editingOfflineId && (
                  <button
                    type="button"
                    onClick={resetWizard}
                    className="min-h-[46px] rounded-xl border border-[#DCE2D7] bg-white px-4 text-sm font-semibold text-[#526056]"
                  >
                    Batal
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setStepError(null);
                    setRecordStep(2);
                  }}
                  className="inline-flex min-h-[46px] flex-1 sm:flex-initial items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31] sm:text-base"
                >
                  <span>Lanjut ke Timbangan</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {recordStep === 2 && (
            <div className="space-y-3.5">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#17211B] sm:text-xl">
                  Berapa berat timbangan keranjang?
                </h2>
                <p className="text-xs text-[#526056] sm:text-sm">
                  Blok aktif: <span className="font-semibold text-[#17211B]">{currentBlockObj?.block_name || selectedBlock}</span>
                </p>
              </div>

              <NumericWeightPad value={weightInput} onChange={handleWeightChange} />

              {requiresHighWeightConfirm && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 sm:text-sm">
                  <input
                    type="checkbox"
                    checked={confirmHighWeight}
                    onChange={(e) => {
                      setConfirmHighWeight(e.target.checked);
                      setStepError(null);
                    }}
                    className="mt-0.5 h-4 w-4 rounded border-amber-400 text-[#1B4D3E]"
                  />
                  <span>Saya yakin berat di atas 150 kg sudah benar.</span>
                </label>
              )}

              {stepError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 sm:text-sm">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{stepError}</span>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setStepError(null);
                    setRecordStep(1);
                  }}
                  className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-4 text-sm font-semibold text-[#17211B] hover:bg-[#F3F5F0]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Kembali</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!weightIsValid) {
                      setStepError('Masukkan berat timbangan antara 0.5 kg hingga 500 kg.');
                      return;
                    }
                    if (requiresHighWeightConfirm && !confirmHighWeight) {
                      setStepError('Centang konfirmasi berat di atas 150 kg.');
                      return;
                    }
                    setStepError(null);
                    setRecordStep(3);
                  }}
                  className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31] sm:text-base"
                >
                  <span>Lanjut ke Foto</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {recordStep === 3 && (
            <div className="space-y-3.5">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#17211B] sm:text-xl">
                  Periksa mutu & foto daun (opsional)
                </h2>
                <p className="text-xs text-[#526056] sm:text-sm">
                  Foto membantu memberi saran awal. Pilihan mutu tetap di tangan Anda.
                </p>
              </div>

              <LeafPhotoAssistant
                blockCode={selectedBlock}
                isOfflineMode={isOfflineMode}
                selectedGrade={selectedGrade}
                onSelectGrade={setSelectedGrade}
                overrideReason={overrideReason}
                onChangeOverrideReason={setOverrideReason}
                analysis={analysis}
                onAnalysisChange={(res) => {
                  setAnalysis(res);
                  setStepError(null);
                }}
                photoPreview={photoPreview}
                onPhotoPreviewChange={(p) => {
                  setPhotoPreview(p);
                  setStepError(null);
                }}
              />

              {stepError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 sm:text-sm">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{stepError}</span>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setStepError(null);
                    setRecordStep(2);
                  }}
                  className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-4 text-sm font-semibold text-[#17211B] hover:bg-[#F3F5F0]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Kembali</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (photoPreview && analysis && (analysis.status === 'not_tea' || analysis.status === 'unclear_image')) {
                      setStepError('Foto bukan daun teh atau kurang jelas. Ketuk "Foto Ulang" atau "Hapus Foto".');
                      return;
                    }
                    setStepError(null);
                    if (gpsStatus === 'idle') {
                      requestDeviceGps();
                    }
                    setRecordStep(4);
                  }}
                  className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31] sm:text-base"
                >
                  <span>Pilih Tujuan Setoran</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {recordStep === 4 && (
            <div className="space-y-3.5">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#17211B] sm:text-xl">
                  Mau setor ke gudang atau mitra mana?
                </h2>
                <p className="text-xs text-[#526056] sm:text-sm">
                  Bandingkan jarak dan perkiraan terima bersih untuk <span className="font-semibold text-[#17211B]">{weightInput} kg {GRADE_LABELS[selectedGrade].short}</span>.
                </p>
              </div>

              {/* Location & Offline Price Honest Status */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DCE2D7] bg-[#F8FAF7] px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 text-[#435247]">
                  <Navigation className="h-3.5 w-3.5 shrink-0 text-[#1B4D3E]" />
                  <span>
                    {gpsStatus === 'ready'
                      ? 'Jarak dihitung dari posisi HP Anda saat ini'
                      : gpsStatus === 'locating'
                        ? 'Mencari posisi HP (sementara pakai jarak blok)...'
                        : `Perkiraan jarak dari ${currentBlockObj?.block_name || selectedBlock}`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={requestDeviceGps}
                  disabled={gpsStatus === 'locating'}
                  className="min-h-[34px] rounded-lg border border-[#DCE2D7] bg-white px-2.5 font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE] disabled:opacity-60"
                >
                  {gpsStatus === 'locating' ? 'Mencari...' : 'Cek GPS'}
                </button>
              </div>

              {isOfflineMode && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-950">
                  Sedang offline. Daftar tujuan, jarak, dan harga memakai catatan terakhir di HP
                  {destCacheUpdatedAt ? ` (${formatDateTimeId(destCacheUpdatedAt)})` : ''}. Harga sah mengikuti tarif saat setoran diterima.
                </div>
              )}

              {/* Delivery Mode Toggle */}
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#DCE2D7] bg-[#EDF1EB] p-1">
                <button
                  type="button"
                  onClick={() => setDeliveryMode('pickup')}
                  className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition-colors sm:text-sm ${
                    deliveryMode === 'pickup' ? 'bg-white text-[#17211B] shadow-sm' : 'text-[#526056]'
                  }`}
                >
                  <Truck className="h-4 w-4 shrink-0" />
                  <span>Diangkut (Ada Ongkir)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDeliveryMode('self_dropoff')}
                  className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold transition-colors sm:text-sm ${
                    deliveryMode === 'self_dropoff' ? 'bg-white text-[#17211B] shadow-sm' : 'text-[#526056]'
                  }`}
                >
                  <MapPin className="h-4 w-4 shrink-0" />
                  <span>Antar Sendiri (Rp 0)</span>
                </button>
              </div>

              {/* Sort Tabs */}
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#526056]">Urutkan Tujuan:</span>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setDestSort('net_payout')}
                    className={`min-h-[36px] rounded-lg border px-3 font-semibold ${
                      destSort === 'net_payout'
                        ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                        : 'border-[#DCE2D7] bg-white text-[#526056]'
                    }`}
                  >
                    Paling Untung
                  </button>
                  <button
                    type="button"
                    onClick={() => setDestSort('nearest')}
                    className={`min-h-[36px] rounded-lg border px-3 font-semibold ${
                      destSort === 'nearest'
                        ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                        : 'border-[#DCE2D7] bg-white text-[#526056]'
                    }`}
                  >
                    Terdekat
                  </button>
                </div>
              </div>

              {/* Clean Destination Cards (Max 3 key facts per card) */}
              <div className="space-y-2.5">
                {destinationOptions.length === 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    Daftar gudang belum tersedia di HP. Lanjutkan untuk memakai gudang bawaan.
                  </div>
                ) : (
                  destinationOptions.map((dest) => {
                    const isSelected = selectedDestination?.key === dest.key;
                    const isNearest =
                      nearestDistanceKm !== null && Math.abs(dest.distanceKm - nearestDistanceKm) <= 0.1;
                    const distLabel = getDistanceLabel(dest.distanceKm, isNearest);
                    return (
                      <div
                        key={dest.key}
                        onClick={() => {
                          if (!dest.isOpen) return;
                          setSelectedDestKey(dest.key);
                          setStepError(null);
                        }}
                        className={`rounded-2xl border p-3.5 transition-colors ${
                          !dest.isOpen
                            ? 'cursor-not-allowed border-[#E2E6DC] bg-[#F5F6F3] opacity-65'
                            : isSelected
                              ? 'cursor-pointer border-[#1B4D3E] bg-[#F2F7F4] ring-1 ring-[#1B4D3E]'
                              : 'cursor-pointer border-[#DCE2D7] bg-white hover:bg-[#FAFBF9]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                              <span className="inline-flex items-center gap-1 text-[#1B4D3E]">
                                {dest.type === 'umkm' ? (
                                  <Store className="h-3.5 w-3.5" />
                                ) : (
                                  <MapPin className="h-3.5 w-3.5" />
                                )}
                                {dest.type === 'umkm' ? 'Mitra UMKM Langsung' : 'Gudang Pabrik'}
                              </span>
                              <span aria-hidden="true" className="text-[#99A59B]">·</span>
                              <span className={dest.isOpen ? 'text-emerald-700' : 'text-red-700'}>
                                {dest.isOpen ? 'Buka' : 'Tutup'}
                              </span>
                            </div>
                            <h3 className="mt-0.5 text-base font-bold text-[#17211B]">{dest.name}</h3>
                            <p className="text-xs text-[#526056]">
                              {dest.areaLabel}
                              {dest.landmarkNote ? ` (${dest.landmarkNote})` : ''}
                            </p>
                          </div>
                          <div
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
                              isSelected
                                ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                                : 'border-[#CBD3C4] bg-white'
                            }`}
                          >
                            {isSelected && <Check className="h-3.5 w-3.5" />}
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-y border-[#ECEFE8] py-2 text-xs">
                          <div className="font-semibold text-[#17211B]">
                            <span className="font-mono-num">{formatDistanceFriendly(dest.distanceKm)}</span>
                            <span className="mx-1 text-[#99A59B]">·</span>
                            <span className={isNearest ? 'text-[#1B4D3E]' : 'text-[#526056]'}>{distLabel}</span>
                            {dest.distanceSource !== 'gps' && (
                              <span className="ml-1 font-normal text-[#6B796E]">(Perkiraan)</span>
                            )}
                          </div>
                          {dest.mapsUrl && (
                            <a
                              href={dest.mapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#DCE2D7] bg-white px-2.5 font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE]"
                            >
                              <span>Lihat Arah</span>
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>

                        <div className="mt-2.5 flex items-end justify-between gap-2">
                          <div className="text-xs text-[#526056]">
                            <div>
                              Harga: <span className="font-mono-num font-semibold text-[#17211B]">{formatIdr(dest.unitPriceIdr)}/kg</span>
                            </div>
                            <div>
                              Ongkir:{' '}
                              <span className="font-mono-num font-semibold text-[#17211B]">
                                {deliveryMode === 'self_dropoff' ? 'Rp 0 (Antar Sendiri)' : `-${formatIdr(dest.transportTotalIdr)}`}
                              </span>
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[11px] font-medium text-[#526056]">Perkiraan Terima Bersih</div>
                            <div className="font-mono-num text-lg font-bold text-[#1B4D3E]">
                              {formatIdr(dest.netPayoutIdr)}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {stepError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 sm:text-sm">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{stepError}</span>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setStepError(null);
                    setRecordStep(3);
                  }}
                  className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-4 text-sm font-semibold text-[#17211B] hover:bg-[#F3F5F0]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Kembali</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (selectedDestination && !selectedDestination.isOpen) {
                      setStepError('Tujuan yang dipilih sedang tutup. Pilih tujuan lain yang buka.');
                      return;
                    }
                    setStepError(null);
                    setRecordStep(5);
                  }}
                  className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31] sm:text-base"
                >
                  <span>Lihat Ringkasan</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {recordStep === 5 && (
            <div className="space-y-3.5">
              <div>
                <h2 className="font-display text-lg font-semibold text-[#17211B] sm:text-xl">
                  Periksa sebelum dikirim
                </h2>
                <p className="text-xs text-[#526056] sm:text-sm">Pastikan data setoran dan tujuan sudah sesuai.</p>
              </div>

              <div className="divide-y divide-[#ECEFE8] border-y border-[#DCE2D7] text-sm">
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#526056]">Blok Kebun</span>
                  <span className="font-semibold text-[#17211B] text-right">
                    {currentBlockObj?.block_name || selectedBlock}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#526056]">Berat Timbangan</span>
                  <span className="font-mono-num text-base font-bold text-[#17211B]">{weightInput} kg</span>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#526056]">Mutu Daun</span>
                  <span className="font-semibold text-[#1B4D3E] text-right">{GRADE_LABELS[selectedGrade].name}</span>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#526056]">Tujuan Setoran</span>
                  <span className="font-semibold text-[#17211B] text-right">
                    {selectedDestination?.name || 'Gudang Pabrik Malabar Utama'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#526056]">Jarak & Pengantaran</span>
                  <span className="text-right font-medium text-[#17211B]">
                    {selectedDestination ? formatDistanceFriendly(selectedDestination.distanceKm) : '~4 km'} ·{' '}
                    {deliveryMode === 'self_dropoff' ? 'Antar Sendiri' : 'Diangkut'}
                  </span>
                </div>
                {selectedDestination && (
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <span className="text-[#526056]">Perkiraan Terima Bersih</span>
                    <div className="text-right">
                      <div className="font-mono-num text-base font-bold text-[#1B4D3E]">
                        {formatIdr(selectedDestination.netPayoutIdr)}
                      </div>
                      <div className="text-[11px] text-[#6B796E]">
                        {formatIdr(selectedDestination.grossIdr)} - Ongkir {formatIdr(selectedDestination.transportTotalIdr)}
                      </div>
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2 py-2.5">
                  <span className="text-[#526056]">Jalur Simpan</span>
                  <span className="font-medium text-[#17211B] text-right">
                    {isOfflineMode ? 'Simpan di HP (Offline)' : 'Kirim ke Server'}
                  </span>
                </div>
                {overrideReason && (
                  <div className="flex items-center justify-between gap-2 py-2.5">
                    <span className="text-[#526056]">Catatan</span>
                    <span className="text-[#17211B] text-right">{overrideReason}</span>
                  </div>
                )}
              </div>

              {stepError && (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800 sm:text-sm">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{stepError}</span>
                </div>
              )}

              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setStepError(null);
                    setRecordStep(4);
                  }}
                  className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-4 text-sm font-semibold text-[#17211B] hover:bg-[#F3F5F0]"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Kembali</span>
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitHarvest()}
                  className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31] disabled:opacity-60 sm:text-base"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Mengirim...</span>
                    </>
                  ) : isOfflineMode ? (
                    <>
                      <CloudOff className="h-4 w-4" />
                      <span>Simpan di HP</span>
                    </>
                  ) : (
                    <>
                      <Check className="h-4 w-4" />
                      <span>Kirim Sekarang</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="space-y-4 sm:space-y-5">
          {financeSummary && (
            <section className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <div className="rounded-xl border border-[#DCE2D7] bg-white p-3 sm:rounded-2xl sm:p-4">
                <div className="text-xs font-medium text-[#526056]">Sudah Diterima</div>
                <div className="mt-0.5 font-mono-num text-base font-bold text-[#1B4D3E] sm:text-xl">
                  {formatIdr(financeSummary.verified_payout_idr)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6B796E] sm:text-xs">Dari berat timbang gudang</div>
              </div>
              <div className="rounded-xl border border-[#DCE2D7] bg-white p-3 sm:rounded-2xl sm:p-4">
                <div className="text-xs font-medium text-[#526056]">Menunggu Timbang</div>
                <div className="mt-0.5 font-mono-num text-base font-bold text-amber-800 sm:text-xl">
                  {formatIdr(financeSummary.pending_estimate_idr)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6B796E] sm:text-xs">Perkiraan sementara</div>
              </div>
            </section>
          )}

          {offlineQueue.length > 0 && (
            <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/70 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold text-amber-950">
                    Antrean di HP ({offlineQueue.length})
                  </h2>
                  <p className="text-sm text-amber-900">
                    Otomatis dikirim ke server begitu sinyal internet kembali.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isOfflineMode || syncing}
                  onClick={() => void syncOfflineQueue(true)}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {syncing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                  <span>Kirim Ulang Sekarang</span>
                </button>
              </div>
              <div className="divide-y divide-amber-200/70 rounded-xl border border-amber-200 bg-white">
                {offlineQueue.map((draft) => (
                  <div
                    key={draft.client_offline_id}
                    className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex items-start gap-3">
                      {draft.photo_storage_path && (
                        <img
                          src={draft.photo_storage_path}
                          alt="Foto antrean panen"
                          className="h-14 w-14 shrink-0 rounded-xl object-cover border border-[#DCE2D7]"
                        />
                      )}
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-[#17211B]">
                          {draft.block_code} · {GRADE_LABELS[draft.final_grade].short}
                        </div>
                        {draft.target_warehouse_name && (
                          <div className="text-xs font-medium text-[#1B4D3E]">
                            Tujuan: {draft.target_warehouse_name}
                            {typeof draft.distance_km_snapshot === 'number'
                              ? ` (${formatDistanceFriendly(draft.distance_km_snapshot)})`
                              : ''}
                            {typeof draft.estimated_net_payout_idr === 'number'
                              ? ` · Perkiraan ${formatIdr(draft.estimated_net_payout_idr)}`
                              : ''}
                          </div>
                        )}
                        <div className="text-sm text-[#526056]">
                          Dicatat {formatDateTimeId(draft.device_recorded_at)} ·{' '}
                          <span
                            className={`font-semibold ${
                              draft.sync_status === 'failed' ? 'text-red-700' : 'text-amber-800'
                            }`}
                          >
                            {draft.sync_status === 'failed'
                              ? 'Perlu Diperbaiki / Gagal Kirim'
                              : 'Menunggu Sinyal / Belum Terkirim'}
                          </span>
                        </div>
                        {draft.last_error && (
                          <div className="text-sm font-medium text-red-700">{draft.last_error}</div>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                      <div className="font-mono-num text-base font-bold text-[#17211B]">
                        {draft.weight_kg.toFixed(1)} kg
                      </div>
                      <button
                        type="button"
                        onClick={() => handleEditOfflineDraft(draft)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-3 text-sm font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE]"
                      >
                        <Edit3 className="h-4 w-4" />
                        <span>Perbaiki Draf</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setOfflineDraftToDelete(draft)}
                        aria-label="Hapus catatan antrean"
                        className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-red-200 text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="rounded-2xl border border-[#DCE2D7] bg-white">
            <div className="flex items-center justify-between border-b border-[#E6EAE1] px-4 py-3.5 sm:px-6">
              <h2 className="font-display text-base font-semibold text-[#17211B]">Sudah Masuk Server</h2>
              <button
                type="button"
                onClick={() => void loadBatches()}
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg px-3 text-sm font-medium text-[#1B4D3E] hover:bg-[#EDF2EE]"
              >
                <RefreshCw className="h-4 w-4" />
                <span>Muat Ulang</span>
              </button>
            </div>

            {loadingBatches ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-[#526056]">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Memuat riwayat...</span>
              </div>
            ) : batches.length === 0 ? (
              <div className="px-6 py-12 text-center text-sm text-[#526056]">Belum ada catatan panen di server.</div>
            ) : (
              <div className="divide-y divide-[#ECEFE8]">
                {batches.map((batch) => {
                  const isExpanded = expandedBatchId === batch.id;
                  const isVerified = batch.status === 'verified' || batch.status === 'split_verified';
                  return (
                    <div key={batch.id} className="transition-colors hover:bg-[#FAFBF9]">
                      <div
                        onClick={() => setExpandedBatchId(isExpanded ? null : batch.id)}
                        className="flex cursor-pointer flex-col justify-between gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-6"
                      >
                        <div className="flex items-start gap-3">
                          {batch.photo_storage_path && (
                            <img
                              src={batch.photo_storage_path}
                              alt={`Foto daun ${batch.batch_code}`}
                              className="h-14 w-14 shrink-0 rounded-xl object-cover border border-[#DCE2D7]"
                            />
                          )}
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 text-sm text-[#526056]">
                              <span className="font-mono-num font-semibold text-[#17211B]">{batch.batch_code}</span>
                              <span aria-hidden="true">·</span>
                              <span>{batch.block_code}</span>
                              {batch.target_warehouse_name && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{batch.target_warehouse_name}</span>
                                </>
                              )}
                              <span aria-hidden="true">·</span>
                              <span>{formatDateTimeId(batch.server_received_at)}</span>
                            </div>
                            <div className="text-base font-semibold text-[#17211B]">
                              {batch.status === 'split_verified' && batch.split_allocations
                                ? batch.split_allocations
                                    .map((s) => `${GRADE_LABELS[s.grade].short} ${s.weight_kg} kg`)
                                    .join(' + ')
                                : GRADE_LABELS[batch.final_grade].name}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-sm">
                              <span
                                className={`font-semibold ${
                                  batch.status === 'submitted'
                                    ? 'text-amber-800'
                                    : batch.status === 'rejected'
                                      ? 'text-red-700'
                                      : 'text-[#1B4D3E]'
                                }`}
                              >
                                {BATCH_STATUS_LABELS[batch.status]}
                              </span>
                              <span aria-hidden="true" className="text-[#99A59B]">·</span>
                              <span className="text-[#526056]">{isExpanded ? 'Tutup rincian' : 'Lihat progres'}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:block sm:text-right">
                          <div className="text-xs text-[#6B796E]">Berat Kebun</div>
                          <div className="font-mono-num text-lg font-semibold text-[#17211B]">
                            {batch.weight_kg.toFixed(1)} kg
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="border-t border-[#ECEFE8] bg-[#FAFBF9] px-4 py-3.5 sm:px-5 space-y-3">
                          <div className="text-xs font-bold uppercase tracking-wide text-[#1B4D3E]">
                            Jejak Proses Teh di Pabrik
                          </div>

                          <div className="relative space-y-3 border-l-2 border-[#D7E0D7] pl-3.5">
                            <div className="space-y-0.5 text-sm">
                              <div className="flex items-center justify-between gap-2 font-semibold text-[#17211B]">
                                <span>1. Dicatat di Kebun</span>
                                <span className="font-mono-num text-[#1B4D3E]">{batch.weight_kg.toFixed(1)} kg</span>
                              </div>
                              <p className="text-xs text-[#526056]">
                                {batch.block_code} → {batch.target_warehouse_name || 'Gudang Pabrik'}
                                {typeof batch.distance_km_snapshot === 'number'
                                  ? ` (${formatDistanceFriendly(batch.distance_km_snapshot)} · ${
                                      batch.delivery_mode === 'self_dropoff' ? 'Antar Sendiri' : 'Diangkut'
                                    })`
                                  : ''}
                                {' · '}
                                {formatDateTimeId(batch.server_received_at)}
                              </p>
                              {batch.price_changed_during_sync && typeof batch.estimated_unit_price_idr === 'number' && (
                                <p className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs text-amber-950">
                                  Harga tujuan diperbarui saat sinkron menjadi {formatIdr(batch.estimated_unit_price_idr)}/kg.
                                </p>
                              )}
                            </div>

                            <div className="space-y-0.5 text-sm">
                              <div className="flex items-center justify-between gap-2 font-semibold text-[#17211B]">
                                <span>2. Timbangan Gudang</span>
                                {isVerified && (
                                  <span className="font-mono-num text-[#1B4D3E]">
                                    {(batch.verified_weight_kg || batch.weight_kg).toFixed(1)} kg
                                  </span>
                                )}
                              </div>

                              {!isVerified ? (
                                <p className={`text-xs ${batch.status === 'rejected' ? 'text-red-700' : 'text-amber-800'}`}>
                                  {batch.status === 'rejected'
                                    ? batch.warehouse_notes || 'Perlu pengecekan fisik ulang oleh petugas gudang.'
                                    : typeof batch.estimated_net_payout_idr === 'number'
                                      ? `Menunggu timbang gudang · Perkiraan terima bersih ${formatIdr(batch.estimated_net_payout_idr)}.`
                                      : 'Menunggu antrean timbang ulang di pabrik.'}
                                </p>
                              ) : (
                                <div className="space-y-1 text-xs text-[#526056]">
                                  {batch.status === 'split_verified' && batch.split_allocations && (
                                    <div className="font-medium text-[#17211B]">
                                      Pecah mutu:{' '}
                                      {batch.split_allocations
                                        .map((s) => `${GRADE_LABELS[s.grade].short} (${s.weight_kg} kg)`)
                                        .join(', ')}
                                    </div>
                                  )}
                                  {batch.verified_weight_kg &&
                                    Math.abs(batch.verified_weight_kg - batch.weight_kg) >= 0.1 && (
                                      <div className="text-amber-900">
                                        Selisih{' '}
                                        <span className="font-mono-num font-bold">
                                          {batch.verified_weight_kg - batch.weight_kg > 0 ? '+' : ''}
                                          {(batch.verified_weight_kg - batch.weight_kg).toFixed(1)} kg
                                        </span>
                                        {batch.variance_reason ? ` · ${batch.variance_reason}` : ''}
                                      </div>
                                    )}
                                  {batch.warehouse_notes && <div>Catatan: {batch.warehouse_notes}</div>}
                                  {typeof (batch.verified_net_payout_idr ?? batch.verified_total_idr) === 'number' &&
                                    (batch.verified_net_payout_idr ?? batch.verified_total_idr ?? 0) > 0 && (
                                      <div className="font-mono-num font-bold text-[#1B4D3E]">
                                        Terima bersih: {formatIdr(batch.verified_net_payout_idr ?? batch.verified_total_idr ?? 0)}
                                        {typeof batch.verified_gross_idr === 'number' &&
                                        typeof batch.verified_transport_idr === 'number'
                                          ? ` (${formatIdr(batch.verified_gross_idr)} - ongkir ${formatIdr(batch.verified_transport_idr)})`
                                          : ''}
                                      </div>
                                    )}
                                </div>
                              )}
                            </div>

                            <div className="space-y-0.5 text-sm">
                              <div className="font-semibold text-[#17211B]">3. Kelanjutan di Pabrik</div>
                              <p className="text-xs text-[#526056]">
                                {isVerified
                                  ? batch.trace_summary ||
                                    (batch.intake_target === 'wip_withering'
                                      ? 'Sedang masuk antrean pelayuan daun di pabrik.'
                                      : 'Sudah masuk stok daun basah siap olah.')
                                  : 'Menunggu proses penimbangan tahap 2 selesai.'}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ECEFE8] pt-2.5 text-xs text-[#526056]">
                            <span>
                              {batch.client_offline_id
                                ? 'Dicatat offline di HP & tersinkron'
                                : 'Terkirim langsung ke server'}
                            </span>
                            {batch.status === 'submitted' && !isOfflineMode && (
                              <button
                                type="button"
                                onClick={() => setBatchToDelete(batch)}
                                className="inline-flex min-h-[40px] items-center gap-1 rounded-lg border border-red-200 bg-white px-3 text-xs font-semibold text-red-700 hover:bg-red-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>Batalkan</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'guide' && (
        <section className="space-y-3 rounded-2xl border border-[#DCE2D7] bg-white p-4 sm:p-5">
          <h2 className="font-display text-base font-semibold text-[#17211B] sm:text-lg">
            Setoran Hari Ini per Blok Kebun
          </h2>
          <div className="divide-y divide-[#ECEFE8]">
            {blocks.map((block) => {
              const blockTotal = todayBatches
                .filter((b) => b.block_code === block.block_code)
                .reduce((sum, b) => sum + b.weight_kg, 0);
              const pct = Math.min(100, Math.round((blockTotal / block.daily_target_kg) * 100));
              return (
                <div key={block.block_code} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#17211B] truncate">{block.block_name}</div>
                      <div className="text-xs text-[#526056]">
                        {block.block_code} · {block.region_name} · {block.elevation_m} m
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono-num text-xs font-semibold text-[#17211B] sm:text-sm">
                      {blockTotal === 0 ? `0 / ${block.daily_target_kg} kg` : `${blockTotal.toFixed(1)} / ${block.daily_target_kg} kg`}
                    </div>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#EDF1EB]">
                    <div
                      className="h-full rounded-full bg-[#1B4D3E] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <QrScannerSheet
        open={showQrScanner}
        title="Scan QR Papan Blok"
        subtitle="Arahkan kamera ke QR pada papan blok, ketik kode, atau pilih langsung di bawah."
        placeholder="Cari kode atau nama blok (misal: BLK-A1)..."
        errorMessage={qrError}
        quickOptions={blocks.map((b) => ({
          code: b.qr_payload,
          title: b.block_name,
          subtitle: `${b.block_code} · ${b.region_name}`,
        }))}
        onDetected={handleQrDetected}
        onClose={() => {
          setQrError(null);
          setShowQrScanner(false);
        }}
      />

      {/* Confirm Delete Server Batch Sheet */}
      {batchToDelete && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="w-full max-w-sm rounded-t-3xl bg-white p-5 sm:rounded-3xl space-y-4">
            <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <h3 className="font-display text-lg font-semibold text-[#17211B]">Batalkan Setoran Ini?</h3>
            <p className="text-sm leading-relaxed text-[#526056]">
              Catatan <span className="font-mono-num font-semibold text-[#17211B]">{batchToDelete.batch_code}</span> ({batchToDelete.weight_kg} kg) belum diproses gudang dan akan dihapus.
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setBatchToDelete(null)}
                className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] bg-white text-sm font-semibold text-[#17211B]"
              >
                Kembali
              </button>
              <button
                type="button"
                disabled={deletingBatch}
                onClick={() => void confirmDeleteSubmittedBatch()}
                className="min-h-[48px] flex-1 rounded-xl bg-red-700 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
              >
                {deletingBatch ? 'Membatalkan...' : 'Ya, Batalkan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete Offline Draft Sheet */}
      {offlineDraftToDelete && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="w-full max-w-sm rounded-t-3xl bg-white p-5 sm:rounded-3xl space-y-4">
            <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <h3 className="font-display text-lg font-semibold text-[#17211B]">Hapus Catatan Antrean HP?</h3>
            <p className="text-sm leading-relaxed text-[#526056]">
              Catatan {offlineDraftToDelete.block_code} ({offlineDraftToDelete.weight_kg} kg) belum dikirim ke server dan akan dihapus dari HP ini.
            </p>
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setOfflineDraftToDelete(null)}
                className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] bg-white text-sm font-semibold text-[#17211B]"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = removeOfflineHarvest(offlineDraftToDelete.client_offline_id, user.id);
                  refreshQueueState(next);
                  setOfflineDraftToDelete(null);
                  setFeedback({ type: 'info', text: 'Catatan antrean HP dihapus.' });
                }}
                className="min-h-[48px] flex-1 rounded-xl bg-red-700 text-sm font-semibold text-white hover:bg-red-800"
              >
                Hapus dari HP
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
