import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Minus,
  Package,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { RichTextPreview } from '../ui/RichTextEditor.tsx';

interface StoreInfo {
  slug: string;
  title: string;
  tagline: string | null;
  heroText: string | null;
  currency: string;
  allowCod: boolean;
  allowMobileMoney: boolean;
  allowBankTransfer: boolean;
  freeDeliveryThreshold: string;
  deliveryFee: string;
  taxInclusive: boolean;
  supportPhone: string | null;
  supportEmail: string | null;
  pickupAddress: string | null;
}

interface StoreProduct {
  id: string;
  sku: string;
  name: string;
  productType: string;
  category: string;
  shortDescription: string | null;
  imageUrl: string | null;
  regularPrice: string;
  promoPrice: string | null;
  price: string;
  taxRate: string;
  isFeatured: boolean;
  inStock: boolean;
  availableQty: number | null;
}

interface CartItem {
  product: StoreProduct;
  quantity: number;
}

interface OrderConfirmation {
  orderNumber: string;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  deliveryFee: string;
  totalAmount: string;
  currency: string;
  paymentMethod: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  paymentInstructions: string;
}

interface TrackedOrder {
  orderNumber: string;
  customerName: string;
  deliveryCity: string;
  paymentMethod: string;
  paymentStatus: string;
  fulfillmentStatus: string;
  totalAmount: string;
  currency: string;
  createdAt: string;
  lines: Array<{ productName: string; sku: string; quantity: string; unitPrice: string; lineTotal: string }>;
}

const FALLBACK_IMAGES = [
  '/src/assets/images/store_office_kit_1798277603179.jpg',
  '/src/assets/images/store_industrial_pack_1798277602302.jpg',
];

function fmtMoney(val: string | number, currency = 'TZS'): string {
  const num = Number(val || 0);
  return `${currency} ${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

export function StorefrontView({
  onBackHome,
  onOpenLogin,
}: {
  onBackHome: () => void;
  onOpenLogin: () => void;
}) {
  const [store, setStore] = useState<StoreInfo | null>(null);
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('All');
  const [selectedProduct, setSelectedProduct] = useState<StoreProduct | null>(null);

  const [cartOpen, setCartOpen] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [promoCode, setPromoCode] = useState('');
  const [promoMsg, setPromoMsg] = useState<string | null>(null);
  const [promoPreview, setPromoPreview] = useState<{ code: string; discountType: string; discountValue: string } | null>(null);

  // Checkout form
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [deliveryCity, setDeliveryCity] = useState('Dar es Salaam');
  const [paymentMethod, setPaymentMethod] = useState<'COD' | 'MPESA' | 'AIRTEL_MONEY' | 'MIX_BY_YAS' | 'BANK_TRANSFER'>('COD');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<OrderConfirmation | null>(null);

  // Order tracker
  const [trackerOpen, setTrackerOpen] = useState(false);
  const [trackOrderNum, setTrackOrderNum] = useState('');
  const [trackPhone, setTrackPhone] = useState('');
  const [tracked, setTracked] = useState<TrackedOrder | null>(null);
  const [trackError, setTrackError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/v1/public/store/default')
      .then((r) => r.json())
      .then((data: { store: StoreInfo; products: StoreProduct[] }) => {
        if (!active) return;
        setStore(data.store);
        setProducts(data.products ?? []);
      })
      .catch(() => {
        if (active) setError('Unable to load online catalog right now.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const p of products) set.add(p.category);
    return Array.from(set);
  }, [products]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (activeCategory !== 'All' && p.category !== activeCategory) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || p.category.toLowerCase().includes(q);
    });
  }, [products, activeCategory, search]);

  const cartCount = cart.reduce((acc, c) => acc + c.quantity, 0);
  const cartSubtotalEstimate = cart.reduce((acc, c) => acc + Number(c.product.price) * c.quantity, 0);

  const addToCart = (product: StoreProduct, qty = 1) => {
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === product.id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + qty };
        return copy;
      }
      return [...prev, { product, quantity: qty }];
    });
    setCartOpen(true);
  };

  const updateQty = (productId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((c) => (c.product.id === productId ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0),
    );
  };

  const applyPromo = async () => {
    if (!store || !promoCode.trim()) return;
    setPromoMsg(null);
    setPromoPreview(null);
    try {
      const resp = await fetch(`/api/v1/public/store/${encodeURIComponent(store.slug)}/promo-check`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: promoCode.trim(), subtotal: cartSubtotalEstimate }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setPromoMsg(data.error || 'Promo not valid.');
      } else {
        setPromoPreview(data);
        setPromoMsg(`Code ${data.code} ready (${data.discountType === 'PERCENT' ? `${Number(data.discountValue)}% off` : fmtMoney(data.discountValue, store.currency)}).`);
      }
    } catch {
      setPromoMsg('Unable to check promo code.');
    }
  };

  const handleCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!store || cart.length === 0) return;
    setCheckoutError(null);
    setSubmitting(true);
    try {
      const idempotencyKey = `web-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const resp = await fetch(`/api/v1/public/store/${encodeURIComponent(store.slug)}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey,
          customerName,
          customerPhone,
          customerEmail,
          deliveryAddress,
          deliveryCity,
          paymentMethod,
          promoCode: promoPreview?.code || promoCode.trim() || '',
          notes,
          items: cart.map((c) => ({ productId: c.product.id, quantity: c.quantity })),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setCheckoutError(data.error || 'Unable to place order.');
      } else {
        setConfirmation(data as OrderConfirmation);
        setCart([]);
        setPromoPreview(null);
        setPromoCode('');
        setCartOpen(false);
      }
    } catch {
      setCheckoutError('Network error while submitting order.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTrackOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!store) return;
    setTrackError(null);
    setTracked(null);
    try {
      const resp = await fetch(
        `/api/v1/public/store/${encodeURIComponent(store.slug)}/orders/${encodeURIComponent(trackOrderNum.trim())}?phone=${encodeURIComponent(trackPhone.trim())}`,
      );
      const data = await resp.json();
      if (!resp.ok) setTrackError(data.error || 'Order not found.');
      else setTracked(data as TrackedOrder);
    } catch {
      setTrackError('Unable to check order status.');
    }
  };

  const currency = store?.currency || 'TZS';

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900">
      {/* Storefront Header */}
      <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBackHome}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="hidden sm:inline">Home</span>
            </button>
            <span className="text-slate-300">|</span>
            <span className="font-[Plus_Jakarta_Sans] text-sm sm:text-base font-semibold text-slate-900 truncate">
              {store?.title || 'Mutamark Online Store'}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setTrackerOpen(true)}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
            >
              Track order
            </button>
            <button
              type="button"
              onClick={onOpenLogin}
              className="hidden sm:inline-flex text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
            >
              ERP Sign in
            </button>
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#112240] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1b365d] cursor-pointer"
            >
              <ShoppingBag className="h-4 w-4" />
              <span className="tabular-nums">Bag ({cartCount})</span>
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-8">
        {/* Order Confirmation Banner */}
        {confirmation && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-emerald-950">
                    Order placed — {confirmation.orderNumber}
                  </h2>
                  <p className="text-sm text-emerald-900">{confirmation.paymentInstructions}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmation(null)}
                className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
                aria-label="Dismiss"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-emerald-200/80 text-xs">
              <div>
                <p className="text-emerald-700">Subtotal</p>
                <p className="font-mono font-semibold text-emerald-950 tabular-nums">{fmtMoney(confirmation.subtotal, confirmation.currency)}</p>
              </div>
              <div>
                <p className="text-emerald-700">VAT</p>
                <p className="font-mono font-semibold text-emerald-950 tabular-nums">{fmtMoney(confirmation.taxAmount, confirmation.currency)}</p>
              </div>
              <div>
                <p className="text-emerald-700">Delivery</p>
                <p className="font-mono font-semibold text-emerald-950 tabular-nums">{fmtMoney(confirmation.deliveryFee, confirmation.currency)}</p>
              </div>
              <div>
                <p className="text-emerald-700">Authoritative Total</p>
                <p className="font-mono font-semibold text-emerald-950 tabular-nums">{fmtMoney(confirmation.totalAmount, confirmation.currency)}</p>
              </div>
            </div>
          </div>
        )}

        {/* Store Hero Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-slate-200">
          <div className="space-y-2 max-w-2xl">
            <h1 className="font-[Plus_Jakarta_Sans] text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 text-balance">
              {store?.tagline || 'Direct enterprise & retail supply across Tanzania.'}
            </h1>
            {store?.heroText && (
              <div className="text-sm text-slate-600 leading-relaxed">
                <RichTextPreview html={store.heroText} />
              </div>
            )}
          </div>
          {store && (
            <div className="text-xs text-slate-500 space-y-0.5 shrink-0 md:text-right">
              <p>Delivery fee: <span className="font-mono text-slate-800 tabular-nums">{fmtMoney(store.deliveryFee, currency)}</span></p>
              <p>Free delivery from <span className="font-mono text-slate-800 tabular-nums">{fmtMoney(store.freeDeliveryThreshold, currency)}</span></p>
            </div>
          )}
        </div>

        {/* Search & Category Controls */}
        <div className="flex flex-col sm:flex-row gap-4 sm:items-center justify-between">
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setActiveCategory(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  activeCategory === cat
                    ? 'bg-[#112240] text-white'
                    : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64 shrink-0">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products or SKU..."
              className="w-full rounded-lg border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs focus:border-[#1d63b8] focus:outline-none"
            />
          </div>
        </div>

        {/* Product Grid */}
        {loading ? (
          <div className="py-16 text-center text-sm text-slate-500">Loading catalog...</div>
        ) : error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white py-16 px-6 text-center space-y-2">
            <Package className="h-8 w-8 text-slate-300 mx-auto" />
            <p className="text-sm font-medium text-slate-800">No published products match this view yet.</p>
            <p className="text-xs text-slate-500">
              Sign in to the ERP workspace under E-Commerce &amp; Integrations to publish catalog items.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {filtered.map((prod, idx) => {
              const imgSrc = prod.imageUrl || FALLBACK_IMAGES[idx % FALLBACK_IMAGES.length];
              return (
                <article
                  key={prod.id}
                  className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedProduct(prod)}
                    className="aspect-[4/3] w-full bg-slate-100 overflow-hidden cursor-pointer block"
                  >
                    <img
                      src={imgSrc}
                      alt={prod.name}
                      className="h-full w-full object-cover object-center hover:scale-[1.02] transition-transform"
                    />
                  </button>
                  <div className="p-5 flex-1 flex flex-col gap-3">
                    <div className="space-y-1 flex-1">
                      <p className="font-mono text-[11px] text-slate-500">{prod.category} · {prod.sku}</p>
                      <button
                        type="button"
                        onClick={() => setSelectedProduct(prod)}
                        className="text-left text-base font-semibold text-slate-900 hover:text-[#1d63b8] cursor-pointer"
                      >
                        {prod.name}
                      </button>
                    </div>

                    <div className="flex items-end justify-between gap-3 pt-3 border-t border-slate-100">
                      <div>
                        {prod.promoPrice && (
                          <p className="font-mono text-[11px] text-slate-400 line-through tabular-nums">
                            {fmtMoney(prod.regularPrice, currency)}
                          </p>
                        )}
                        <p className="font-mono text-base font-semibold text-slate-900 tabular-nums">
                          {fmtMoney(prod.price, currency)}
                        </p>
                        <p className={`text-[11px] ${prod.inStock ? 'text-emerald-700' : 'text-amber-700'}`}>
                          {prod.inStock ? 'In stock' : 'Available on order'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => addToCart(prod, 1)}
                        className="rounded-lg bg-[#112240] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#1b365d] cursor-pointer whitespace-nowrap"
                      >
                        Add to bag
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>

      {/* Product Detail Modal */}
      {selectedProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
              <p className="font-mono text-xs text-slate-500">{selectedProduct.sku}</p>
              <button
                type="button"
                onClick={() => setSelectedProduct(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-6 space-y-5">
              <div className="aspect-[16/9] w-full rounded-lg overflow-hidden bg-slate-100">
                <img
                  src={selectedProduct.imageUrl || FALLBACK_IMAGES[0]}
                  alt={selectedProduct.name}
                  className="h-full w-full object-cover object-center"
                />
              </div>
              <div className="space-y-2">
                <p className="text-xs font-medium text-[#1d63b8]">{selectedProduct.category}</p>
                <h2 className="text-2xl font-semibold text-slate-900">{selectedProduct.name}</h2>
                <p className="font-mono text-xl font-semibold text-slate-900 tabular-nums">
                  {fmtMoney(selectedProduct.price, currency)}
                  <span className="text-xs font-normal text-slate-500 ml-2">
                    ({store?.taxInclusive ? 'VAT inclusive' : `+ ${Number(selectedProduct.taxRate)}% VAT`})
                  </span>
                </p>
              </div>
              {selectedProduct.shortDescription && (
                <div className="text-sm text-slate-600 leading-relaxed">
                  <RichTextPreview html={selectedProduct.shortDescription} />
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  addToCart(selectedProduct, 1);
                  setSelectedProduct(null);
                }}
                className="w-full rounded-lg bg-[#112240] py-2.5 text-sm font-medium text-white hover:bg-[#1b365d] cursor-pointer"
              >
                Add to bag
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Tracker Modal */}
      {trackerOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4">
          <div className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">Track your order</h2>
              <button
                type="button"
                onClick={() => setTrackerOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleTrackOrder} className="space-y-3">
              <input
                required
                value={trackOrderNum}
                onChange={(e) => setTrackOrderNum(e.target.value)}
                placeholder="Order number (e.g. WEB-2026-0001)"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
              <input
                required
                value={trackPhone}
                onChange={(e) => setTrackPhone(e.target.value)}
                placeholder="Checkout phone number"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
              />
              <button
                type="submit"
                className="w-full rounded-lg bg-[#112240] py-2 text-sm font-medium text-white hover:bg-[#1b365d] cursor-pointer"
              >
                Check status
              </button>
            </form>
            {trackError && <p className="text-xs text-red-700">{trackError}</p>}
            {tracked && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="font-mono font-semibold">{tracked.orderNumber}</span>
                  <span className="font-medium text-[#1d63b8]">{tracked.fulfillmentStatus}</span>
                </div>
                <p className="text-slate-600">{tracked.customerName} · {tracked.deliveryCity}</p>
                <p className="text-slate-600">Payment: {tracked.paymentMethod} ({tracked.paymentStatus})</p>
                <p className="font-mono font-semibold text-slate-900 pt-1 border-t border-slate-200 tabular-nums">
                  Total: {fmtMoney(tracked.totalAmount, tracked.currency)}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Slide-over Cart & Checkout Drawer */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/45">
          <div className="w-full max-w-md bg-white h-full shadow-2xl flex flex-col">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">Your bag ({cartCount})</h2>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close bag"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {cart.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-12">Your bag is currently empty.</p>
              ) : (
                <>
                  <div className="space-y-3">
                    {cart.map((item) => (
                      <div key={item.product.id} className="flex items-center justify-between gap-3 border-b border-slate-100 pb-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 truncate">{item.product.name}</p>
                          <p className="font-mono text-xs text-slate-500 tabular-nums">
                            {fmtMoney(item.product.price, currency)}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => updateQty(item.product.id, -1)}
                            className="h-7 w-7 rounded border border-slate-200 flex items-center justify-center hover:bg-slate-50 cursor-pointer"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="font-mono text-xs w-6 text-center tabular-nums">{item.quantity}</span>
                          <button
                            type="button"
                            onClick={() => updateQty(item.product.id, 1)}
                            className="h-7 w-7 rounded border border-slate-200 flex items-center justify-center hover:bg-slate-50 cursor-pointer"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => updateQty(item.product.id, -item.quantity)}
                            className="ml-1 text-slate-400 hover:text-red-600 cursor-pointer"
                            aria-label="Remove item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Promo Code */}
                  <div className="space-y-1.5">
                    <div className="flex gap-2">
                      <input
                        value={promoCode}
                        onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                        placeholder="Promo code (optional)"
                        className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        onClick={applyPromo}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 cursor-pointer"
                      >
                        Apply
                      </button>
                    </div>
                    {promoMsg && <p className="text-[11px] text-slate-600">{promoMsg}</p>}
                  </div>

                  <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs space-y-1">
                    <div className="flex justify-between">
                      <span className="text-slate-600">Items estimate</span>
                      <span className="font-mono font-medium tabular-nums">{fmtMoney(cartSubtotalEstimate, currency)}</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Exact VAT, promo discount, and delivery fee are calculated server-side when you place the order.
                    </p>
                  </div>

                  <form onSubmit={handleCheckout} className="space-y-3 pt-2 border-t border-slate-200">
                    <h3 className="text-xs font-semibold text-slate-800 uppercase tracking-wide">Delivery &amp; Payment</h3>
                    {checkoutError && (
                      <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                        {checkoutError}
                      </div>
                    )}
                    <input
                      required
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Full name *"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        required
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="Phone (+255...) *"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                      <input
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="Email (optional)"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                    </div>
                    <input
                      required
                      value={deliveryAddress}
                      onChange={(e) => setDeliveryAddress(e.target.value)}
                      placeholder="Street / Building / Delivery address *"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        required
                        value={deliveryCity}
                        onChange={(e) => setDeliveryCity(e.target.value)}
                        placeholder="City *"
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                      />
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}
                        className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs bg-white"
                      >
                        {store?.allowCod !== false && <option value="COD">Cash on Delivery</option>}
                        {store?.allowMobileMoney !== false && <option value="MPESA">Vodacom M-Pesa</option>}
                        {store?.allowMobileMoney !== false && <option value="AIRTEL_MONEY">Airtel Money</option>}
                        {store?.allowMobileMoney !== false && <option value="MIX_BY_YAS">Mixx by Yas</option>}
                        {store?.allowBankTransfer !== false && <option value="BANK_TRANSFER">Bank Transfer</option>}
                      </select>
                    </div>
                    <textarea
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Delivery instructions (optional)"
                      className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full rounded-lg bg-[#112240] py-2.5 text-sm font-medium text-white hover:bg-[#1b365d] disabled:opacity-60 cursor-pointer"
                    >
                      {submitting ? 'Placing order...' : 'Place order'}
                    </button>
                  </form>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
