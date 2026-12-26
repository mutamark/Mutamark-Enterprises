import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Barcode,
  Clock,
  CreditCard,
  Minus,
  PauseCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, formatMoney } from '../../lib/api.ts';
import { generateUniqueCodeFromName } from '../../lib/sku-barcode.ts';
import type { Branch, TaxCode, Warehouse } from '../../types/erp.ts';
import { Button, EmptyState, Field, Input, Modal, SectionHeader, Select } from '../ui/Primitives.tsx';
import { InvoicePrintModal, type SalesContact, type SalesProduct } from './sales/SalesModals.tsx';

const TZ_DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 200, 100, 50];

interface CartItem {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  taxCodeId: string | null;
  taxRate: number;
}

interface TenderRow {
  paymentMethod: 'CASH' | 'MOBILE_MONEY' | 'BANK_TRANSFER' | 'CARD' | 'CHEQUE';
  amount: string;
  reference: string;
}

interface QueuedSale {
  idempotencyKey: string;
  createdAt: string;
  payload: Record<string, unknown>;
  total: number;
}

function queueStorageKey(businessId: string) {
  return `mutamark_pos_queue_${businessId}`;
}

function loadQueue(businessId: string): QueuedSale[] {
  try {
    const raw = window.localStorage.getItem(queueStorageKey(businessId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveQueue(businessId: string, queue: QueuedSale[]) {
  try {
    window.localStorage.setItem(queueStorageKey(businessId), JSON.stringify(queue));
  } catch {
    // ignore storage quota errors
  }
}

function makeIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `POS-${crypto.randomUUID()}`;
  }
  return `POS-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function PosView({
  businessId,
  currency,
  canCreate,
  canApprove,
  canPay,
  onNotify,
}: {
  businessId: string;
  currency: string;
  canCreate: boolean;
  canApprove: boolean;
  canPay: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [registers, setRegisters] = useState<Array<Record<string, unknown>>>([]);
  const [sessions, setSessions] = useState<Array<Record<string, unknown>>>([]);
  const [heldSales, setHeldSales] = useState<Array<Record<string, unknown>>>([]);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<SalesProduct[]>([]);
  const [customers, setCustomers] = useState<SalesContact[]>([]);
  const [taxCodes, setTaxCodes] = useState<TaxCode[]>([]);

  const [selectedRegisterId, setSelectedRegisterId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(true);
  const [isGiftReceipt, setIsGiftReceipt] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [queuedSales, setQueuedSales] = useState<QueuedSale[]>(() => loadQueue(businessId));

  // Modals
  const [newRegModal, setNewRegModal] = useState(false);
  const [regAutoCode, setRegAutoCode] = useState(true);
  const [regForm, setRegForm] = useState({ code: '', name: 'Main Counter Register', branchId: '', warehouseId: '' });
  const [openSessModal, setOpenSessModal] = useState(false);
  const [openingFloat, setOpeningFloat] = useState('0');
  const [closeSessModal, setCloseSessModal] = useState(false);
  const [denomCounts, setDenomCounts] = useState<Record<string, number>>({});
  const [closingNotes, setClosingNotes] = useState('');
  const [zReport, setZReport] = useState<Record<string, unknown> | null>(null);
  const [checkoutModal, setCheckoutModal] = useState(false);
  const [tenders, setTenders] = useState<TenderRow[]>([{ paymentMethod: 'CASH', amount: '', reference: '' }]);
  const [processing, setProcessing] = useState(false);
  const [heldModal, setHeldModal] = useState(false);
  const [holdLabel, setHoldLabel] = useState('');
  const [sessionsModal, setSessionsModal] = useState(false);
  const [printInvoiceId, setPrintInvoiceId] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);

  const loadData = useCallback(async () => {
    try {
      const [regRes, sesRes, heldRes, brRes, whRes, prRes, ctRes, txRes] = await Promise.all([
        apiRequest<{ registers: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/pos/registers`),
        apiRequest<{ sessions: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/pos/sessions`),
        apiRequest<{ heldSales: Array<Record<string, unknown>> }>(`/api/v1/businesses/${businessId}/pos/held-sales`),
        apiRequest<{ branches: Branch[] }>(`/api/v1/businesses/${businessId}/branches`),
        apiRequest<{ warehouses: Warehouse[] }>(`/api/v1/businesses/${businessId}/warehouses`),
        apiRequest<{ products: SalesProduct[] }>(`/api/v1/businesses/${businessId}/products`),
        apiRequest<{ contacts: SalesContact[] }>(`/api/v1/businesses/${businessId}/contacts`),
        apiRequest<{ taxCodes: TaxCode[] }>(`/api/v1/businesses/${businessId}/tax-codes`),
      ]);
      setRegisters(regRes.registers);
      setSessions(sesRes.sessions);
      setHeldSales(heldRes.heldSales);
      setBranches(brRes.branches);
      setWarehouses(whRes.warehouses);
      setProducts(prRes.products);
      setCustomers(ctRes.contacts.filter((c) => c.contactType === 'CUSTOMER' || c.contactType === 'BOTH'));
      setTaxCodes(txRes.taxCodes);

      setSelectedRegisterId((prev) => {
        if (prev && regRes.registers.some((r) => String(r['id']) === prev)) return prev;
        return regRes.registers[0] ? String(regRes.registers[0]['id']) : '';
      });
      setRegForm((prev) => ({
        ...prev,
        branchId: prev.branchId || brRes.branches[0]?.id || '',
        warehouseId: prev.warehouseId || whRes.warehouses[0]?.id || '',
      }));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load POS data.');
    }
  }, [businessId, onNotify]);

  useEffect(() => {
    setQueuedSales(loadQueue(businessId));
    void loadData();
  }, [businessId, loadData]);

  useEffect(() => {
    if (!newRegModal) return;
    setRegAutoCode(true);
    setRegForm((prev) => ({
      ...prev,
      code: prev.name.trim()
        ? generateUniqueCodeFromName(
            prev.name,
            registers.map((r) => String(r['code'] ?? '')),
            20,
            'POS',
          )
        : '',
    }));
  }, [newRegModal]);

  const activeRegister = registers.find((r) => String(r['id']) === selectedRegisterId) ?? null;
  const openSessionId = activeRegister?.['open_session_id'] ? String(activeRegister['open_session_id']) : null;

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return products.slice(0, 60);
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.barcode && p.barcode.toLowerCase().includes(q)),
      )
      .slice(0, 60);
  }, [products, search]);

  const addToCart = useCallback(
    (prod: SalesProduct) => {
      const tc = taxCodes.find((t) => t.id === prod.taxCodeId);
      const rate = tc ? Number(tc.rate) : 0;
      setCart((prev) => {
        const idx = prev.findIndex((i) => i.productId === prod.id);
        if (idx >= 0) {
          return prev.map((i, k) => (k === idx ? { ...i, quantity: i.quantity + 1 } : i));
        }
        return [
          ...prev,
          {
            productId: prod.id,
            sku: prod.sku,
            name: prod.name,
            quantity: 1,
            unitPrice: Number(prod.sellingPrice || 0),
            discountPercent: 0,
            taxCodeId: prod.taxCodeId ?? null,
            taxRate: rate,
          },
        ];
      });
    },
    [taxCodes],
  );

  // Barcode Enter-to-add
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    const q = search.trim().toLowerCase();
    if (!q) return;
    const exact = products.find((p) => (p.barcode && p.barcode.toLowerCase() === q) || p.sku.toLowerCase() === q);
    if (exact) {
      e.preventDefault();
      addToCart(exact);
      setSearch('');
      return;
    }
    if (filteredProducts.length === 1) {
      e.preventDefault();
      addToCart(filteredProducts[0]);
      setSearch('');
    }
  };

  const cartTotals = useMemo(() => {
    let net = 0;
    let tax = 0;
    let total = 0;
    for (const item of cart) {
      const gross = item.quantity * item.unitPrice;
      const afterDisc = gross * (1 - item.discountPercent / 100);
      if (taxInclusive && item.taxRate > 0) {
        const lineNet = afterDisc / (1 + item.taxRate / 100);
        net += lineNet;
        tax += afterDisc - lineNet;
        total += afterDisc;
      } else {
        const lineTax = afterDisc * (item.taxRate / 100);
        net += afterDisc;
        tax += lineTax;
        total += afterDisc + lineTax;
      }
    }
    return { net, tax, total };
  }, [cart, taxInclusive]);

  const countedCashTotal = useMemo(
    () => TZ_DENOMINATIONS.reduce((sum, d) => sum + d * (denomCounts[String(d)] ?? 0), 0),
    [denomCounts],
  );

  const handleCreateRegister = async () => {
    if (!regForm.name.trim() || !regForm.branchId || !regForm.warehouseId) {
      onNotify('error', 'Fill in register name, branch, and warehouse.');
      return;
    }
    try {
      const res = await apiRequest<{ register?: { code?: string } }>(`/api/v1/businesses/${businessId}/pos/registers`, {
        method: 'POST',
        body: JSON.stringify(regForm),
      });
      onNotify('success', `Register ${res?.register?.code || regForm.code || regForm.name} created.`);
      setNewRegModal(false);
      setRegAutoCode(true);
      void loadData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create register.');
    }
  };

  const handleOpenSession = async () => {
    if (!selectedRegisterId) return;
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/pos/sessions/open`, {
        method: 'POST',
        body: JSON.stringify({ registerId: selectedRegisterId, openingFloat }),
      });
      onNotify('success', 'POS shift session opened.');
      setOpenSessModal(false);
      void loadData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to open shift.');
    }
  };

  const handleCloseSession = async () => {
    if (!openSessionId) return;
    try {
      const res = await apiRequest<{ session: Record<string, unknown> }>(
        `/api/v1/businesses/${businessId}/pos/sessions/${openSessionId}/close`,
        {
          method: 'POST',
          body: JSON.stringify({
            countedClosingCash: countedCashTotal.toFixed(2),
            denominationBreakdown: denomCounts,
            closingNotes: closingNotes || null,
          }),
        },
      );
      setZReport(res.session);
      setCloseSessModal(false);
      setDenomCounts({});
      setClosingNotes('');
      onNotify('success', `Shift closed. Z-Report ${String(res.session['zReportNumber'])} generated.`);
      void loadData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to close shift.');
    }
  };

  const handleHoldSale = async () => {
    if (!activeRegister || cart.length === 0) return;
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/pos/held-sales`, {
        method: 'POST',
        body: JSON.stringify({
          registerId: String(activeRegister['id']),
          sessionId: openSessionId,
          customerId: customerId || null,
          label: holdLabel.trim() || `Held ${new Date().toLocaleTimeString()}`,
          cartJson: cart,
        }),
      });
      setCart([]);
      setHoldLabel('');
      onNotify('success', 'Sale suspended and saved.');
      void loadData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to hold sale.');
    }
  };

  const handleResumeHeld = async (h: Record<string, unknown>) => {
    const items = Array.isArray(h['cartJson']) ? (h['cartJson'] as CartItem[]) : [];
    setCart(items);
    if (h['customerId']) setCustomerId(String(h['customerId']));
    await apiRequest(`/api/v1/businesses/${businessId}/pos/held-sales/${String(h['id'])}`, { method: 'DELETE' });
    setHeldModal(false);
    void loadData();
  };

  const openCheckout = () => {
    if (!openSessionId) {
      onNotify('error', 'Open a register shift session before checking out.');
      return;
    }
    if (cart.length === 0) return;
    setTenders([{ paymentMethod: 'CASH', amount: cartTotals.total.toFixed(2), reference: '' }]);
    setCheckoutModal(true);
  };

  const totalTendered = useMemo(
    () => tenders.reduce((sum, t) => sum + Number(t.amount || 0), 0),
    [tenders],
  );
  const balanceRemaining = Math.max(0, cartTotals.total - totalTendered);
  const changeDue = Math.max(0, totalTendered - cartTotals.total);

  const handleCheckout = async () => {
    if (!activeRegister || !openSessionId) return;
    if (balanceRemaining > 0.005 && !customerId) {
      onNotify('error', 'Select a customer account to leave a credit balance, or collect the full amount.');
      return;
    }
    const idempotencyKey = makeIdempotencyKey();
    const payload = {
      registerId: String(activeRegister['id']),
      sessionId: openSessionId,
      warehouseId: String(activeRegister['warehouse_id']),
      customerId: customerId || null,
      taxInclusive,
      isGiftReceipt,
      idempotencyKey,
      lines: cart.map((i) => ({
        productId: i.productId,
        description: i.name,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        discountPercent: i.discountPercent,
        taxCodeId: i.taxCodeId,
      })),
      payments: tenders
        .filter((t) => Number(t.amount) > 0)
        .map((t) => ({
          paymentMethod: t.paymentMethod,
          amount: t.amount,
          reference: t.reference || null,
        })),
    };

    setProcessing(true);
    try {
      const res = await apiRequest<{ invoice: { id: string; invoiceNumber: string } }>(
        `/api/v1/businesses/${businessId}/pos/checkout`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      setCart([]);
      setCustomerId('');
      setIsGiftReceipt(false);
      setCheckoutModal(false);
      setPrintInvoiceId(res.invoice.id);
      onNotify('success', `Sale ${res.invoice.invoiceNumber} posted.`);
      void loadData();
      searchRef.current?.focus();
    } catch (err) {
      // Queue offline only on network failure (no HTTP status message from server)
      if (err instanceof TypeError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        const nextQueue = [
          ...queuedSales,
          { idempotencyKey, createdAt: new Date().toISOString(), payload, total: cartTotals.total },
        ];
        setQueuedSales(nextQueue);
        saveQueue(businessId, nextQueue);
        setCart([]);
        setCheckoutModal(false);
        onNotify('error', 'Connection lost. Sale saved safely in offline queue with unique ID for later sync.');
      } else {
        onNotify('error', err instanceof Error ? err.message : 'Checkout failed.');
      }
    } finally {
      setProcessing(false);
    }
  };

  const syncOfflineQueue = async () => {
    if (queuedSales.length === 0) return;
    const remaining: QueuedSale[] = [];
    let synced = 0;
    for (const q of queuedSales) {
      try {
        await apiRequest(`/api/v1/businesses/${businessId}/pos/checkout`, {
          method: 'POST',
          body: JSON.stringify(q.payload),
        });
        synced += 1;
      } catch {
        remaining.push(q);
      }
    }
    setQueuedSales(remaining);
    saveQueue(businessId, remaining);
    if (synced > 0) {
      onNotify('success', `Synchronized ${synced} offline POS sale(s) with duplicate protection.`);
      void loadData();
    } else {
      onNotify('error', 'Unable to sync pending sales. Check network connection.');
    }
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        title="Point of Sale"
        subtitle="Fast barcode checkout, multi-tender split payments, held sales, Tanzania cash denominations, Z-reports, and idempotent offline queueing."
        actions={
          <>
            {queuedSales.length > 0 && (
              <Button size="sm" variant="secondary" onClick={syncOfflineQueue}>
                <RefreshCw className="h-3.5 w-3.5" /> Sync Pending ({queuedSales.length})
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setHeldModal(true)}>
              <PauseCircle className="h-3.5 w-3.5" /> Held ({heldSales.length})
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSessionsModal(true)}>
              <Clock className="h-3.5 w-3.5" /> Shifts & Z-Reports
            </Button>
            {canApprove && (
              <Button size="sm" variant="secondary" onClick={() => setNewRegModal(true)}>
                <Plus className="h-3.5 w-3.5" /> New Register
              </Button>
            )}
          </>
        }
      />

      {registers.length === 0 ? (
        <EmptyState
          title="No POS registers configured"
          description="Set up a cash register linked to a branch and retail warehouse to start ringing up sales."
          action={canApprove ? <Button onClick={() => setNewRegModal(true)}>Create First Register</Button> : undefined}
        />
      ) : (
        <>
          {/* Register / Shift Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3">
            <div className="flex items-center gap-3">
              <Select
                value={selectedRegisterId}
                onChange={(e) => setSelectedRegisterId(e.target.value)}
                className="text-xs py-1.5 w-56"
              >
                {registers.map((r) => (
                  <option key={String(r['id'])} value={String(r['id'])}>
                    {String(r['code'])} — {String(r['name'])}
                  </option>
                ))}
              </Select>
              {openSessionId ? (
                <div className="text-xs text-slate-600">
                  <span className="font-semibold text-emerald-700">OPEN</span>{' '}
                  <span className="font-mono">{String(activeRegister?.['open_session_number'])}</span> · Expected Drawer:{' '}
                  <span className="font-semibold tabular-nums text-slate-900">
                    {formatMoney(String(activeRegister?.['open_expected_cash'] ?? '0'), currency)}
                  </span>
                </div>
              ) : (
                <span className="text-xs font-medium text-amber-700">Shift closed — open session to sell</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {!openSessionId && canCreate && (
                <Button size="sm" onClick={() => setOpenSessModal(true)}>
                  Open Shift
                </Button>
              )}
              {openSessionId && canPay && (
                <Button size="sm" variant="secondary" onClick={() => setCloseSessModal(true)}>
                  Close Shift / Z-Report
                </Button>
              )}
            </div>
          </div>

          {/* Main Terminal Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Product Search & Grid */}
            <div className="lg:col-span-7 space-y-3">
              <div className="relative">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <Barcode className="h-4 w-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchRef}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Scan barcode or search product name / SKU (press Enter to add)..."
                  className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-9 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d63b8] focus:outline-none focus:ring-2 focus:ring-[#1d63b8]/15"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[520px] overflow-y-auto pr-1">
                {filteredProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addToCart(p)}
                    className="text-left rounded-lg border border-slate-200 bg-white p-3 hover:border-[#1d63b8] hover:bg-slate-50 transition-colors cursor-pointer flex flex-col justify-between gap-2"
                  >
                    <div>
                      <p className="font-mono text-[10px] text-slate-400">{p.sku}</p>
                      <p className="text-xs font-medium text-slate-900 line-clamp-2 mt-0.5">{p.name}</p>
                    </div>
                    <p className="text-xs font-semibold tabular-nums text-[#112240]">
                      {formatMoney(p.sellingPrice, currency)}
                    </p>
                  </button>
                ))}
              </div>
            </div>

            {/* Cart Panel */}
            <div className="lg:col-span-5 flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="p-3.5 border-b border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <ShoppingBag className="h-4 w-4" /> Current Sale
                  </div>
                  <button
                    type="button"
                    onClick={() => setCart([])}
                    disabled={cart.length === 0}
                    className="text-xs text-slate-500 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                  >
                    Clear
                  </button>
                </div>
                <Select value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="text-xs py-1.5">
                  <option value="">Walk-in Customer</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} — {c.name}
                    </option>
                  ))}
                </Select>
                <div className="flex items-center justify-between text-[11px] text-slate-600">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={taxInclusive} onChange={(e) => setTaxInclusive(e.target.checked)} />
                    VAT-inclusive prices
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={isGiftReceipt} onChange={(e) => setIsGiftReceipt(e.target.checked)} />
                    Gift receipt
                  </label>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 max-h-[300px]">
                {cart.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-12">Scan a barcode or click a product to start.</p>
                ) : (
                  cart.map((item, idx) => (
                    <div key={item.productId} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-slate-900 truncate">{item.name}</p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {formatMoney(item.unitPrice, currency)} × {item.quantity}
                        </p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev
                                .map((r, i) => (i === idx ? { ...r, quantity: r.quantity - 1 } : r))
                                .filter((r) => r.quantity > 0),
                            )
                          }
                          className="h-6 w-6 rounded border border-slate-200 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-6 text-center tabular-nums font-medium">{item.quantity}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setCart((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, quantity: r.quantity + 1 } : r)),
                            )
                          }
                          className="h-6 w-6 rounded border border-slate-200 flex items-center justify-center hover:bg-slate-100 cursor-pointer"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setCart((prev) => prev.filter((_, i) => i !== idx))}
                          className="ml-1 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="border-t border-slate-200 bg-slate-50 p-3.5 space-y-3">
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal (Excl. VAT)</span>
                    <span className="tabular-nums">{formatMoney(cartTotals.net, currency)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>VAT</span>
                    <span className="tabular-nums">{formatMoney(cartTotals.tax, currency)}</span>
                  </div>
                  <div className="flex justify-between text-base font-bold text-slate-900 pt-1 border-t border-slate-200">
                    <span>TOTAL</span>
                    <span className="tabular-nums">{formatMoney(cartTotals.total, currency)}</span>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleHoldSale}
                    disabled={cart.length === 0 || !canCreate}
                  >
                    Hold
                  </Button>
                  <Button
                    className="col-span-2"
                    size="sm"
                    onClick={openCheckout}
                    disabled={cart.length === 0 || !openSessionId || !canCreate}
                  >
                    <CreditCard className="h-4 w-4" /> Charge {formatMoney(cartTotals.total, currency)}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Checkout Modal */}
      <Modal open={checkoutModal} title="Complete POS Checkout" onClose={() => setCheckoutModal(false)} maxWidth="max-w-lg">
        <div className="space-y-4">
          <div className="flex justify-between items-baseline border-b border-slate-200 pb-3">
            <span className="text-xs text-slate-500">Total Due</span>
            <span className="text-2xl font-bold text-slate-900 tabular-nums">{formatMoney(cartTotals.total, currency)}</span>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">Payment Tenders</span>
              <button
                type="button"
                onClick={() => setTenders([...tenders, { paymentMethod: 'MOBILE_MONEY', amount: balanceRemaining.toFixed(2), reference: '' }])}
                className="text-xs font-medium text-[#1d63b8] hover:underline cursor-pointer"
              >
                + Split Payment
              </button>
            </div>
            {tenders.map((t, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <div className="col-span-4">
                  <Select
                    value={t.paymentMethod}
                    onChange={(e) =>
                      setTenders(tenders.map((r, i) => (i === idx ? { ...r, paymentMethod: e.target.value as TenderRow['paymentMethod'] } : r)))
                    }
                    className="text-xs py-1.5"
                  >
                    <option value="CASH">Cash</option>
                    <option value="MOBILE_MONEY">M-Pesa / Mobile</option>
                    <option value="CARD">Card</option>
                    <option value="BANK_TRANSFER">Bank</option>
                  </Select>
                </div>
                <div className="col-span-3">
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={t.amount}
                    onChange={(e) => setTenders(tenders.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)))}
                    className="text-right text-xs py-1.5 tabular-nums"
                  />
                </div>
                <div className="col-span-4">
                  <Input
                    value={t.reference}
                    onChange={(e) => setTenders(tenders.map((r, i) => (i === idx ? { ...r, reference: e.target.value } : r)))}
                    placeholder="Ref (optional)"
                    className="text-xs py-1.5"
                  />
                </div>
                <div className="col-span-1 text-right">
                  {tenders.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setTenders(tenders.filter((_, i) => i !== idx))}
                      className="text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Total Tendered</span>
              <span className="tabular-nums font-medium">{formatMoney(totalTendered, currency)}</span>
            </div>
            {changeDue > 0 && (
              <div className="flex justify-between text-emerald-700 font-semibold text-sm">
                <span>Change Due</span>
                <span className="tabular-nums">{formatMoney(changeDue, currency)}</span>
              </div>
            )}
            {balanceRemaining > 0.005 && (
              <div className="flex justify-between text-amber-800 font-semibold">
                <span>Credit Balance Remaining</span>
                <span className="tabular-nums">{formatMoney(balanceRemaining, currency)}</span>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCheckoutModal(false)}>
              Cancel
            </Button>
            <Button onClick={handleCheckout} disabled={processing}>
              {processing ? 'Processing...' : 'Complete & Print Receipt'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* New Register Modal */}
      <Modal open={newRegModal} title="New POS Register" onClose={() => setNewRegModal(false)} maxWidth="max-w-md">
        <div className="space-y-3.5">
          <Field label="Register Code" hint={regAutoCode ? 'Auto from name' : 'Custom code'}>
            <Input
              value={regForm.code}
              onChange={(e) => {
                setRegAutoCode(false);
                setRegForm({ ...regForm, code: e.target.value.toUpperCase() });
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
          <Field label="Register Name" required>
            <Input
              value={regForm.name}
              onChange={(e) => {
                const nextName = e.target.value;
                setRegForm((prev) => ({
                  ...prev,
                  name: nextName,
                  code: regAutoCode
                    ? nextName.trim()
                      ? generateUniqueCodeFromName(
                          nextName,
                          registers.map((r) => String(r['code'] ?? '')),
                          20,
                          'POS',
                        )
                      : ''
                    : prev.code,
                }));
              }}
            />
          </Field>
          <Field label="Branch" required>
            <Select value={regForm.branchId} onChange={(e) => setRegForm({ ...regForm, branchId: e.target.value })}>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Stock Deduction Warehouse" required>
            <Select value={regForm.warehouseId} onChange={(e) => setRegForm({ ...regForm, warehouseId: e.target.value })}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setNewRegModal(false)}>Cancel</Button>
            <Button onClick={handleCreateRegister}>Create Register</Button>
          </div>
        </div>
      </Modal>

      {/* Open Shift Modal */}
      <Modal open={openSessModal} title="Open POS Shift Session" onClose={() => setOpenSessModal(false)} maxWidth="max-w-sm">
        <div className="space-y-3.5">
          <Field label={`Opening Cash Float (${currency})`} required>
            <Input type="number" min="0" step="any" value={openingFloat} onChange={(e) => setOpeningFloat(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setOpenSessModal(false)}>Cancel</Button>
            <Button onClick={handleOpenSession}>Open Shift</Button>
          </div>
        </div>
      </Modal>

      {/* Close Shift / Denomination Count Modal */}
      <Modal open={closeSessModal} title="Close Shift & Count Drawer (Z-Report)" onClose={() => setCloseSessModal(false)} maxWidth="max-w-lg">
        <div className="space-y-4">
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
            <div className="flex justify-between">
              <span className="text-slate-600">Opening Float</span>
              <span className="tabular-nums">{formatMoney(String(activeRegister?.['open_session_float'] ?? '0'), currency)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Cash Sales</span>
              <span className="tabular-nums">{formatMoney(String(activeRegister?.['open_cash_sales'] ?? '0'), currency)}</span>
            </div>
            <div className="flex justify-between font-semibold text-slate-900 pt-1 border-t border-slate-200">
              <span>Expected Closing Cash</span>
              <span className="tabular-nums">{formatMoney(String(activeRegister?.['open_expected_cash'] ?? '0'), currency)}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {TZ_DENOMINATIONS.map((denom) => (
              <div key={denom} className="flex items-center justify-between gap-2 text-xs">
                <span className="font-mono text-slate-700 w-20">{denom.toLocaleString()}</span>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  value={denomCounts[String(denom)] ?? ''}
                  onChange={(e) =>
                    setDenomCounts({ ...denomCounts, [String(denom)]: Math.max(0, Number(e.target.value || 0)) })
                  }
                  placeholder="0"
                  className="text-right py-1 text-xs tabular-nums"
                />
              </div>
            ))}
          </div>

          <div className="flex justify-between text-sm font-semibold border-t border-slate-200 pt-2">
            <span>Counted Total</span>
            <span className="tabular-nums">{formatMoney(countedCashTotal, currency)}</span>
          </div>

          <Field label="Closing Notes">
            <Input value={closingNotes} onChange={(e) => setClosingNotes(e.target.value)} placeholder="Explain any cash variance..." />
          </Field>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCloseSessModal(false)}>Cancel</Button>
            <Button onClick={handleCloseSession}>Close Shift & Generate Z-Report</Button>
          </div>
        </div>
      </Modal>

      {/* Held Sales Modal */}
      <Modal open={heldModal} title="Suspended / Held Sales" onClose={() => setHeldModal(false)} maxWidth="max-w-md">
        {heldSales.length === 0 ? (
          <p className="text-xs text-slate-500 text-center py-6">No held sales.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {heldSales.map((h) => (
              <div key={String(h['id'])} className="py-2.5 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-slate-900">{String(h['label'])}</p>
                  <p className="text-[11px] text-slate-500">
                    {Array.isArray(h['cartJson']) ? h['cartJson'].length : 0} items
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => handleResumeHeld(h)}>
                  Resume
                </Button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* Shifts & Z-Reports Modal */}
      <Modal open={sessionsModal} title="Shift History & Z-Reports" onClose={() => setSessionsModal(false)} maxWidth="max-w-3xl">
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-2 text-left">Session</th>
                <th className="px-3 py-2 text-left">Z-Report</th>
                <th className="px-3 py-2 text-left">Register</th>
                <th className="px-3 py-2 text-right">Cash Sales</th>
                <th className="px-3 py-2 text-right">Non-Cash</th>
                <th className="px-3 py-2 text-right">Variance</th>
                <th className="px-3 py-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sessions.map((s) => (
                <tr key={String(s['id'])}>
                  <td className="px-3 py-2 font-mono">{String(s['session_number'])}</td>
                  <td className="px-3 py-2 font-mono">{String(s['z_report_number'] ?? '—')}</td>
                  <td className="px-3 py-2">{String(s['register_name'])}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(String(s['cash_sales_total']), currency)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatMoney(String(s['non_cash_sales_total']), currency)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {s['variance'] !== null && s['variance'] !== undefined ? formatMoney(String(s['variance']), currency) : '—'}
                  </td>
                  <td className="px-3 py-2 font-medium">{String(s['status'])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>

      {/* Z-Report Summary Modal */}
      <Modal open={Boolean(zReport)} title="POS Z-Report Summary" onClose={() => setZReport(null)} maxWidth="max-w-sm">
        {zReport && (
          <div className="space-y-3 font-mono text-xs">
            <div className="text-center border-b border-dashed border-slate-300 pb-2">
              <p className="font-bold text-sm">Z-REPORT {String(zReport['zReportNumber'])}</p>
              <p className="text-slate-500">{String(zReport['sessionNumber'])}</p>
            </div>
            <div className="space-y-1">
              <div className="flex justify-between"><span>Transactions</span><span>{String(zReport['transactionsCount'])}</span></div>
              <div className="flex justify-between"><span>Opening Float</span><span>{formatMoney(String(zReport['openingFloat']), currency)}</span></div>
              <div className="flex justify-between"><span>Cash Sales</span><span>{formatMoney(String(zReport['cashSalesTotal']), currency)}</span></div>
              <div className="flex justify-between"><span>Non-Cash Sales</span><span>{formatMoney(String(zReport['nonCashSalesTotal']), currency)}</span></div>
              <div className="flex justify-between"><span>Credit Sales</span><span>{formatMoney(String(zReport['creditSalesTotal']), currency)}</span></div>
              <div className="flex justify-between font-bold border-t border-slate-300 pt-1">
                <span>Expected Cash</span><span>{formatMoney(String(zReport['expectedClosingCash']), currency)}</span>
              </div>
              <div className="flex justify-between"><span>Counted Cash</span><span>{formatMoney(String(zReport['countedClosingCash']), currency)}</span></div>
              <div className="flex justify-between font-bold">
                <span>Variance</span><span>{formatMoney(String(zReport['variance']), currency)}</span>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2 no-print">
              <Button size="sm" variant="secondary" onClick={() => window.print()}>
                <Printer className="h-3.5 w-3.5" /> Print
              </Button>
              <Button size="sm" onClick={() => setZReport(null)}>Done</Button>
            </div>
          </div>
        )}
      </Modal>

      <InvoicePrintModal
        open={Boolean(printInvoiceId)}
        businessId={businessId}
        invoiceId={printInvoiceId}
        onClose={() => setPrintInvoiceId(null)}
      />
    </div>
  );
}
