import React, { useEffect, useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import { apiRequest, exportToCsv, formatDateEAT, formatMoney, formatQty } from '../../lib/api.ts';
import type { Warehouse } from '../../types/erp.ts';
import {
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  SectionHeader,
  Select,
  SkeletonRows,
  StatusText,
} from '../ui/Primitives.tsx';
import { RichTextEditor } from '../ui/RichTextEditor.tsx';

interface BalanceRow {
  id: string;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  sku: string;
  productName: string;
  unitCode: string | null;
  reorderLevel: string;
  qtyOnHand: string;
  qtyReserved: string;
  totalValue: string;
  avgUnitCost: string;
}

interface MovementRow {
  id: string;
  warehouseName: string;
  sku: string;
  productName: string;
  movementType: string;
  direction: 'IN' | 'OUT';
  quantity: string;
  unitCost: string;
  totalCost: string;
  balanceAfterQty: string;
  balanceAfterValue: string;
  reference: string | null;
  createdAt: string;
}

interface DocRow {
  id: string;
  docNumber: string;
  docType: string;
  status: string;
  transactionDate: string;
  warehouseName: string;
  reference: string | null;
  notes: string | null;
  totalValue: string;
  journalEntryId: string | null;
  postedAt: string;
}

interface FifoLayer {
  id: string;
  warehouseName: string;
  sku: string;
  productName: string;
  qtyReceived: string;
  qtyRemaining: string;
  unitCost: string;
  receivedAt: string;
}

interface ExpiringBatch {
  id: string;
  warehouseName: string;
  productName: string;
  batchNumber: string;
  expiryDate: string;
  qtyRemaining: string;
}

interface SimpleProduct {
  id: string;
  sku: string;
  name: string;
  costPrice: string;
  trackInventory: boolean;
}

type DocType =
  | 'OPENING_STOCK'
  | 'GOODS_RECEIPT'
  | 'STOCK_TRANSFER'
  | 'STOCK_ADJUSTMENT'
  | 'STOCK_COUNT'
  | 'DAMAGED'
  | 'LOST'
  | 'EXPIRED';

export function InventoryView({
  businessId,
  currency,
  valuationMethod,
  canCreate,
  onNotify,
  onOpenJournal,
}: {
  businessId: string;
  currency: string;
  valuationMethod: string;
  canCreate: boolean;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onOpenJournal: () => void;
}) {
  const [tab, setTab] = useState<'balances' | 'movements' | 'documents' | 'layers' | 'alerts'>('balances');
  const [loading, setLoading] = useState(true);
  const [balances, setBalances] = useState<BalanceRow[]>([]);
  const [lowStock, setLowStock] = useState<BalanceRow[]>([]);
  const [layers, setLayers] = useState<FifoLayer[]>([]);
  const [expiring, setExpiring] = useState<ExpiringBatch[]>([]);
  const [totalValue, setTotalValue] = useState('0');
  const [movements, setMovements] = useState<MovementRow[]>([]);
  const [documents, setDocuments] = useState<DocRow[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<SimpleProduct[]>([]);
  const [whFilter, setWhFilter] = useState('');

  const [postOpen, setPostOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [docType, setDocType] = useState<DocType>('OPENING_STOCK');
  const [warehouseId, setWarehouseId] = useState('');
  const [targetWarehouseId, setTargetWarehouseId] = useState('');
  const [txDate, setTxDate] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<
    Array<{
      productId: string;
      direction: 'IN' | 'OUT';
      quantity: string;
      countedQty: string;
      unitCost: string;
      batchNumber: string;
      expiryDate: string;
    }>
  >([]);

  const load = async () => {
    setLoading(true);
    try {
      const qs = whFilter ? `?warehouseId=${whFilter}` : '';
      const [balRes, movRes, docRes, whRes, prodRes] = await Promise.all([
        apiRequest<{
          balances: BalanceRow[];
          lowStockAlerts: BalanceRow[];
          fifoLayers: FifoLayer[];
          expiringBatches: ExpiringBatch[];
          totalInventoryValue: string;
        }>(`/api/v1/businesses/${businessId}/inventory/balances${qs}`),
        apiRequest<{ movements: MovementRow[] }>(`/api/v1/businesses/${businessId}/inventory/movements`),
        apiRequest<{ documents: DocRow[] }>(`/api/v1/businesses/${businessId}/inventory/documents`),
        apiRequest<{ warehouses: Warehouse[] }>(`/api/v1/businesses/${businessId}/warehouses`),
        apiRequest<{ products: SimpleProduct[] }>(`/api/v1/businesses/${businessId}/products`),
      ]);
      setBalances(balRes.balances);
      setLowStock(balRes.lowStockAlerts);
      setLayers(balRes.fifoLayers);
      setExpiring(balRes.expiringBatches);
      setTotalValue(balRes.totalInventoryValue);
      setMovements(movRes.movements);
      setDocuments(docRes.documents);
      setWarehouses(whRes.warehouses);
      setProducts(prodRes.products.filter((p) => p.trackInventory));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load inventory.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [businessId, whFilter]);

  const openPostModal = (type: DocType = 'OPENING_STOCK') => {
    setDocType(type);
    setWarehouseId(warehouses[0]?.id ?? '');
    setTargetWarehouseId(warehouses[1]?.id ?? '');
    setTxDate(new Date().toISOString().slice(0, 10));
    setReference('');
    setNotes('');
    const first = products[0];
    setLines(
      first
        ? [
            {
              productId: first.id,
              direction: 'IN',
              quantity: '1',
              countedQty: '0',
              unitCost: String(Number(first.costPrice)),
              batchNumber: '',
              expiryDate: '',
            },
          ]
        : [],
    );
    setPostOpen(true);
  };

  const handlePost = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<{ document: DocRow }>(`/api/v1/businesses/${businessId}/inventory/documents`, {
        method: 'POST',
        body: JSON.stringify({
          warehouseId,
          targetWarehouseId: docType === 'STOCK_TRANSFER' ? targetWarehouseId : null,
          docType,
          transactionDate: txDate,
          reference: reference || null,
          notes: notes || null,
          lines: lines.map((l) => ({
            productId: l.productId,
            direction: l.direction,
            quantity: Number(l.quantity),
            countedQty: docType === 'STOCK_COUNT' ? Number(l.countedQty) : null,
            unitCost: l.unitCost ? Number(l.unitCost) : null,
            batchNumber: l.batchNumber || null,
            expiryDate: l.expiryDate || null,
          })),
        }),
      });
      onNotify(
        'success',
        `Posted ${res.document.docNumber} (${formatMoney(res.document.totalValue, currency, 0)}) and synced ${res.document.journalEntryId ? 'General Ledger entry' : 'FIFO warehouse transfer'}.`,
      );
      setPostOpen(false);
      await load();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post stock document.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Inventory & Warehousing"
        subtitle={`Real-time stock ledger valued at ${valuationMethod === 'FIFO' ? 'FIFO cost layers' : 'Weighted Average'}. Every value-changing transaction posts balanced double-entry journals automatically.`}
        actions={
          <>
            <Button
              variant="secondary"
              onClick={() =>
                exportToCsv(
                  'mutamark-stock-balances.csv',
                  ['Warehouse', 'SKU', 'Product', 'On Hand', 'Unit', 'Avg Unit Cost', 'Total Value'],
                  balances.map((b) => [b.warehouseName, b.sku, b.productName, b.qtyOnHand, b.unitCode, b.avgUnitCost, b.totalValue]),
                )
              }
            >
              <Download className="h-4 w-4" />
              Export CSV
            </Button>
            {canCreate && products.length > 0 && warehouses.length > 0 && (
              <Button onClick={() => openPostModal('OPENING_STOCK')}>
                <Plus className="h-4 w-4" />
                Post Stock Transaction
              </Button>
            )}
          </>
        }
      />

      {/* Valuation Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden">
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Total Inventory Value</p>
          <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatMoney(totalValue, currency, 0)}
          </p>
        </div>
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Tracked Balances</p>
          <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">{balances.length}</p>
        </div>
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Open FIFO Layers</p>
          <p className="mt-1 text-xl font-semibold text-slate-900 font-mono tabular-nums">{layers.length}</p>
        </div>
        <div className="bg-white p-4">
          <p className="text-xs text-slate-500">Low Stock / Expiring</p>
          <p className="mt-1 text-xl font-semibold text-amber-700 font-mono tabular-nums">
            {lowStock.length} / {expiring.length}
          </p>
        </div>
      </div>

      {/* Tabs + Warehouse filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 overflow-x-auto max-w-full">
          {(
            [
              ['balances', 'Balances'],
              ['movements', 'Stock Ledger'],
              ['documents', 'Documents'],
              ['layers', 'FIFO Layers'],
              ['alerts', `Alerts (${lowStock.length + expiring.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                tab === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="w-52">
          <Select value={whFilter} onChange={(e) => setWhFilter(e.target.value)}>
            <option value="">All Warehouses</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </Select>
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={5} cols={6} />
      ) : tab === 'balances' ? (
        balances.length === 0 ? (
          <EmptyState
            title="No stock balances recorded yet"
            description={
              products.length === 0
                ? 'First add a stocked product under Products & Services, then post Opening Stock or Goods Receipt.'
                : 'Post an Opening Stock or Goods Receipt transaction to create FIFO cost layers and General Ledger inventory entries.'
            }
            action={canCreate && products.length > 0 ? <Button onClick={() => openPostModal('OPENING_STOCK')}>Post Opening Stock</Button> : undefined}
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-3">SKU</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Warehouse</th>
                  <th className="px-4 py-3 text-right">On Hand</th>
                  <th className="px-4 py-3 text-right">Avg Unit Cost</th>
                  <th className="px-4 py-3 text-right">Total Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {balances.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs text-slate-700">{b.sku}</td>
                    <td className="px-4 py-3 font-medium text-slate-900">{b.productName}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{b.warehouseName}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums">
                      {formatQty(b.qtyOnHand)} {b.unitCode ?? ''}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">
                      {formatMoney(b.avgUnitCost, currency, 2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">
                      {formatMoney(b.totalValue, currency, 2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : tab === 'movements' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Timestamp (EAT)</th>
                <th className="px-4 py-3">Ref</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Product · Warehouse</th>
                <th className="px-4 py-3 text-right">Qty</th>
                <th className="px-4 py-3 text-right">Unit Cost</th>
                <th className="px-4 py-3 text-right">Balance Qty</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {movements.length === 0 ? (
                <tr><td colSpan={7} className="px-4 py-8 text-center text-sm text-slate-500">No immutable stock movements posted yet.</td></tr>
              ) : (
                movements.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">{formatDateEAT(m.createdAt)}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-800">{m.reference || '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">{m.movementType.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3 text-xs text-slate-900">
                      <span className="font-medium">{m.productName}</span>
                      <span className="text-slate-500"> · {m.warehouseName}</span>
                    </td>
                    <td className={`px-4 py-3 text-right font-mono text-xs font-semibold tabular-nums ${m.direction === 'IN' ? 'text-emerald-700' : 'text-red-700'}`}>
                      {m.direction === 'IN' ? '+' : '-'}{formatQty(m.quantity)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">{formatMoney(m.unitCost, currency, 0)}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums">{formatQty(m.balanceAfterQty)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : tab === 'documents' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Document #</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Warehouse</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3 text-right">Total Value</th>
                <th className="px-4 py-3">GL Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {documents.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">No stock documents posted yet.</td></tr>
              ) : (
                documents.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900">{d.docNumber}</td>
                    <td className="px-4 py-3 text-xs text-slate-700">{d.docType.replace(/_/g, ' ')}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">{d.warehouseName}</td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 tabular-nums">{d.transactionDate}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">{formatMoney(d.totalValue, currency, 2)}</td>
                    <td className="px-4 py-3 text-xs">
                      {d.journalEntryId ? (
                        <button type="button" onClick={onOpenJournal} className="text-[#1d63b8] hover:underline cursor-pointer">
                          Posted to GL
                        </button>
                      ) : (
                        <span className="text-slate-500">Transfer (cost preserved)</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : tab === 'layers' ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">Received (FIFO Order)</th>
                <th className="px-4 py-3">SKU · Product</th>
                <th className="px-4 py-3">Warehouse</th>
                <th className="px-4 py-3 text-right">Received Qty</th>
                <th className="px-4 py-3 text-right">Remaining Qty</th>
                <th className="px-4 py-3 text-right">Layer Unit Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {layers.length === 0 ? (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-sm text-slate-500">No open FIFO cost layers yet.</td></tr>
              ) : (
                layers.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums">{formatDateEAT(l.receivedAt)}</td>
                    <td className="px-4 py-3 text-xs text-slate-900">
                      <span className="font-mono text-slate-500 mr-2">{l.sku}</span>
                      <span className="font-medium">{l.productName}</span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{l.warehouseName}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-600 tabular-nums">{formatQty(l.qtyReceived)}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums">{formatQty(l.qtyRemaining)}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-900 tabular-nums">{formatMoney(l.unitCost, currency, 2)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
              Low Stock & Reorder Alerts ({lowStock.length})
            </div>
            <div className="divide-y divide-slate-100">
              {lowStock.length === 0 ? (
                <p className="p-5 text-sm text-slate-500">No products are currently at or below reorder level.</p>
              ) : (
                lowStock.map((a) => (
                  <div key={a.id} className="px-4 py-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-slate-900">{a.productName}</p>
                      <p className="text-slate-500">{a.warehouseName} · Reorder at {formatQty(a.reorderLevel)}</p>
                    </div>
                    <StatusText status="WARNING" />
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
              Expiring Batches within 60 Days ({expiring.length})
            </div>
            <div className="divide-y divide-slate-100">
              {expiring.length === 0 ? (
                <p className="p-5 text-sm text-slate-500">No batches expiring within the next 60 days.</p>
              ) : (
                expiring.map((b) => (
                  <div key={b.id} className="px-4 py-3 flex items-center justify-between text-xs">
                    <div>
                      <p className="font-medium text-slate-900">{b.productName} ({b.batchNumber})</p>
                      <p className="text-slate-500">{b.warehouseName} · Remaining {formatQty(b.qtyRemaining)}</p>
                    </div>
                    <span className="font-mono text-amber-700 tabular-nums">{b.expiryDate}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Post Atomic Stock Transaction Modal */}
      <Modal
        open={postOpen}
        title="Post Stock Transaction"
        subtitle="Atomically updates FIFO cost layers, warehouse stock balances, immutable movement ledger, and balanced General Ledger journal entries."
        onClose={() => setPostOpen(false)}
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handlePost} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Transaction Type" required>
              <Select value={docType} onChange={(e) => setDocType(e.target.value as DocType)}>
                <option value="OPENING_STOCK">Opening Stock</option>
                <option value="GOODS_RECEIPT">Goods Receipt (Stock In)</option>
                <option value="STOCK_TRANSFER">Warehouse Transfer</option>
                <option value="STOCK_ADJUSTMENT">Stock Adjustment (In / Out)</option>
                <option value="STOCK_COUNT">Stock Count Reconciliation</option>
                <option value="DAMAGED">Damaged Write-Off</option>
                <option value="LOST">Lost / Shrinkage</option>
                <option value="EXPIRED">Expired Write-Off</option>
              </Select>
            </Field>
            <Field label={docType === 'STOCK_TRANSFER' ? 'Source Warehouse' : 'Warehouse'} required>
              <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} required>
                {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
            <Field label="Transaction Date" required>
              <Input type="date" value={txDate} onChange={(e) => setTxDate(e.target.value)} required />
            </Field>
          </div>

          {docType === 'STOCK_TRANSFER' && (
            <Field label="Destination Warehouse" required>
              <Select value={targetWarehouseId} onChange={(e) => setTargetWarehouseId(e.target.value)} required>
                <option value="">Select destination...</option>
                {warehouses.filter((w) => w.id !== warehouseId).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </Field>
          )}

          <Field label="Reference (optional)">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. Initial Count Q1 / Waybill #402" />
          </Field>

          <div className="space-y-3 pt-2 border-t border-slate-200">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Product Lines</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() =>
                  setLines([
                    ...lines,
                    {
                      productId: products[0]?.id ?? '',
                      direction: 'IN',
                      quantity: '1',
                      countedQty: '0',
                      unitCost: String(Number(products[0]?.costPrice ?? 0)),
                      batchNumber: '',
                      expiryDate: '',
                    },
                  ])
                }
              >
                + Add Line
              </Button>
            </div>

            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-end rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="col-span-12 sm:col-span-4">
                  <Field label="Product">
                    <Select
                      value={line.productId}
                      onChange={(e) => {
                        const p = products.find((x) => x.id === e.target.value);
                        const next = [...lines];
                        next[idx] = { ...line, productId: e.target.value, unitCost: p ? String(Number(p.costPrice)) : line.unitCost };
                        setLines(next);
                      }}
                    >
                      {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
                    </Select>
                  </Field>
                </div>

                {docType === 'STOCK_ADJUSTMENT' && (
                  <div className="col-span-4 sm:col-span-2">
                    <Field label="Dir.">
                      <Select
                        value={line.direction}
                        onChange={(e) => {
                          const next = [...lines];
                          next[idx] = { ...line, direction: e.target.value as 'IN' | 'OUT' };
                          setLines(next);
                        }}
                      >
                        <option value="IN">Add (+)</option>
                        <option value="OUT">Remove (-)</option>
                      </Select>
                    </Field>
                  </div>
                )}

                <div className="col-span-4 sm:col-span-2">
                  <Field label={docType === 'STOCK_COUNT' ? 'Counted Qty' : 'Quantity'}>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={docType === 'STOCK_COUNT' ? line.countedQty : line.quantity}
                      onChange={(e) => {
                        const next = [...lines];
                        next[idx] = docType === 'STOCK_COUNT' ? { ...line, countedQty: e.target.value } : { ...line, quantity: e.target.value };
                        setLines(next);
                      }}
                      required
                    />
                  </Field>
                </div>

                {(docType === 'OPENING_STOCK' || docType === 'GOODS_RECEIPT' || (docType === 'STOCK_ADJUSTMENT' && line.direction === 'IN')) && (
                  <div className="col-span-4 sm:col-span-2">
                    <Field label={`Unit Cost (${currency})`}>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.unitCost}
                        onChange={(e) => {
                          const next = [...lines];
                          next[idx] = { ...line, unitCost: e.target.value };
                          setLines(next);
                        }}
                        required
                      />
                    </Field>
                  </div>
                )}

                <div className="col-span-8 sm:col-span-2">
                  <Field label="Batch (opt)">
                    <Input
                      value={line.batchNumber}
                      onChange={(e) => {
                        const next = [...lines];
                        next[idx] = { ...line, batchNumber: e.target.value };
                        setLines(next);
                      }}
                      placeholder="B-001"
                    />
                  </Field>
                </div>

                <div className="col-span-4 sm:col-span-1 flex justify-end">
                  {lines.length > 1 && (
                    <Button type="button" size="sm" variant="ghost" onClick={() => setLines(lines.filter((_, i) => i !== idx))} className="text-red-600">
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <Field label="Notes">
            <RichTextEditor
              compact
              value={notes}
              onChange={setNotes}
              placeholder="Reason for adjustment, delivery notes, damage inspection findings, or reference details..."
            />
          </Field>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setPostOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post & Sync Ledger'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
