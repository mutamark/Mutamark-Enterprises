import { Router, type Response } from 'express';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { and, asc, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  apiKeys,
  businesses,
  contacts,
  integrationConfigs,
  landingLeads,
  notificationLogs,
  notificationTemplates,
  productCategories,
  products,
  salesOrderLines,
  salesOrders,
  stockBalances,
  storeOrderLines,
  storeOrders,
  storeProducts,
  storePromotions,
  storeSettings,
  taxCodes,
  warehouses,
  webhookDeliveries,
  webhooks,
} from '../../db/schema.ts';
import { authorizeBusinessPermission as authorizeBizPerm, requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import type { NextFunction } from 'express';
import { writeAuditLog as baseWriteAuditLog, type AuditEntryInput } from '../audit.ts';
import { sanitizeRichTextServer } from '../../lib/rich-text.ts';
import { nextDocumentNumber } from '../services/sequence.ts';
import { generateUniqueCodeFromName, generateUpperSnakeCode } from '../../lib/sku-barcode.ts';
import {
  calculateStoreOrderTotals,
  ensurePhase9Defaults,
  generateApiKey,
  generateWebhookSecret,
  isEnvKeyConfigured,
  Phase9Error,
  signWebhookPayload,
  slugifyStoreName,
  unsealSecret,
  validateSafeStoreImageUrl,
  validateSafeWebhookUrl,
} from '../services/phase9-engine.ts';

async function writeAuditLog(
  entry: Omit<AuditEntryInput, 'userId' | 'userEmail' | 'ipAddress' | 'userAgent'> & { req: AuthRequest },
) {
  const { req, ...rest } = entry;
  await baseWriteAuditLog({
    ...rest,
    userId: req.authUser?.id ?? null,
    userEmail: req.authUser?.email ?? null,
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  });
}

function paramStr(req: { params: Record<string, string | string[] | undefined> }, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] ?? '' : val ?? '';
}

function authorizeBusinessPermission(permissionCode: string) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const businessId = paramStr(req, 'businessId');
    const authz = await authorizeBizPerm(req, res, businessId, permissionCode);
    if (!authz.ok) return;
    next();
  };
}

function handleError(res: Response, err: unknown) {
  if (err instanceof Phase9Error) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof z.ZodError) {
    res.status(400).json({ error: err.issues[0]?.message || 'Validation error.', issues: err.issues });
    return;
  }
  const pgCode = (err as { code?: string; cause?: { code?: string } })?.code
    ?? (err as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '23505') {
    res.status(409).json({ error: 'A record with that unique value already exists.' });
    return;
  }
  if (pgCode === '22P02') {
    res.status(400).json({ error: 'Invalid identifier format.' });
    return;
  }
  console.error('Phase 9 route error:', err);
  res.status(500).json({ error: 'Unexpected server error.' });
}

const optRichText = z
  .string()
  .max(20000)
  .optional()
  .nullable()
  .transform((v) => {
    if (!v) return null;
    const cleaned = sanitizeRichTextServer(v);
    return cleaned === '' ? null : cleaned;
  });

const numLike = z.union([z.string(), z.number()]);

async function loadPublicCatalog(settingsRow: typeof storeSettings.$inferSelect) {
  const rows = await db
    .select({
      storeProductId: storeProducts.id,
      productId: products.id,
      sku: products.sku,
      name: products.name,
      productType: products.productType,
      categoryName: productCategories.name,
      categoryLabel: storeProducts.categoryLabel,
      shortDescription: storeProducts.shortDescription,
      imageUrl: storeProducts.imageUrl,
      sellingPrice: products.sellingPrice,
      promoPrice: storeProducts.promoPrice,
      taxRate: taxCodes.rate,
      isFeatured: storeProducts.isFeatured,
      displayOrder: storeProducts.displayOrder,
      trackInventory: products.trackInventory,
    })
    .from(storeProducts)
    .innerJoin(products, eq(storeProducts.productId, products.id))
    .leftJoin(productCategories, eq(products.categoryId, productCategories.id))
    .leftJoin(taxCodes, eq(products.taxCodeId, taxCodes.id))
    .where(
      and(
        eq(storeProducts.businessId, settingsRow.businessId),
        eq(storeProducts.isPublished, true),
        eq(products.isActive, true),
        isNull(products.deletedAt),
      ),
    )
    .orderBy(desc(storeProducts.isFeatured), asc(storeProducts.displayOrder), asc(products.name));

  // Aggregate available stock (qtyOnHand - qtyReserved) without exposing internal costs or warehouses
  const balances = await db
    .select({
      productId: stockBalances.productId,
      available: sql<string>`COALESCE(SUM(${stockBalances.qtyOnHand} - ${stockBalances.qtyReserved}), 0)::text`,
    })
    .from(stockBalances)
    .where(eq(stockBalances.businessId, settingsRow.businessId))
    .groupBy(stockBalances.productId);

  const availMap = new Map<string, Decimal>();
  for (const b of balances) {
    availMap.set(b.productId, new Decimal(b.available || 0));
  }

  const catalog = rows.map((r) => {
    const avail = availMap.get(r.productId) ?? new Decimal(0);
    const inStock = !r.trackInventory || avail.gt(0);
    const effectivePrice = r.promoPrice ? r.promoPrice : r.sellingPrice;
    return {
      id: r.productId,
      sku: r.sku,
      name: r.name,
      productType: r.productType,
      category: r.categoryLabel || r.categoryName || 'General Supply',
      shortDescription: r.shortDescription || null,
      imageUrl: r.imageUrl || null,
      regularPrice: r.sellingPrice,
      promoPrice: r.promoPrice,
      price: effectivePrice,
      taxRate: r.taxRate || '18.0000',
      isFeatured: r.isFeatured,
      inStock,
      availableQty: r.trackInventory ? Math.max(0, Math.floor(avail.toNumber())) : null,
    };
  });

  return {
    store: {
      slug: settingsRow.storeSlug,
      title: settingsRow.storeTitle,
      tagline: settingsRow.tagline,
      heroText: settingsRow.heroText,
      currency: settingsRow.currency,
      allowCod: settingsRow.allowCod,
      allowMobileMoney: settingsRow.allowMobileMoney,
      allowBankTransfer: settingsRow.allowBankTransfer,
      freeDeliveryThreshold: settingsRow.freeDeliveryThreshold,
      deliveryFee: settingsRow.deliveryFee,
      taxInclusive: settingsRow.taxInclusive,
      supportPhone: settingsRow.supportPhone,
      supportEmail: settingsRow.supportEmail,
      pickupAddress: settingsRow.pickupAddress,
    },
    products: catalog,
  };
}

function normalizePhoneDigits(phone: string): string {
  return phone.replace(/\D/g, '');
}

// =============================================================================
// 1. PUBLIC ROUTER (No Auth — strictly sanitized public projections only)
// =============================================================================

export const phase9PublicRouter = Router();

phase9PublicRouter.get('/public/store/default', async (_req, res) => {
  try {
    const [settingsRow] = await db
      .select()
      .from(storeSettings)
      .where(eq(storeSettings.isPublished, true))
      .orderBy(asc(storeSettings.createdAt))
      .limit(1);

    if (!settingsRow) {
      res.json({
        store: {
          slug: 'mutamark-store',
          title: 'Mutamark Enterprises Store',
          tagline: 'Direct enterprise & retail supply across Tanzania.',
          heroText: 'Order office essentials, packaging, and operational supplies with transparent 18% VAT pricing.',
          currency: 'TZS',
          allowCod: true,
          allowMobileMoney: true,
          allowBankTransfer: true,
          freeDeliveryThreshold: '250000.0000',
          deliveryFee: '15000.0000',
          taxInclusive: false,
          supportPhone: '+255 22 211 0000',
          supportEmail: 'sales@mutamark.co.tz',
          pickupAddress: 'Samora Avenue, Dar es Salaam, Tanzania',
        },
        products: [],
      });
      return;
    }

    const payload = await loadPublicCatalog(settingsRow);
    res.json(payload);
  } catch (err) {
    handleError(res, err);
  }
});

phase9PublicRouter.get('/public/store/:slug', async (req, res) => {
  try {
    const slug = paramStr(req, 'slug').toLowerCase();
    const [settingsRow] = await db
      .select()
      .from(storeSettings)
      .where(and(eq(storeSettings.storeSlug, slug), eq(storeSettings.isPublished, true)))
      .limit(1);

    if (!settingsRow) {
      res.status(404).json({ error: 'Online store not found or currently unpublished.' });
      return;
    }

    const payload = await loadPublicCatalog(settingsRow);
    res.json(payload);
  } catch (err) {
    handleError(res, err);
  }
});

const promoCheckSchema = z.object({
  code: z.string().trim().min(2).max(40),
  subtotal: numLike,
});

phase9PublicRouter.post('/public/store/:slug/promo-check', async (req, res) => {
  try {
    const slug = paramStr(req, 'slug').toLowerCase();
    const body = promoCheckSchema.parse(req.body);
    const [settingsRow] = await db
      .select()
      .from(storeSettings)
      .where(and(eq(storeSettings.storeSlug, slug), eq(storeSettings.isPublished, true)))
      .limit(1);
    if (!settingsRow) {
      res.status(404).json({ error: 'Store not found.' });
      return;
    }

    const now = new Date();
    const [promo] = await db
      .select()
      .from(storePromotions)
      .where(
        and(
          eq(storePromotions.businessId, settingsRow.businessId),
          eq(storePromotions.code, body.code.toUpperCase()),
          eq(storePromotions.isActive, true),
          or(isNull(storePromotions.startsAt), lte(storePromotions.startsAt, now)),
          or(isNull(storePromotions.endsAt), gte(storePromotions.endsAt, now)),
        ),
      )
      .limit(1);

    if (!promo || (promo.maxUses !== null && promo.usedCount >= promo.maxUses)) {
      res.status(404).json({ error: 'Promo code is invalid or expired.' });
      return;
    }

    const sub = new Decimal(body.subtotal);
    if (sub.lt(promo.minOrderAmount)) {
      res.status(400).json({
        error: `Minimum order of ${new Decimal(promo.minOrderAmount).toFixed(0)} ${settingsRow.currency} required.`,
      });
      return;
    }

    res.json({
      code: promo.code,
      title: promo.title,
      discountType: promo.discountType,
      discountValue: promo.discountValue,
      minOrderAmount: promo.minOrderAmount,
    });
  } catch (err) {
    handleError(res, err);
  }
});

const publicCheckoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  customerName: z.string().trim().min(2).max(140),
  customerEmail: z.string().trim().email().max(160).optional().or(z.literal('')),
  customerPhone: z.string().trim().min(7).max(32),
  deliveryAddress: z.string().trim().min(4).max(300),
  deliveryCity: z.string().trim().min(2).max(80).default('Dar es Salaam'),
  paymentMethod: z.enum(['COD', 'MPESA', 'AIRTEL_MONEY', 'MIX_BY_YAS', 'HALOPESA', 'BANK_TRANSFER']),
  promoCode: z.string().trim().max(40).optional().or(z.literal('')),
  notes: z.string().trim().max(600).optional().or(z.literal('')),
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().finite().positive().max(10000),
      }),
    )
    .min(1)
    .max(50),
});

phase9PublicRouter.post('/public/store/:slug/checkout', async (req, res) => {
  try {
    const slug = paramStr(req, 'slug').toLowerCase();
    const body = publicCheckoutSchema.parse(req.body);

    const [settingsRow] = await db
      .select()
      .from(storeSettings)
      .where(and(eq(storeSettings.storeSlug, slug), eq(storeSettings.isPublished, true)))
      .limit(1);

    if (!settingsRow) {
      res.status(404).json({ error: 'Online store not found or unpublished.' });
      return;
    }

    if (body.paymentMethod === 'COD' && !settingsRow.allowCod) {
      throw new Phase9Error('Cash on Delivery is not enabled for this store.');
    }
    if (
      ['MPESA', 'AIRTEL_MONEY', 'MIX_BY_YAS', 'HALOPESA'].includes(body.paymentMethod) &&
      !settingsRow.allowMobileMoney
    ) {
      throw new Phase9Error('Mobile Money checkout is not enabled for this store.');
    }
    if (body.paymentMethod === 'BANK_TRANSFER' && !settingsRow.allowBankTransfer) {
      throw new Phase9Error('Bank transfer checkout is not enabled for this store.');
    }

    // Idempotency replay check
    const [existingOrder] = await db
      .select()
      .from(storeOrders)
      .where(eq(storeOrders.idempotencyKey, body.idempotencyKey))
      .limit(1);
    if (existingOrder) {
      res.json({
        orderNumber: existingOrder.orderNumber,
        subtotal: existingOrder.subtotal,
        discountAmount: existingOrder.discountAmount,
        taxAmount: existingOrder.taxAmount,
        deliveryFee: existingOrder.deliveryFee,
        totalAmount: existingOrder.totalAmount,
        paymentMethod: existingOrder.paymentMethod,
        paymentStatus: existingOrder.paymentStatus,
        fulfillmentStatus: existingOrder.fulfillmentStatus,
        replayed: true,
      });
      return;
    }

    const result = await db.transaction(async (tx) => {
      // Load authoritative published product prices & tax rates from DB
      const lineInputs = [];
      for (const reqItem of body.items) {
        const [prodRow] = await tx
          .select({
            id: products.id,
            sku: products.sku,
            name: products.name,
            sellingPrice: products.sellingPrice,
            promoPrice: storeProducts.promoPrice,
            taxRate: taxCodes.rate,
            isPublished: storeProducts.isPublished,
          })
          .from(storeProducts)
          .innerJoin(products, eq(storeProducts.productId, products.id))
          .leftJoin(taxCodes, eq(products.taxCodeId, taxCodes.id))
          .where(
            and(
              eq(storeProducts.businessId, settingsRow.businessId),
              eq(storeProducts.productId, reqItem.productId),
              eq(storeProducts.isPublished, true),
              eq(products.isActive, true),
              isNull(products.deletedAt),
            ),
          )
          .limit(1);

        if (!prodRow) {
          throw new Phase9Error('One or more items in your cart are no longer available.', 400);
        }

        const unitPrice = prodRow.promoPrice ? prodRow.promoPrice : prodRow.sellingPrice;
        lineInputs.push({
          productId: prodRow.id,
          productName: prodRow.name,
          sku: prodRow.sku,
          quantity: reqItem.quantity,
          unitPrice,
          taxRate: prodRow.taxRate || '18.0000',
        });
      }

      // Optional promo code verification
      let promoRow: typeof storePromotions.$inferSelect | null = null;
      if (body.promoCode) {
        const now = new Date();
        const [found] = await tx
          .select()
          .from(storePromotions)
          .where(
            and(
              eq(storePromotions.businessId, settingsRow.businessId),
              eq(storePromotions.code, body.promoCode.toUpperCase()),
              eq(storePromotions.isActive, true),
              or(isNull(storePromotions.startsAt), lte(storePromotions.startsAt, now)),
              or(isNull(storePromotions.endsAt), gte(storePromotions.endsAt, now)),
            ),
          )
          .for('update')
          .limit(1);
        if (!found || (found.maxUses !== null && found.usedCount >= found.maxUses)) {
          throw new Phase9Error('Promo code is invalid or expired.');
        }
        promoRow = found;
      }

      const totals = calculateStoreOrderTotals({
        lines: lineInputs,
        taxInclusive: settingsRow.taxInclusive,
        deliveryFee: settingsRow.deliveryFee,
        freeDeliveryThreshold: settingsRow.freeDeliveryThreshold,
        promo: promoRow
          ? {
              code: promoRow.code,
              discountType: promoRow.discountType === 'FIXED' ? 'FIXED' : 'PERCENT',
              discountValue: promoRow.discountValue,
              minOrderAmount: promoRow.minOrderAmount,
            }
          : null,
      });

      const orderNumber = await nextDocumentNumber(tx, settingsRow.businessId, 'WEB_ORDER', 'WEB-', 'Online Store Order', {
        padding: 4,
      });

      const paymentStatus = body.paymentMethod === 'COD' ? 'UNPAID' : 'PENDING';
      const [created] = await tx
        .insert(storeOrders)
        .values({
          businessId: settingsRow.businessId,
          orderNumber,
          idempotencyKey: body.idempotencyKey,
          customerName: body.customerName,
          customerEmail: body.customerEmail || null,
          customerPhone: body.customerPhone,
          deliveryAddress: body.deliveryAddress,
          deliveryCity: body.deliveryCity,
          paymentMethod: body.paymentMethod,
          paymentStatus,
          fulfillmentStatus: 'NEW',
          promoCode: totals.appliedPromoCode,
          subtotal: totals.subtotal,
          discountAmount: totals.discountAmount,
          taxAmount: totals.taxAmount,
          deliveryFee: totals.deliveryFee,
          totalAmount: totals.totalAmount,
          notes: body.notes || null,
        })
        .returning();

      await tx.insert(storeOrderLines).values(
        totals.lines.map((l) => ({
          orderId: created.id,
          businessId: settingsRow.businessId,
          ...l,
        })),
      );

      if (promoRow) {
        await tx
          .update(storePromotions)
          .set({ usedCount: promoRow.usedCount + 1, updatedAt: new Date() })
          .where(eq(storePromotions.id, promoRow.id));
      }

      // Queue confirmation notification log (sandbox unless SMTP/SMS credentials configured)
      await tx.insert(notificationLogs).values({
        businessId: settingsRow.businessId,
        channel: body.customerEmail ? 'EMAIL' : 'SMS',
        eventTrigger: 'WEB_ORDER',
        recipient: body.customerEmail || body.customerPhone,
        subject: `Order Confirmation — ${orderNumber}`,
        message: `Thank you ${body.customerName}. Order ${orderNumber} totaling ${new Decimal(totals.totalAmount).toFixed(0)} ${settingsRow.currency} received via ${body.paymentMethod}.`,
        status: isEnvKeyConfigured(body.customerEmail ? 'SMTP_URL' : 'SMS_API_KEY')
          ? 'QUEUED'
          : 'SIMULATED_SANDBOX',
        providerRef: orderNumber,
      });

      return { created, totals };
    });

    res.status(201).json({
      orderNumber: result.created.orderNumber,
      subtotal: result.totals.subtotal,
      discountAmount: result.totals.discountAmount,
      taxAmount: result.totals.taxAmount,
      deliveryFee: result.totals.deliveryFee,
      totalAmount: result.totals.totalAmount,
      currency: settingsRow.currency,
      paymentMethod: result.created.paymentMethod,
      paymentStatus: result.created.paymentStatus,
      fulfillmentStatus: result.created.fulfillmentStatus,
      paymentInstructions:
        result.created.paymentMethod === 'COD'
          ? 'Pay cash upon delivery inspection.'
          : result.created.paymentMethod === 'BANK_TRANSFER'
            ? `Quote order ${result.created.orderNumber} when transferring to our corporate TZS account.`
            : `Mobile money prompt (${result.created.paymentMethod}) queued in sandbox mode. Quote ${result.created.orderNumber}.`,
    });
  } catch (err) {
    handleError(res, err);
  }
});

phase9PublicRouter.get('/public/store/:slug/orders/:orderNumber', async (req, res) => {
  try {
    const slug = paramStr(req, 'slug').toLowerCase();
    const orderNumber = paramStr(req, 'orderNumber').toUpperCase();
    const phoneParam = String(req.query['phone'] ?? '');
    const digits = normalizePhoneDigits(phoneParam);

    if (digits.length < 6) {
      res.status(400).json({ error: 'Provide the phone number used during checkout (at least 6 digits).' });
      return;
    }

    const [settingsRow] = await db
      .select()
      .from(storeSettings)
      .where(and(eq(storeSettings.storeSlug, slug), eq(storeSettings.isPublished, true)))
      .limit(1);
    if (!settingsRow) {
      res.status(404).json({ error: 'Store not found.' });
      return;
    }

    const [order] = await db
      .select()
      .from(storeOrders)
      .where(and(eq(storeOrders.businessId, settingsRow.businessId), eq(storeOrders.orderNumber, orderNumber)))
      .limit(1);

    if (!order) {
      res.status(404).json({ error: 'Order not found.' });
      return;
    }

    const storedDigits = normalizePhoneDigits(order.customerPhone);
    if (!storedDigits.endsWith(digits.slice(-6))) {
      res.status(403).json({ error: 'Phone number does not match this order.' });
      return;
    }

    const lines = await db
      .select({
        productName: storeOrderLines.productName,
        sku: storeOrderLines.sku,
        quantity: storeOrderLines.quantity,
        unitPrice: storeOrderLines.unitPrice,
        lineTotal: storeOrderLines.lineTotal,
      })
      .from(storeOrderLines)
      .where(eq(storeOrderLines.orderId, order.id));

    res.json({
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      deliveryCity: order.deliveryCity,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      subtotal: order.subtotal,
      discountAmount: order.discountAmount,
      taxAmount: order.taxAmount,
      deliveryFee: order.deliveryFee,
      totalAmount: order.totalAmount,
      currency: settingsRow.currency,
      createdAt: order.createdAt,
      lines,
    });
  } catch (err) {
    handleError(res, err);
  }
});

const publicLeadSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  companyName: z.string().trim().max(140).optional().or(z.literal('')),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().max(32).optional().or(z.literal('')),
  message: z.string().trim().min(8).max(2000),
});

phase9PublicRouter.post('/public/leads', async (req, res) => {
  try {
    const body = publicLeadSchema.parse(req.body);
    const [firstBiz] = await db.select({ id: businesses.id }).from(businesses).limit(1);

    const [created] = await db
      .insert(landingLeads)
      .values({
        businessId: firstBiz?.id ?? null,
        fullName: body.fullName,
        companyName: body.companyName || null,
        email: body.email,
        phone: body.phone || null,
        message: body.message,
        source: 'LANDING_PAGE',
        status: 'NEW',
      })
      .returning({ id: landingLeads.id, createdAt: landingLeads.createdAt });

    res.status(201).json({
      id: created.id,
      message: 'Thank you. Our Mutamark Enterprises team will reach out shortly.',
    });
  } catch (err) {
    handleError(res, err);
  }
});

// =============================================================================
// 2. PROTECTED ERP ROUTER (Auth + Business RBAC Enforced)
// =============================================================================

const router = Router();
router.use(requireAuth);

router.get(
  '/businesses/:businessId/phase9/summary',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      await ensurePhase9Defaults(businessId);

      const [storeRow] = await db
        .select()
        .from(storeSettings)
        .where(eq(storeSettings.businessId, businessId))
        .limit(1);

      const [catalogCount] = await db
        .select({
          published: sql<number>`COUNT(*) FILTER (WHERE ${storeProducts.isPublished} = true)::int`,
          total: sql<number>`COUNT(*)::int`,
        })
        .from(storeProducts)
        .where(eq(storeProducts.businessId, businessId));

      const [orderStats] = await db
        .select({
          total: sql<number>`COUNT(*)::int`,
          open: sql<number>`COUNT(*) FILTER (WHERE ${storeOrders.fulfillmentStatus} IN ('NEW', 'CONFIRMED', 'PACKED', 'SHIPPED'))::int`,
          revenue: sql<string>`COALESCE(SUM(CASE WHEN ${storeOrders.fulfillmentStatus} <> 'CANCELLED' THEN ${storeOrders.totalAmount} ELSE 0 END), 0)::text`,
        })
        .from(storeOrders)
        .where(eq(storeOrders.businessId, businessId));

      const [keyStats] = await db
        .select({ active: sql<number>`COUNT(*) FILTER (WHERE ${apiKeys.isActive} = true)::int` })
        .from(apiKeys)
        .where(eq(apiKeys.businessId, businessId));

      const [whStats] = await db
        .select({ active: sql<number>`COUNT(*) FILTER (WHERE ${webhooks.isActive} = true)::int` })
        .from(webhooks)
        .where(eq(webhooks.businessId, businessId));

      const [notifStats] = await db
        .select({ total: sql<number>`COUNT(*)::int` })
        .from(notificationLogs)
        .where(eq(notificationLogs.businessId, businessId));

      const [leadStats] = await db
        .select({ newCount: sql<number>`COUNT(*) FILTER (WHERE ${landingLeads.status} = 'NEW')::int` })
        .from(landingLeads)
        .where(or(eq(landingLeads.businessId, businessId), isNull(landingLeads.businessId)));

      res.json({
        storeSlug: storeRow?.storeSlug ?? null,
        isPublished: storeRow?.isPublished ?? false,
        publishedProducts: catalogCount?.published ?? 0,
        totalStoreProducts: catalogCount?.total ?? 0,
        totalOrders: orderStats?.total ?? 0,
        openOrders: orderStats?.open ?? 0,
        onlineRevenue: orderStats?.revenue ?? '0',
        activeApiKeys: keyStats?.active ?? 0,
        activeWebhooks: whStats?.active ?? 0,
        notificationsCount: notifStats?.total ?? 0,
        newLeadsCount: leadStats?.newCount ?? 0,
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Store Settings ---
router.get(
  '/businesses/:businessId/store/settings',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      await ensurePhase9Defaults(businessId);
      const [row] = await db
        .select()
        .from(storeSettings)
        .where(eq(storeSettings.businessId, businessId))
        .limit(1);
      res.json({ settings: row });
    } catch (err) {
      handleError(res, err);
    }
  },
);

const updateStoreSettingsSchema = z.object({
  storeSlug: z.string().trim().min(2).max(60),
  storeTitle: z.string().trim().min(2).max(120),
  tagline: z.string().trim().max(240).optional().nullable(),
  heroText: optRichText,
  allowCod: z.boolean(),
  allowMobileMoney: z.boolean(),
  allowBankTransfer: z.boolean(),
  freeDeliveryThreshold: numLike,
  deliveryFee: numLike,
  taxInclusive: z.boolean(),
  supportPhone: z.string().trim().max(40).optional().nullable(),
  supportEmail: z.string().trim().email().max(160).optional().nullable().or(z.literal('')),
  pickupAddress: z.string().trim().max(240).optional().nullable(),
  isPublished: z.boolean(),
});

router.put(
  '/businesses/:businessId/store/settings',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = updateStoreSettingsSchema.parse(req.body);
      await ensurePhase9Defaults(businessId);

      const safeSlug = slugifyStoreName(body.storeSlug);
      const fee = new Decimal(body.deliveryFee);
      const freeThresh = new Decimal(body.freeDeliveryThreshold);
      if (fee.lt(0) || freeThresh.lt(0)) {
        throw new Phase9Error('Delivery fee and threshold must be non-negative.');
      }

      const [updated] = await db
        .update(storeSettings)
        .set({
          storeSlug: safeSlug,
          storeTitle: body.storeTitle,
          tagline: body.tagline ?? null,
          heroText: body.heroText ?? null,
          allowCod: body.allowCod,
          allowMobileMoney: body.allowMobileMoney,
          allowBankTransfer: body.allowBankTransfer,
          freeDeliveryThreshold: freeThresh.toFixed(4),
          deliveryFee: fee.toFixed(4),
          taxInclusive: body.taxInclusive,
          supportPhone: body.supportPhone ?? null,
          supportEmail: body.supportEmail || null,
          pickupAddress: body.pickupAddress ?? null,
          isPublished: body.isPublished,
          updatedBy: req.authUser?.id ?? null,
          updatedAt: new Date(),
        })
        .where(eq(storeSettings.businessId, businessId))
        .returning();

      await writeAuditLog({
        req,
        businessId,
        module: 'ECOMMERCE',
        entityType: 'store_settings',
        entityId: updated.id,
        action: 'SETTINGS_CHANGE',
        summary: `Updated online store settings (${updated.storeSlug}, published=${updated.isPublished})`,
        afterData: { storeSlug: updated.storeSlug, isPublished: updated.isPublished },
      });

      res.json({ settings: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Store Catalog ---
router.get(
  '/businesses/:businessId/store/products',
  authorizeBusinessPermission('sales.sales_pos.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select({
          productId: products.id,
          sku: products.sku,
          name: products.name,
          categoryName: productCategories.name,
          sellingPrice: products.sellingPrice,
          isActive: products.isActive,
          listingId: storeProducts.id,
          isPublished: storeProducts.isPublished,
          isFeatured: storeProducts.isFeatured,
          displayOrder: storeProducts.displayOrder,
          categoryLabel: storeProducts.categoryLabel,
          shortDescription: storeProducts.shortDescription,
          imageUrl: storeProducts.imageUrl,
          promoPrice: storeProducts.promoPrice,
        })
        .from(products)
        .leftJoin(productCategories, eq(products.categoryId, productCategories.id))
        .leftJoin(
          storeProducts,
          and(eq(storeProducts.productId, products.id), eq(storeProducts.businessId, businessId)),
        )
        .where(and(eq(products.businessId, businessId), isNull(products.deletedAt)))
        .orderBy(desc(storeProducts.isPublished), asc(products.name));

      res.json({ products: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

const upsertStoreProductSchema = z.object({
  isPublished: z.boolean(),
  isFeatured: z.boolean().default(false),
  displayOrder: z.number().int().min(0).max(9999).default(0),
  categoryLabel: z.string().trim().max(80).optional().nullable(),
  shortDescription: optRichText,
  imageUrl: z.string().trim().max(600).optional().nullable(),
  promoPrice: numLike.optional().nullable(),
});

router.put(
  '/businesses/:businessId/store/products/:productId',
  authorizeBusinessPermission('sales.sales_pos.edit'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const productId = paramStr(req, 'productId');
      const body = upsertStoreProductSchema.parse(req.body);

      const [prod] = await db
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(and(eq(products.id, productId), eq(products.businessId, businessId)))
        .limit(1);
      if (!prod) {
        res.status(404).json({ error: 'Product not found in this business.' });
        return;
      }

      const safeImg = validateSafeStoreImageUrl(body.imageUrl);
      const promoVal =
        body.promoPrice !== null && body.promoPrice !== undefined && String(body.promoPrice).trim() !== ''
          ? new Decimal(body.promoPrice)
          : null;
      if (promoVal && promoVal.lt(0)) {
        throw new Phase9Error('Promotional price cannot be negative.');
      }

      const [existing] = await db
        .select({ id: storeProducts.id })
        .from(storeProducts)
        .where(and(eq(storeProducts.businessId, businessId), eq(storeProducts.productId, productId)))
        .limit(1);

      let saved;
      if (existing) {
        [saved] = await db
          .update(storeProducts)
          .set({
            isPublished: body.isPublished,
            isFeatured: body.isFeatured,
            displayOrder: body.displayOrder,
            categoryLabel: body.categoryLabel || null,
            shortDescription: body.shortDescription ?? null,
            imageUrl: safeImg,
            promoPrice: promoVal ? promoVal.toFixed(4) : null,
            updatedAt: new Date(),
          })
          .where(eq(storeProducts.id, existing.id))
          .returning();
      } else {
        [saved] = await db
          .insert(storeProducts)
          .values({
            businessId,
            productId,
            isPublished: body.isPublished,
            isFeatured: body.isFeatured,
            displayOrder: body.displayOrder,
            categoryLabel: body.categoryLabel || null,
            shortDescription: body.shortDescription ?? null,
            imageUrl: safeImg,
            promoPrice: promoVal ? promoVal.toFixed(4) : null,
            createdBy: req.authUser?.id ?? null,
          })
          .returning();
      }

      await writeAuditLog({
        req,
        businessId,
        module: 'ECOMMERCE',
        entityType: 'store_products',
        entityId: saved.id,
        action: 'UPDATE',
        summary: `Updated storefront listing for ${prod.name} (published=${body.isPublished})`,
      });

      res.json({ listing: saved });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.delete(
  '/businesses/:businessId/store/products/:productId',
  authorizeBusinessPermission('sales.sales_pos.edit'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const productId = paramStr(req, 'productId');
      await db
        .delete(storeProducts)
        .where(and(eq(storeProducts.businessId, businessId), eq(storeProducts.productId, productId)));
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Promotions ---
router.get(
  '/businesses/:businessId/store/promotions',
  authorizeBusinessPermission('sales.sales_pos.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select()
        .from(storePromotions)
        .where(eq(storePromotions.businessId, businessId))
        .orderBy(desc(storePromotions.createdAt));
      res.json({ promotions: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

const createPromoSchema = z.object({
  code: z
    .string()
    .trim()
    .max(40)
    .optional()
    .default('')
    .transform((v) => v.toUpperCase())
    .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
      message: 'Promo code must be 2–40 letters, numbers, _ or -.',
    }),
  title: z.string().trim().min(2).max(120),
  discountType: z.enum(['PERCENT', 'FIXED']),
  discountValue: numLike,
  minOrderAmount: numLike.default('0'),
  maxUses: z.number().int().positive().optional().nullable(),
  endsAt: z.string().optional().nullable(),
  isActive: z.boolean().default(true),
});

router.post(
  '/businesses/:businessId/store/promotions',
  authorizeBusinessPermission('sales.sales_pos.create'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = createPromoSchema.parse(req.body);
      const val = new Decimal(body.discountValue);
      if (val.lte(0) || (body.discountType === 'PERCENT' && val.gt(100))) {
        throw new Phase9Error('Discount value must be > 0 (and <= 100 for percent).');
      }

      let resolvedCode = body.code;
      if (!resolvedCode) {
        const existing = await db
          .select({ code: storePromotions.code })
          .from(storePromotions)
          .where(eq(storePromotions.businessId, businessId));
        resolvedCode = generateUniqueCodeFromName(
          body.title,
          existing.map((r) => r.code),
          16,
          'PROMO',
        );
      }

      const [created] = await db
        .insert(storePromotions)
        .values({
          businessId,
          code: resolvedCode,
          title: body.title,
          discountType: body.discountType,
          discountValue: val.toFixed(4),
          minOrderAmount: new Decimal(body.minOrderAmount || 0).toFixed(4),
          maxUses: body.maxUses ?? null,
          endsAt: body.endsAt ? new Date(body.endsAt) : null,
          isActive: body.isActive,
          createdBy: req.authUser?.id ?? null,
        })
        .returning();

      res.status(201).json({ promotion: created });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.patch(
  '/businesses/:businessId/store/promotions/:id',
  authorizeBusinessPermission('sales.sales_pos.edit'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const body = z.object({ isActive: z.boolean() }).parse(req.body);
      const [updated] = await db
        .update(storePromotions)
        .set({ isActive: body.isActive, updatedAt: new Date() })
        .where(and(eq(storePromotions.id, id), eq(storePromotions.businessId, businessId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Promotion not found.' });
        return;
      }
      res.json({ promotion: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.delete(
  '/businesses/:businessId/store/promotions/:id',
  authorizeBusinessPermission('sales.sales_pos.edit'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      await db
        .delete(storePromotions)
        .where(and(eq(storePromotions.id, id), eq(storePromotions.businessId, businessId)));
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Online Orders ---
router.get(
  '/businesses/:businessId/store/orders',
  authorizeBusinessPermission('sales.sales_pos.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const orders = await db
        .select()
        .from(storeOrders)
        .where(eq(storeOrders.businessId, businessId))
        .orderBy(desc(storeOrders.createdAt))
        .limit(200);

      const allLines = await db
        .select()
        .from(storeOrderLines)
        .where(eq(storeOrderLines.businessId, businessId));

      const lineMap = new Map<string, Array<typeof storeOrderLines.$inferSelect>>();
      for (const l of allLines) {
        const arr = lineMap.get(l.orderId) ?? [];
        arr.push(l);
        lineMap.set(l.orderId, arr);
      }

      res.json({
        orders: orders.map((o) => ({ ...o, lines: lineMap.get(o.id) ?? [] })),
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

const updateOrderSchema = z.object({
  fulfillmentStatus: z.enum(['NEW', 'CONFIRMED', 'PACKED', 'SHIPPED', 'DELIVERED', 'CANCELLED']).optional(),
  paymentStatus: z.enum(['UNPAID', 'PENDING', 'PAID', 'FAILED']).optional(),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  convertToSalesOrder: z.boolean().optional(),
});

router.patch(
  '/businesses/:businessId/store/orders/:id',
  authorizeBusinessPermission('sales.sales_pos.approve'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const body = updateOrderSchema.parse(req.body);

      const updated = await db.transaction(async (tx) => {
        const [order] = await tx
          .select()
          .from(storeOrders)
          .where(and(eq(storeOrders.id, id), eq(storeOrders.businessId, businessId)))
          .for('update')
          .limit(1);
        if (!order) throw new Phase9Error('Online order not found.', 404);

        let linkedSalesOrderId = order.linkedSalesOrderId;

        if (body.convertToSalesOrder && !linkedSalesOrderId) {
          const [wh] = await tx
            .select({ id: warehouses.id, branchId: warehouses.branchId })
            .from(warehouses)
            .where(and(eq(warehouses.businessId, businessId), eq(warehouses.isActive, true)))
            .limit(1);
          if (!wh) throw new Phase9Error('Create an active warehouse before converting to a Sales Order.');

          // Find or create a customer contact by email/phone
          let [customer] = await tx
            .select({ id: contacts.id })
            .from(contacts)
            .where(
              and(
                eq(contacts.businessId, businessId),
                or(
                  order.customerEmail ? eq(contacts.email, order.customerEmail) : eq(contacts.phone, order.customerPhone),
                  eq(contacts.phone, order.customerPhone),
                ),
              ),
            )
            .limit(1);

          if (!customer) {
            const custCode = await nextDocumentNumber(tx, businessId, 'CUSTOMER_CODE', 'CUST-', 'Customer Code', {
              padding: 4,
            });
            [customer] = await tx
              .insert(contacts)
              .values({
                businessId,
                code: custCode,
                contactType: 'CUSTOMER',
                name: order.customerName,
                email: order.customerEmail,
                phone: order.customerPhone,
                address: order.deliveryAddress,
                city: order.deliveryCity,
                createdBy: req.authUser?.id ?? null,
              })
              .returning({ id: contacts.id });
          }

          const soNumber = await nextDocumentNumber(tx, businessId, 'SALES_ORDER', 'SO-', 'Sales Order', {
            padding: 6,
          });
          const [so] = await tx
            .insert(salesOrders)
            .values({
              businessId,
              branchId: wh.branchId,
              warehouseId: wh.id,
              customerId: customer.id,
              orderNumber: soNumber,
              orderDate: new Date().toISOString().slice(0, 10),
              customerReference: order.orderNumber,
              status: 'CONFIRMED',
              subtotal: order.subtotal,
              discountAmount: order.discountAmount,
              taxAmount: order.taxAmount,
              totalAmount: order.totalAmount,
              shippingAddress: `${order.deliveryAddress}, ${order.deliveryCity}`,
              notes: `Converted from online storefront order ${order.orderNumber}`,
              createdBy: req.authUser?.id ?? null,
              confirmedBy: req.authUser?.id ?? null,
              confirmedAt: new Date(),
            })
            .returning();

          const lines = await tx
            .select()
            .from(storeOrderLines)
            .where(eq(storeOrderLines.orderId, order.id));

          await tx.insert(salesOrderLines).values(
            lines.map((l) => ({
              salesOrderId: so.id,
              businessId,
              productId: l.productId,
              description: l.productName,
              quantity: l.quantity,
              unitPrice: l.unitPrice,
              taxRate: l.taxRate,
              taxAmount: l.taxAmount,
              lineSubtotal: l.lineSubtotal,
              lineTotal: l.lineTotal,
            })),
          );

          linkedSalesOrderId = so.id;
        }

        const [saved] = await tx
          .update(storeOrders)
          .set({
            fulfillmentStatus: body.fulfillmentStatus ?? (body.convertToSalesOrder ? 'CONFIRMED' : order.fulfillmentStatus),
            paymentStatus: body.paymentStatus ?? order.paymentStatus,
            paymentReference: body.paymentReference !== undefined ? body.paymentReference : order.paymentReference,
            linkedSalesOrderId,
            updatedAt: new Date(),
          })
          .where(eq(storeOrders.id, order.id))
          .returning();

        return saved;
      });

      await writeAuditLog({
        req,
        businessId,
        module: 'ECOMMERCE',
        entityType: 'store_orders',
        entityId: updated.id,
        action: 'UPDATE',
        summary: `Updated online order ${updated.orderNumber} (status=${updated.fulfillmentStatus}, pay=${updated.paymentStatus})`,
      });

      res.json({ order: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Integrations (Payment / Mobile Money / Email / SMS / WhatsApp) ---
router.get(
  '/businesses/:businessId/integrations',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      await ensurePhase9Defaults(businessId);
      const rows = await db
        .select()
        .from(integrationConfigs)
        .where(eq(integrationConfigs.businessId, businessId))
        .orderBy(asc(integrationConfigs.providerType), asc(integrationConfigs.displayName));

      res.json({
        integrations: rows.map((r) => ({
          ...r,
          envConfigured: isEnvKeyConfigured(r.envKeyName),
        })),
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.patch(
  '/businesses/:businessId/integrations/:id',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const body = z
        .object({
          mode: z.enum(['SANDBOX', 'LIVE']).optional(),
          merchantOrSenderId: z.string().trim().max(120).optional().nullable(),
          callbackUrl: z.string().trim().max(400).optional().nullable(),
          isEnabled: z.boolean().optional(),
        })
        .parse(req.body);

      if (body.callbackUrl) {
        validateSafeWebhookUrl(body.callbackUrl);
      }

      const [updated] = await db
        .update(integrationConfigs)
        .set({
          ...(body.mode ? { mode: body.mode } : {}),
          ...(body.merchantOrSenderId !== undefined ? { merchantOrSenderId: body.merchantOrSenderId || null } : {}),
          ...(body.callbackUrl !== undefined ? { callbackUrl: body.callbackUrl || null } : {}),
          ...(body.isEnabled !== undefined ? { isEnabled: body.isEnabled } : {}),
          updatedBy: req.authUser?.id ?? null,
          updatedAt: new Date(),
        })
        .where(and(eq(integrationConfigs.id, id), eq(integrationConfigs.businessId, businessId)))
        .returning();

      if (!updated) {
        res.status(404).json({ error: 'Integration config not found.' });
        return;
      }

      await writeAuditLog({
        req,
        businessId,
        module: 'INTEGRATIONS',
        entityType: 'integration_configs',
        entityId: updated.id,
        action: 'SETTINGS_CHANGE',
        summary: `Updated ${updated.providerCode} (${updated.mode}, enabled=${updated.isEnabled})`,
      });

      res.json({
        integration: {
          ...updated,
          envConfigured: isEnvKeyConfigured(updated.envKeyName),
        },
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/integrations/:id/test',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const [cfg] = await db
        .select()
        .from(integrationConfigs)
        .where(and(eq(integrationConfigs.id, id), eq(integrationConfigs.businessId, businessId)))
        .limit(1);
      if (!cfg) {
        res.status(404).json({ error: 'Integration not found.' });
        return;
      }

      const hasSecret = isEnvKeyConfigured(cfg.envKeyName);
      const statusText =
        cfg.mode === 'LIVE' && !hasSecret
          ? `MISSING_SECRET (${cfg.envKeyName} not configured in server environment)`
          : hasSecret
            ? 'READY_CONFIGURED'
            : 'SANDBOX_OK';

      const [updated] = await db
        .update(integrationConfigs)
        .set({
          lastTestedAt: new Date(),
          lastStatus: statusText,
          updatedAt: new Date(),
        })
        .where(eq(integrationConfigs.id, cfg.id))
        .returning();

      res.json({
        integration: { ...updated, envConfigured: hasSecret },
        status: statusText,
      });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Notification Templates & Logs ---
router.get(
  '/businesses/:businessId/notifications/templates',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      await ensurePhase9Defaults(businessId);
      const rows = await db
        .select()
        .from(notificationTemplates)
        .where(eq(notificationTemplates.businessId, businessId))
        .orderBy(asc(notificationTemplates.eventTrigger), asc(notificationTemplates.channel));
      res.json({ templates: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

const templateBaseSchema = z.object({
  channel: z.enum(['EMAIL', 'SMS', 'WHATSAPP', 'IN_APP']),
  eventTrigger: z.string().trim().min(2).max(50),
  subject: z.string().trim().max(180).optional().nullable(),
  bodyText: z.string().trim().min(4).max(4000),
  isActive: z.boolean().default(true),
});

const templateSchema = templateBaseSchema.extend({
  code: z
    .string()
    .trim()
    .max(50)
    .optional()
    .default('')
    .transform((v) => v.toUpperCase())
    .refine((v) => !v || (v.length >= 2 && /^[A-Z0-9_-]+$/.test(v)), {
      message: 'Template code must be 2–50 letters, numbers, _ or -.',
    }),
});

router.post(
  '/businesses/:businessId/notifications/templates',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = templateSchema.parse(req.body);

      let resolvedCode = body.code;
      if (!resolvedCode) {
        const existing = await db
          .select({ code: notificationTemplates.code })
          .from(notificationTemplates)
          .where(eq(notificationTemplates.businessId, businessId));
        resolvedCode = generateUpperSnakeCode(
          `TPL_${body.channel}_${body.eventTrigger}`,
          existing.map((r) => r.code),
          50,
        );
      }

      const [created] = await db
        .insert(notificationTemplates)
        .values({
          businessId,
          code: resolvedCode,
          channel: body.channel,
          eventTrigger: body.eventTrigger.toUpperCase(),
          subject: body.subject || null,
          bodyText: body.bodyText,
          isActive: body.isActive,
          updatedBy: req.authUser?.id ?? null,
        })
        .returning();
      res.status(201).json({ template: created });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.patch(
  '/businesses/:businessId/notifications/templates/:id',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const body = templateBaseSchema.partial().parse(req.body);
      const [updated] = await db
        .update(notificationTemplates)
        .set({
          ...(body.channel ? { channel: body.channel } : {}),
          ...(body.eventTrigger ? { eventTrigger: body.eventTrigger.toUpperCase() } : {}),
          ...(body.subject !== undefined ? { subject: body.subject || null } : {}),
          ...(body.bodyText !== undefined ? { bodyText: body.bodyText } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
          updatedBy: req.authUser?.id ?? null,
          updatedAt: new Date(),
        })
        .where(and(eq(notificationTemplates.id, id), eq(notificationTemplates.businessId, businessId)))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Template not found.' });
        return;
      }
      res.json({ template: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.delete(
  '/businesses/:businessId/notifications/templates/:id',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      await db
        .delete(notificationTemplates)
        .where(and(eq(notificationTemplates.id, id), eq(notificationTemplates.businessId, businessId)));
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.get(
  '/businesses/:businessId/notifications/logs',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select()
        .from(notificationLogs)
        .where(eq(notificationLogs.businessId, businessId))
        .orderBy(desc(notificationLogs.createdAt))
        .limit(150);
      res.json({ logs: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/notifications/send',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = z
        .object({
          channel: z.enum(['EMAIL', 'SMS', 'WHATSAPP', 'IN_APP']),
          eventTrigger: z.string().trim().min(2).max(50).default('MANUAL_TEST'),
          recipient: z.string().trim().min(3).max(160),
          subject: z.string().trim().max(180).optional().nullable(),
          message: z.string().trim().min(2).max(4000),
        })
        .parse(req.body);

      const envByChannel: Record<string, string | null> = {
        EMAIL: 'SMTP_URL',
        SMS: 'SMS_API_KEY',
        WHATSAPP: 'WHATSAPP_TOKEN',
        IN_APP: null,
      };
      const envKey = envByChannel[body.channel];
      const status =
        body.channel === 'IN_APP'
          ? 'SENT'
          : envKey && isEnvKeyConfigured(envKey)
            ? 'QUEUED'
            : 'SIMULATED_SANDBOX';

      const [log] = await db
        .insert(notificationLogs)
        .values({
          businessId,
          channel: body.channel,
          eventTrigger: body.eventTrigger.toUpperCase(),
          recipient: body.recipient,
          subject: body.subject || null,
          message: body.message,
          status,
          providerRef: `${body.channel}-${Date.now()}`,
          createdBy: req.authUser?.id ?? null,
        })
        .returning();

      res.status(201).json({ log });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- REST API Keys (SHA-256 hashed only, raw shown once) ---
router.get(
  '/businesses/:businessId/api-keys',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          scopes: apiKeys.scopes,
          expiresAt: apiKeys.expiresAt,
          lastUsedAt: apiKeys.lastUsedAt,
          isActive: apiKeys.isActive,
          revokedAt: apiKeys.revokedAt,
          createdAt: apiKeys.createdAt,
        })
        .from(apiKeys)
        .where(eq(apiKeys.businessId, businessId))
        .orderBy(desc(apiKeys.createdAt));
      res.json({ apiKeys: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/api-keys',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = z
        .object({
          name: z.string().trim().min(2).max(100),
          scopes: z.array(z.string().trim().min(2).max(60)).min(1).max(20),
          expiresInDays: z.number().int().min(1).max(365).optional().nullable(),
        })
        .parse(req.body);

      const generated = generateApiKey('mmk_live');
      const expiresAt = body.expiresInDays
        ? new Date(Date.now() + body.expiresInDays * 86400 * 1000)
        : null;

      const [created] = await db
        .insert(apiKeys)
        .values({
          businessId,
          name: body.name,
          keyPrefix: generated.keyPrefix,
          keyHash: generated.keyHash,
          scopes: body.scopes,
          expiresAt,
          isActive: true,
          createdBy: req.authUser?.id ?? null,
        })
        .returning({
          id: apiKeys.id,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          scopes: apiKeys.scopes,
          expiresAt: apiKeys.expiresAt,
          isActive: apiKeys.isActive,
          createdAt: apiKeys.createdAt,
        });

      await writeAuditLog({
        req,
        businessId,
        module: 'INTEGRATIONS',
        entityType: 'api_keys',
        entityId: created.id,
        action: 'CREATE',
        summary: `Created API key "${created.name}" (${created.keyPrefix})`,
      });

      res.status(201).json({ apiKey: created, rawKey: generated.rawKey });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/api-keys/:id/revoke',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const [updated] = await db
        .update(apiKeys)
        .set({ isActive: false, revokedAt: new Date() })
        .where(and(eq(apiKeys.id, id), eq(apiKeys.businessId, businessId)))
        .returning({ id: apiKeys.id, name: apiKeys.name, isActive: apiKeys.isActive, revokedAt: apiKeys.revokedAt });
      if (!updated) {
        res.status(404).json({ error: 'API key not found.' });
        return;
      }
      await writeAuditLog({
        req,
        businessId,
        module: 'INTEGRATIONS',
        entityType: 'api_keys',
        entityId: updated.id,
        action: 'UPDATE',
        summary: `Revoked API key "${updated.name}"`,
      });
      res.json({ apiKey: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Webhooks (SSRF-guarded + HMAC-SHA256 signed) ---
router.get(
  '/businesses/:businessId/webhooks',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select({
          id: webhooks.id,
          name: webhooks.name,
          targetUrl: webhooks.targetUrl,
          events: webhooks.events,
          signingSecretHint: webhooks.signingSecretHint,
          isActive: webhooks.isActive,
          createdAt: webhooks.createdAt,
        })
        .from(webhooks)
        .where(eq(webhooks.businessId, businessId))
        .orderBy(desc(webhooks.createdAt));
      res.json({ webhooks: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/webhooks',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const body = z
        .object({
          name: z.string().trim().min(2).max(100),
          targetUrl: z.string().trim().url().max(400),
          events: z.array(z.string().trim().min(2).max(60)).min(1).max(20),
        })
        .parse(req.body);

      const safeUrl = validateSafeWebhookUrl(body.targetUrl);
      const secret = generateWebhookSecret();

      const [created] = await db
        .insert(webhooks)
        .values({
          businessId,
          name: body.name,
          targetUrl: safeUrl.toString(),
          events: body.events,
          signingSecretHint: secret.hint,
          signingSecretHash: secret.hash,
          signingSecretSealed: secret.sealed,
          isActive: true,
          createdBy: req.authUser?.id ?? null,
        })
        .returning({
          id: webhooks.id,
          name: webhooks.name,
          targetUrl: webhooks.targetUrl,
          events: webhooks.events,
          signingSecretHint: webhooks.signingSecretHint,
          isActive: webhooks.isActive,
          createdAt: webhooks.createdAt,
        });

      await writeAuditLog({
        req,
        businessId,
        module: 'INTEGRATIONS',
        entityType: 'webhooks',
        entityId: created.id,
        action: 'CREATE',
        summary: `Registered webhook "${created.name}"`,
      });

      res.status(201).json({ webhook: created, signingSecret: secret.rawSecret });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.patch(
  '/businesses/:businessId/webhooks/:id',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const body = z.object({ isActive: z.boolean() }).parse(req.body);
      const [updated] = await db
        .update(webhooks)
        .set({ isActive: body.isActive, updatedAt: new Date() })
        .where(and(eq(webhooks.id, id), eq(webhooks.businessId, businessId)))
        .returning({
          id: webhooks.id,
          name: webhooks.name,
          targetUrl: webhooks.targetUrl,
          events: webhooks.events,
          signingSecretHint: webhooks.signingSecretHint,
          isActive: webhooks.isActive,
        });
      if (!updated) {
        res.status(404).json({ error: 'Webhook not found.' });
        return;
      }
      res.json({ webhook: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.delete(
  '/businesses/:businessId/webhooks/:id',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      await db.delete(webhooks).where(and(eq(webhooks.id, id), eq(webhooks.businessId, businessId)));
      res.json({ ok: true });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.post(
  '/businesses/:businessId/webhooks/:id/test',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const [wh] = await db
        .select()
        .from(webhooks)
        .where(and(eq(webhooks.id, id), eq(webhooks.businessId, businessId)))
        .limit(1);
      if (!wh) {
        res.status(404).json({ error: 'Webhook not found.' });
        return;
      }

      const safeUrl = validateSafeWebhookUrl(wh.targetUrl);
      const ts = Math.floor(Date.now() / 1000);
      const payload = {
        event: 'webhook.test',
        businessId,
        webhookId: wh.id,
        timestamp: new Date(ts * 1000).toISOString(),
        data: { message: 'Mutamark ERP signed webhook connectivity test.' },
      };
      const rawBody = JSON.stringify(payload);
      const signingKey = unsealSecret(wh.signingSecretSealed) || wh.signingSecretHash;
      const signature = signWebhookPayload(signingKey, ts, rawBody);

      const started = Date.now();
      let statusCode: number | null = null;
      let responseSnippet = '';
      let deliveredOk = false;

      try {
        const resp = await fetch(safeUrl.toString(), {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          headers: {
            'Content-Type': 'application/json',
            'X-Mutamark-Event': 'webhook.test',
            'X-Mutamark-Timestamp': String(ts),
            'X-Mutamark-Signature': `v1=${signature}`,
          },
          body: rawBody,
        });
        statusCode = resp.status;
        deliveredOk = resp.ok;
        responseSnippet = (await resp.text()).slice(0, 300);
      } catch (fetchErr) {
        responseSnippet = fetchErr instanceof Error ? fetchErr.message.slice(0, 300) : 'Request failed';
      }

      const durationMs = Date.now() - started;
      const [delivery] = await db
        .insert(webhookDeliveries)
        .values({
          webhookId: wh.id,
          businessId,
          eventType: 'webhook.test',
          payloadJson: payload,
          statusCode,
          responseSnippet,
          deliveredOk,
          durationMs,
        })
        .returning();

      res.json({ delivery });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.get(
  '/businesses/:businessId/webhooks/:id/deliveries',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const id = paramStr(req, 'id');
      const rows = await db
        .select()
        .from(webhookDeliveries)
        .where(and(eq(webhookDeliveries.webhookId, id), eq(webhookDeliveries.businessId, businessId)))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(50);
      res.json({ deliveries: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// --- Landing Page Leads ---
router.get(
  '/businesses/:businessId/leads',
  authorizeBusinessPermission('foundation.settings.view'),
  async (req: AuthRequest, res) => {
    try {
      const businessId = paramStr(req, 'businessId');
      const rows = await db
        .select()
        .from(landingLeads)
        .where(or(eq(landingLeads.businessId, businessId), isNull(landingLeads.businessId)))
        .orderBy(desc(landingLeads.createdAt))
        .limit(200);
      res.json({ leads: rows });
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.patch(
  '/businesses/:businessId/leads/:id',
  authorizeBusinessPermission('foundation.settings.manage_settings'),
  async (req: AuthRequest, res) => {
    try {
      const id = paramStr(req, 'id');
      const body = z
        .object({ status: z.enum(['NEW', 'CONTACTED', 'QUALIFIED', 'CLOSED']) })
        .parse(req.body);
      const [updated] = await db
        .update(landingLeads)
        .set({ status: body.status, updatedAt: new Date() })
        .where(eq(landingLeads.id, id))
        .returning();
      if (!updated) {
        res.status(404).json({ error: 'Lead not found.' });
        return;
      }
      res.json({ lead: updated });
    } catch (err) {
      handleError(res, err);
    }
  },
);

export default router;
