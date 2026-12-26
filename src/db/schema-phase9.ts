import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { businesses, users } from './schema.ts';
import { products } from './schema-phase2.ts';
import { salesOrders } from './schema-phase4.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 9 SCHEMA (12 TABLES):
// E-Commerce Storefront, Promotions, Payment/Mobile Money & Messaging
// Integrations, Notification Templates & Logs, REST API Keys, Webhooks,
// and Public Landing Page Leads.
// Monetary columns use NUMERIC(19,4); quantities use NUMERIC(19,6).
// Raw API keys and plaintext third-party provider secrets are NEVER stored.
// =============================================================================

export const storeSettings = pgTable(
  'store_settings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    storeSlug: text('store_slug').notNull(),
    storeTitle: text('store_title').notNull(),
    tagline: text('tagline').default('Direct enterprise & retail supply across Tanzania.'),
    heroText: text('hero_text'),
    currency: text('currency').notNull().default('TZS'),
    allowCod: boolean('allow_cod').notNull().default(true),
    allowMobileMoney: boolean('allow_mobile_money').notNull().default(true),
    allowBankTransfer: boolean('allow_bank_transfer').notNull().default(true),
    freeDeliveryThreshold: numeric('free_delivery_threshold', { precision: 19, scale: 4 })
      .notNull()
      .default('250000.0000'),
    deliveryFee: numeric('delivery_fee', { precision: 19, scale: 4 }).notNull().default('15000.0000'),
    taxInclusive: boolean('tax_inclusive').notNull().default(false),
    supportPhone: text('support_phone').default('+255 22 211 0000'),
    supportEmail: text('support_email').default('sales@mutamark.co.tz'),
    pickupAddress: text('pickup_address').default('Samora Avenue, Dar es Salaam, Tanzania'),
    isPublished: boolean('is_published').notNull().default(true),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_store_settings_biz').on(t.businessId),
    uniqueIndex('uq_store_settings_slug').on(t.storeSlug),
  ],
);

export const storeProducts = pgTable(
  'store_products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    isPublished: boolean('is_published').notNull().default(true),
    isFeatured: boolean('is_featured').notNull().default(false),
    displayOrder: integer('display_order').notNull().default(0),
    categoryLabel: text('category_label'),
    shortDescription: text('short_description'),
    imageUrl: text('image_url'),
    promoPrice: numeric('promo_price', { precision: 19, scale: 4 }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_store_products_biz_prod').on(t.businessId, t.productId),
    index('idx_store_products_pub').on(t.businessId, t.isPublished, t.displayOrder),
  ],
);

export const storePromotions = pgTable(
  'store_promotions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    title: text('title').notNull(),
    discountType: text('discount_type').notNull().default('PERCENT'), // PERCENT | FIXED
    discountValue: numeric('discount_value', { precision: 19, scale: 4 }).notNull(),
    minOrderAmount: numeric('min_order_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_store_promos_biz_code').on(t.businessId, t.code),
    index('idx_store_promos_active').on(t.businessId, t.isActive),
  ],
);

export const storeOrders = pgTable(
  'store_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    orderNumber: text('order_number').notNull(), // WEB-YYYY-XXXX
    idempotencyKey: text('idempotency_key').notNull(),
    customerName: text('customer_name').notNull(),
    customerEmail: text('customer_email'),
    customerPhone: text('customer_phone').notNull(),
    deliveryAddress: text('delivery_address').notNull(),
    deliveryCity: text('delivery_city').notNull().default('Dar es Salaam'),
    paymentMethod: text('payment_method').notNull().default('COD'), // COD | MPESA | AIRTEL_MONEY | MIX_BY_YAS | HALOPESA | BANK_TRANSFER
    paymentStatus: text('payment_status').notNull().default('UNPAID'), // UNPAID | PENDING | PAID | FAILED
    paymentReference: text('payment_reference'),
    fulfillmentStatus: text('fulfillment_status').notNull().default('NEW'), // NEW | CONFIRMED | PACKED | SHIPPED | DELIVERED | CANCELLED
    promoCode: text('promo_code'),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    deliveryFee: numeric('delivery_fee', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    linkedSalesOrderId: uuid('linked_sales_order_id').references(() => salesOrders.id, {
      onDelete: 'set null',
    }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_store_orders_biz_num').on(t.businessId, t.orderNumber),
    uniqueIndex('uq_store_orders_idempotency').on(t.idempotencyKey),
    index('idx_store_orders_biz_status').on(t.businessId, t.fulfillmentStatus, t.createdAt),
  ],
);

export const storeOrderLines = pgTable(
  'store_order_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => storeOrders.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    productName: text('product_name').notNull(),
    sku: text('sku').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 4 }).notNull(),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineSubtotal: numeric('line_subtotal', { precision: 19, scale: 4 }).notNull(),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_store_order_lines_order').on(t.orderId)],
);

export const integrationConfigs = pgTable(
  'integration_configs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    providerType: text('provider_type').notNull(), // MOBILE_MONEY | PAYMENT | EMAIL | SMS | WHATSAPP | ACCOUNTING
    providerCode: text('provider_code').notNull(), // MPESA_TZ | AIRTEL_MONEY_TZ | MIX_BY_YAS | HALOPESA | SMTP | SMS_TZ | WHATSAPP_CLOUD
    displayName: text('display_name').notNull(),
    mode: text('mode').notNull().default('SANDBOX'), // SANDBOX | LIVE
    envKeyName: text('env_key_name'), // Reference name in server process.env — NEVER the raw secret
    merchantOrSenderId: text('merchant_or_sender_id'),
    callbackUrl: text('callback_url'),
    isEnabled: boolean('is_enabled').notNull().default(false),
    configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    lastStatus: text('last_status'),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_integrations_biz_code').on(t.businessId, t.providerCode),
    index('idx_integrations_biz_type').on(t.businessId, t.providerType),
  ],
);

export const notificationTemplates = pgTable(
  'notification_templates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    channel: text('channel').notNull().default('EMAIL'), // EMAIL | SMS | WHATSAPP | IN_APP
    eventTrigger: text('event_trigger').notNull(), // APPROVAL_REQUEST | PAYMENT_DUE | OVERDUE_INVOICE | LOW_STOCK | PURCHASE_ORDER | NEW_QUOTATION | PAYROLL_EVENT | WEB_ORDER
    subject: text('subject'),
    bodyText: text('body_text').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_notif_tpl_biz_code').on(t.businessId, t.code),
    index('idx_notif_tpl_biz_event').on(t.businessId, t.eventTrigger),
  ],
);

export const notificationLogs = pgTable(
  'notification_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(), // EMAIL | SMS | WHATSAPP | IN_APP
    eventTrigger: text('event_trigger').notNull(),
    recipient: text('recipient').notNull(),
    subject: text('subject'),
    message: text('message').notNull(),
    status: text('status').notNull().default('QUEUED'), // QUEUED | SENT | FAILED | SIMULATED_SANDBOX
    providerRef: text('provider_ref'),
    errorMessage: text('error_message'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_notif_logs_biz_created').on(t.businessId, t.createdAt)],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(), // e.g. mmk_live_a1b2c3
    keyHash: text('key_hash').notNull(), // SHA-256 hex digest only
    scopes: text('scopes').array().notNull().default([]),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    isActive: boolean('is_active').notNull().default(true),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_api_keys_hash').on(t.keyHash),
    index('idx_api_keys_biz').on(t.businessId, t.isActive),
  ],
);

export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    targetUrl: text('target_url').notNull(),
    events: text('events').array().notNull().default([]),
    signingSecretHint: text('signing_secret_hint').notNull(), // last 4 chars only
    signingSecretHash: text('signing_secret_hash').notNull(), // SHA-256 hex digest
    signingSecretSealed: text('signing_secret_sealed'), // AES-256-GCM envelope using env key
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_webhooks_biz').on(t.businessId, t.isActive)],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    webhookId: uuid('webhook_id')
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
    statusCode: integer('status_code'),
    responseSnippet: text('response_snippet'),
    deliveredOk: boolean('delivered_ok').notNull().default(false),
    durationMs: integer('duration_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_webhook_deliveries_wh').on(t.webhookId, t.createdAt)],
);

export const landingLeads = pgTable(
  'landing_leads',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id').references(() => businesses.id, { onDelete: 'set null' }),
    fullName: text('full_name').notNull(),
    companyName: text('company_name'),
    email: text('email').notNull(),
    phone: text('phone'),
    message: text('message').notNull(),
    source: text('source').notNull().default('LANDING_PAGE'),
    status: text('status').notNull().default('NEW'), // NEW | CONTACTED | QUALIFIED | CLOSED
    assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_landing_leads_status').on(t.status, t.createdAt)],
);
