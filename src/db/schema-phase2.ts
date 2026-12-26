import {
  boolean,
  date,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  accountingPeriods,
  branches,
  businesses,
  fiscalYears,
  taxCodes,
  users,
  warehouses,
} from './schema.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 2 SCHEMA:
// 1. Master Data (Customer Groups, Contacts, Categories, Brands, UoM, Products, Pricing)
// 2. Shared Double-Entry Accounting Core (Chart of Accounts, Posting Rules, GL Journals)
// 3. Inventory & FIFO Cost Layer Valuation Engine (Balances, Batches, Cost Layers, Ledger)
// All monetary values use NUMERIC(19, 4); quantities & unit costs use NUMERIC(19, 6).
// =============================================================================

// -----------------------------------------------------------------------------
// 1. MASTER DATA
// -----------------------------------------------------------------------------
export const customerGroups = pgTable(
  'customer_groups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_cust_groups_biz_code').on(t.businessId, t.code)],
);

// Unified Contacts table (CUSTOMER | SUPPLIER | BOTH — per SRS Section 6)
export const contacts = pgTable(
  'contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    contactType: text('contact_type').notNull().default('CUSTOMER'), // CUSTOMER | SUPPLIER | BOTH
    name: text('name').notNull(),
    companyName: text('company_name'),
    customerGroupId: uuid('customer_group_id').references(() => customerGroups.id, { onDelete: 'set null' }),
    tinNumber: text('tin_number'),
    vrnNumber: text('vrn_number'),
    email: text('email'),
    phone: text('phone'),
    mobile: text('mobile'),
    address: text('address'),
    city: text('city').default('Dar es Salaam'),
    country: text('country').default('Tanzania'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    creditLimit: numeric('credit_limit', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    openingBalance: numeric('opening_balance', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    loyaltyPoints: integer('loyalty_points').notNull().default(0),
    notes: text('notes'),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_contacts_biz_code').on(t.businessId, t.code),
    index('idx_contacts_biz_type').on(t.businessId, t.contactType),
  ],
);

export const productCategories = pgTable(
  'product_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    parentId: uuid('parent_id'),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_prod_cat_biz_code').on(t.businessId, t.code)],
);

export const brands = pgTable(
  'brands',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_brands_biz_code').on(t.businessId, t.code)],
);

export const unitsOfMeasure = pgTable(
  'units_of_measure',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(), // PCS, BOX, KG, LTR, BAG, CTN
    name: text('name').notNull(),
    allowDecimal: boolean('allow_decimal').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_uom_biz_code').on(t.businessId, t.code)],
);

export const products = pgTable(
  'products',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    sku: text('sku').notNull(),
    barcode: text('barcode'),
    name: text('name').notNull(),
    description: text('description'),
    productType: text('product_type').notNull().default('SINGLE'), // SINGLE | SERVICE | COMBO
    categoryId: uuid('category_id').references(() => productCategories.id, { onDelete: 'set null' }),
    brandId: uuid('brand_id').references(() => brands.id, { onDelete: 'set null' }),
    unitId: uuid('unit_id').references(() => unitsOfMeasure.id, { onDelete: 'set null' }),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    defaultSupplierId: uuid('default_supplier_id').references(() => contacts.id, { onDelete: 'set null' }),
    costPrice: numeric('cost_price', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    sellingPrice: numeric('selling_price', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    wholesalePrice: numeric('wholesale_price', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    minSellingPrice: numeric('min_selling_price', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    reorderLevel: numeric('reorder_level', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    trackInventory: boolean('track_inventory').notNull().default(true),
    trackBatches: boolean('track_batches').notNull().default(false),
    trackSerials: boolean('track_serials').notNull().default(false),
    trackExpiry: boolean('track_expiry').notNull().default(false),
    warrantyMonths: integer('warranty_months').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_products_biz_sku').on(t.businessId, t.sku),
    index('idx_products_biz_barcode').on(t.businessId, t.barcode),
    index('idx_products_biz_category').on(t.businessId, t.categoryId),
  ],
);

export const pricingGroups = pgTable(
  'pricing_groups',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_pricing_groups_biz_code').on(t.businessId, t.code)],
);

// -----------------------------------------------------------------------------
// 2. SHARED DOUBLE-ENTRY ACCOUNTING CORE
// -----------------------------------------------------------------------------
export const chartOfAccounts = pgTable(
  'chart_of_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    accountType: text('account_type').notNull(), // ASSET | LIABILITY | EQUITY | REVENUE | COGS | EXPENSE
    subType: text('sub_type').notNull(), // CASH | BANK | AR | INVENTORY | GRNI | TAX_PAYABLE | TAX_RECEIVABLE | AP | EQUITY_OPENING | SALES | COST_OF_SALES | INVENTORY_GAIN | INVENTORY_LOSS | OPERATING_EXPENSE
    parentId: uuid('parent_id'),
    normalBalance: text('normal_balance').notNull(), // DEBIT | CREDIT
    isControlAccount: boolean('is_control_account').notNull().default(false),
    isSystemAccount: boolean('is_system_account').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_coa_biz_code').on(t.businessId, t.code),
    index('idx_coa_biz_type').on(t.businessId, t.accountType),
  ],
);

export const accountPostingRules = pgTable(
  'account_posting_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    eventKey: text('event_key').notNull(), // OPENING_STOCK | GOODS_RECEIPT | STOCK_GAIN | STOCK_LOSS | CASH_SALE | CREDIT_SALE | COGS | PURCHASE_CREDIT | SUPPLIER_PAYMENT | CUSTOMER_PAYMENT
    label: text('label').notNull(),
    debitAccountId: uuid('debit_account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    creditAccountId: uuid('credit_account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    description: text('description'),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_posting_rules_biz_event').on(t.businessId, t.eventKey)],
);

export const journalEntries = pgTable(
  'journal_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    fiscalYearId: uuid('fiscal_year_id').references(() => fiscalYears.id, { onDelete: 'restrict' }),
    periodId: uuid('period_id').references(() => accountingPeriods.id, { onDelete: 'restrict' }),
    entryNumber: text('entry_number').notNull(),
    entryDate: date('entry_date').notNull(),
    sourceModule: text('source_module').notNull(), // MANUAL | OPENING_STOCK | INVENTORY | PROCUREMENT | SALES | POS | ACCOUNTING
    sourceType: text('source_type'),
    sourceId: text('source_id'),
    reference: text('reference'),
    description: text('description').notNull(),
    status: text('status').notNull().default('POSTED'), // POSTED | REVERSED
    totalDebit: numeric('total_debit', { precision: 19, scale: 4 }).notNull(),
    totalCredit: numeric('total_credit', { precision: 19, scale: 4 }).notNull(),
    reversalOfId: uuid('reversal_of_id'),
    idempotencyKey: text('idempotency_key'),
    postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_je_biz_number').on(t.businessId, t.entryNumber),
    index('idx_je_biz_date').on(t.businessId, t.entryDate),
    index('idx_je_biz_source').on(t.businessId, t.sourceModule, t.sourceId),
  ],
);

export const journalEntryLines = pgTable(
  'journal_entry_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    journalEntryId: uuid('journal_entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'restrict' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'restrict' }),
    lineNumber: integer('line_number').notNull(),
    description: text('description').notNull(),
    debit: numeric('debit', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    credit: numeric('credit', { precision: 19, scale: 4 }).notNull().default('0.0000'),
  },
  (t) => [
    index('idx_jel_entry').on(t.journalEntryId),
    index('idx_jel_biz_account').on(t.businessId, t.accountId),
  ],
);

// -----------------------------------------------------------------------------
// 3. INVENTORY & FIFO COST LAYER VALUATION ENGINE
// -----------------------------------------------------------------------------
export const stockBalances = pgTable(
  'stock_balances',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    qtyOnHand: numeric('qty_on_hand', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    qtyReserved: numeric('qty_reserved', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    totalValue: numeric('total_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    avgUnitCost: numeric('avg_unit_cost', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_stock_bal_wh_prod').on(t.warehouseId, t.productId),
    index('idx_stock_bal_biz').on(t.businessId),
  ],
);

export const stockBatches = pgTable(
  'stock_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    batchNumber: text('batch_number').notNull(),
    expiryDate: date('expiry_date'),
    qtyReceived: numeric('qty_received', { precision: 19, scale: 6 }).notNull(),
    qtyRemaining: numeric('qty_remaining', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_stock_batch_wh_prod').on(t.warehouseId, t.productId),
    index('idx_stock_batch_expiry').on(t.businessId, t.expiryDate),
  ],
);

export const stockDocuments = pgTable(
  'stock_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    targetWarehouseId: uuid('target_warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    docNumber: text('doc_number').notNull(),
    docType: text('doc_type').notNull(), // OPENING_STOCK | GOODS_RECEIPT | STOCK_ISSUE | STOCK_TRANSFER | STOCK_ADJUSTMENT | STOCK_COUNT | DAMAGED | LOST | EXPIRED
    status: text('status').notNull().default('POSTED'), // POSTED | REVERSED
    transactionDate: date('transaction_date').notNull(),
    reference: text('reference'),
    notes: text('notes'),
    totalValue: numeric('total_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    reversalOfId: uuid('reversal_of_id'),
    idempotencyKey: text('idempotency_key'),
    postedBy: uuid('posted_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_stock_doc_biz_num').on(t.businessId, t.docNumber),
    index('idx_stock_doc_biz_date').on(t.businessId, t.transactionDate),
  ],
);

export const stockDocumentLines = pgTable(
  'stock_document_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    stockDocumentId: uuid('stock_document_id')
      .notNull()
      .references(() => stockDocuments.id, { onDelete: 'restrict' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    batchNumber: text('batch_number'),
    expiryDate: date('expiry_date'),
    direction: text('direction').notNull(), // IN | OUT
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull(),
    lineValue: numeric('line_value', { precision: 19, scale: 4 }).notNull(),
    systemQty: numeric('system_qty', { precision: 19, scale: 6 }),
    notes: text('notes'),
  },
  (t) => [index('idx_stock_doc_line_doc').on(t.stockDocumentId)],
);

// Immutable Stock Movement Ledger
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    batchId: uuid('batch_id').references(() => stockBatches.id, { onDelete: 'set null' }),
    stockDocumentId: uuid('stock_document_id')
      .notNull()
      .references(() => stockDocuments.id, { onDelete: 'restrict' }),
    movementType: text('movement_type').notNull(),
    direction: text('direction').notNull(), // IN | OUT
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull(),
    totalCost: numeric('total_cost', { precision: 19, scale: 4 }).notNull(),
    balanceAfterQty: numeric('balance_after_qty', { precision: 19, scale: 6 }).notNull(),
    balanceAfterValue: numeric('balance_after_value', { precision: 19, scale: 4 }).notNull(),
    reference: text('reference'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_stock_mov_biz_prod').on(t.businessId, t.productId, t.createdAt),
    index('idx_stock_mov_wh_prod').on(t.warehouseId, t.productId),
  ],
);

// True FIFO Cost Layers (consumed in received_at ASC, created_at ASC order)
export const stockCostLayers = pgTable(
  'stock_cost_layers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    batchId: uuid('batch_id').references(() => stockBatches.id, { onDelete: 'set null' }),
    sourceDocumentId: uuid('source_document_id').references(() => stockDocuments.id, { onDelete: 'restrict' }),
    sourceMovementId: uuid('source_movement_id').references(() => stockMovements.id, { onDelete: 'restrict' }),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    qtyReceived: numeric('qty_received', { precision: 19, scale: 6 }).notNull(),
    qtyRemaining: numeric('qty_remaining', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_fifo_layers_lookup').on(t.warehouseId, t.productId, t.receivedAt)],
);
