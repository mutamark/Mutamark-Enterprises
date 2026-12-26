import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Mail,
  MessageSquare,
  Plug,
  Plus,
  Send,
  ShoppingBag,
  Tag,
  Trash2,
  Webhook,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { generateUniqueCodeFromName, generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import { Button, Field, Input, Modal, SectionHeader, Select, StatusText, Textarea } from '../ui/Primitives.tsx';
import { RichTextEditor } from '../ui/RichTextEditor.tsx';
import type {
  ApiKeyRow,
  IntegrationConfigRow,
  LandingLeadRow,
  NotificationLogRow,
  NotificationTemplateRow,
  Phase9Summary,
  StoreCatalogRow,
  StoreOrderRow,
  StorePromoRow,
  StoreSettingsRow,
  WebhookDeliveryRow,
  WebhookRow,
} from './phase9/Phase9Types.ts';

type TabId = 'catalog' | 'orders' | 'promos' | 'integrations' | 'notifications' | 'developers' | 'leads';

const PRESET_IMAGES = [
  { label: 'None (auto fallback)', url: '' },
  { label: 'Office Essentials Photo', url: '/src/assets/images/store_office_kit_1798277603179.jpg' },
  { label: 'Industrial Packaging Photo', url: '/src/assets/images/store_industrial_pack_1798277602302.jpg' },
];

function fmtMoney(val: string | number, currency = 'TZS'): string {
  return `${currency} ${Number(val || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
}

export function CommerceIntegrationsView({
  businessId,
  currency,
  canManage,
  onNotify,
  onPreviewStore,
  onPreviewLanding,
}: {
  businessId: string;
  currency: string;
  canManage: boolean;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onPreviewStore?: () => void;
  onPreviewLanding?: () => void;
}) {
  const [tab, setTab] = useState<TabId>('catalog');
  const [loading, setLoading] = useState(true);

  const [summary, setSummary] = useState<Phase9Summary | null>(null);
  const [settings, setSettings] = useState<StoreSettingsRow | null>(null);
  const [catalog, setCatalog] = useState<StoreCatalogRow[]>([]);
  const [orders, setOrders] = useState<StoreOrderRow[]>([]);
  const [promos, setPromos] = useState<StorePromoRow[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationConfigRow[]>([]);
  const [templates, setTemplates] = useState<NotificationTemplateRow[]>([]);
  const [logs, setLogs] = useState<NotificationLogRow[]>([]);
  const [apiKeysList, setApiKeysList] = useState<ApiKeyRow[]>([]);
  const [webhooksList, setWebhooksList] = useState<WebhookRow[]>([]);
  const [leads, setLeads] = useState<LandingLeadRow[]>([]);

  // Modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editProd, setEditProd] = useState<StoreCatalogRow | null>(null);
  const [promoModalOpen, setPromoModalOpen] = useState(false);
  const [editIntegration, setEditIntegration] = useState<IntegrationConfigRow | null>(null);
  const [sendNotifOpen, setSendNotifOpen] = useState(false);
  const [tplModalOpen, setTplModalOpen] = useState(false);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [oneTimeKey, setOneTimeKey] = useState<string | null>(null);
  const [whModalOpen, setWhModalOpen] = useState(false);
  const [oneTimeSecret, setOneTimeSecret] = useState<string | null>(null);
  const [deliveriesModal, setDeliveriesModal] = useState<{ wh: WebhookRow; items: WebhookDeliveryRow[] } | null>(null);

  // Forms
  const [prodForm, setProdForm] = useState({
    isPublished: true,
    isFeatured: false,
    displayOrder: 0,
    categoryLabel: '',
    shortDescription: '',
    imageUrl: '',
    promoPrice: '',
  });

  const [promoAutoCode, setPromoAutoCode] = useState(true);
  const [promoForm, setPromoForm] = useState({
    code: '',
    title: '',
    discountType: 'PERCENT' as 'PERCENT' | 'FIXED',
    discountValue: '10',
    minOrderAmount: '0',
    maxUses: '',
    endsAt: '',
  });

  const [intForm, setIntForm] = useState({
    mode: 'SANDBOX' as 'SANDBOX' | 'LIVE',
    merchantOrSenderId: '',
    callbackUrl: '',
    isEnabled: false,
  });

  const [notifForm, setNotifForm] = useState({
    channel: 'EMAIL' as 'EMAIL' | 'SMS' | 'WHATSAPP' | 'IN_APP',
    eventTrigger: 'MANUAL_TEST',
    recipient: '',
    subject: 'Mutamark ERP Test Alert',
    message: 'This is a test notification from Mutamark ERP.',
  });

  const [tplAutoCode, setTplAutoCode] = useState(true);
  const [tplForm, setTplForm] = useState({
    code: '',
    channel: 'EMAIL' as 'EMAIL' | 'SMS' | 'WHATSAPP' | 'IN_APP',
    eventTrigger: 'WEB_ORDER',
    subject: '',
    bodyText: '',
  });

  const [keyForm, setKeyForm] = useState({
    name: '',
    scopes: 'orders:read,products:read',
    expiresInDays: '90',
  });

  const [whForm, setWhForm] = useState({
    name: '',
    targetUrl: '',
    events: 'store.order.created,invoice.posted',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sumRes, setRes, catRes, ordRes, proRes, intRes, tplRes, logRes, leadRes] = await Promise.all([
        apiRequest<Phase9Summary>(`/api/v1/businesses/${businessId}/phase9/summary`),
        apiRequest<{ settings: StoreSettingsRow }>(`/api/v1/businesses/${businessId}/store/settings`),
        apiRequest<{ products: StoreCatalogRow[] }>(`/api/v1/businesses/${businessId}/store/products`),
        apiRequest<{ orders: StoreOrderRow[] }>(`/api/v1/businesses/${businessId}/store/orders`),
        apiRequest<{ promotions: StorePromoRow[] }>(`/api/v1/businesses/${businessId}/store/promotions`),
        apiRequest<{ integrations: IntegrationConfigRow[] }>(`/api/v1/businesses/${businessId}/integrations`),
        apiRequest<{ templates: NotificationTemplateRow[] }>(`/api/v1/businesses/${businessId}/notifications/templates`),
        apiRequest<{ logs: NotificationLogRow[] }>(`/api/v1/businesses/${businessId}/notifications/logs`),
        apiRequest<{ leads: LandingLeadRow[] }>(`/api/v1/businesses/${businessId}/leads`),
      ]);
      setSummary(sumRes);
      setSettings(setRes.settings);
      setCatalog(catRes.products);
      setOrders(ordRes.orders);
      setPromos(proRes.promotions);
      setIntegrations(intRes.integrations);
      setTemplates(tplRes.templates);
      setLogs(logRes.logs);
      setLeads(leadRes.leads);

      if (canManage) {
        const [kRes, wRes] = await Promise.all([
          apiRequest<{ apiKeys: ApiKeyRow[] }>(`/api/v1/businesses/${businessId}/api-keys`),
          apiRequest<{ webhooks: WebhookRow[] }>(`/api/v1/businesses/${businessId}/webhooks`),
        ]);
        setApiKeysList(kRes.apiKeys);
        setWebhooksList(wRes.webhooks);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load E-Commerce & Integrations.');
    } finally {
      setLoading(false);
    }
  }, [businessId, canManage, onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!promoModalOpen) return;
    setPromoAutoCode(true);
  }, [promoModalOpen]);

  useEffect(() => {
    if (!tplModalOpen) return;
    setTplAutoCode(true);
    setTplForm((prev) => ({
      ...prev,
      code: generateUpperSnakeCode(
        `TPL_${prev.channel}_${prev.eventTrigger}`,
        templates.map((t) => t.code),
        50,
      ),
    }));
  }, [tplModalOpen]);

  const openEditProduct = (row: StoreCatalogRow) => {
    setEditProd(row);
    setProdForm({
      isPublished: row.isPublished ?? true,
      isFeatured: row.isFeatured ?? false,
      displayOrder: row.displayOrder ?? 0,
      categoryLabel: row.categoryLabel ?? row.categoryName ?? '',
      shortDescription: row.shortDescription ?? '',
      imageUrl: row.imageUrl ?? '',
      promoPrice: row.promoPrice ?? '',
    });
  };

  const saveStoreProduct = async () => {
    if (!editProd) return;
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/store/products/${editProd.productId}`, {
        method: 'PUT',
        body: JSON.stringify({
          isPublished: prodForm.isPublished,
          isFeatured: prodForm.isFeatured,
          displayOrder: Number(prodForm.displayOrder || 0),
          categoryLabel: prodForm.categoryLabel || null,
          shortDescription: prodForm.shortDescription || null,
          imageUrl: prodForm.imageUrl || null,
          promoPrice: prodForm.promoPrice ? Number(prodForm.promoPrice) : null,
        }),
      });
      onNotify('success', `Updated storefront listing for ${editProd.name}.`);
      setEditProd(null);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Save failed.');
    }
  };

  const saveSettings = async () => {
    if (!settings) return;
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/store/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          ...settings,
          freeDeliveryThreshold: settings.freeDeliveryThreshold,
          deliveryFee: settings.deliveryFee,
        }),
      });
      onNotify('success', 'Storefront settings updated.');
      setSettingsOpen(false);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save settings.');
    }
  };

  const updateOrder = async (orderId: string, patch: Record<string, unknown>) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/store/orders/${orderId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      onNotify('success', patch.convertToSalesOrder ? 'Converted online order to ERP Sales Order.' : 'Order updated.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update order.');
    }
  };

  const createPromo = async () => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/store/promotions`, {
        method: 'POST',
        body: JSON.stringify({
          code: promoForm.code,
          title: promoForm.title,
          discountType: promoForm.discountType,
          discountValue: Number(promoForm.discountValue),
          minOrderAmount: Number(promoForm.minOrderAmount || 0),
          maxUses: promoForm.maxUses ? Number(promoForm.maxUses) : null,
          endsAt: promoForm.endsAt || null,
          isActive: true,
        }),
      });
      onNotify('success', 'Promotion created.');
      setPromoModalOpen(false);
      setPromoAutoCode(true);
      setPromoForm({ code: '', title: '', discountType: 'PERCENT', discountValue: '10', minOrderAmount: '0', maxUses: '', endsAt: '' });
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create promo.');
    }
  };

  const saveIntegration = async () => {
    if (!editIntegration) return;
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/integrations/${editIntegration.id}`, {
        method: 'PATCH',
        body: JSON.stringify(intForm),
      });
      onNotify('success', `${editIntegration.displayName} updated.`);
      setEditIntegration(null);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update integration.');
    }
  };

  const testIntegration = async (cfg: IntegrationConfigRow) => {
    try {
      const res = await apiRequest<{ status: string }>(`/api/v1/businesses/${businessId}/integrations/${cfg.id}/test`, {
        method: 'POST',
      });
      onNotify('success', `${cfg.displayName}: ${res.status}`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Test failed.');
    }
  };

  const sendNotification = async () => {
    try {
      const res = await apiRequest<{ log: NotificationLogRow }>(`/api/v1/businesses/${businessId}/notifications/send`, {
        method: 'POST',
        body: JSON.stringify(notifForm),
      });
      onNotify('success', `Notification logged (${res.log.status}).`);
      setSendNotifOpen(false);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to send notification.');
    }
  };

  const createTemplate = async () => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/notifications/templates`, {
        method: 'POST',
        body: JSON.stringify({ ...tplForm, isActive: true }),
      });
      onNotify('success', 'Notification template created.');
      setTplModalOpen(false);
      setTplAutoCode(true);
      setTplForm({ code: '', channel: 'EMAIL', eventTrigger: 'WEB_ORDER', subject: '', bodyText: '' });
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create template.');
    }
  };

  const createApiKey = async () => {
    try {
      const scopes = keyForm.scopes.split(',').map((s) => s.trim()).filter(Boolean);
      const res = await apiRequest<{ rawKey: string }>(`/api/v1/businesses/${businessId}/api-keys`, {
        method: 'POST',
        body: JSON.stringify({
          name: keyForm.name,
          scopes,
          expiresInDays: keyForm.expiresInDays ? Number(keyForm.expiresInDays) : null,
        }),
      });
      setOneTimeKey(res.rawKey);
      setKeyForm({ name: '', scopes: 'orders:read,products:read', expiresInDays: '90' });
      onNotify('success', 'API key generated. Copy it now—it will not be shown again.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to generate API key.');
    }
  };

  const revokeApiKey = async (id: string) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/api-keys/${id}/revoke`, { method: 'POST' });
      onNotify('success', 'API key revoked.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to revoke key.');
    }
  };

  const createWebhook = async () => {
    try {
      const events = whForm.events.split(',').map((s) => s.trim()).filter(Boolean);
      const res = await apiRequest<{ signingSecret: string }>(`/api/v1/businesses/${businessId}/webhooks`, {
        method: 'POST',
        body: JSON.stringify({ name: whForm.name, targetUrl: whForm.targetUrl, events }),
      });
      setOneTimeSecret(res.signingSecret);
      setWhForm({ name: '', targetUrl: '', events: 'store.order.created,invoice.posted' });
      onNotify('success', 'Webhook registered.');
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to register webhook.');
    }
  };

  const testWebhook = async (wh: WebhookRow) => {
    try {
      const res = await apiRequest<{ delivery: WebhookDeliveryRow }>(
        `/api/v1/businesses/${businessId}/webhooks/${wh.id}/test`,
        { method: 'POST' },
      );
      onNotify(
        res.delivery.deliveredOk ? 'success' : 'error',
        `Test webhook ${res.delivery.deliveredOk ? 'succeeded' : 'returned error'} (${res.delivery.statusCode ?? 'no response'}).`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Webhook test failed.');
    }
  };

  const openDeliveries = async (wh: WebhookRow) => {
    try {
      const res = await apiRequest<{ deliveries: WebhookDeliveryRow[] }>(
        `/api/v1/businesses/${businessId}/webhooks/${wh.id}/deliveries`,
      );
      setDeliveriesModal({ wh, items: res.deliveries });
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load deliveries.');
    }
  };

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val).then(() => onNotify('success', 'Copied to clipboard.')).catch(() => undefined);
  };

  const TABS: Array<{ id: TabId; label: string; icon: typeof Globe }> = [
    { id: 'catalog', label: 'Store Catalog', icon: ShoppingBag },
    { id: 'orders', label: 'Online Orders', icon: Globe },
    { id: 'promos', label: 'Promotions', icon: Tag },
    { id: 'integrations', label: 'Integrations', icon: Plug },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'developers', label: 'API Keys & Webhooks', icon: KeyRound },
    { id: 'leads', label: 'Leads', icon: MessageSquare },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="E-Commerce, Integrations & Alerts"
        subtitle="Manage the public online store, mobile money and messaging connectors, notifications, REST API keys, signed webhooks, and landing page enquiries."
        actions={
          <>
            {onPreviewLanding && (
              <Button variant="secondary" size="sm" onClick={onPreviewLanding}>
                <ExternalLink className="h-3.5 w-3.5" />
                Landing page
              </Button>
            )}
            {onPreviewStore && (
              <Button variant="secondary" size="sm" onClick={onPreviewStore}>
                <ShoppingBag className="h-3.5 w-3.5" />
                Open store
              </Button>
            )}
            {canManage && settings && (
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                Store settings
              </Button>
            )}
          </>
        }
      />

      {/* KPI Strip */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">Published Products</p>
            <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{summary.publishedProducts}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">{summary.isPublished ? `Slug: /${summary.storeSlug}` : 'Store unpublished'}</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">Online Orders</p>
            <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">{summary.totalOrders}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">{summary.openOrders} open for fulfillment</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">Storefront Revenue</p>
            <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
              {fmtMoney(summary.onlineRevenue, currency)}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Excludes cancelled orders</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs text-slate-500">Developer &amp; Leads</p>
            <p className="font-mono text-2xl font-semibold text-slate-900 mt-1 tabular-nums">
              {summary.activeApiKeys + summary.activeWebhooks}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">{summary.newLeadsCount} new enquiries waiting</p>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b border-slate-200 pb-px">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
                active
                  ? 'border-[#1d63b8] text-[#1d63b8]'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500">Loading module data...</div>
      ) : (
        <>
          {/* CATALOG TAB */}
          {tab === 'catalog' && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Product</th>
                    <th className="px-4 py-3 font-semibold">SKU</th>
                    <th className="px-4 py-3 font-semibold">Price</th>
                    <th className="px-4 py-3 font-semibold">Store Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {catalog.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-500">Add products in Products &amp; Services first to publish them online.</td></tr>
                  ) : (
                    catalog.map((row) => (
                      <tr key={row.productId} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{row.name}</p>
                          <p className="text-[11px] text-slate-500">{row.categoryLabel || row.categoryName || 'Uncategorized'}</p>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-600">{row.sku}</td>
                        <td className="px-4 py-3 font-mono tabular-nums">
                          {row.promoPrice ? (
                            <>
                              <span className="font-semibold text-slate-900">{fmtMoney(row.promoPrice, currency)}</span>{' '}
                              <span className="line-through text-slate-400 text-[11px]">{fmtMoney(row.sellingPrice, currency)}</span>
                            </>
                          ) : (
                            fmtMoney(row.sellingPrice, currency)
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <StatusText status={row.isPublished ? 'ACTIVE' : 'DRAFT'} />
                          {row.isPublished && row.isFeatured && (
                            <span className="ml-1.5 text-[11px] text-[#1d63b8] font-medium">Featured</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Button variant="secondary" size="sm" onClick={() => openEditProduct(row)}>
                            {row.listingId ? 'Edit listing' : 'Publish'}
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* ORDERS TAB */}
          {tab === 'orders' && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Order #</th>
                    <th className="px-4 py-3 font-semibold">Customer</th>
                    <th className="px-4 py-3 font-semibold">Payment</th>
                    <th className="px-4 py-3 font-semibold">Total</th>
                    <th className="px-4 py-3 font-semibold">Fulfillment</th>
                    <th className="px-4 py-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.length === 0 ? (
                    <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-500">No online orders received yet.</td></tr>
                  ) : (
                    orders.map((ord) => (
                      <tr key={ord.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono font-medium text-slate-900">{ord.orderNumber}</td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{ord.customerName}</p>
                          <p className="text-[11px] text-slate-500">{ord.customerPhone} · {ord.deliveryCity}</p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-slate-800">{ord.paymentMethod}</p>
                          <StatusText status={ord.paymentStatus} />
                        </td>
                        <td className="px-4 py-3 font-mono font-semibold text-slate-900 tabular-nums">
                          {fmtMoney(ord.totalAmount, currency)}
                        </td>
                        <td className="px-4 py-3"><StatusText status={ord.fulfillmentStatus} /></td>
                        <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                          {ord.fulfillmentStatus === 'NEW' && (
                            <Button variant="secondary" size="sm" onClick={() => updateOrder(ord.id, { fulfillmentStatus: 'CONFIRMED' })}>Confirm</Button>
                          )}
                          {!ord.linkedSalesOrderId && ord.fulfillmentStatus !== 'CANCELLED' && (
                            <Button variant="secondary" size="sm" onClick={() => updateOrder(ord.id, { convertToSalesOrder: true })}>Create SO</Button>
                          )}
                          {ord.fulfillmentStatus !== 'DELIVERED' && ord.fulfillmentStatus !== 'CANCELLED' && (
                            <Button size="sm" onClick={() => updateOrder(ord.id, { fulfillmentStatus: 'DELIVERED', paymentStatus: 'PAID' })}>Mark delivered</Button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* PROMOTIONS TAB */}
          {tab === 'promos' && (
            <div className="space-y-4">
              <div className="flex justify-end">
                <Button size="sm" onClick={() => setPromoModalOpen(true)}>
                  <Plus className="h-3.5 w-3.5" /> New promo code
                </Button>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Code</th>
                      <th className="px-4 py-3 font-semibold">Title</th>
                      <th className="px-4 py-3 font-semibold">Discount</th>
                      <th className="px-4 py-3 font-semibold">Usage</th>
                      <th className="px-4 py-3 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {promos.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-10 text-center text-slate-500">No promotional codes configured yet.</td></tr>
                    ) : (
                      promos.map((p) => (
                        <tr key={p.id}>
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">{p.code}</td>
                          <td className="px-4 py-3 text-slate-700">{p.title}</td>
                          <td className="px-4 py-3 font-mono tabular-nums">
                            {p.discountType === 'PERCENT' ? `${Number(p.discountValue)}%` : fmtMoney(p.discountValue, currency)}
                          </td>
                          <td className="px-4 py-3 font-mono tabular-nums">{p.usedCount}{p.maxUses ? ` / ${p.maxUses}` : ''}</td>
                          <td className="px-4 py-3"><StatusText status={p.isActive ? 'ACTIVE' : 'CLOSED'} /></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* INTEGRATIONS TAB */}
          {tab === 'integrations' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                API keys and provider tokens are read strictly from server environment variables (never stored in the database). Providers without configured secrets run safely in <span className="font-semibold text-slate-900">SANDBOX</span> mode.
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {integrations.map((cfg) => (
                  <div key={cfg.id} className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-[11px] text-slate-500">{cfg.providerType} · {cfg.providerCode}</p>
                        <h3 className="text-sm font-semibold text-slate-900 mt-0.5">{cfg.displayName}</h3>
                      </div>
                      <div className="text-right shrink-0">
                        <StatusText status={cfg.isEnabled ? 'ACTIVE' : 'DRAFT'} />
                        <p className="font-mono text-[10px] text-slate-500 mt-0.5">{cfg.mode}</p>
                      </div>
                    </div>
                    <div className="text-xs text-slate-600 space-y-1">
                      <p>Env var: <span className="font-mono text-slate-800">{cfg.envKeyName || 'N/A'}</span> ({cfg.envConfigured ? 'Detected' : 'Not set — sandbox'})</p>
                      {cfg.merchantOrSenderId && <p>Merchant / Sender ID: <span className="font-mono">{cfg.merchantOrSenderId}</span></p>}
                      {cfg.lastStatus && <p>Last check: <span className="font-mono text-slate-800">{cfg.lastStatus}</span></p>}
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setEditIntegration(cfg);
                            setIntForm({
                              mode: cfg.mode,
                              merchantOrSenderId: cfg.merchantOrSenderId ?? '',
                              callbackUrl: cfg.callbackUrl ?? '',
                              isEnabled: cfg.isEnabled,
                            });
                          }}
                        >
                          Configure
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => testIntegration(cfg)}>
                          Test status
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* NOTIFICATIONS TAB */}
          {tab === 'notifications' && (
            <div className="space-y-6">
              <div className="flex items-center justify-end gap-2">
                {canManage && (
                  <>
                    <Button variant="secondary" size="sm" onClick={() => setTplModalOpen(true)}>
                      <Plus className="h-3.5 w-3.5" /> New template
                    </Button>
                    <Button size="sm" onClick={() => setSendNotifOpen(true)}>
                      <Send className="h-3.5 w-3.5" /> Send test message
                    </Button>
                  </>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
                    <Mail className="h-4 w-4 text-slate-500" />
                    <h3 className="text-xs font-semibold text-slate-800">Templates ({templates.length})</h3>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                    {templates.map((tpl) => (
                      <div key={tpl.id} className="p-4 space-y-1 text-xs">
                        <div className="flex justify-between gap-2">
                          <span className="font-mono font-semibold text-slate-900">{tpl.code}</span>
                          <span className="text-slate-500">{tpl.channel} · {tpl.eventTrigger}</span>
                        </div>
                        {tpl.subject && <p className="font-medium text-slate-800">{tpl.subject}</p>}
                        <p className="text-slate-600">{tpl.bodyText}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
                    <Bell className="h-4 w-4 text-slate-500" />
                    <h3 className="text-xs font-semibold text-slate-800">Delivery Logs ({logs.length})</h3>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                    {logs.length === 0 ? (
                      <p className="p-6 text-center text-xs text-slate-500">No notifications sent yet.</p>
                    ) : (
                      logs.map((l) => (
                        <div key={l.id} className="p-4 space-y-1 text-xs">
                          <div className="flex justify-between gap-2">
                            <span className="font-medium text-slate-900">{l.channel} → {l.recipient}</span>
                            <StatusText status={l.status} />
                          </div>
                          <p className="text-slate-600 truncate">{l.message}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* DEVELOPERS TAB (API KEYS + WEBHOOKS) */}
          {tab === 'developers' && (
            <div className="space-y-6">
              {!canManage ? (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                  Manage Settings permission is required to view or create API keys and webhooks.
                </div>
              ) : (
                <>
                  {/* API Keys */}
                  <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                    <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <KeyRound className="h-4 w-4 text-slate-600" />
                        <h3 className="text-sm font-semibold text-slate-900">REST API Keys (SHA-256 Hashed)</h3>
                      </div>
                      <Button size="sm" onClick={() => { setOneTimeKey(null); setKeyModalOpen(true); }}>
                        <Plus className="h-3.5 w-3.5" /> Generate key
                      </Button>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5 font-semibold">Name</th>
                            <th className="px-4 py-2.5 font-semibold">Prefix</th>
                            <th className="px-4 py-2.5 font-semibold">Scopes</th>
                            <th className="px-4 py-2.5 font-semibold">Status</th>
                            <th className="px-4 py-2.5 font-semibold text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {apiKeysList.length === 0 ? (
                            <tr><td colSpan={5} className="px-4 py-8 text-center text-slate-500">No API keys created yet.</td></tr>
                          ) : (
                            apiKeysList.map((k) => (
                              <tr key={k.id}>
                                <td className="px-4 py-3 font-medium text-slate-900">{k.name}</td>
                                <td className="px-4 py-3 font-mono text-slate-600">{k.keyPrefix}</td>
                                <td className="px-4 py-3 font-mono text-[11px] text-slate-600">{k.scopes.join(', ')}</td>
                                <td className="px-4 py-3"><StatusText status={k.isActive ? 'ACTIVE' : 'CANCELLED'} /></td>
                                <td className="px-4 py-3 text-right">
                                  {k.isActive && (
                                    <Button variant="danger" size="sm" onClick={() => revokeApiKey(k.id)}>Revoke</Button>
                                  )}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Webhooks */}
                  <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                    <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <Webhook className="h-4 w-4 text-slate-600" />
                        <h3 className="text-sm font-semibold text-slate-900">Outbound Webhooks (HMAC-SHA256 &amp; SSRF-Protected)</h3>
                      </div>
                      <Button size="sm" onClick={() => { setOneTimeSecret(null); setWhModalOpen(true); }}>
                        <Plus className="h-3.5 w-3.5" /> Add webhook
                      </Button>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="border-b border-slate-200 text-slate-500">
                          <tr>
                            <th className="px-4 py-2.5 font-semibold">Name</th>
                            <th className="px-4 py-2.5 font-semibold">Target URL</th>
                            <th className="px-4 py-2.5 font-semibold">Events</th>
                            <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {webhooksList.length === 0 ? (
                            <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">No webhooks registered yet.</td></tr>
                          ) : (
                            webhooksList.map((w) => (
                              <tr key={w.id}>
                                <td className="px-4 py-3 font-medium text-slate-900">{w.name}</td>
                                <td className="px-4 py-3 font-mono text-[11px] text-slate-600 max-w-[240px] truncate">{w.targetUrl}</td>
                                <td className="px-4 py-3 font-mono text-[11px] text-slate-600">{w.events.join(', ')}</td>
                                <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                                  <Button variant="secondary" size="sm" onClick={() => testWebhook(w)}>Test ping</Button>
                                  <Button variant="secondary" size="sm" onClick={() => openDeliveries(w)}>Logs</Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={async () => {
                                      await apiRequest(`/api/v1/businesses/${businessId}/webhooks/${w.id}`, { method: 'DELETE' });
                                      onNotify('success', 'Webhook deleted.');
                                      await loadAll();
                                    }}
                                  >
                                    <Trash2 className="h-3.5 w-3.5 text-red-600" />
                                  </Button>
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* LEADS TAB */}
          {tab === 'leads' && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Contact</th>
                    <th className="px-4 py-3 font-semibold">Message</th>
                    <th className="px-4 py-3 font-semibold">Status</th>
                    <th className="px-4 py-3 font-semibold text-right">Update</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leads.length === 0 ? (
                    <tr><td colSpan={4} className="px-4 py-10 text-center text-slate-500">No landing page enquiries yet.</td></tr>
                  ) : (
                    leads.map((lead) => (
                      <tr key={lead.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{lead.fullName}{lead.companyName ? ` · ${lead.companyName}` : ''}</p>
                          <p className="font-mono text-[11px] text-slate-500">{lead.email}{lead.phone ? ` · ${lead.phone}` : ''}</p>
                        </td>
                        <td className="px-4 py-3 text-slate-600 max-w-md">{lead.message}</td>
                        <td className="px-4 py-3"><StatusText status={lead.status} /></td>
                        <td className="px-4 py-3 text-right">
                          {canManage && (
                            <Select
                              className="w-32 text-xs py-1"
                              value={lead.status}
                              onChange={async (e) => {
                                await apiRequest(`/api/v1/businesses/${businessId}/leads/${lead.id}`, {
                                  method: 'PATCH',
                                  body: JSON.stringify({ status: e.target.value }),
                                });
                                onNotify('success', 'Lead status updated.');
                                await loadAll();
                              }}
                            >
                              <option value="NEW">NEW</option>
                              <option value="CONTACTED">CONTACTED</option>
                              <option value="QUALIFIED">QUALIFIED</option>
                              <option value="CLOSED">CLOSED</option>
                            </Select>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* STORE SETTINGS MODAL */}
      <Modal open={settingsOpen && Boolean(settings)} title="Online Store Settings" onClose={() => setSettingsOpen(false)} maxWidth="max-w-2xl">
        {settings && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Store title" required>
                <Input value={settings.storeTitle} onChange={(e) => setSettings({ ...settings, storeTitle: e.target.value })} />
              </Field>
              <Field label="URL slug" required>
                <Input value={settings.storeSlug} onChange={(e) => setSettings({ ...settings, storeSlug: e.target.value })} />
              </Field>
            </div>
            <Field label="Tagline">
              <Input value={settings.tagline ?? ''} onChange={(e) => setSettings({ ...settings, tagline: e.target.value })} />
            </Field>
            <Field label="Storefront hero message">
              <RichTextEditor value={settings.heroText ?? ''} onChange={(html) => setSettings({ ...settings, heroText: html })} compact />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label={`Delivery fee (${currency})`}>
                <Input value={settings.deliveryFee} onChange={(e) => setSettings({ ...settings, deliveryFee: e.target.value })} />
              </Field>
              <Field label={`Free delivery threshold (${currency})`}>
                <Input value={settings.freeDeliveryThreshold} onChange={(e) => setSettings({ ...settings, freeDeliveryThreshold: e.target.value })} />
              </Field>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs pt-1">
              <label className="flex items-center gap-2"><input type="checkbox" checked={settings.isPublished} onChange={(e) => setSettings({ ...settings, isPublished: e.target.checked })} /> Published</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={settings.allowCod} onChange={(e) => setSettings({ ...settings, allowCod: e.target.checked })} /> COD</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={settings.allowMobileMoney} onChange={(e) => setSettings({ ...settings, allowMobileMoney: e.target.checked })} /> Mobile Money</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={settings.allowBankTransfer} onChange={(e) => setSettings({ ...settings, allowBankTransfer: e.target.checked })} /> Bank Transfer</label>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <Button variant="secondary" onClick={() => setSettingsOpen(false)}>Cancel</Button>
              <Button onClick={saveSettings}>Save settings</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* EDIT STORE PRODUCT MODAL */}
      <Modal open={Boolean(editProd)} title={editProd ? `Listing: ${editProd.name}` : 'Product Listing'} onClose={() => setEditProd(null)} maxWidth="max-w-xl">
        <div className="space-y-4">
          <div className="flex items-center gap-5 text-xs">
            <label className="flex items-center gap-2"><input type="checkbox" checked={prodForm.isPublished} onChange={(e) => setProdForm({ ...prodForm, isPublished: e.target.checked })} /> Published online</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={prodForm.isFeatured} onChange={(e) => setProdForm({ ...prodForm, isFeatured: e.target.checked })} /> Featured</label>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Storefront category label">
              <Input value={prodForm.categoryLabel} onChange={(e) => setProdForm({ ...prodForm, categoryLabel: e.target.value })} />
            </Field>
            <Field label={`Promo price (${currency}, optional)`}>
              <Input type="number" value={prodForm.promoPrice} onChange={(e) => setProdForm({ ...prodForm, promoPrice: e.target.value })} />
            </Field>
          </div>
          <Field label="Product photo">
            <div className="space-y-2">
              <Select value={prodForm.imageUrl} onChange={(e) => setProdForm({ ...prodForm, imageUrl: e.target.value })}>
                {PRESET_IMAGES.map((img) => <option key={img.label} value={img.url}>{img.label}</option>)}
              </Select>
              <Input placeholder="Or paste https:// image URL" value={prodForm.imageUrl} onChange={(e) => setProdForm({ ...prodForm, imageUrl: e.target.value })} />
            </div>
          </Field>
          <Field label="Short description">
            <RichTextEditor value={prodForm.shortDescription} onChange={(html) => setProdForm({ ...prodForm, shortDescription: html })} compact />
          </Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setEditProd(null)}>Cancel</Button>
            <Button onClick={saveStoreProduct}>Save listing</Button>
          </div>
        </div>
      </Modal>

      {/* PROMO MODAL */}
      <Modal open={promoModalOpen} title="Create Promo Code" onClose={() => setPromoModalOpen(false)}>
        <div className="space-y-3">
          <Field label="Code" hint={promoAutoCode ? 'Auto from title' : 'Custom code'}>
            <Input
              value={promoForm.code}
              onChange={(e) => {
                setPromoAutoCode(false);
                setPromoForm({ ...promoForm, code: e.target.value.toUpperCase() });
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
          <Field label="Title" required>
            <Input
              value={promoForm.title}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setPromoForm((prev) => ({
                  ...prev,
                  title: nextTitle,
                  code: promoAutoCode
                    ? nextTitle.trim()
                      ? generateUniqueCodeFromName(nextTitle, promos.map((p) => p.code), 16, 'PROMO')
                      : ''
                    : prev.code,
                }));
              }}
              placeholder="Welcome 10% discount"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type"><Select value={promoForm.discountType} onChange={(e) => setPromoForm({ ...promoForm, discountType: e.target.value as 'PERCENT' | 'FIXED' })}><option value="PERCENT">Percent (%)</option><option value="FIXED">Fixed ({currency})</option></Select></Field>
            <Field label="Value" required><Input type="number" value={promoForm.discountValue} onChange={(e) => setPromoForm({ ...promoForm, discountValue: e.target.value })} /></Field>
          </div>
          <Field label={`Min order (${currency})`}><Input type="number" value={promoForm.minOrderAmount} onChange={(e) => setPromoForm({ ...promoForm, minOrderAmount: e.target.value })} /></Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setPromoModalOpen(false)}>Cancel</Button>
            <Button onClick={createPromo}>Create</Button>
          </div>
        </div>
      </Modal>

      {/* INTEGRATION CONFIG MODAL */}
      <Modal open={Boolean(editIntegration)} title={editIntegration?.displayName || 'Integration'} onClose={() => setEditIntegration(null)}>
        <div className="space-y-3">
          <Field label="Mode">
            <Select value={intForm.mode} onChange={(e) => setIntForm({ ...intForm, mode: e.target.value as 'SANDBOX' | 'LIVE' })}>
              <option value="SANDBOX">SANDBOX</option>
              <option value="LIVE">LIVE</option>
            </Select>
          </Field>
          <Field label="Merchant / Sender ID"><Input value={intForm.merchantOrSenderId} onChange={(e) => setIntForm({ ...intForm, merchantOrSenderId: e.target.value })} /></Field>
          <Field label="Callback URL (https://)"><Input value={intForm.callbackUrl} onChange={(e) => setIntForm({ ...intForm, callbackUrl: e.target.value })} /></Field>
          <label className="flex items-center gap-2 text-xs pt-1"><input type="checkbox" checked={intForm.isEnabled} onChange={(e) => setIntForm({ ...intForm, isEnabled: e.target.checked })} /> Enabled</label>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setEditIntegration(null)}>Cancel</Button>
            <Button onClick={saveIntegration}>Save</Button>
          </div>
        </div>
      </Modal>

      {/* SEND NOTIFICATION MODAL */}
      <Modal open={sendNotifOpen} title="Send Test Notification" onClose={() => setSendNotifOpen(false)}>
        <div className="space-y-3">
          <Field label="Channel">
            <Select value={notifForm.channel} onChange={(e) => setNotifForm({ ...notifForm, channel: e.target.value as typeof notifForm.channel })}>
              <option value="EMAIL">EMAIL</option>
              <option value="SMS">SMS</option>
              <option value="WHATSAPP">WHATSAPP</option>
              <option value="IN_APP">IN_APP</option>
            </Select>
          </Field>
          <Field label="Recipient" required><Input value={notifForm.recipient} onChange={(e) => setNotifForm({ ...notifForm, recipient: e.target.value })} placeholder="email@example.com or +255..." /></Field>
          <Field label="Subject"><Input value={notifForm.subject} onChange={(e) => setNotifForm({ ...notifForm, subject: e.target.value })} /></Field>
          <Field label="Message" required><Textarea rows={3} value={notifForm.message} onChange={(e) => setNotifForm({ ...notifForm, message: e.target.value })} /></Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setSendNotifOpen(false)}>Cancel</Button>
            <Button onClick={sendNotification}>Send / Log</Button>
          </div>
        </div>
      </Modal>

      {/* NEW TEMPLATE MODAL */}
      <Modal open={tplModalOpen} title="New Notification Template" onClose={() => setTplModalOpen(false)}>
        <div className="space-y-3">
          <Field label="Code" hint={tplAutoCode ? 'Auto from channel & trigger' : 'Custom code'}>
            <Input
              value={tplForm.code}
              onChange={(e) => {
                setTplAutoCode(false);
                setTplForm({ ...tplForm, code: e.target.value.toUpperCase() });
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Channel">
              <Select
                value={tplForm.channel}
                onChange={(e) => {
                  const nextChannel = e.target.value as typeof tplForm.channel;
                  setTplForm((prev) => ({
                    ...prev,
                    channel: nextChannel,
                    code: tplAutoCode
                      ? generateUpperSnakeCode(
                          `TPL_${nextChannel}_${prev.eventTrigger}`,
                          templates.map((t) => t.code),
                          50,
                        )
                      : prev.code,
                  }));
                }}
              >
                <option value="EMAIL">EMAIL</option><option value="SMS">SMS</option><option value="WHATSAPP">WHATSAPP</option><option value="IN_APP">IN_APP</option>
              </Select>
            </Field>
            <Field label="Trigger">
              <Input
                value={tplForm.eventTrigger}
                onChange={(e) => {
                  const nextTrigger = e.target.value.toUpperCase();
                  setTplForm((prev) => ({
                    ...prev,
                    eventTrigger: nextTrigger,
                    code: tplAutoCode
                      ? generateUpperSnakeCode(
                          `TPL_${prev.channel}_${nextTrigger}`,
                          templates.map((t) => t.code),
                          50,
                        )
                      : prev.code,
                  }));
                }}
              />
            </Field>
          </div>
          <Field label="Subject"><Input value={tplForm.subject} onChange={(e) => setTplForm({ ...tplForm, subject: e.target.value })} /></Field>
          <Field label="Body text" required><Textarea rows={3} value={tplForm.bodyText} onChange={(e) => setTplForm({ ...tplForm, bodyText: e.target.value })} /></Field>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <Button variant="secondary" onClick={() => setTplModalOpen(false)}>Cancel</Button>
            <Button onClick={createTemplate}>Save template</Button>
          </div>
        </div>
      </Modal>

      {/* API KEY MODAL */}
      <Modal open={keyModalOpen} title="Generate REST API Key" onClose={() => setKeyModalOpen(false)}>
        <div className="space-y-4">
          {oneTimeKey ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 space-y-2">
              <p className="text-xs font-semibold text-amber-950">Copy this API key now — it will never be shown again:</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-white border border-amber-200 px-2.5 py-2 text-xs font-mono break-all">{oneTimeKey}</code>
                <Button size="sm" variant="secondary" onClick={() => copyText(oneTimeKey)}><Copy className="h-3.5 w-3.5" /></Button>
              </div>
              <Button size="sm" onClick={() => setKeyModalOpen(false)}>Done</Button>
            </div>
          ) : (
            <>
              <Field label="Key name" required><Input value={keyForm.name} onChange={(e) => setKeyForm({ ...keyForm, name: e.target.value })} placeholder="ERP BI Connector" /></Field>
              <Field label="Scopes (comma-separated)"><Input value={keyForm.scopes} onChange={(e) => setKeyForm({ ...keyForm, scopes: e.target.value })} /></Field>
              <Field label="Expires in days"><Input type="number" value={keyForm.expiresInDays} onChange={(e) => setKeyForm({ ...keyForm, expiresInDays: e.target.value })} /></Field>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <Button variant="secondary" onClick={() => setKeyModalOpen(false)}>Cancel</Button>
                <Button onClick={createApiKey}>Generate</Button>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* WEBHOOK MODAL */}
      <Modal open={whModalOpen} title="Register Outbound Webhook" onClose={() => setWhModalOpen(false)}>
        <div className="space-y-4">
          {oneTimeSecret ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 space-y-2">
              <p className="text-xs font-semibold text-amber-950">Copy this HMAC signing secret now:</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 rounded bg-white border border-amber-200 px-2.5 py-2 text-xs font-mono break-all">{oneTimeSecret}</code>
                <Button size="sm" variant="secondary" onClick={() => copyText(oneTimeSecret)}><Copy className="h-3.5 w-3.5" /></Button>
              </div>
              <Button size="sm" onClick={() => setWhModalOpen(false)}>Done</Button>
            </div>
          ) : (
            <>
              <Field label="Name" required><Input value={whForm.name} onChange={(e) => setWhForm({ ...whForm, name: e.target.value })} placeholder="Order Dispatch Webhook" /></Field>
              <Field label="Target URL (public https:// only)" required><Input value={whForm.targetUrl} onChange={(e) => setWhForm({ ...whForm, targetUrl: e.target.value })} placeholder="https://example.com/hooks/mutamark" /></Field>
              <Field label="Events (comma-separated)"><Input value={whForm.events} onChange={(e) => setWhForm({ ...whForm, events: e.target.value })} /></Field>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <Button variant="secondary" onClick={() => setWhModalOpen(false)}>Cancel</Button>
                <Button onClick={createWebhook}>Register</Button>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* WEBHOOK DELIVERIES MODAL */}
      <Modal open={Boolean(deliveriesModal)} title={`Deliveries: ${deliveriesModal?.wh.name ?? ''}`} onClose={() => setDeliveriesModal(null)} maxWidth="max-w-2xl">
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {!deliveriesModal || deliveriesModal.items.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-8">No deliveries recorded yet.</p>
          ) : (
            deliveriesModal.items.map((d) => (
              <div key={d.id} className="rounded-lg border border-slate-200 p-3 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="font-mono font-semibold">{d.eventType}</span>
                  <span className="font-mono">{d.statusCode ?? 'ERR'} · {d.durationMs ?? 0}ms</span>
                </div>
                {d.responseSnippet && <p className="text-slate-600 font-mono text-[11px] break-all">{d.responseSnippet}</p>}
              </div>
            ))
          )}
        </div>
      </Modal>
    </div>
  );
}
