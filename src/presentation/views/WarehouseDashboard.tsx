import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  DollarSign,
  Edit3,
  ExternalLink,
  Factory,
  Loader2,
  MapPin,
  Minus,
  Navigation,
  Package,
  Plus,
  PlusCircle,
  QrCode,
  RefreshCw,
  SlidersHorizontal,
  Store,
  Trash2,
  Truck,
  WifiOff,
  X,
} from 'lucide-react';
import { ApiError, apiClient } from '../../data/apiClient.ts';
import {
  readCachedDestinations,
  readCachedPayload,
  writeCachedDestinations,
  writeCachedPayload,
} from '../../data/offlineQueue.ts';
import {
  buildSafeMapsUrl,
  calculateTransportPerKg,
  formatDistanceFriendly,
  isValidLatitude,
  isValidLongitude,
} from '../../domain/geo.ts';
import {
  BATCH_STATUS_LABELS,
  GRADE_LABELS,
  ORDER_STATUS_LABELS,
  STAGE_LABELS,
  STOCK_REASON_LABELS,
  formatDateTimeId,
  formatIdr,
  type BatchSplitAllocation,
  type HarvestBatch,
  type InventoryItem,
  type InventoryLot,
  type PlantationBlock,
  type ProductStage,
  type PublicUser,
  type RoleFinanceSummary,
  type StockMovement,
  type StockRecommendation,
  type StockStatusReason,
  type TeaGrade,
  type UmkmOrder,
  type WarehouseFacility,
} from '../../domain/models.ts';
import { QrScannerSheet, type QrQuickPickOption } from '../components/QrScannerSheet.tsx';

export type WarehouseTab = 'intake' | 'inventory' | 'orders';

interface WarehouseDashboardProps {
  user: PublicUser;
  activeTab: WarehouseTab;
  onChangeTab: (tab: WarehouseTab) => void;
  onBlocksUpdated: (blocks: PlantationBlock[]) => void;
}

interface WarehouseCacheBundle {
  batches: HarvestBatch[];
  blocks: PlantationBlock[];
  items: InventoryItem[];
  lots: InventoryLot[];
  movements: StockMovement[];
  orders: UmkmOrder[];
  recommendations: StockRecommendation[];
  warehouses?: WarehouseFacility[];
  finance?: RoleFinanceSummary['warehouse'] | null;
}

const VARIANCE_REASON_PRESETS = [
  'Susut penguapan di jalan',
  'Daun/karung basah hujan',
  'Selisih timbangan kebun',
];

function formatLocalInputFromHours(hoursAhead: number): string {
  const target = new Date(Date.now() + hoursAhead * 60 * 60 * 1000);
  const offset = target.getTimezoneOffset() * 60000;
  return new Date(target.getTime() - offset).toISOString().slice(0, 16);
}

export function WarehouseDashboard({ user, activeTab, onChangeTab, onBlocksUpdated }: WarehouseDashboardProps) {
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );

  const [receiveStep, setReceiveStep] = useState<1 | 2>(1);
  const [processStep, setProcessStep] = useState<1 | 2>(1);
  const [blockAddStep, setBlockAddStep] = useState<1 | 2>(1);

  const [batches, setBatches] = useState<HarvestBatch[]>([]);
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [lots, setLots] = useState<InventoryLot[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [orders, setOrders] = useState<UmkmOrder[]>([]);
  const [recommendations, setRecommendations] = useState<StockRecommendation[]>([]);
  const [blocks, setBlocks] = useState<PlantationBlock[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseFacility[]>([]);
  const [financeSummary, setFinanceSummary] = useState<RoleFinanceSummary['warehouse'] | null>(null);
  const [stageFilter, setStageFilter] = useState<'all' | ProductStage>('all');
  const [stockSearch, setStockSearch] = useState('');
  const [highlightedOrderCode, setHighlightedOrderCode] = useState<string | null>(null);

  // Warehouse Location & Pricing Sheet
  const [showWhSettings, setShowWhSettings] = useState(false);
  const [whTargetId, setWhTargetId] = useState('');
  const [whAreaLabel, setWhAreaLabel] = useState('');
  const [whLat, setWhLat] = useState<number | undefined>(undefined);
  const [whLng, setWhLng] = useState<number | undefined>(undefined);
  const [whIsOpen, setWhIsOpen] = useState(true);
  const [whAcceptsSelfDropoff, setWhAcceptsSelfDropoff] = useState(true);
  const [whQuotaKg, setWhQuotaKg] = useState('1500');
  const [whBaseTransport, setWhBaseTransport] = useState('120');
  const [whPerKmTransport, setWhPerKmTransport] = useState('35');
  const [whBuyA, setWhBuyA] = useState('8500');
  const [whBuyB, setWhBuyB] = useState('6800');
  const [whBuyC, setWhBuyC] = useState('4500');
  const [whSellA, setWhSellA] = useState('42000');
  const [whSellB, setWhSellB] = useState('31000');
  const [whSellC, setWhSellC] = useState('19000');
  const [whGpsStatus, setWhGpsStatus] = useState<'idle' | 'locating' | 'success' | 'error'>('idle');
  const [whSettingsError, setWhSettingsError] = useState<string | null>(null);
  const [savingWhSettings, setSavingWhSettings] = useState(false);

  const [loading, setLoading] = useState(true);
  const [usingCache, setUsingCache] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Smart QR scanner state
  const [showQrScanner, setShowQrScanner] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  // Batch verification sheet
  const [inspectingBatch, setInspectingBatch] = useState<HarvestBatch | null>(null);
  const [verifyMode, setVerifyMode] = useState<'single' | 'split'>('single');
  const [verifyGrade, setVerifyGrade] = useState<TeaGrade>('grade_a_peko');
  const [verifyWeight, setVerifyWeight] = useState('');
  const [varianceReason, setVarianceReason] = useState('');
  const [splitGradeA, setSplitGradeA] = useState('0');
  const [splitGradeB, setSplitGradeB] = useState('0');
  const [splitGradeC, setSplitGradeC] = useState('0');
  const [intakeTarget, setIntakeTarget] = useState<'wip_withering' | 'ready_raw'>('ready_raw');
  const [warehouseNotes, setWarehouseNotes] = useState('');
  const [confirmRejectMode, setConfirmRejectMode] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [savingAction, setSavingAction] = useState(false);

  // Yield Processing Sheet (2-step)
  const [showProcessModal, setShowProcessModal] = useState(false);
  const [procInputId, setProcInputId] = useState('');
  const [procOutputId, setProcOutputId] = useState('');
  const [procInputQty, setProcInputQty] = useState('40');
  const [procOutputQty, setProcOutputQty] = useState('10');
  const [confirmYieldAnomaly, setConfirmYieldAnomaly] = useState(false);
  const [yieldAnomalyRequired, setYieldAnomalyRequired] = useState(false);
  const [procNote, setProcNote] = useState('');
  const [processError, setProcessError] = useState<string | null>(null);

  // Inventory adjustment sheet
  const [editingInv, setEditingInv] = useState<InventoryItem | null>(null);
  const [invAction, setInvAction] = useState<'convert_wip' | 'adjust_stock' | 'update_reason'>('convert_wip');
  const [convertWipQty, setConvertWipQty] = useState('');
  const [adjustAvailQty, setAdjustAvailQty] = useState('');
  const [statusReason, setStatusReason] = useState<StockStatusReason>('available');
  const [statusExplanation, setStatusExplanation] = useState('');
  const [nextEta, setNextEta] = useState('');
  const [invNote, setInvNote] = useState('');
  const [invError, setInvError] = useState<string | null>(null);

  // Price edit sheet
  const [priceItem, setPriceItem] = useState<InventoryItem | null>(null);
  const [newPriceInput, setNewPriceInput] = useState('');
  const [priceError, setPriceError] = useState<string | null>(null);
  const [savingPrice, setSavingPrice] = useState(false);

  // Order cancellation confirm sheet
  const [orderToCancel, setOrderToCancel] = useState<UmkmOrder | null>(null);
  const [cancelOrderError, setCancelOrderError] = useState<string | null>(null);

  useEffect(() => {
    const goOnline = () => setIsOnline(true);
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [bRes, bListRes, iRes, mRes, oRes, rRes, whRes, fRes] = await Promise.all([
        apiClient.getHarvestBatches(),
        apiClient.getBlocks(),
        apiClient.getInventory(),
        apiClient.getStockMovements(),
        apiClient.getOrders(),
        apiClient.getRecommendations(),
        apiClient.getWarehouses().catch(() => null),
        apiClient.getFinanceSummary().catch(() => null),
      ]);
      const warehouseFin = fRes?.summary?.warehouse ?? null;
      const loadedWarehouses = whRes?.warehouses ?? [];
      setBatches(bRes.batches);
      setBlocks(bListRes.blocks);
      onBlocksUpdated(bListRes.blocks);
      setItems(iRes.inventory_items);
      setLots(iRes.inventory_lots);
      setMovements(mRes.movements);
      setOrders(oRes.orders);
      setRecommendations(rRes.recommendations);
      if (whRes?.warehouses) {
        setWarehouses(whRes.warehouses);
        writeCachedDestinations(
          whRes.warehouses,
          whRes.umkm_destinations || readCachedDestinations().umkm_destinations
        );
      }
      if (warehouseFin) setFinanceSummary(warehouseFin);
      setUsingCache(false);
      writeCachedPayload<WarehouseCacheBundle>('warehouse_data', user.id, {
        batches: bRes.batches,
        blocks: bListRes.blocks,
        items: iRes.inventory_items,
        lots: iRes.inventory_lots,
        movements: mRes.movements,
        orders: oRes.orders,
        recommendations: rRes.recommendations,
        warehouses: loadedWarehouses.length > 0 ? loadedWarehouses : undefined,
        finance: warehouseFin,
      });
    } catch (err) {
      const cached = readCachedPayload<WarehouseCacheBundle>('warehouse_data', user.id);
      if (cached) {
        setBatches(cached.batches);
        setBlocks(cached.blocks);
        onBlocksUpdated(cached.blocks);
        setItems(cached.items);
        setLots(cached.lots);
        setMovements(cached.movements);
        setOrders(cached.orders);
        setRecommendations(cached.recommendations);
        if (cached.warehouses) setWarehouses(cached.warehouses);
        if (cached.finance) setFinanceSummary(cached.finance);
        setUsingCache(true);
      } else {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'Gagal memuat data gudang.',
        });
      }
    } finally {
      setLoading(false);
    }
  }, [onBlocksUpdated, user.id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const openVerifyDrawer = (batch: HarvestBatch) => {
    setInspectingBatch(batch);
    setReceiveStep(1);
    setConfirmRejectMode(false);
    setVerifyMode('single');
    setVerifyGrade(batch.final_grade);
    setVerifyWeight(String(batch.weight_kg));
    setVarianceReason('');
    setSplitGradeA(batch.final_grade === 'grade_a_peko' ? String(batch.weight_kg) : '0');
    setSplitGradeB(batch.final_grade === 'grade_b_young' ? String(batch.weight_kg) : '0');
    setSplitGradeC(batch.final_grade === 'grade_c_mature' ? String(batch.weight_kg) : '0');
    setIntakeTarget('ready_raw');
    setWarehouseNotes('');
    setVerifyError(null);
  };

  const splitSum = (Number(splitGradeA) || 0) + (Number(splitGradeB) || 0) + (Number(splitGradeC) || 0);
  const numericVerifyWeight = Number(verifyWeight) || 0;
  const splitMatchesWeight = Math.abs(splitSum - numericVerifyWeight) <= 0.2;
  const weightDiff = inspectingBatch ? Math.abs(numericVerifyWeight - inspectingBatch.weight_kg) : 0;
  const requiresVarianceReason = weightDiff >= 0.5;

  const populateWhForm = (wh: WarehouseFacility) => {
    setWhTargetId(wh.id);
    setWhAreaLabel(wh.area_label || wh.region || '');
    setWhLat(wh.lat);
    setWhLng(wh.lng);
    setWhIsOpen(wh.is_open);
    setWhAcceptsSelfDropoff(wh.accepts_self_dropoff ?? true);
    setWhQuotaKg(String(wh.daily_quota_kg));
    setWhBaseTransport(String(wh.base_transport_per_kg ?? wh.transport_cost_per_kg));
    setWhPerKmTransport(String(wh.transport_per_km_per_kg ?? 35));
    setWhBuyA(String(wh.buying_prices.grade_a_peko));
    setWhBuyB(String(wh.buying_prices.grade_b_young));
    setWhBuyC(String(wh.buying_prices.grade_c_mature));
    setWhSellA(String(wh.selling_prices.grade_a_peko));
    setWhSellB(String(wh.selling_prices.grade_b_young));
    setWhSellC(String(wh.selling_prices.grade_c_mature));
    setWhGpsStatus('idle');
    setWhSettingsError(null);
  };

  const openWhSettings = () => {
    const fallbackList = warehouses.length > 0 ? warehouses : readCachedDestinations().warehouses;
    if (fallbackList.length === 0) {
      setFeedback({ type: 'error', text: 'Data gudang belum tersedia. Silakan segarkan halaman.' });
      return;
    }
    if (warehouses.length === 0) setWarehouses(fallbackList);
    const chosen = fallbackList.find((w) => w.id === whTargetId) || fallbackList[0];
    populateWhForm(chosen);
    setShowWhSettings(true);
  };

  const handleCaptureWhGps = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setWhGpsStatus('error');
      setWhSettingsError('Perangkat ini tidak mendukung penandaan lokasi GPS otomatis.');
      return;
    }
    setWhGpsStatus('locating');
    setWhSettingsError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        if (!isValidLatitude(lat) || !isValidLongitude(lng)) {
          setWhGpsStatus('error');
          setWhSettingsError('Lokasi GPS tidak terbaca dengan benar. Coba lagi di tempat terbuka.');
          return;
        }
        setWhLat(lat);
        setWhLng(lng);
        setWhGpsStatus('success');
      },
      () => {
        setWhGpsStatus('error');
        setWhSettingsError('Izin lokasi belum aktif atau sinyal GPS lemah. Lokasi lama tetap dipertahankan.');
      },
      { enableHighAccuracy: false, timeout: 7000, maximumAge: 60000 }
    );
  };

  const handleSaveWhSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!whTargetId) return;
    if (!whAreaLabel.trim() || whAreaLabel.trim().length < 2) {
      setWhSettingsError('Isi nama lokasi / patokan gudang minimal 2 huruf agar mudah dikenali mandor.');
      return;
    }
    const quota = Number(whQuotaKg);
    const baseTr = Number(whBaseTransport);
    const perKmTr = Number(whPerKmTransport);
    const buyA = Number(whBuyA);
    const buyB = Number(whBuyB);
    const buyC = Number(whBuyC);
    const sellA = Number(whSellA);
    const sellB = Number(whSellB);
    const sellC = Number(whSellC);

    if (
      !Number.isFinite(quota) ||
      quota < 10 ||
      !Number.isFinite(baseTr) ||
      baseTr < 0 ||
      !Number.isFinite(perKmTr) ||
      perKmTr < 0 ||
      [buyA, buyB, buyC, sellA, sellB, sellC].some((v) => !Number.isFinite(v) || v < 500)
    ) {
      setWhSettingsError('Pastikan kuota harian, ongkir, dan harga semua terisi angka yang benar.');
      return;
    }

    setWhSettingsError(null);
    setSavingWhSettings(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateWarehousePricing(whTargetId, {
        area_label: whAreaLabel.trim(),
        lat: isValidLatitude(whLat) ? whLat : undefined,
        lng: isValidLongitude(whLng) ? whLng : undefined,
        is_open: whIsOpen,
        accepts_self_dropoff: whAcceptsSelfDropoff,
        daily_quota_kg: Math.round(quota),
        base_transport_per_kg: Math.round(baseTr),
        transport_per_km_per_kg: Math.round(perKmTr),
        buying_prices: {
          grade_a_peko: Math.round(buyA),
          grade_b_young: Math.round(buyB),
          grade_c_mature: Math.round(buyC),
        },
        selling_prices: {
          grade_a_peko: Math.round(sellA),
          grade_b_young: Math.round(sellB),
          grade_c_mature: Math.round(sellC),
        },
      });
      setWarehouses(res.warehouses);
      writeCachedDestinations(res.warehouses, readCachedDestinations().umkm_destinations);
      setShowWhSettings(false);
      await loadAll();
      setFeedback({
        type: 'success',
        text: `Lokasi & harga ${res.warehouse.name} diperbarui.`,
      });
    } catch (err) {
      setWhSettingsError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan gudang.');
    } finally {
      setSavingWhSettings(false);
    }
  };

  // Live preview of mandor payout during warehouse verification
  const inspectingWh = inspectingBatch
    ? warehouses.find((w) => w.id === inspectingBatch.target_warehouse_id) || null
    : null;
  const inspectingTransportPerKg = (() => {
    if (!inspectingBatch) return 0;
    if (inspectingBatch.delivery_mode === 'self_dropoff') return 0;
    if (inspectingWh) {
      return calculateTransportPerKg({
        distanceKm: inspectingBatch.distance_km_snapshot ?? inspectingWh.distance_km,
        basePerKg: inspectingWh.base_transport_per_kg,
        perKmPerKg: inspectingWh.transport_per_km_per_kg,
        fallbackPerKg: inspectingWh.transport_cost_per_kg,
        deliveryMode: 'pickup',
      });
    }
    if (
      typeof inspectingBatch.estimated_transport_cost_idr === 'number' &&
      inspectingBatch.weight_kg > 0
    ) {
      return Math.max(0, Math.round(inspectingBatch.estimated_transport_cost_idr / inspectingBatch.weight_kg));
    }
    return 0;
  })();
  const getVerifyPricePerKg = (grade: TeaGrade): number => {
    if (!inspectingBatch) return 0;
    if (inspectingBatch.target_destination_type !== 'umkm' && inspectingWh) {
      return inspectingWh.buying_prices[grade];
    }
    if (inspectingBatch.final_grade === grade && typeof inspectingBatch.estimated_unit_price_idr === 'number') {
      return inspectingBatch.estimated_unit_price_idr;
    }
    const defaults: Record<TeaGrade, number> = {
      grade_a_peko: 8500,
      grade_b_young: 6800,
      grade_c_mature: 4500,
    };
    return defaults[grade];
  };
  const previewGrossIdr = inspectingBatch
    ? verifyMode === 'split'
      ? Math.round(
          (Number(splitGradeA) || 0) * getVerifyPricePerKg('grade_a_peko') +
            (Number(splitGradeB) || 0) * getVerifyPricePerKg('grade_b_young') +
            (Number(splitGradeC) || 0) * getVerifyPricePerKg('grade_c_mature')
        )
      : Math.round(numericVerifyWeight * getVerifyPricePerKg(verifyGrade))
    : 0;
  const previewTransportIdr = Math.round(numericVerifyWeight * inspectingTransportPerKg);
  const previewNetPayoutIdr = Math.max(0, previewGrossIdr - previewTransportIdr);

  const handleQrDetected = (rawCode: string) => {
    const cleaned = rawCode.trim().toUpperCase();
    const blockCodeFromQr = cleaned.startsWith('TEASTOCK:') ? cleaned.replace('TEASTOCK:', '') : cleaned;

    // 1. Check exact harvest batch code (PAN-...)
    const matchedBatch = batches.find((b) => b.batch_code.toUpperCase() === cleaned);
    if (matchedBatch) {
      setShowQrScanner(false);
      setQrError(null);
      if (matchedBatch.status === 'submitted') {
        onChangeTab('intake');
        openVerifyDrawer(matchedBatch);
      } else {
        onChangeTab('intake');
        setFeedback({
          type: 'success',
          text: `Setoran ${matchedBatch.batch_code} sudah selesai diperiksa (${BATCH_STATUS_LABELS[matchedBatch.status]}).`,
        });
      }
      return;
    }

    // 2. Check block board QR (TEASTOCK:BLK-A1 or BLK-A1)
    const matchedBlock = blocks.find((blk) => blk.block_code.toUpperCase() === blockCodeFromQr);
    if (matchedBlock) {
      const pendingFromBlock = batches.find(
        (b) => b.status === 'submitted' && b.block_code.toUpperCase() === matchedBlock.block_code.toUpperCase()
      );
      setShowQrScanner(false);
      setQrError(null);
      if (pendingFromBlock) {
        onChangeTab('intake');
        openVerifyDrawer(pendingFromBlock);
      } else {
        onChangeTab('intake');
        setFeedback({
          type: 'success',
          text: `Blok ${matchedBlock.block_code} (${matchedBlock.block_name}) berhasil dipindai. Belum ada kiriman menunggu timbang.`,
        });
      }
      return;
    }

    // 3. Check UMKM order code (ORD-...)
    const matchedOrder = orders.find((o) => o.order_code.toUpperCase() === cleaned);
    if (matchedOrder) {
      setShowQrScanner(false);
      setQrError(null);
      setHighlightedOrderCode(matchedOrder.order_code);
      onChangeTab('orders');
      setFeedback({
        type: 'success',
        text: `Pesanan ${matchedOrder.order_code} (${matchedOrder.organization_name}) ditemukan.`,
      });
      return;
    }

    // 4. Check FIFO/FEFO lot code (LOT-...)
    const matchedLot = lots.find((l) => l.lot_code.toUpperCase() === cleaned);
    if (matchedLot) {
      const parentItem = items.find((i) => i.id === matchedLot.inventory_item_id);
      setShowQrScanner(false);
      setQrError(null);
      onChangeTab('inventory');
      if (parentItem) {
        setStageFilter('all');
        setStockSearch(parentItem.name);
        setFeedback({
          type: 'success',
          text: `Batch ${matchedLot.lot_code} (${matchedLot.remaining_qty} ${parentItem.unit}) berada di stok ${parentItem.name}.`,
        });
      }
      return;
    }

    setQrError('Kode QR tidak ditemukan di data gudang. Coba pilih langsung dari daftar di bawah.');
  };

  const adjustVerifyWeight = (delta: number) => {
    const next = Math.min(500, Math.max(0.5, Math.round((numericVerifyWeight + delta) * 10) / 10));
    setVerifyWeight(String(next));
    setVerifyError(null);
  };

  const handleVerifyDecision = async (decision: 'verified' | 'rejected') => {
    if (!inspectingBatch) return;
    setVerifyError(null);

    if (decision === 'verified') {
      if (numericVerifyWeight < 0.5 || numericVerifyWeight > 500) {
        setVerifyError('Berat timbang ulang harus antara 0,5 hingga 500 kg.');
        return;
      }
      if (requiresVarianceReason && varianceReason.trim().length < 3) {
        setVerifyError('Berat berbeda minimal 0,5 kg dari catatan kebun. Mohon isi alasan selisih.');
        return;
      }
      if (verifyMode === 'split' && !splitMatchesWeight) {
        setVerifyError(
          `Total pecahan (${splitSum.toFixed(1)} kg) harus sama dengan berat timbang ulang (${numericVerifyWeight.toFixed(1)} kg).`
        );
        return;
      }
    }

    setSavingAction(true);
    setFeedback(null);

    try {
      if (decision === 'rejected') {
        const res = await apiClient.verifyHarvestBatch(inspectingBatch.id, {
          decision: 'rejected',
          warehouse_notes: warehouseNotes,
        });
        setInspectingBatch(null);
        await loadAll();
        setFeedback({ type: 'success', text: `Setoran ${res.batch.batch_code} ditandai perlu pengecekan ulang.` });
        return;
      }

      if (verifyMode === 'split') {
        const rawSplits: BatchSplitAllocation[] = [
          { grade: 'grade_a_peko', weight_kg: Number(splitGradeA) || 0 },
          { grade: 'grade_b_young', weight_kg: Number(splitGradeB) || 0 },
          { grade: 'grade_c_mature', weight_kg: Number(splitGradeC) || 0 },
        ];
        const splits = rawSplits.filter((s) => s.weight_kg > 0);

        const res = await apiClient.verifyHarvestBatch(inspectingBatch.id, {
          decision: 'split_verified',
          verified_weight_kg: numericVerifyWeight,
          variance_reason: requiresVarianceReason ? varianceReason.trim() : undefined,
          split_allocations: splits,
          intake_target: intakeTarget,
          warehouse_notes: warehouseNotes,
        });
        setInspectingBatch(null);
        await loadAll();
        setFeedback({
          type: 'success',
          text: `Setoran ${res.batch.batch_code} selesai pecah mutu (${numericVerifyWeight.toFixed(1)} kg).`,
        });
      } else {
        const res = await apiClient.verifyHarvestBatch(inspectingBatch.id, {
          decision: 'verified',
          accepted_grade: verifyGrade,
          verified_weight_kg: numericVerifyWeight,
          variance_reason: requiresVarianceReason ? varianceReason.trim() : undefined,
          intake_target: intakeTarget,
          warehouse_notes: warehouseNotes,
        });
        setInspectingBatch(null);
        await loadAll();
        setFeedback({
          type: 'success',
          text: `Setoran ${res.batch.batch_code} diterima ke gudang (${numericVerifyWeight.toFixed(1)} kg).`,
        });
      }
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : 'Gagal memproses verifikasi.');
    } finally {
      setSavingAction(false);
    }
  };

  const openProcessModal = () => {
    const firstRaw = items.find((i) => i.stage === 'raw_leaf' && i.available_qty > 0) || items[0];
    const firstProc = items.find((i) => i.stage === 'processed_tea') || items[1];
    if (firstRaw) setProcInputId(firstRaw.id);
    if (firstProc) setProcOutputId(firstProc.id);
    setProcInputQty('40');
    setProcOutputQty('10');
    setConfirmYieldAnomaly(false);
    setYieldAnomalyRequired(false);
    setProcNote('');
    setProcessError(null);
    setProcessStep(1);
    setShowProcessModal(true);
  };

  const selectedProcInput = items.find((i) => i.id === procInputId);
  const selectedProcOutput = items.find((i) => i.id === procOutputId);
  const selectedInputLots = lots
    .filter((l) => l.inventory_item_id === procInputId && l.remaining_qty > 0)
    .sort((a, b) => new Date(a.best_before_at).getTime() - new Date(b.best_before_at).getTime());

  const procRatio =
    Number(procInputQty) > 0 && Number(procOutputQty) > 0
      ? Number(procOutputQty) / Number(procInputQty)
      : 0;
  const isOutOfNormalYield =
    selectedProcInput?.stage === 'raw_leaf' &&
    selectedProcOutput?.stage === 'processed_tea' &&
    procRatio > 0 &&
    (procRatio < 0.15 || procRatio > 0.35);

  const handleSaveProcessBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setProcessError(null);

    if (Number(procInputQty) <= 0 || Number(procOutputQty) <= 0) {
      setProcessError('Jumlah bahan dan hasil jadi harus lebih dari 0.');
      return;
    }

    setSavingAction(true);
    setFeedback(null);
    try {
      const res = await apiClient.createProcessingBatch({
        input_item_id: procInputId,
        output_item_id: procOutputId,
        input_qty: Number(procInputQty),
        output_qty: Number(procOutputQty),
        confirm_yield_anomaly: confirmYieldAnomaly,
        note: procNote,
      });
      setShowProcessModal(false);
      await loadAll();
      setFeedback({
        type: 'success',
        text: `Pengolahan ${res.processing_batch.process_code} tercatat (hasil ${(res.processing_batch.yield_ratio * 100).toFixed(1)}%).`,
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CONFIRM_YIELD_ANOMALY') {
        setYieldAnomalyRequired(true);
      }
      setProcessError(err instanceof Error ? err.message : 'Gagal mencatat pengolahan.');
    } finally {
      setSavingAction(false);
    }
  };

  const openInventoryDrawer = (
    item: InventoryItem,
    defaultMode: 'convert_wip' | 'adjust_stock' | 'update_reason'
  ) => {
    setEditingInv(item);
    setInvAction(defaultMode);
    setConvertWipQty(item.wip_qty > 0 ? String(item.wip_qty) : '');
    setAdjustAvailQty(String(item.available_qty));
    setStatusReason(item.stock_status_reason);
    setStatusExplanation(item.status_explanation);
    setNextEta(item.next_estimated_arrival ? item.next_estimated_arrival.slice(0, 16) : '');
    setInvNote('');
    setInvError(null);
  };

  const handleSaveInventory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingInv) return;
    setInvError(null);
    setSavingAction(true);
    setFeedback(null);
    try {
      await apiClient.updateInventory(editingInv.id, {
        action: invAction,
        convert_wip_qty: invAction === 'convert_wip' ? Number(convertWipQty) : undefined,
        adjust_available_qty: invAction === 'adjust_stock' ? Number(adjustAvailQty) : undefined,
        stock_status_reason: statusReason,
        status_explanation: statusExplanation,
        next_estimated_arrival: nextEta ? new Date(nextEta).toISOString() : null,
        note: invNote,
      });
      setEditingInv(null);
      await loadAll();
      setFeedback({ type: 'success', text: `Stok ${editingInv.name} berhasil diperbarui.` });
    } catch (err) {
      setInvError(err instanceof Error ? err.message : 'Gagal memperbarui stok.');
    } finally {
      setSavingAction(false);
    }
  };

  const openPriceModal = (item: InventoryItem) => {
    setPriceItem(item);
    setNewPriceInput(String(item.unit_price_idr));
    setPriceError(null);
  };

  const handleSavePrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!priceItem) return;
    const numericPrice = Number(newPriceInput);
    if (!Number.isFinite(numericPrice) || numericPrice <= 0) {
      setPriceError('Masukkan harga satuan yang valid lebih dari Rp 0.');
      return;
    }
    setPriceError(null);
    setSavingPrice(true);
    setFeedback(null);
    try {
      const res = await apiClient.updateItemPrice(priceItem.id, numericPrice);
      setPriceItem(null);
      await loadAll();
      setFeedback({
        type: 'success',
        text: `Harga ${res.inventory_item.name} diperbarui menjadi ${formatIdr(res.inventory_item.unit_price_idr)}/${res.inventory_item.unit}.`,
      });
    } catch (err) {
      setPriceError(err instanceof Error ? err.message : 'Gagal mengubah harga.');
    } finally {
      setSavingPrice(false);
    }
  };

  const handleOrderTransition = async (orderId: string, nextStatus: UmkmOrder['status']) => {
    setFeedback(null);
    setCancelOrderError(null);
    try {
      const res = await apiClient.updateOrderStatus(orderId, nextStatus);
      setOrderToCancel(null);
      await loadAll();
      setFeedback({
        type: 'success',
        text: `Pesanan ${res.order.order_code} diperbarui menjadi ${ORDER_STATUS_LABELS[res.order.status]}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengubah status pesanan.';
      if (orderToCancel) {
        setCancelOrderError(msg);
      } else {
        setFeedback({ type: 'error', text: msg });
      }
    }
  };

  const pendingBatches = batches.filter((b) => b.status === 'submitted');
  const processedHistory = batches.filter((b) => b.status !== 'submitted');
  const filteredItems = items.filter((i) => {
    const matchStage = stageFilter === 'all' || i.stage === stageFilter;
    const matchQuery =
      !stockSearch.trim() || i.name.toLowerCase().includes(stockSearch.trim().toLowerCase());
    return matchStage && matchQuery;
  });
  const priorityAlerts = recommendations.filter((r) => r.fifo_fefo_alert || r.priority_level === 'urgent');
  const computedYieldPct = procRatio > 0 ? (procRatio * 100).toFixed(1) : '0.0';

  const qrQuickOptions: QrQuickPickOption[] = [
    ...pendingBatches.map((b) => ({
      code: b.batch_code,
      title: `Setoran ${b.batch_code} (${b.weight_kg} kg)`,
      subtitle: `${b.block_code} · ${b.mandor_name} · Menunggu Timbang`,
    })),
    ...orders
      .filter((o) => o.status !== 'completed' && o.status !== 'cancelled')
      .slice(0, 6)
      .map((o) => ({
        code: o.order_code,
        title: `Pesanan ${o.order_code} (${o.requested_qty} ${o.unit})`,
        subtitle: `${o.organization_name} · ${ORDER_STATUS_LABELS[o.status]}`,
      })),
    ...blocks.slice(0, 6).map((blk) => ({
      code: blk.qr_payload,
      title: `${blk.block_name}`,
      subtitle: `${blk.block_code} · ${blk.qr_payload}`,
    })),
  ];

  return (
    <div className="space-y-3.5 sm:space-y-5">
      {(!isOnline || usingCache) && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-950 sm:text-sm">
          <WifiOff className="h-4 w-4 shrink-0 text-amber-700" />
          <span>
            {!isOnline
              ? 'Sinyal putus. Menampilkan data gudang terakhir di HP.'
              : 'Menampilkan data tersimpan di HP sambil menunggu koneksi stabil.'}
          </span>
        </div>
      )}

      {/* Compact unboxed page header */}
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0">
          <h1 className="font-display text-lg font-bold tracking-tight text-[#17211B] sm:text-2xl">
            {activeTab === 'intake'
              ? 'Penerimaan Hasil Kebun'
              : activeTab === 'inventory'
                ? 'Stok & Pengolahan'
                : 'Pesanan Mitra UMKM'}
          </h1>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[#526056] sm:text-sm">
            <span className="truncate max-w-[120px] sm:max-w-none">{user.full_name}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{pendingBatches.length} antrean</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">{blocks.length} blok</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={openWhSettings}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-2.5 text-xs font-semibold text-[#17211B] hover:bg-[#EDF2EE] whitespace-nowrap sm:min-h-[44px] sm:px-3.5 sm:text-sm"
          >
            <MapPin className="h-4 w-4 text-[#1B4D3E]" />
            <span className="hidden sm:inline">Lokasi &amp; Harga</span>
            <span className="sm:hidden">Lokasi</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setQrError(null);
              setShowQrScanner(true);
            }}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-[#1B4D3E] px-3 text-xs font-semibold text-white hover:bg-[#153D31] whitespace-nowrap sm:min-h-[44px] sm:px-3.5 sm:text-sm"
          >
            <QrCode className="h-4 w-4" />
            <span>Scan QR</span>
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            aria-label="Segarkan data gudang"
            className="inline-flex min-h-[42px] min-w-[42px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-2.5 text-xs font-medium text-[#1B4D3E] hover:bg-[#EDF2EE] sm:min-h-[44px] sm:px-3 sm:text-sm"
          >
            <RefreshCw className="h-4 w-4" />
            <span className="hidden sm:inline">Segarkan</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`flex items-start justify-between gap-2.5 rounded-2xl border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg hover:bg-black/5 text-[#526056]"
            aria-label="Tutup pemberitahuan"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#DCE2D7] bg-white py-16 text-sm text-[#526056]">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>Memuat data gudang...</span>
        </div>
      ) : null}

      {/* TAB 1: PENERIMAAN */}
      {!loading && activeTab === 'intake' && (
        <div className="space-y-6">
          <section className="rounded-2xl border border-[#DCE2D7] bg-white">
            <div className="border-b border-[#E6EAE1] px-4 py-3.5 sm:px-6">
              <h2 className="font-display text-base font-semibold text-[#17211B]">
                Menunggu Pemeriksaan Gudang ({pendingBatches.length})
              </h2>
            </div>

            {pendingBatches.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-[#526056]">
                Semua kiriman kebun sudah diperiksa.
              </div>
            ) : (
              <div className="divide-y divide-[#ECEFE8]">
                {pendingBatches.map((batch) => (
                  <div
                    key={batch.id}
                    className="flex flex-col justify-between gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-6"
                  >
                    <div className="flex items-start gap-3">
                      {batch.photo_storage_path && (
                        <img
                          src={batch.photo_storage_path}
                          alt={`Foto daun ${batch.batch_code}`}
                          className="h-14 w-14 shrink-0 rounded-xl border border-[#DCE2D7] object-cover"
                        />
                      )}
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 text-sm text-[#526056]">
                          <span className="font-mono-num font-semibold text-[#17211B]">{batch.batch_code}</span>
                          <span aria-hidden="true">·</span>
                          <span>{batch.block_code}</span>
                          <span aria-hidden="true">·</span>
                          <span>{batch.mandor_name}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatDateTimeId(batch.server_received_at)}</span>
                        </div>
                        <div className="text-base font-semibold text-[#17211B]">
                          {GRADE_LABELS[batch.final_grade].name}
                        </div>
                        {(batch.target_warehouse_name || batch.delivery_mode) && (
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#526056]">
                            {batch.target_warehouse_name && (
                              <span className="inline-flex items-center gap-1 font-medium text-[#1B4D3E]">
                                <MapPin className="h-3.5 w-3.5" />
                                {batch.target_warehouse_name}
                              </span>
                            )}
                            {batch.distance_km_snapshot !== undefined && batch.distance_km_snapshot !== null && (
                              <span className="font-mono-num">
                                · {formatDistanceFriendly(batch.distance_km_snapshot)}
                              </span>
                            )}
                            <span>
                              · {batch.delivery_mode === 'self_dropoff' ? 'Mandor Antar Sendiri (Rp 0)' : 'Diangkut'}
                            </span>
                          </div>
                        )}
                        {batch.ai_notes && <p className="text-sm text-[#526056]">{batch.ai_notes}</p>}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      <div className="text-left sm:text-right">
                        <div className="font-mono-num text-lg font-semibold text-[#17211B]">
                          {batch.weight_kg.toFixed(1)} kg
                        </div>
                        {typeof batch.estimated_net_payout_idr === 'number' && batch.estimated_net_payout_idr > 0 && (
                          <div className="font-mono-num text-xs font-medium text-[#1B4D3E]">
                            Est. bersih {formatIdr(batch.estimated_net_payout_idr)}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => openVerifyDrawer(batch)}
                        className="inline-flex min-h-[48px] items-center gap-1.5 rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31] whitespace-nowrap shrink-0"
                      >
                        <span>Periksa & Terima</span>
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-[#DCE2D7] bg-white">
            <div className="border-b border-[#E6EAE1] px-4 py-3.5 sm:px-6">
              <h2 className="font-display text-base font-semibold text-[#17211B]">Riwayat Penerimaan</h2>
            </div>
            <div className="divide-y divide-[#ECEFE8]">
              {processedHistory.slice(0, 8).map((batch) => {
                const netPay = batch.verified_net_payout_idr ?? batch.verified_total_idr;
                return (
                  <div
                    key={batch.id}
                    className="flex flex-col justify-between gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:px-6"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-x-2 text-sm text-[#526056]">
                        <span className="font-mono-num font-semibold text-[#17211B]">{batch.batch_code}</span>
                        <span aria-hidden="true">·</span>
                        <span>{batch.block_code}</span>
                        <span aria-hidden="true">·</span>
                        <span className={batch.status === 'rejected' ? 'font-semibold text-red-700' : 'text-[#1B4D3E] font-medium'}>
                          {BATCH_STATUS_LABELS[batch.status]}
                        </span>
                        {batch.target_warehouse_name && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{batch.target_warehouse_name}</span>
                          </>
                        )}
                      </div>
                      <div className="mt-0.5 text-sm font-medium text-[#17211B]">
                        {batch.status === 'split_verified' && batch.split_allocations
                          ? batch.split_allocations
                              .map((s) => `${GRADE_LABELS[s.grade].short}: ${s.weight_kg} kg`)
                              .join(' · ')
                          : GRADE_LABELS[batch.final_grade].name}
                      </div>
                      {batch.variance_reason && (
                        <div className="mt-0.5 text-xs text-amber-800">
                          Alasan selisih timbangan: {batch.variance_reason}
                        </div>
                      )}
                    </div>
                    <div className="text-left sm:text-right">
                      <div className="font-mono-num text-base font-semibold text-[#17211B]">
                        {(batch.verified_weight_kg || batch.weight_kg).toFixed(1)} kg
                      </div>
                      {batch.status !== 'rejected' && typeof netPay === 'number' && netPay > 0 && (
                        <div className="font-mono-num text-xs font-semibold text-[#1B4D3E]">
                          Bersih: {formatIdr(netPay)}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: STOK & OLAH */}
      {!loading && activeTab === 'inventory' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#DCE2D7] bg-white p-3.5 sm:rounded-2xl sm:p-4">
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-[#17211B] sm:text-base">
                Catat Olah & Kemas
              </h2>
              <p className="text-xs text-[#526056]">
                Ubah daun basah jadi teh curah atau kemasan.
              </p>
            </div>
            <button
              type="button"
              onClick={openProcessModal}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-[#1B4D3E] px-3.5 text-xs font-semibold text-white hover:bg-[#153D31] whitespace-nowrap shrink-0 sm:px-4 sm:text-sm"
            >
              <Factory className="h-4 w-4" />
              <span>Catat Olah</span>
            </button>
          </div>

          {priorityAlerts.length > 0 && (
            <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 sm:rounded-2xl sm:p-4">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-amber-950 sm:text-sm">
                <AlertTriangle className="h-4 w-4 text-amber-700" />
                <span>Prioritas Olah & Stok</span>
              </div>
              <div className="divide-y divide-amber-200/70">
                {priorityAlerts.slice(0, 3).map((rec) => (
                  <div key={rec.inventory_item_id} className="py-2 first:pt-0 last:pb-0 text-xs sm:text-sm">
                    <div className="font-semibold text-[#17211B]">{rec.item_name}</div>
                    {rec.fifo_fefo_alert && <p className="font-medium text-amber-900">{rec.fifo_fefo_alert}</p>}
                    <p className="text-[#526056]">{rec.guidance_text}</p>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="space-y-2.5">
            <input
              type="text"
              value={stockSearch}
              onChange={(e) => setStockSearch(e.target.value)}
              placeholder="Cari produk teh (Grade A, Kemasan...)"
              className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] bg-white px-3.5 text-sm focus:border-[#1B4D3E] focus:outline-none"
            />
            <div className="grid grid-cols-4 gap-1 rounded-xl border border-[#DCE2D7] bg-[#EDF1EB] p-1">
              {([
                { id: 'all', label: 'Semua' },
                { id: 'raw_leaf', label: 'Basah' },
                { id: 'processed_tea', label: 'Curah' },
                { id: 'packaged_product', label: 'Kemasan' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStageFilter(tab.id)}
                  className={`min-h-[40px] rounded-lg px-1.5 text-xs font-semibold transition-colors whitespace-nowrap sm:text-sm ${
                    stageFilter === tab.id ? 'bg-white text-[#17211B] shadow-sm' : 'text-[#526056] hover:text-[#17211B]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => {
              const reasonMeta = STOCK_REASON_LABELS[item.stock_status_reason];
              const isZero = item.available_qty <= 0;
              const itemLots = lots
                .filter((l) => l.inventory_item_id === item.id)
                .sort((a, b) => new Date(a.best_before_at).getTime() - new Date(b.best_before_at).getTime());

              return (
                <article
                  key={item.id}
                  className="flex flex-col justify-between rounded-xl border border-[#DCE2D7] bg-white p-3.5 sm:rounded-2xl sm:p-4"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium text-[#526056] sm:text-xs">
                          {STAGE_LABELS[item.stage]} · {reasonMeta.label}
                        </div>
                        <h2 className="mt-0.5 font-display text-base font-semibold text-[#17211B] sm:text-lg">
                          {item.name}
                        </h2>
                      </div>
                      <div className="shrink-0 text-right font-mono-num text-xs font-bold text-[#1B4D3E] sm:text-sm">
                        {formatIdr(item.unit_price_idr)}/{item.unit}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 border-y border-[#ECEFE8] py-2 text-center">
                      <div>
                        <div className="text-[11px] text-[#526056]">Siap Pakai</div>
                        <div
                          className={`font-mono-num text-sm font-bold sm:text-base ${
                            isZero ? 'text-amber-800' : 'text-[#1B4D3E]'
                          }`}
                        >
                          {item.available_qty} {item.unit}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#526056]">Diolah</div>
                        <div className="font-mono-num text-sm font-semibold text-[#17211B] sm:text-base">
                          {item.wip_qty} {item.unit}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#526056]">Aman</div>
                        <div className="font-mono-num text-sm font-semibold text-[#17211B] sm:text-base">
                          {item.safety_stock_qty} {item.unit}
                        </div>
                      </div>
                    </div>

                    {itemLots.length > 0 && (
                      <div className="space-y-0.5 text-xs text-[#526056]">
                        <div className="font-semibold text-[#17211B]">Urutan FEFO:</div>
                        {itemLots.slice(0, 2).map((lot) => (
                          <div key={lot.id} className="flex justify-between gap-2">
                            <span className="font-mono-num font-semibold text-[#1B4D3E]">{lot.lot_code}</span>
                            <span className="font-mono-num">
                              {lot.remaining_qty} {item.unit} · s.d. {formatDateTimeId(lot.best_before_at)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div
                      className={`border-l-2 pl-2.5 text-xs leading-relaxed ${
                        isZero ? 'border-amber-400 text-amber-950' : 'border-[#D7E0D7] text-[#435247]'
                      }`}
                    >
                      <span className="font-semibold">{isZero ? 'Kosong: ' : 'Info: '}</span>
                      <span>{item.status_explanation}</span>
                      {item.next_estimated_arrival && (
                        <div className="mt-1 flex items-center gap-1 font-mono-num font-semibold text-[#1B4D3E]">
                          <Clock className="h-3 w-3 shrink-0" />
                          <span>Siap: {formatDateTimeId(item.next_estimated_arrival)}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-3.5 space-y-2 border-t border-[#ECEFE8] pt-3">
                    {item.wip_qty > 0 && (
                      <button
                        type="button"
                        onClick={() => openInventoryDrawer(item, 'convert_wip')}
                        className="flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-[#1B4D3E] px-3 text-xs font-semibold text-white hover:bg-[#153D31] sm:text-sm"
                      >
                        <Package className="h-4 w-4" />
                        <span>Selesaikan yang Diolah</span>
                      </button>
                    )}
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => openInventoryDrawer(item, 'adjust_stock')}
                        className="min-h-[42px] rounded-xl border border-[#DCE2D7] bg-white px-2 text-xs font-medium text-[#17211B] hover:bg-[#F3F5F0]"
                      >
                        Stok
                      </button>
                      <button
                        type="button"
                        onClick={() => openInventoryDrawer(item, 'update_reason')}
                        className="inline-flex min-h-[42px] items-center justify-center gap-1 rounded-xl border border-[#DCE2D7] bg-white px-2 text-xs font-medium text-[#17211B] hover:bg-[#F3F5F0]"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        <span>Info</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openPriceModal(item)}
                        className="inline-flex min-h-[42px] items-center justify-center gap-1 rounded-xl border border-[#DCE2D7] bg-[#F8FAF7] px-2 text-xs font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE]"
                      >
                        <DollarSign className="h-3.5 w-3.5" />
                        <span>Harga</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* TAB 4: PESANAN & MUTASI */}
      {!loading && activeTab === 'orders' && (
        <div className="space-y-4">
          {financeSummary && (
            <section className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3">
              <div className="rounded-xl border border-[#DCE2D7] bg-white p-3 sm:rounded-2xl sm:p-4">
                <div className="text-xs font-medium text-[#526056]">Belanja Kebun</div>
                <div className="mt-0.5 font-mono-num text-base font-bold text-[#17211B] sm:text-xl">
                  {formatIdr(financeSummary.harvest_purchase_idr)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6B796E] sm:text-xs">Setoran diterima</div>
              </div>
              <div className="rounded-xl border border-[#DCE2D7] bg-white p-3 sm:rounded-2xl sm:p-4">
                <div className="text-xs font-medium text-[#526056]">Jual ke UMKM</div>
                <div className="mt-0.5 font-mono-num text-base font-bold text-[#1B4D3E] sm:text-xl">
                  {formatIdr(financeSummary.umkm_sales_active_idr)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6B796E] sm:text-xs">
                  Lunas: {formatIdr(financeSummary.umkm_sales_completed_idr)}
                </div>
              </div>
              <div className="col-span-2 rounded-xl border border-[#DCE2D7] bg-white p-3 sm:col-span-1 sm:rounded-2xl sm:p-4">
                <div className="text-xs font-medium text-[#526056]">Selisih Usaha Gudang</div>
                <div
                  className={`mt-0.5 font-mono-num text-base font-bold sm:text-xl ${
                    financeSummary.gross_margin_idr >= 0 ? 'text-[#1B4D3E]' : 'text-amber-800'
                  }`}
                >
                  {formatIdr(financeSummary.gross_margin_idr)}
                </div>
                <div className="mt-0.5 text-[11px] text-[#6B796E] sm:text-xs">Penjualan dikurangi beli kebun</div>
              </div>
            </section>
          )}

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="rounded-2xl border border-[#DCE2D7] bg-white lg:col-span-7">
              <div className="border-b border-[#E6EAE1] px-4 py-3.5 sm:px-6">
                <h2 className="font-display text-base font-semibold text-[#17211B]">
                  Pesanan & Pre-Order UMKM ({orders.length})
                </h2>
              </div>

              {orders.length === 0 ? (
                <div className="px-6 py-10 text-center text-sm text-[#526056]">Belum ada pesanan mitra UMKM.</div>
              ) : (
                <div className="divide-y divide-[#ECEFE8]">
                  {orders.map((order) => {
                    const isHighlighted = highlightedOrderCode === order.order_code;
                    return (
                      <div
                        key={order.id}
                        className={`space-y-3 px-4 py-4 sm:px-6 ${isHighlighted ? 'bg-emerald-50/70' : ''}`}
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 text-sm text-[#526056]">
                            <span className="font-mono-num font-semibold text-[#17211B]">{order.order_code}</span>
                            <span aria-hidden="true">·</span>
                            <span>{order.organization_name}</span>
                            {order.is_preorder && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-semibold text-amber-800">Pesan Duluan</span>
                              </>
                            )}
                          </div>
                          <div className="text-base font-semibold text-[#17211B]">
                            {GRADE_LABELS[order.grade].short} ({STAGE_LABELS[order.stage]}) —{' '}
                            <span className="font-mono-num">
                              {order.requested_qty} {order.unit}
                            </span>
                          </div>
                          <div className="text-sm text-[#526056]">
                            {ORDER_STATUS_LABELS[order.status]} ·{' '}
                            {order.is_preorder
                              ? `Perkiraan ${formatIdr(order.estimated_total_idr ?? order.total_price_idr)} (dikunci saat disetujui)`
                              : formatIdr(order.final_total_idr ?? order.total_price_idr)}
                          </div>
                          {(order.warehouse_name || (order.shipping_cost_idr ?? 0) > 0) && (
                            <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#526056]">
                              {order.warehouse_name && <span>Dari: {order.warehouse_name}</span>}
                              {typeof order.distance_km_snapshot === 'number' && order.distance_km_snapshot > 0 && (
                                <span className="font-mono-num">
                                  · {formatDistanceFriendly(order.distance_km_snapshot)}
                                </span>
                              )}
                              {typeof order.subtotal_items_idr === 'number' && (
                                <span className="font-mono-num">
                                  · Barang {formatIdr(order.subtotal_items_idr)} + Ongkir{' '}
                                  {formatIdr(order.shipping_cost_idr ?? 0)}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                      {order.status !== 'completed' && order.status !== 'cancelled' && (
                        <div className="flex flex-wrap gap-2">
                          {order.status === 'pending' && (
                            <button
                              type="button"
                              onClick={() => void handleOrderTransition(order.id, 'approved')}
                              className="min-h-[46px] rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31]"
                            >
                              Setujui Pesanan
                            </button>
                          )}
                          {order.status === 'approved' && (
                            <button
                              type="button"
                              onClick={() => void handleOrderTransition(order.id, 'dispatched')}
                              className="min-h-[46px] rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31]"
                            >
                              Tandai Dikirim
                            </button>
                          )}
                          {order.status === 'dispatched' && (
                            <button
                              type="button"
                              onClick={() => void handleOrderTransition(order.id, 'completed')}
                              className="min-h-[46px] rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31]"
                            >
                              Selesaikan
                            </button>
                          )}
                          {(order.status === 'pending' || order.status === 'approved') && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancelOrderError(null);
                                setOrderToCancel(order);
                              }}
                              className="min-h-[46px] rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-700 hover:bg-red-50"
                            >
                              Batalkan
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-[#DCE2D7] bg-white lg:col-span-5">
            <div className="border-b border-[#E6EAE1] px-4 py-3.5 sm:px-6">
              <h2 className="font-display text-base font-semibold text-[#17211B]">Catatan Keluar-Masuk Stok</h2>
            </div>
            <div className="divide-y divide-[#ECEFE8]">
              {movements.slice(0, 10).map((mov) => (
                <div key={mov.id} className="px-4 py-3.5 sm:px-5">
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-mono-num font-semibold text-[#17211B]">{mov.reference_code}</span>
                    <span className={`font-mono-num font-semibold ${mov.delta_qty >= 0 ? 'text-[#1B4D3E]' : 'text-amber-800'}`}>
                      {mov.delta_qty >= 0 ? `+${mov.delta_qty}` : mov.delta_qty}
                    </span>
                  </div>
                  <div className="mt-1 text-sm text-[#17211B]">{mov.note}</div>
                </div>
              ))}
            </div>
          </section>
          </div>
        </div>
      )}

      {/* Smart Scan QR Satu Pintu */}
      <QrScannerSheet
        open={showQrScanner}
        title="Scan QR Gudang Satu Pintu"
        subtitle="Arahkan kamera ke QR setoran panen (PAN-...), papan blok, kode lot, atau kode pesanan."
        placeholder="Ketik kode PAN-..., BLK-..., ORD-..., atau LOT-..."
        quickOptions={qrQuickOptions}
        errorMessage={qrError}
        onDetected={handleQrDetected}
        onClose={() => {
          setShowQrScanner(false);
          setQrError(null);
        }}
      />

      {/* Batch Verification Bottom Sheet */}
      {inspectingBatch && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl sm:p-6">
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                {inspectingBatch.photo_storage_path && (
                  <img
                    src={inspectingBatch.photo_storage_path}
                    alt={`Daun ${inspectingBatch.batch_code}`}
                    className="h-14 w-14 shrink-0 rounded-xl border border-[#DCE2D7] object-cover"
                  />
                )}
                <div>
                  <h3 className="font-display text-lg font-semibold text-[#17211B]">
                    Periksa Setoran {inspectingBatch.batch_code}
                  </h3>
                  <p className="text-sm text-[#526056]">
                    {inspectingBatch.block_code} · {inspectingBatch.mandor_name} ({inspectingBatch.weight_kg} kg)
                  </p>
                  {inspectingBatch.target_warehouse_name && (
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-[#1B4D3E]">
                      <span className="font-semibold">{inspectingBatch.target_warehouse_name}</span>
                      {inspectingBatch.distance_km_snapshot !== undefined &&
                        inspectingBatch.distance_km_snapshot !== null && (
                          <span className="font-mono-num">
                            · {formatDistanceFriendly(inspectingBatch.distance_km_snapshot)}
                          </span>
                        )}
                      <span>
                        · {inspectingBatch.delivery_mode === 'self_dropoff' ? 'Antar Sendiri' : 'Diangkut'}
                      </span>
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInspectingBatch(null)}
                aria-label="Tutup pemeriksaan"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#526056] hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {verifyError && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
                {verifyError}
              </div>
            )}

            {confirmRejectMode ? (
              <div className="mt-4 space-y-4">
                <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
                  Setoran ini akan dikembalikan ke status <strong>Perlu Pengecekan Ulang</strong> dan tidak masuk stok gudang.
                </div>
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                    Alasan Penolakan / Cek Ulang
                  </label>
                  <input
                    type="text"
                    value={warehouseNotes}
                    onChange={(e) => setWarehouseNotes(e.target.value)}
                    placeholder="Contoh: Daun terlalu basah / banyak ranting keras"
                    className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3.5 text-sm"
                  />
                </div>
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmRejectMode(false);
                      setVerifyError(null);
                    }}
                    className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] bg-white text-sm font-semibold text-[#17211B]"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={savingAction}
                    onClick={() => void handleVerifyDecision('rejected')}
                    className="min-h-[48px] flex-1 rounded-xl bg-red-700 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
                  >
                    {savingAction ? 'Menyimpan...' : 'Ya, Kembalikan / Tolak'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="flex items-center justify-between text-sm font-semibold text-[#526056]">
                  <span>Tahapan Pemeriksaan</span>
                  <span>Langkah {receiveStep} dari 2</span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {[1, 2].map((s) => (
                    <div
                      key={s}
                      className={`h-2 rounded-full transition-colors ${receiveStep >= s ? 'bg-[#1B4D3E]' : 'bg-[#E2E6DC]'}`}
                    />
                  ))}
                </div>

                {receiveStep === 1 && (
                  <div className="space-y-4 py-1">
                    <h4 className="text-base font-semibold text-[#17211B]">Langkah 1: Timbang Ulang & Mutu Daun</h4>
                    <div>
                      <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                        Berat Timbang Ulang Gudang (kg)
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => adjustVerifyWeight(-1)}
                          aria-label="Kurangi berat 1 kg"
                          className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-xl border border-[#DCE2D7] bg-[#F9FAF7] text-[#17211B]"
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <input
                          type="number"
                          step="0.1"
                          min="0.5"
                          max="500"
                          value={verifyWeight}
                          onChange={(e) => {
                            setVerifyWeight(e.target.value);
                            setVerifyError(null);
                          }}
                          className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] px-3.5 text-center font-mono-num text-lg font-semibold"
                        />
                        <button
                          type="button"
                          onClick={() => adjustVerifyWeight(1)}
                          aria-label="Tambah berat 1 kg"
                          className="flex min-h-[48px] min-w-[48px] items-center justify-center rounded-xl border border-[#DCE2D7] bg-[#F9FAF7] text-[#17211B]"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {requiresVarianceReason && (
                      <div className="space-y-2.5 rounded-2xl border border-amber-300 bg-amber-50 p-3.5">
                        <div className="text-sm font-semibold text-amber-950">
                          Selisih {weightDiff.toFixed(1)} kg dari catatan kebun ({inspectingBatch.weight_kg} kg). Wajib isi alasan selisih:
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {VARIANCE_REASON_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => {
                                setVarianceReason(preset);
                                setVerifyError(null);
                              }}
                              className={`min-h-[38px] rounded-lg border px-2.5 text-xs font-medium ${
                                varianceReason === preset
                                  ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                                  : 'border-amber-300 bg-white text-amber-950'
                              }`}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                        <input
                          type="text"
                          value={varianceReason}
                          onChange={(e) => {
                            setVarianceReason(e.target.value);
                            setVerifyError(null);
                          }}
                          placeholder="Tulis alasan selisih berat timbangan..."
                          className="min-h-[46px] w-full rounded-xl border border-amber-300 bg-white px-3.5 text-sm"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1 rounded-xl border border-[#DCE2D7] bg-[#EDF1EB] p-1">
                      <button
                        type="button"
                        onClick={() => setVerifyMode('single')}
                        className={`min-h-[44px] rounded-lg text-sm font-semibold ${
                          verifyMode === 'single' ? 'bg-white text-[#17211B] shadow-sm' : 'text-[#526056]'
                        }`}
                      >
                        Terima 1 Mutu
                      </button>
                      <button
                        type="button"
                        onClick={() => setVerifyMode('split')}
                        className={`min-h-[44px] rounded-lg text-sm font-semibold ${
                          verifyMode === 'split' ? 'bg-white text-[#17211B] shadow-sm' : 'text-[#526056]'
                        }`}
                      >
                        Pecah Mutu
                      </button>
                    </div>

                    {verifyMode === 'single' ? (
                      <div>
                        <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">Mutu Daun Diterima</label>
                        <select
                          value={verifyGrade}
                          onChange={(e) => setVerifyGrade(e.target.value as TeaGrade)}
                          className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] bg-white px-3 text-sm"
                        >
                          {(['grade_a_peko', 'grade_b_young', 'grade_c_mature'] as TeaGrade[]).map((g) => (
                            <option key={g} value={g}>
                              {GRADE_LABELS[g].name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div className="space-y-2.5 rounded-xl border border-[#E7EBE2] bg-[#F8FAF7] p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <span className="font-semibold text-[#17211B]">Rincian Pecah Mutu</span>
                          <span className={`font-mono-num font-bold ${splitMatchesWeight ? 'text-[#1B4D3E]' : 'text-red-700'}`}>
                            Total {splitSum.toFixed(1)} / {numericVerifyWeight.toFixed(1)} kg
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="block text-xs font-medium text-[#526056]">Grade A</label>
                            <input
                              type="number"
                              step="0.5"
                              min="0"
                              value={splitGradeA}
                              onChange={(e) => setSplitGradeA(e.target.value)}
                              className="mt-1 min-h-[46px] w-full rounded-lg border border-[#DCE2D7] bg-white px-2 font-mono-num text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#526056]">Grade B</label>
                            <input
                              type="number"
                              step="0.5"
                              min="0"
                              value={splitGradeB}
                              onChange={(e) => setSplitGradeB(e.target.value)}
                              className="mt-1 min-h-[46px] w-full rounded-lg border border-[#DCE2D7] bg-white px-2 font-mono-num text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-[#526056]">Grade C</label>
                            <input
                              type="number"
                              step="0.5"
                              min="0"
                              value={splitGradeC}
                              onChange={(e) => setSplitGradeC(e.target.value)}
                              className="mt-1 min-h-[46px] w-full rounded-lg border border-[#DCE2D7] bg-white px-2 font-mono-num text-sm"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setVerifyError(null);
                          setConfirmRejectMode(true);
                        }}
                        className="min-h-[48px] rounded-xl border border-red-200 bg-white px-4 text-sm font-semibold text-red-700 hover:bg-red-50"
                      >
                        Tolak / Cek Ulang
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (numericVerifyWeight < 0.5 || numericVerifyWeight > 500) {
                            setVerifyError('Berat timbang ulang harus 0,5 – 500 kg.');
                            return;
                          }
                          if (requiresVarianceReason && varianceReason.trim().length < 3) {
                            setVerifyError('Berat berbeda minimal 0,5 kg dari catatan kebun. Mohon isi alasan selisih terlebih dahulu.');
                            return;
                          }
                          if (verifyMode === 'split' && !splitMatchesWeight) {
                            setVerifyError(
                              `Total pecahan (${splitSum.toFixed(1)} kg) harus sama dengan berat timbang ulang (${numericVerifyWeight.toFixed(1)} kg).`
                            );
                            return;
                          }
                          setVerifyError(null);
                          setReceiveStep(2);
                        }}
                        className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31]"
                      >
                        <span>Lanjut ke Penempatan</span>
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                )}

                {receiveStep === 2 && (
                  <div className="space-y-4 py-1">
                    <h4 className="text-base font-semibold text-[#17211B]">Langkah 2: Penempatan di Gudang</h4>
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <button
                        type="button"
                        onClick={() => setIntakeTarget('ready_raw')}
                        className={`min-h-[60px] rounded-xl border px-3.5 py-2.5 text-left text-sm ${
                          intakeTarget === 'ready_raw'
                            ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                            : 'border-[#DCE2D7] bg-white text-[#17211B]'
                        }`}
                      >
                        <div className="font-semibold">Stok Daun Basah Siap Olah</div>
                        <div className="text-xs opacity-85">Langsung siap masuk pengolahan</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setIntakeTarget('wip_withering')}
                        className={`min-h-[60px] rounded-xl border px-3.5 py-2.5 text-left text-sm ${
                          intakeTarget === 'wip_withering'
                            ? 'border-[#1B4D3E] bg-[#1B4D3E] text-white'
                            : 'border-[#DCE2D7] bg-white text-[#17211B]'
                        }`}
                      >
                        <div className="font-semibold">Antrean Pelayuan Awal</div>
                        <div className="text-xs opacity-85">Masuk daftar tunggu layu</div>
                      </button>
                    </div>

                    <div>
                      <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">Catatan Gudang (Opsional)</label>
                      <input
                        type="text"
                        value={warehouseNotes}
                        onChange={(e) => setWarehouseNotes(e.target.value)}
                        placeholder="Contoh: Mutu baik, siap masuk mesin"
                        className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3.5 text-sm"
                      />
                    </div>

                    <div className="space-y-1.5 rounded-2xl border border-[#DCE2D7] bg-[#F8FAF7] p-3.5 text-sm">
                      <div className="flex items-center justify-between gap-2 text-[#526056]">
                        <span>Nilai Kotor Daun</span>
                        <span className="font-mono-num font-medium text-[#17211B]">{formatIdr(previewGrossIdr)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[#526056]">
                        <span>
                          Ongkir Angkut (
                          {inspectingBatch.delivery_mode === 'self_dropoff'
                            ? 'Antar Sendiri'
                            : formatDistanceFriendly(inspectingBatch.distance_km_snapshot)}
                          )
                        </span>
                        <span className="font-mono-num font-medium text-amber-800">
                          -{formatIdr(previewTransportIdr)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 border-t border-[#E2E6DC] pt-1.5 font-semibold">
                        <span className="text-[#17211B]">Terima Bersih Mandor</span>
                        <span className="font-mono-num text-base font-bold text-[#1B4D3E]">
                          {formatIdr(previewNetPayoutIdr)}
                        </span>
                      </div>
                    </div>

                    <div className="flex gap-2.5 pt-2">
                      <button
                        type="button"
                        onClick={() => setReceiveStep(1)}
                        className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-5 text-sm font-medium text-[#17211B]"
                      >
                        <ArrowLeft className="h-4 w-4" />
                        <span>Kembali</span>
                      </button>
                      <button
                        type="button"
                        disabled={savingAction}
                        onClick={() => void handleVerifyDecision('verified')}
                        className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-5 text-sm font-semibold text-white hover:bg-[#153D31]"
                      >
                        {savingAction && <Loader2 className="h-4 w-4 animate-spin" />}
                        <Check className="h-4 w-4" />
                        <span>Simpan ke Gudang</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Processing Modal (2-Step Mobile Wizard) */}
      {showProcessModal && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={handleSaveProcessBatch}
            className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl sm:p-6"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#17211B]">
                  Catat Olah / Kemas Produk
                </h3>
                <p className="text-sm text-[#526056]">Langkah {processStep} dari 2 · Ubah bahan jadi teh curah atau kemasan.</p>
              </div>
              <button
                type="button"
                onClick={() => setShowProcessModal(false)}
                aria-label="Tutup form pengolahan"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#526056] hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-1.5">
              {[1, 2].map((s) => (
                <div
                  key={s}
                  className={`h-1.5 rounded-full transition-colors ${processStep >= s ? 'bg-[#1B4D3E]' : 'bg-[#E2E6DC]'}`}
                />
              ))}
            </div>

            {processError && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
                {processError}
              </div>
            )}

            {processStep === 1 ? (
              <div className="mt-4 space-y-4">
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">1. Bahan yang Diolah</label>
                  <select
                    value={procInputId}
                    onChange={(e) => {
                      setProcInputId(e.target.value);
                      setProcessError(null);
                    }}
                    className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] bg-white px-3 text-sm"
                  >
                    {items
                      .filter((i) => i.stage !== 'packaged_product')
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name} (tersedia {i.available_qty} {i.unit})
                        </option>
                      ))}
                  </select>
                </div>

                {selectedInputLots.length > 0 && (
                  <div className="rounded-xl border border-[#E7EBE2] bg-[#F8FAF7] p-3 text-sm">
                    <div className="font-semibold text-[#17211B]">Prioritas Bahan Terlama Dipakai Dulu (FEFO):</div>
                    {selectedInputLots.slice(0, 2).map((lot) => (
                      <div key={lot.id} className="mt-1 flex justify-between text-xs text-[#526056]">
                        <span className="font-mono-num font-semibold text-[#1B4D3E]">{lot.lot_code}</span>
                        <span className="font-mono-num">
                          {lot.remaining_qty} {selectedProcInput?.unit} · baik s.d. {formatDateTimeId(lot.best_before_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">2. Hasil Produk Jadi</label>
                  <select
                    value={procOutputId}
                    onChange={(e) => {
                      setProcOutputId(e.target.value);
                      setProcessError(null);
                    }}
                    className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] bg-white px-3 text-sm"
                  >
                    {items
                      .filter((i) => i.stage !== 'raw_leaf')
                      .map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.name} ({STAGE_LABELS[i.stage]})
                        </option>
                      ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (procInputId === procOutputId) {
                      setProcessError('Bahan yang diolah dan hasil produk jadi harus berbeda.');
                      return;
                    }
                    setProcessError(null);
                    setProcessStep(2);
                  }}
                  className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31]"
                >
                  <span>Lanjut Masukkan Jumlah</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                {selectedInputLots[0] && (
                  <div className="rounded-xl border border-[#E7EBE2] bg-[#F8FAF7] px-3.5 py-2.5 text-xs text-[#526056]">
                    Otomatis memakai batch tertua dahulu:{' '}
                    <span className="font-mono-num font-semibold text-[#17211B]">{selectedInputLots[0].lot_code}</span>{' '}
                    ({selectedInputLots[0].remaining_qty} {selectedProcInput?.unit})
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                      Jumlah Bahan ({selectedProcInput?.unit || 'kg'})
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      required
                      value={procInputQty}
                      onChange={(e) => {
                        setProcInputQty(e.target.value);
                        setProcessError(null);
                      }}
                      className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-base font-semibold"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                      Hasil Jadi ({selectedProcOutput?.unit || 'kg'})
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      required
                      value={procOutputQty}
                      onChange={(e) => {
                        setProcOutputQty(e.target.value);
                        setProcessError(null);
                      }}
                      className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-base font-semibold"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between rounded-xl border border-[#E7EBE2] bg-[#F8FAF7] px-3.5 py-3 text-sm">
                  <span className="text-[#526056]">Perkiraan Hasil Olah</span>
                  <span className="font-mono-num text-base font-semibold text-[#1B4D3E]">{computedYieldPct}%</span>
                </div>

                {(isOutOfNormalYield || yieldAnomalyRequired) && (
                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                    <input
                      type="checkbox"
                      checked={confirmYieldAnomaly}
                      onChange={(e) => setConfirmYieldAnomaly(e.target.checked)}
                      className="mt-0.5 h-5 w-5 rounded border-amber-400 text-[#1B4D3E]"
                    />
                    <span>
                      Hasil olah berada di luar kisaran umum pengeringan (15%–35%). Saya pastikan angka timbangan ini sudah benar.
                    </span>
                  </label>
                )}

                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">Catatan (Opsional)</label>
                  <input
                    type="text"
                    value={procNote}
                    onChange={(e) => setProcNote(e.target.value)}
                    placeholder="Contoh: Pengeringan mesin batch pagi"
                    className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3 text-sm"
                  />
                </div>

                <div className="flex gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setProcessStep(1)}
                    className="inline-flex min-h-[48px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-5 text-sm font-medium text-[#17211B]"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span>Kembali</span>
                  </button>
                  <button
                    type="submit"
                    disabled={savingAction}
                    className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31]"
                  >
                    {savingAction && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>Simpan Hasil Olah</span>
                  </button>
                </div>
              </div>
            )}
          </form>
        </div>
      )}

      {/* Inventory Adjustment Sheet */}
      {editingInv && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={handleSaveInventory}
            className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl sm:p-6"
          >
            <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#17211B]">{editingInv.name}</h3>
                <p className="text-sm text-[#526056]">
                  Siap Pakai: {editingInv.available_qty} {editingInv.unit} · Sedang Diolah: {editingInv.wip_qty} {editingInv.unit}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingInv(null)}
                aria-label="Tutup pengaturan stok"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#526056] hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {invError && (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
                {invError}
              </div>
            )}

            <div className="mt-4 space-y-4">
              {invAction === 'convert_wip' && (
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                    Jumlah yang Selesai Diolah (Maks {editingInv.wip_qty} {editingInv.unit})
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    max={editingInv.wip_qty}
                    required
                    value={convertWipQty}
                    onChange={(e) => setConvertWipQty(e.target.value)}
                    className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-base font-semibold"
                  />
                </div>
              )}

              {invAction === 'adjust_stock' && (
                <div>
                  <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                    Jumlah Stok Sebenarnya ({editingInv.unit})
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    value={adjustAvailQty}
                    onChange={(e) => setAdjustAvailQty(e.target.value)}
                    className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-base font-semibold"
                  />
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">Status Ketersediaan</label>
                <select
                  value={statusReason}
                  onChange={(e) => setStatusReason(e.target.value as StockStatusReason)}
                  className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] bg-white px-3 text-sm"
                >
                  {(Object.keys(STOCK_REASON_LABELS) as StockStatusReason[]).map((key) => (
                    <option key={key} value={key}>
                      {STOCK_REASON_LABELS[key].label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">Penjelasan untuk Mitra UMKM</label>
                <textarea
                  rows={2}
                  value={statusExplanation}
                  onChange={(e) => setStatusExplanation(e.target.value)}
                  className="w-full rounded-xl border border-[#DCE2D7] p-3 text-sm"
                />
              </div>

              <div>
                <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                  Perkiraan Waktu Siap (Opsional)
                </label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setNextEta(formatLocalInputFromHours(6))}
                    className="min-h-[38px] rounded-lg border border-[#DCE2D7] bg-[#F8FAF7] px-3 text-xs font-semibold text-[#1B4D3E]"
                  >
                    +6 Jam Lagi
                  </button>
                  <button
                    type="button"
                    onClick={() => setNextEta(formatLocalInputFromHours(24))}
                    className="min-h-[38px] rounded-lg border border-[#DCE2D7] bg-[#F8FAF7] px-3 text-xs font-semibold text-[#1B4D3E]"
                  >
                    +1 Hari (Besok)
                  </button>
                  {nextEta && (
                    <button
                      type="button"
                      onClick={() => setNextEta('')}
                      className="min-h-[38px] rounded-lg border border-[#DCE2D7] bg-white px-3 text-xs font-medium text-[#526056]"
                    >
                      Kosongkan
                    </button>
                  )}
                </div>
                <input
                  type="datetime-local"
                  value={nextEta}
                  onChange={(e) => setNextEta(e.target.value)}
                  className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3.5 text-sm"
                />
              </div>

              <button
                type="submit"
                disabled={savingAction}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31]"
              >
                {savingAction && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Simpan Perubahan</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Price Edit Sheet */}
      {priceItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={handleSavePrice}
            className="w-full max-w-md rounded-t-3xl bg-white p-5 sm:rounded-3xl sm:p-6 space-y-4"
          >
            <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#17211B]">Atur Harga {priceItem.name}</h3>
                <p className="text-sm text-[#526056]">
                  Harga saat ini: {formatIdr(priceItem.unit_price_idr)} / {priceItem.unit}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPriceItem(null)}
                aria-label="Tutup ubah harga"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#526056]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {priceError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
                {priceError}
              </div>
            )}

            <div>
              <label className="mb-1.5 block text-sm font-semibold text-[#17211B]">
                Harga Satuan Baru (Rupiah per {priceItem.unit})
              </label>
              <input
                type="number"
                step="500"
                min="500"
                required
                value={newPriceInput}
                onChange={(e) => {
                  setNewPriceInput(e.target.value);
                  setPriceError(null);
                }}
                className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] px-3.5 font-mono-num text-base font-semibold"
              />
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setPriceItem(null)}
                className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] bg-white text-sm font-semibold text-[#17211B]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingPrice}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] text-sm font-semibold text-white hover:bg-[#153D31]"
              >
                {savingPrice && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>Simpan Harga</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cancel Order Confirm Sheet */}
      {orderToCancel && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="w-full max-w-sm rounded-t-3xl bg-white p-5 sm:rounded-3xl space-y-4">
            <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <h3 className="font-display text-lg font-semibold text-[#17211B]">Batalkan Pesanan {orderToCancel.order_code}?</h3>
            <p className="text-sm leading-relaxed text-[#526056]">
              Pesanan dari <strong>{orderToCancel.organization_name}</strong> akan dibatalkan dan stok yang sudah dialokasikan akan dikembalikan ke gudang.
            </p>
            {cancelOrderError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
                {cancelOrderError}
              </div>
            )}
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => setOrderToCancel(null)}
                className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] bg-white text-sm font-semibold text-[#17211B]"
              >
                Kembali
              </button>
              <button
                type="button"
                onClick={() => void handleOrderTransition(orderToCancel.id, 'cancelled')}
                className="min-h-[48px] flex-1 rounded-xl bg-red-700 text-sm font-semibold text-white hover:bg-red-800"
              >
                Ya, Batalkan
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Warehouse Location, Transport & Pricing Sheet */}
      {showWhSettings && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={handleSaveWhSettings}
            className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 sm:rounded-3xl sm:p-6 space-y-4"
          >
            <div className="mx-auto h-1.5 w-10 rounded-full bg-slate-200 sm:hidden" />
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-[#17211B]">Lokasi, Ongkir &amp; Harga Gudang</h3>
                <p className="text-sm text-[#526056]">
                  Atur titik lokasi agar jarak ke kebun mandor &amp; kedai UMKM otomatis terhitung.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowWhSettings(false)}
                aria-label="Tutup pengaturan gudang"
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-[#526056] hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {warehouses.length > 1 && (
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[#DCE2D7] bg-[#EDF1EB] p-1">
                {warehouses.map((wh) => (
                  <button
                    key={wh.id}
                    type="button"
                    onClick={() => populateWhForm(wh)}
                    className={`min-h-[44px] rounded-lg px-2 text-xs font-semibold transition-colors sm:text-sm ${
                      whTargetId === wh.id ? 'bg-white text-[#17211B] shadow-sm' : 'text-[#526056]'
                    }`}
                  >
                    {wh.name}
                  </button>
                ))}
              </div>
            )}

            {whSettingsError && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-800">
                {whSettingsError}
              </div>
            )}

            <div className="space-y-3 rounded-2xl border border-[#E7EBE2] bg-[#F8FAF7] p-3.5">
              <div className="text-sm font-semibold text-[#17211B]">1. Lokasi &amp; Titik Peta Gudang</div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#526056]">
                  Nama Area / Patokan Jalan (Mudah Dibaca Mandor)
                </label>
                <input
                  type="text"
                  required
                  value={whAreaLabel}
                  onChange={(e) => {
                    setWhAreaLabel(e.target.value);
                    setWhSettingsError(null);
                  }}
                  placeholder="Misal: Pangalengan · Jl. Raya Kebun"
                  className="min-h-[48px] w-full rounded-xl border border-[#DCE2D7] bg-white px-3.5 text-sm"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleCaptureWhGps}
                  disabled={whGpsStatus === 'locating'}
                  className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl border border-[#1B4D3E] bg-white px-3.5 text-sm font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE]"
                >
                  <Navigation className="h-4 w-4" />
                  <span>
                    {whGpsStatus === 'locating'
                      ? 'Mencari Lokasi HP...'
                      : 'Tandai Titik Lokasi Gudang (GPS)'}
                  </span>
                </button>
                {(() => {
                  const safeUrl = buildSafeMapsUrl(whLat, whLng);
                  return safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[#DCE2D7] bg-white px-3 text-xs font-semibold text-[#1B4D3E] hover:bg-[#EDF2EE]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Cek Peta</span>
                    </a>
                  ) : null;
                })()}
              </div>
              <div className="text-xs text-[#526056]">
                {whGpsStatus === 'success'
                  ? 'Titik lokasi baru berhasil diambil dari HP ini. Tekan Simpan di bawah.'
                  : isValidLatitude(whLat) && isValidLongitude(whLng)
                    ? 'Titik peta gudang sudah terpasang dan siap dipakai menghitung jarak otomatis.'
                    : 'Belum ada titik peta. Tekan tombol GPS saat berada di gudang.'}
              </div>
            </div>

            <div className="space-y-2.5 rounded-2xl border border-[#DCE2D7] bg-white p-3.5">
              <div className="text-sm font-semibold text-[#17211B]">2. Layanan Penerimaan Hari Ini</div>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3">
                <span className="text-sm text-[#17211B]">Buka menerima kiriman daun basah</span>
                <input
                  type="checkbox"
                  checked={whIsOpen}
                  onChange={(e) => setWhIsOpen(e.target.checked)}
                  className="h-5 w-5 rounded border-[#DCE2D7] accent-[#1B4D3E]"
                />
              </label>
              <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3">
                <span className="text-sm text-[#17211B]">Terima mandor antar sendiri (ongkir Rp 0)</span>
                <input
                  type="checkbox"
                  checked={whAcceptsSelfDropoff}
                  onChange={(e) => setWhAcceptsSelfDropoff(e.target.checked)}
                  className="h-5 w-5 rounded border-[#DCE2D7] accent-[#1B4D3E]"
                />
              </label>
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#526056]">Kuota Harian Gudang (kg)</label>
                <input
                  type="number"
                  min="10"
                  max="100000"
                  step="50"
                  required
                  value={whQuotaKg}
                  onChange={(e) => setWhQuotaKg(e.target.value)}
                  className="min-h-[46px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-sm font-semibold"
                />
              </div>
            </div>

            <div className="space-y-2.5 rounded-2xl border border-[#DCE2D7] bg-white p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-[#17211B]">
                  <Truck className="h-4 w-4 text-[#1B4D3E]" />
                  <span>3. Ongkir Jemput Kebun</span>
                </div>
                <span className="font-mono-num text-xs font-semibold text-[#1B4D3E]">
                  Contoh 10 km: {formatIdr((Number(whBaseTransport) || 0) + Math.round(10 * (Number(whPerKmTransport) || 0)))}/kg
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#526056]">Biaya Dasar (Rp/kg)</label>
                  <input
                    type="number"
                    min="0"
                    step="10"
                    required
                    value={whBaseTransport}
                    onChange={(e) => setWhBaseTransport(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[#526056]">Per Kilometer (Rp/km/kg)</label>
                  <input
                    type="number"
                    min="0"
                    step="5"
                    required
                    value={whPerKmTransport}
                    onChange={(e) => setWhPerKmTransport(e.target.value)}
                    className="min-h-[46px] w-full rounded-xl border border-[#DCE2D7] px-3 font-mono-num text-sm font-semibold"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-2.5 rounded-2xl border border-[#DCE2D7] bg-white p-3.5">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[#17211B]">
                <Store className="h-4 w-4 text-[#1B4D3E]" />
                <span>4. Daftar Harga Beli Daun Basah &amp; Jual Curah (Rp/kg)</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#526056]">Beli Gr. A</label>
                  <input
                    type="number"
                    min="500"
                    step="100"
                    required
                    value={whBuyA}
                    onChange={(e) => setWhBuyA(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] px-2 font-mono-num text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#526056]">Beli Gr. B</label>
                  <input
                    type="number"
                    min="500"
                    step="100"
                    required
                    value={whBuyB}
                    onChange={(e) => setWhBuyB(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] px-2 font-mono-num text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#526056]">Beli Gr. C</label>
                  <input
                    type="number"
                    min="500"
                    step="100"
                    required
                    value={whBuyC}
                    onChange={(e) => setWhBuyC(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] px-2 font-mono-num text-sm font-semibold"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#526056]">Jual Gr. A</label>
                  <input
                    type="number"
                    min="500"
                    step="500"
                    required
                    value={whSellA}
                    onChange={(e) => setWhSellA(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] px-2 font-mono-num text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#526056]">Jual Gr. B</label>
                  <input
                    type="number"
                    min="500"
                    step="500"
                    required
                    value={whSellB}
                    onChange={(e) => setWhSellB(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] px-2 font-mono-num text-sm font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[#526056]">Jual Gr. C</label>
                  <input
                    type="number"
                    min="500"
                    step="500"
                    required
                    value={whSellC}
                    onChange={(e) => setWhSellC(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-[#DCE2D7] px-2 font-mono-num text-sm font-semibold"
                  />
                </div>
              </div>
            </div>

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowWhSettings(false)}
                className="min-h-[48px] flex-1 rounded-xl border border-[#DCE2D7] bg-white text-sm font-semibold text-[#17211B]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingWhSettings}
                className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-[#1B4D3E] px-4 text-sm font-semibold text-white hover:bg-[#153D31] disabled:opacity-50"
              >
                {savingWhSettings ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                <span>Simpan Pengaturan</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
