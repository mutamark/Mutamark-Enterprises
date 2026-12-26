import crypto from 'crypto';
import net from 'net';
import Decimal from 'decimal.js';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  businesses,
  integrationConfigs,
  notificationTemplates,
  storeSettings,
} from '../../db/schema.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class Phase9Error extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'Phase9Error';
    this.status = status;
  }
}

// =============================================================================
// CRYPTOGRAPHY, API KEYS & WEBHOOK SEALING
// =============================================================================

let ephemeralProcessKey: Buffer | null = null;

function getWebhookEncryptionKey(): Buffer {
  const configured = process.env['WEBHOOK_ENCRYPTION_KEY'];
  if (configured && configured.trim().length >= 16) {
    return crypto.createHash('sha256').update(configured.trim()).digest();
  }
  if (!ephemeralProcessKey) {
    ephemeralProcessKey = crypto.randomBytes(32);
  }
  return ephemeralProcessKey;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateApiKey(prefix = 'mmk_live'): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const secretPart = crypto.randomBytes(24).toString('base64url');
  const rawKey = `${prefix}_${secretPart}`;
  const keyPrefix = `${rawKey.slice(0, prefix.length + 7)}...`;
  const keyHash = sha256Hex(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

export function generateWebhookSecret(): {
  rawSecret: string;
  hint: string;
  hash: string;
  sealed: string;
} {
  const rawSecret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
  const hint = rawSecret.slice(-4);
  const hash = sha256Hex(rawSecret);
  const sealed = sealSecret(rawSecret);
  return { rawSecret, hint, hash, sealed };
}

export function sealSecret(plaintext: string): string {
  const key = getWebhookEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function unsealSecret(envelope: string | null): string | null {
  if (!envelope) return null;
  try {
    const parts = envelope.split(':');
    if (parts.length !== 3) return null;
    const [ivHex, tagHex, dataHex] = parts;
    const key = getWebhookEncryptionKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function signWebhookPayload(secret: string, timestampSec: number, bodyJson: string): string {
  const payload = `${timestampSec}.${bodyJson}`;
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

// =============================================================================
// STRICT SSRF GUARD FOR OUTBOUND WEBHOOK TARGETS
// =============================================================================

function isPrivateOrBlockedIpv4(ip: string): boolean {
  const octets = ip.split('.').map((n) => Number(n));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrBlockedIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return true;
  }
  // Handle IPv4-mapped IPv6 like ::ffff:127.0.0.1
  const mappedPrefix = '::ffff:';
  if (lower.startsWith(mappedPrefix)) {
    return isPrivateOrBlockedIpv4(lower.slice(mappedPrefix.length));
  }
  return false;
}

export function validateSafeWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Phase9Error('Webhook URL must be a valid absolute URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Phase9Error('Webhook URL must use https:// or http:// protocol.');
  }

  if (parsed.username || parsed.password) {
    throw new Phase9Error('Webhook URL must not embed credentials.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    throw new Phase9Error('Webhook URL cannot target localhost or internal hostnames.');
  }

  const ipType = net.isIP(host);
  if (ipType === 4 && isPrivateOrBlockedIpv4(host)) {
    throw new Phase9Error('Webhook URL cannot target private, loopback, or metadata IPv4 addresses.');
  }
  if (ipType === 6 && isPrivateOrBlockedIpv6(host)) {
    throw new Phase9Error('Webhook URL cannot target private, loopback, or link-local IPv6 addresses.');
  }

  return parsed;
}

// =============================================================================
// SAFE IMAGE URL GUARD (blocks javascript:, data:image/svg+xml, etc.)
// =============================================================================

export function validateSafeStoreImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) {
      throw new Phase9Error('Protocol-relative image URLs are not allowed.');
    }
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // fall through
  }
  throw new Phase9Error('Image URL must be an https://, http://, or site-relative /path URL.');
}

// =============================================================================
// SERVER-AUTHORITATIVE E-COMMERCE ORDER TOTALS (decimal.js)
// =============================================================================

export interface PricedLineInput {
  productId: string;
  productName: string;
  sku: string;
  quantity: number | string;
  unitPrice: number | string;
  taxRate: number | string; // e.g. 18 for 18%
}

export interface PromoInput {
  code: string;
  discountType: 'PERCENT' | 'FIXED';
  discountValue: number | string;
  minOrderAmount: number | string;
}

export interface StoreCheckoutTotals {
  lines: Array<{
    productId: string;
    productName: string;
    sku: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    taxAmount: string;
    lineSubtotal: string;
    lineTotal: string;
  }>;
  subtotal: string;
  discountAmount: string;
  taxAmount: string;
  deliveryFee: string;
  totalAmount: string;
  appliedPromoCode: string | null;
}

export function calculateStoreOrderTotals(params: {
  lines: PricedLineInput[];
  taxInclusive: boolean;
  deliveryFee: number | string;
  freeDeliveryThreshold: number | string;
  promo?: PromoInput | null;
}): StoreCheckoutTotals {
  if (params.lines.length === 0) {
    throw new Phase9Error('Order must contain at least one item.');
  }

  let rawSubtotalSum = new Decimal(0);
  const preparedLines = params.lines.map((line) => {
    const qty = new Decimal(line.quantity);
    const price = new Decimal(line.unitPrice);
    const rate = new Decimal(line.taxRate || 0);
    if (!qty.isFinite() || qty.lte(0)) {
      throw new Phase9Error(`Invalid quantity for ${line.productName}.`);
    }
    if (!price.isFinite() || price.lt(0)) {
      throw new Phase9Error(`Invalid unit price for ${line.productName}.`);
    }
    const gross = qty.mul(price).toDecimalPlaces(4);
    const baseNet = params.taxInclusive && rate.gt(0)
      ? gross.div(new Decimal(1).plus(rate.div(100))).toDecimalPlaces(4)
      : gross;
    rawSubtotalSum = rawSubtotalSum.plus(baseNet);
    return {
      ...line,
      qty,
      price,
      rate,
      gross,
      baseNet,
    };
  });

  let discountTotal = new Decimal(0);
  let appliedPromoCode: string | null = null;
  if (params.promo) {
    const minAmt = new Decimal(params.promo.minOrderAmount || 0);
    const val = new Decimal(params.promo.discountValue || 0);
    if (rawSubtotalSum.lt(minAmt)) {
      throw new Phase9Error(
        `Promo code ${params.promo.code} requires a minimum order of ${minAmt.toFixed(0)} TZS.`,
      );
    }
    if (params.promo.discountType === 'PERCENT') {
      const cappedPct = Decimal.min(Decimal.max(val, 0), 100);
      discountTotal = rawSubtotalSum.mul(cappedPct).div(100).toDecimalPlaces(4);
    } else {
      discountTotal = Decimal.min(Decimal.max(val, 0), rawSubtotalSum).toDecimalPlaces(4);
    }
    appliedPromoCode = params.promo.code.toUpperCase();
  }

  const discountRatio = rawSubtotalSum.gt(0)
    ? discountTotal.div(rawSubtotalSum)
    : new Decimal(0);

  let taxTotal = new Decimal(0);
  let discountedNetTotal = new Decimal(0);

  const computedLines = preparedLines.map((item) => {
    const lineDiscount = item.baseNet.mul(discountRatio).toDecimalPlaces(4);
    const taxableBase = Decimal.max(item.baseNet.minus(lineDiscount), 0);
    const lineTax = item.rate.gt(0)
      ? taxableBase.mul(item.rate).div(100).toDecimalPlaces(4)
      : new Decimal(0);
    const lineTotal = taxableBase.plus(lineTax).toDecimalPlaces(4);
    discountedNetTotal = discountedNetTotal.plus(taxableBase);
    taxTotal = taxTotal.plus(lineTax);

    return {
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      quantity: item.qty.toFixed(6),
      unitPrice: item.price.toFixed(4),
      taxRate: item.rate.toFixed(4),
      taxAmount: lineTax.toFixed(4),
      lineSubtotal: item.baseNet.toFixed(4),
      lineTotal: lineTotal.toFixed(4),
    };
  });

  const configuredFee = new Decimal(params.deliveryFee || 0);
  const freeThreshold = new Decimal(params.freeDeliveryThreshold || 0);
  const delivery =
    freeThreshold.gt(0) && discountedNetTotal.plus(taxTotal).gte(freeThreshold)
      ? new Decimal(0)
      : configuredFee.toDecimalPlaces(4);

  const grandTotal = discountedNetTotal.plus(taxTotal).plus(delivery).toDecimalPlaces(4);

  return {
    lines: computedLines,
    subtotal: rawSubtotalSum.toFixed(4),
    discountAmount: discountTotal.toFixed(4),
    taxAmount: taxTotal.toFixed(4),
    deliveryFee: delivery.toFixed(4),
    totalAmount: grandTotal.toFixed(4),
    appliedPromoCode,
  };
}

// =============================================================================
// SLUG HELPER & IDEMPOTENT DEFAULTS SEEDER
// =============================================================================

export function slugifyStoreName(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'mutamark-store';
}

export function isEnvKeyConfigured(envKeyName: string | null | undefined): boolean {
  if (!envKeyName) return false;
  const val = process.env[envKeyName];
  return Boolean(val && val.trim().length > 0);
}

const DEFAULT_INTEGRATIONS: Array<{
  providerType: string;
  providerCode: string;
  displayName: string;
  envKeyName: string;
}> = [
  { providerType: 'MOBILE_MONEY', providerCode: 'MPESA_TZ', displayName: 'Vodacom M-Pesa (Tanzania)', envKeyName: 'MPESA_API_KEY' },
  { providerType: 'MOBILE_MONEY', providerCode: 'AIRTEL_MONEY_TZ', displayName: 'Airtel Money (Tanzania)', envKeyName: 'AIRTEL_MONEY_KEY' },
  { providerType: 'MOBILE_MONEY', providerCode: 'MIX_BY_YAS', displayName: 'Mixx by Yas / Tigo Pesa', envKeyName: 'SMS_API_KEY' },
  { providerType: 'EMAIL', providerCode: 'SMTP', displayName: 'Transactional Email (SMTP)', envKeyName: 'SMTP_URL' },
  { providerType: 'SMS', providerCode: 'SMS_TZ', displayName: 'Tanzania SMS Gateway', envKeyName: 'SMS_API_KEY' },
  { providerType: 'WHATSAPP', providerCode: 'WHATSAPP_CLOUD', displayName: 'WhatsApp Business Cloud', envKeyName: 'WHATSAPP_TOKEN' },
];

const DEFAULT_TEMPLATES: Array<{
  code: string;
  channel: string;
  eventTrigger: string;
  subject: string | null;
  bodyText: string;
}> = [
  {
    code: 'TPL-WEB-ORDER-EMAIL',
    channel: 'EMAIL',
    eventTrigger: 'WEB_ORDER',
    subject: 'Order Confirmation — {{orderNumber}}',
    bodyText: 'Dear {{customerName}}, thank you for your order {{orderNumber}} totaling {{totalAmount}} TZS. Our Dar es Salaam dispatch team will confirm delivery shortly.',
  },
  {
    code: 'TPL-WEB-ORDER-SMS',
    channel: 'SMS',
    eventTrigger: 'WEB_ORDER',
    subject: null,
    bodyText: 'Mutamark Order {{orderNumber}} received ({{totalAmount}} TZS). Payment: {{paymentMethod}}. We will call before dispatch.',
  },
  {
    code: 'TPL-APPROVAL-EMAIL',
    channel: 'EMAIL',
    eventTrigger: 'APPROVAL_REQUEST',
    subject: 'Approval Required: {{documentNumber}}',
    bodyText: 'Hello {{approverName}}, document {{documentNumber}} ({{amount}} TZS) is awaiting your approval in Mutamark ERP.',
  },
  {
    code: 'TPL-OVERDUE-SMS',
    channel: 'SMS',
    eventTrigger: 'OVERDUE_INVOICE',
    subject: null,
    bodyText: 'Reminder: Invoice {{invoiceNumber}} balance {{balance}} TZS is past due. Please settle via bank transfer or mobile money.',
  },
  {
    code: 'TPL-LOW-STOCK-INAPP',
    channel: 'IN_APP',
    eventTrigger: 'LOW_STOCK',
    subject: 'Low Stock Alert — {{sku}}',
    bodyText: 'Product {{productName}} ({{sku}}) is below reorder level ({{qtyOnHand}} remaining). Review replenishment.',
  },
  {
    code: 'TPL-PAYROLL-WHATSAPP',
    channel: 'WHATSAPP',
    eventTrigger: 'PAYROLL_EVENT',
    subject: null,
    bodyText: 'Mutamark Payroll: Your payslip for {{periodLabel}} has been approved and processed. Log in to view your statement.',
  },
];

export async function ensurePhase9Defaults(businessId: string): Promise<void> {
  const [biz] = await db
    .select({
      id: businesses.id,
      tradingName: businesses.tradingName,
      code: businesses.code,
      baseCurrency: businesses.baseCurrency,
      email: businesses.email,
      phone: businesses.phone,
      physicalAddress: businesses.physicalAddress,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId))
    .limit(1);

  if (!biz) return;

  const existingStore = await db
    .select({ id: storeSettings.id })
    .from(storeSettings)
    .where(eq(storeSettings.businessId, businessId))
    .limit(1);

  if (existingStore.length === 0) {
    const baseSlug = slugifyStoreName(biz.tradingName || biz.code);
    const taken = await db
      .select({ id: storeSettings.id })
      .from(storeSettings)
      .where(eq(storeSettings.storeSlug, baseSlug))
      .limit(1);
    const finalSlug = taken.length > 0 ? `${baseSlug}-${biz.code.toLowerCase().replace(/[^a-z0-9]/g, '')}` : baseSlug;

    await db
      .insert(storeSettings)
      .values({
        businessId,
        storeSlug: finalSlug,
        storeTitle: `${biz.tradingName} Online Store`,
        tagline: 'Verified stock direct from our Dar es Salaam warehouse.',
        heroText: 'Order office essentials, industrial packaging, and operational supplies with transparent 18% VAT pricing and nationwide dispatch.',
        currency: biz.baseCurrency || 'TZS',
        supportEmail: biz.email || 'sales@mutamark.co.tz',
        supportPhone: biz.phone || '+255 22 211 0000',
        pickupAddress: biz.physicalAddress || 'Samora Avenue, Dar es Salaam, Tanzania',
      })
      .onConflictDoNothing();
  }

  for (const item of DEFAULT_INTEGRATIONS) {
    await db
      .insert(integrationConfigs)
      .values({
        businessId,
        providerType: item.providerType,
        providerCode: item.providerCode,
        displayName: item.displayName,
        mode: 'SANDBOX',
        envKeyName: item.envKeyName,
        isEnabled: item.providerCode === 'MPESA_TZ' || item.providerCode === 'SMTP',
      })
      .onConflictDoNothing();
  }

  for (const tpl of DEFAULT_TEMPLATES) {
    await db
      .insert(notificationTemplates)
      .values({
        businessId,
        code: tpl.code,
        channel: tpl.channel,
        eventTrigger: tpl.eventTrigger,
        subject: tpl.subject,
        bodyText: tpl.bodyText,
        isActive: true,
      })
      .onConflictDoNothing();
  }
}
