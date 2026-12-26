export interface Phase9Summary {
  storeSlug: string | null;
  isPublished: boolean;
  publishedProducts: number;
  totalStoreProducts: number;
  totalOrders: number;
  openOrders: number;
  onlineRevenue: string;
  activeApiKeys: number;
  activeWebhooks: number;
  notificationsCount: number;
  newLeadsCount: number;
}

export interface StoreSettingsRow {
  id: string;
  businessId: string;
  storeSlug: string;
  storeTitle: string;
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
  isPublished: boolean;
}

export interface StoreCatalogRow {
  productId: string;
  sku: string;
  name: string;
  categoryName: string | null;
  sellingPrice: string;
  isActive: boolean;
  listingId: string | null;
  isPublished: boolean | null;
  isFeatured: boolean | null;
  displayOrder: number | null;
  categoryLabel: string | null;
  shortDescription: string | null;
  imageUrl: string | null;
  promoPrice: string | null;
}

export interface StorePromoRow {
  id: string;
  code: string;
  title: string;
  discountType: 'PERCENT' | 'FIXED';
  discountValue: string;
  minOrderAmount: string;
  maxUses: number | null;
  usedCount: number;
  endsAt: string | null;
  isActive: boolean;
}

export interface StoreOrderLineRow {
  id: string;
  productName: string;
  sku: string;
  quantity: string;
  unitPrice: string;
  taxAmount: string;
  lineTotal: string;
}

export interface StoreOrderRow {
  id: string;
  orderNumber: string;
  customerName: string;
  customerEmail: string | null;
  customerPhone: string;
  deliveryAddress: string;
  deliveryCity: string;
  paymentMethod: string;
  paymentStatus: string;
  paymentReference: string | null;
  fulfillmentStatus: string;
  promoCode: string | null;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  deliveryFee: string;
  totalAmount: string;
  linkedSalesOrderId: string | null;
  notes: string | null;
  createdAt: string;
  lines: StoreOrderLineRow[];
}

export interface IntegrationConfigRow {
  id: string;
  providerType: string;
  providerCode: string;
  displayName: string;
  mode: 'SANDBOX' | 'LIVE';
  envKeyName: string | null;
  envConfigured: boolean;
  merchantOrSenderId: string | null;
  callbackUrl: string | null;
  isEnabled: boolean;
  lastTestedAt: string | null;
  lastStatus: string | null;
}

export interface NotificationTemplateRow {
  id: string;
  code: string;
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP' | 'IN_APP';
  eventTrigger: string;
  subject: string | null;
  bodyText: string;
  isActive: boolean;
}

export interface NotificationLogRow {
  id: string;
  channel: string;
  eventTrigger: string;
  recipient: string;
  subject: string | null;
  message: string;
  status: string;
  providerRef: string | null;
  createdAt: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  isActive: boolean;
  revokedAt: string | null;
  createdAt: string;
}

export interface WebhookRow {
  id: string;
  name: string;
  targetUrl: string;
  events: string[];
  signingSecretHint: string;
  isActive: boolean;
  createdAt: string;
}

export interface WebhookDeliveryRow {
  id: string;
  eventType: string;
  statusCode: number | null;
  responseSnippet: string | null;
  deliveredOk: boolean;
  durationMs: number | null;
  createdAt: string;
}

export interface LandingLeadRow {
  id: string;
  fullName: string;
  companyName: string | null;
  email: string;
  phone: string | null;
  message: string;
  source: string;
  status: 'NEW' | 'CONTACTED' | 'QUALIFIED' | 'CLOSED';
  createdAt: string;
}
