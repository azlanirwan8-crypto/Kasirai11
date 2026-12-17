import type {
  BatchSplitAllocation,
  DeliveryMode,
  DestinationType,
  DistanceSource,
  HarvestBatch,
  InventoryItem,
  InventoryLot,
  LeafInspectionResult,
  OrderStatus,
  PlantationBlock,
  ProcessingBatch,
  PublicUser,
  RoleFinanceSummary,
  StockMovement,
  StockRecommendation,
  StockStatusReason,
  TeaGrade,
  UmkmLocationProfile,
  UmkmOrder,
  UmkmPackLog,
  UmkmSaleLog,
  UmkmShopStockItem,
  UserRole,
  WarehouseFacility,
} from '../domain/models.ts';

// Keep auth token strictly in JS memory (never localStorage/sessionStorage).
// HttpOnly SameSite=None cookie handles reload persistence when supported.
let inMemoryAuthToken: string | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'TeaStockApp');

  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string' && data.error.trim()
        ? data.error
        : `Permintaan gagal (${res.status}).`;
    const errCode = typeof data.code === 'string' ? data.code : undefined;
    throw new ApiError(errMsg, res.status, errCode);
  }

  return data as T;
}

export const apiClient = {
  getBootstrapStatus() {
    return request<{
      has_registered_users: boolean;
      demo_login_enabled: boolean;
      demo_roles: UserRole[];
      blocks: PlantationBlock[];
      warehouses: WarehouseFacility[];
      umkm_destinations?: UmkmLocationProfile[];
    }>('/auth/bootstrap-status');
  },

  demoLogin(role: UserRole) {
    return request<{ token: string; user: PublicUser }>('/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ role }),
    });
  },

  login(payload: { username: string; password: string }) {
    return request<{ token: string; user: PublicUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  register(payload: {
    username: string;
    password: string;
    full_name: string;
    role: UserRole;
    default_block_code?: string;
    organization_name?: string;
  }) {
    return request<{ token: string; user: PublicUser }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  logout() {
    return request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
  },

  getSessionUser() {
    return request<{ user: PublicUser }>('/auth/me');
  },

  getWarehouses() {
    return request<{
      warehouses: WarehouseFacility[];
      umkm_destinations: UmkmLocationProfile[];
      my_umkm_location?: UmkmLocationProfile | null;
    }>('/warehouses');
  },

  updateWarehousePricing(
    id: string,
    payload: {
      is_open?: boolean;
      daily_quota_kg?: number;
      transport_cost_per_kg?: number;
      base_transport_per_kg?: number;
      transport_per_km_per_kg?: number;
      accepts_self_dropoff?: boolean;
      area_label?: string;
      lat?: number;
      lng?: number;
      buying_prices?: {
        grade_a_peko?: number;
        grade_b_young?: number;
        grade_c_mature?: number;
      };
      selling_prices?: {
        grade_a_peko?: number;
        grade_b_young?: number;
        grade_c_mature?: number;
      };
      notes?: string;
    }
  ) {
    return request<{ ok: boolean; warehouse: WarehouseFacility; warehouses: WarehouseFacility[] }>(
      `/warehouses/${encodeURIComponent(id)}/pricing`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  },

  getUmkmLocation() {
    return request<{ location: UmkmLocationProfile }>('/umkm/location');
  },

  updateUmkmLocation(payload: {
    organization_name?: string;
    area_label?: string;
    landmark_note?: string;
    lat?: number;
    lng?: number;
    accepts_direct_harvest?: boolean;
    base_transport_per_kg?: number;
    transport_per_km_per_kg?: number;
    buying_prices?: {
      grade_a_peko?: number;
      grade_b_young?: number;
      grade_c_mature?: number;
    };
  }) {
    return request<{
      ok: boolean;
      location: UmkmLocationProfile;
      umkm_destinations: UmkmLocationProfile[];
    }>('/umkm/location', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  getBlocks() {
    return request<{ blocks: PlantationBlock[] }>('/blocks');
  },

  registerBlock(payload: {
    block_code: string;
    block_name: string;
    elevation_m: number;
    region_name: string;
    area_label?: string;
    lat?: number;
    lng?: number;
    daily_target_kg: number;
  }) {
    return request<{ block: PlantationBlock; blocks: PlantationBlock[] }>('/blocks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateBlock(
    code: string,
    payload: {
      block_name?: string;
      elevation_m?: number;
      region_name?: string;
      area_label?: string;
      lat?: number;
      lng?: number;
      daily_target_kg?: number;
    }
  ) {
    return request<{ block: PlantationBlock; blocks: PlantationBlock[] }>(
      `/blocks/${encodeURIComponent(code)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },

  deleteBlock(code: string) {
    return request<{ ok: boolean; blocks: PlantationBlock[] }>(`/blocks/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    });
  },

  inspectLeafPhoto(payload: {
    image_base64?: string;
    mime_type?: string;
    sample_asset_path?: string;
    block_code?: string;
  }) {
    return request<{ analysis: LeafInspectionResult }>('/ai/inspect-leaf', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getHarvestBatches() {
    return request<{ batches: HarvestBatch[]; my_total_kg_today?: number }>('/harvest-batches');
  },

  createHarvestBatch(payload: {
    block_code: string;
    weight_kg: number;
    confirm_high_weight?: boolean;
    suggested_grade: TeaGrade | null;
    final_grade: TeaGrade;
    manual_override?: boolean;
    override_reason?: string | null;
    moisture_estimate_pct?: number | null;
    ai_confidence?: number | null;
    ai_notes?: string | null;
    photo_storage_path?: string | null;
    device_recorded_at?: string;
    client_offline_id?: string | null;
    target_destination_type?: DestinationType;
    target_warehouse_id?: string | null;
    delivery_mode?: DeliveryMode;
    distance_km_snapshot?: number | null;
    distance_source?: DistanceSource;
    client_unit_price_idr?: number | null;
  }) {
    return request<{ batch: HarvestBatch; deduplicated?: boolean }>('/harvest-batches', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteHarvestBatch(id: string) {
    return request<{ ok: boolean }>(`/harvest-batches/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  verifyHarvestBatch(
    id: string,
    payload: {
      decision: 'verified' | 'split_verified' | 'rejected';
      accepted_grade?: TeaGrade;
      verified_weight_kg?: number;
      variance_reason?: string;
      split_allocations?: BatchSplitAllocation[];
      intake_target?: 'wip_withering' | 'ready_raw';
      warehouse_notes?: string;
    }
  ) {
    return request<{ batch: HarvestBatch }>(`/harvest-batches/${encodeURIComponent(id)}/verify`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  getInventory() {
    return request<{
      inventory_items: InventoryItem[];
      inventory_lots: InventoryLot[];
      processing_batches: ProcessingBatch[];
    }>('/inventory');
  },

  createProcessingBatch(payload: {
    input_item_id: string;
    output_item_id: string;
    input_qty: number;
    output_qty: number;
    confirm_yield_anomaly?: boolean;
    note?: string;
  }) {
    return request<{
      processing_batch: ProcessingBatch;
      input_item: InventoryItem;
      output_item: InventoryItem;
    }>('/processing-batches', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateInventory(
    id: string,
    payload: {
      action: 'convert_wip' | 'adjust_stock' | 'update_reason';
      convert_wip_qty?: number;
      adjust_available_qty?: number;
      stock_status_reason?: StockStatusReason;
      status_explanation?: string;
      next_estimated_arrival?: string | null;
      note?: string;
    }
  ) {
    return request<{ inventory_item: InventoryItem }>(`/inventory/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },

  updateItemPrice(id: string, unit_price_idr: number) {
    return request<{ ok: boolean; inventory_item: InventoryItem }>(
      `/admin/inventory/${encodeURIComponent(id)}/price`,
      {
        method: 'PUT',
        body: JSON.stringify({ unit_price_idr }),
      }
    );
  },

  getStockMovements() {
    return request<{ movements: StockMovement[] }>('/stock-movements');
  },

  getRecommendations() {
    return request<{ recommendations: StockRecommendation[] }>('/recommendations');
  },

  getOrders() {
    return request<{ orders: UmkmOrder[] }>('/orders');
  },

  createOrder(payload: {
    inventory_item_id: string;
    requested_qty: number;
    is_preorder?: boolean;
    expected_version?: number;
    note?: string;
    warehouse_id?: string;
  }) {
    return request<{ order: UmkmOrder; inventory_item: InventoryItem }>('/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateOrderStatus(id: string, status: OrderStatus) {
    return request<{ order: UmkmOrder; inventory_item?: InventoryItem }>(
      `/orders/${encodeURIComponent(id)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }
    );
  },

  getUmkmShopStock() {
    return request<{
      shop_stocks: UmkmShopStockItem[];
      pack_logs: UmkmPackLog[];
      sale_logs: UmkmSaleLog[];
    }>('/umkm/shop-stock');
  },

  opnameUmkmShopStock(payload: { shop_stock_id: string; actual_qty: number; note?: string }) {
    return request<{ shop_stock: UmkmShopStockItem }>('/umkm/shop-stock/opname', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  packUmkmShopStock(payload: {
    source_shop_stock_id: string;
    target_shop_stock_id: string;
    used_kg: number;
    packed_count: number;
    note?: string;
  }) {
    return request<{ pack_log: UmkmPackLog; source: UmkmShopStockItem; target: UmkmShopStockItem }>(
      '/umkm/shop-stock/pack',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  sellUmkmShopStock(payload: {
    shop_stock_id: string;
    sold_qty: number;
    unit_price_idr?: number;
    note?: string;
  }) {
    return request<{ sale_log: UmkmSaleLog; shop_stock: UmkmShopStockItem }>('/umkm/shop-stock/sell', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getFinanceSummary() {
    return request<{ summary: RoleFinanceSummary }>('/finance/summary');
  },

  getUsers() {
    return request<{ users: PublicUser[] }>('/admin/users');
  },

  createUser(payload: {
    username: string;
    password: string;
    full_name: string;
    role: UserRole;
    default_block_code?: string;
    organization_name?: string;
  }) {
    return request<{ ok: boolean; user: PublicUser }>('/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateUserRole(id: string, role: UserRole) {
    return request<{ ok: boolean; user: PublicUser }>(`/admin/users/${encodeURIComponent(id)}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    });
  },

  deleteUser(id: string) {
    return request<{ ok: boolean }>(`/admin/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },
};
