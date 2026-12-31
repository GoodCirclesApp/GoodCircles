import { apiClient } from './apiClient';

export interface InventoryItem {
  id: string; name: string; sku: string | null; trackStock: boolean;
  available: number; beingPaidFor: number; lowStockAt: number;
}
export interface Inventory {
  items: InventoryItem[];
  refundsToReturn: { transactionId: string; name: string; quantity: number; soldAt: string }[];
}
export interface ImportResult {
  matched: { productServiceId: string; name: string; sku: string | null; from: number | null; to: number }[];
  problems: { row: number; label: string; problem: string }[];
  applied: boolean;
}
export interface StockChange {
  id: string; change: number; balanceAfter: number; reason: string; note: string | null; createdAt: string;
  productService: { name: string };
}
export interface ConnectionKey { id: string; label: string; keyHint: string; lastUsedAt: string | null; createdAt: string }

const base = '/merchant/inventory';
export const inventoryService = {
  list: () => apiClient.get<Inventory>(base),
  update: (id: string, data: { count?: number; trackStock?: boolean; sku?: string | null; lowStockAt?: number }) =>
    apiClient.put<Inventory>(`${base}/${id}`, data),
  import: (rows: { sku?: string; name?: string; quantity: number | null }[], apply: boolean) =>
    apiClient.post<ImportResult>(`${base}/import`, { rows, apply }),
  history: () => apiClient.get<StockChange[]>(`${base}/history`),
  returnToStock: (transactionId: string) => apiClient.post<Inventory>(`${base}/return/${transactionId}`, {}),
  keys: () => apiClient.get<ConnectionKey[]>(`${base}/keys`),
  addKey: (label: string) => apiClient.post<{ id: string; label: string; key: string }>(`${base}/keys`, { label }),
  removeKey: (id: string) => apiClient.delete<ConnectionKey[]>(`${base}/keys/${id}`),
};
