import {
  boolean,
  date,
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
import { branches, businesses, taxCodes, users, warehouses } from './schema.ts';
import {
  chartOfAccounts,
  contacts,
  journalEntries,
  products,
  stockDocuments,
} from './schema-phase2.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 4 SCHEMA:
// Sales Management, Quotations, Proformas, Sales Orders, Delivery Notes,
// Invoicing, Credit Sales, Sales Returns / Credit Notes, Customer Payments,
// Point of Sale (Registers, Sessions, Z-Reports, Held Sales, Multi-Tender)
// All monetary values use NUMERIC(19, 4); quantities & unit costs use NUMERIC(19, 6).
// =============================================================================

// -----------------------------------------------------------------------------
// 1. SALES QUOTATIONS & PROFORMA INVOICES
// -----------------------------------------------------------------------------
export const salesQuotations = pgTable(
  'sales_quotations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    docType: text('doc_type').notNull().default('QUOTATION'), // QUOTATION | PROFORMA
    quoteNumber: text('quote_number').notNull(),
    quoteDate: date('quote_date').notNull(),
    validUntil: date('valid_until'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | SENT | APPROVED | REJECTED | CONVERTED | EXPIRED
    taxInclusive: boolean('tax_inclusive').notNull().default(false),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    salesRepUserId: uuid('sales_rep_user_id').references(() => users.id, { onDelete: 'set null' }),
    terms: text('terms'),
    notes: text('notes'),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_squote_biz_num').on(t.businessId, t.quoteNumber),
    index('idx_squote_biz_status').on(t.businessId, t.status),
    index('idx_squote_biz_customer').on(t.businessId, t.customerId),
  ],
);

export const salesQuotationLines = pgTable(
  'sales_quotation_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => salesQuotations.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineSubtotal: numeric('line_subtotal', { precision: 19, scale: 4 }).notNull(),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_squote_lines_q').on(t.quotationId)],
);

// -----------------------------------------------------------------------------
// 2. SALES ORDERS
// -----------------------------------------------------------------------------
export const salesOrders = pgTable(
  'sales_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    quotationId: uuid('quotation_id').references(() => salesQuotations.id, { onDelete: 'set null' }),
    orderNumber: text('order_number').notNull(),
    orderDate: date('order_date').notNull(),
    expectedDeliveryDate: date('expected_delivery_date'),
    customerReference: text('customer_reference'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | CONFIRMED | PARTIALLY_DELIVERED | DELIVERED | INVOICED | CANCELLED
    taxInclusive: boolean('tax_inclusive').notNull().default(false),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    salesRepUserId: uuid('sales_rep_user_id').references(() => users.id, { onDelete: 'set null' }),
    shippingAddress: text('shipping_address'),
    notes: text('notes'),
    confirmedBy: uuid('confirmed_by').references(() => users.id, { onDelete: 'set null' }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_so_biz_num').on(t.businessId, t.orderNumber),
    index('idx_so_biz_status').on(t.businessId, t.status),
    index('idx_so_biz_customer').on(t.businessId, t.customerId),
  ],
);

export const salesOrderLines = pgTable(
  'sales_order_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    salesOrderId: uuid('sales_order_id')
      .notNull()
      .references(() => salesOrders.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    qtyDelivered: numeric('qty_delivered', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    qtyInvoiced: numeric('qty_invoiced', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineSubtotal: numeric('line_subtotal', { precision: 19, scale: 4 }).notNull(),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_so_lines_so').on(t.salesOrderId)],
);

// -----------------------------------------------------------------------------
// 3. DELIVERY NOTES (STOCK ISSUE & COGS RECOGNITION)
// -----------------------------------------------------------------------------
export const deliveryNotes = pgTable(
  'delivery_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    salesOrderId: uuid('sales_order_id').references(() => salesOrders.id, { onDelete: 'set null' }),
    deliveryNumber: text('delivery_number').notNull(),
    deliveryDate: date('delivery_date').notNull(),
    driverName: text('driver_name'),
    vehicleNumber: text('vehicle_number'),
    deliveryAddress: text('delivery_address'),
    status: text('status').notNull().default('POSTED'), // POSTED | INVOICED | CANCELLED
    totalCogsValue: numeric('total_cogs_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    stockDocumentId: uuid('stock_document_id').references(() => stockDocuments.id, { onDelete: 'restrict' }),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    notes: text('notes'),
    dispatchedBy: uuid('dispatched_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_dn_biz_num').on(t.businessId, t.deliveryNumber),
    index('idx_dn_biz_so').on(t.businessId, t.salesOrderId),
  ],
);

export const deliveryNoteLines = pgTable(
  'delivery_note_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    deliveryNoteId: uuid('delivery_note_id')
      .notNull()
      .references(() => deliveryNotes.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    salesOrderLineId: uuid('sales_order_line_id').references(() => salesOrderLines.id, { onDelete: 'set null' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    lineCostValue: numeric('line_cost_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    notes: text('notes'),
  },
  (t) => [index('idx_dn_lines_dn').on(t.deliveryNoteId)],
);

// -----------------------------------------------------------------------------
// 4. POINT OF SALE (REGISTERS, SESSIONS, HELD SALES)
// -----------------------------------------------------------------------------
export const posRegisters = pgTable(
  'pos_registers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    defaultCashAccountId: uuid('default_cash_account_id').references(() => chartOfAccounts.id, {
      onDelete: 'set null',
    }),
    isActive: boolean('is_active').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_pos_reg_biz_code').on(t.businessId, t.code),
    index('idx_pos_reg_biz').on(t.businessId),
  ],
);

export const posSessions = pgTable(
  'pos_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    registerId: uuid('register_id')
      .notNull()
      .references(() => posRegisters.id, { onDelete: 'restrict' }),
    cashierUserId: uuid('cashier_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    sessionNumber: text('session_number').notNull(),
    zReportNumber: text('z_report_number'),
    status: text('status').notNull().default('OPEN'), // OPEN | CLOSED
    openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    openingFloat: numeric('opening_float', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    cashSalesTotal: numeric('cash_sales_total', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    nonCashSalesTotal: numeric('non_cash_sales_total', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    creditSalesTotal: numeric('credit_sales_total', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    cashReturnsTotal: numeric('cash_returns_total', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    transactionsCount: integer('transactions_count').notNull().default(0),
    expectedClosingCash: numeric('expected_closing_cash', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    countedClosingCash: numeric('counted_closing_cash', { precision: 19, scale: 4 }),
    variance: numeric('variance', { precision: 19, scale: 4 }),
    denominationBreakdown: jsonb('denomination_breakdown'),
    openingNotes: text('opening_notes'),
    closingNotes: text('closing_notes'),
    closedBy: uuid('closed_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [
    uniqueIndex('uq_pos_sess_biz_num').on(t.businessId, t.sessionNumber),
    index('idx_pos_sess_reg_status').on(t.registerId, t.status),
  ],
);

export const posHeldSales = pgTable(
  'pos_held_sales',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    registerId: uuid('register_id')
      .notNull()
      .references(() => posRegisters.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => posSessions.id, { onDelete: 'set null' }),
    cashierUserId: uuid('cashier_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    customerId: uuid('customer_id').references(() => contacts.id, { onDelete: 'set null' }),
    label: text('label').notNull(),
    cartJson: jsonb('cart_json').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_pos_held_reg').on(t.businessId, t.registerId)],
);

// -----------------------------------------------------------------------------
// 5. SALES INVOICES & POS RECEIPTS
// -----------------------------------------------------------------------------
export const salesInvoices = pgTable(
  'sales_invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id').references(() => contacts.id, { onDelete: 'restrict' }), // Nullable for walk-in POS cash sale
    customerNameSnapshot: text('customer_name_snapshot').notNull().default('Walk-in Customer'),
    salesOrderId: uuid('sales_order_id').references(() => salesOrders.id, { onDelete: 'set null' }),
    deliveryNoteId: uuid('delivery_note_id').references(() => deliveryNotes.id, { onDelete: 'set null' }),
    posRegisterId: uuid('pos_register_id').references(() => posRegisters.id, { onDelete: 'set null' }),
    posSessionId: uuid('pos_session_id').references(() => posSessions.id, { onDelete: 'set null' }),
    invoiceNumber: text('invoice_number').notNull(),
    saleChannel: text('sale_channel').notNull().default('SALES'), // SALES | POS
    paymentType: text('payment_type').notNull().default('CREDIT'), // CASH | CREDIT | MIXED
    invoiceDate: date('invoice_date').notNull(),
    dueDate: date('due_date').notNull(),
    status: text('status').notNull().default('POSTED'), // POSTED | PARTIALLY_PAID | PAID | VOIDED
    taxInclusive: boolean('tax_inclusive').notNull().default(false),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalCogs: numeric('total_cogs', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    amountPaid: numeric('amount_paid', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    balanceDue: numeric('balance_due', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    amountTendered: numeric('amount_tendered', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    changeGiven: numeric('change_given', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    isGiftReceipt: boolean('is_gift_receipt').notNull().default(false),
    qrPayload: text('qr_payload'),
    idempotencyKey: text('idempotency_key'),
    salesRepUserId: uuid('sales_rep_user_id').references(() => users.id, { onDelete: 'set null' }),
    stockDocumentId: uuid('stock_document_id').references(() => stockDocuments.id, { onDelete: 'restrict' }),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    terms: text('terms'),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_sale_inv_biz_num').on(t.businessId, t.invoiceNumber),
    uniqueIndex('uq_sale_inv_biz_idem').on(t.businessId, t.idempotencyKey),
    index('idx_sale_inv_biz_date').on(t.businessId, t.invoiceDate),
    index('idx_sale_inv_biz_customer').on(t.businessId, t.customerId),
    index('idx_sale_inv_biz_due').on(t.businessId, t.dueDate),
  ],
);

export const salesInvoiceLines = pgTable(
  'sales_invoice_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => salesInvoices.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    salesOrderLineId: uuid('sales_order_line_id').references(() => salesOrderLines.id, { onDelete: 'set null' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineSubtotal: numeric('line_subtotal', { precision: 19, scale: 4 }).notNull(),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    cogsAmount: numeric('cogs_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
  },
  (t) => [index('idx_sale_inv_lines_inv').on(t.invoiceId)],
);

export const salesInvoicePayments = pgTable(
  'sales_invoice_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => salesInvoices.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    paymentMethod: text('payment_method').notNull(), // CASH | MOBILE_MONEY | BANK_TRANSFER | CARD | CHEQUE
    accountId: uuid('account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    reference: text('reference'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_sale_inv_pay_inv').on(t.invoiceId)],
);

// -----------------------------------------------------------------------------
// 6. SALES RETURNS & CREDIT NOTES
// -----------------------------------------------------------------------------
export const salesReturns = pgTable(
  'sales_returns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id').references(() => contacts.id, { onDelete: 'restrict' }),
    salesInvoiceId: uuid('sales_invoice_id')
      .notNull()
      .references(() => salesInvoices.id, { onDelete: 'restrict' }),
    posSessionId: uuid('pos_session_id').references(() => posSessions.id, { onDelete: 'set null' }),
    returnNumber: text('return_number').notNull(),
    returnDate: date('return_date').notNull(),
    reason: text('reason').notNull(),
    restock: boolean('restock').notNull().default(true),
    refundMethod: text('refund_method').notNull().default('CREDIT_ACCOUNT'), // CREDIT_ACCOUNT | CASH | MOBILE_MONEY | BANK_TRANSFER
    status: text('status').notNull().default('POSTED'),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalRestockedCost: numeric('total_restocked_cost', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    stockDocumentId: uuid('stock_document_id').references(() => stockDocuments.id, { onDelete: 'restrict' }),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_sret_biz_num').on(t.businessId, t.returnNumber),
    index('idx_sret_biz_inv').on(t.businessId, t.salesInvoiceId),
  ],
);

export const salesReturnLines = pgTable(
  'sales_return_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    returnId: uuid('return_id')
      .notNull()
      .references(() => salesReturns.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
    notes: text('notes'),
  },
  (t) => [index('idx_sret_lines_ret').on(t.returnId)],
);

// -----------------------------------------------------------------------------
// 7. CUSTOMER PAYMENTS (RECEIPT VOUCHERS) & ALLOCATIONS
// -----------------------------------------------------------------------------
export const customerPayments = pgTable(
  'customer_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    receiptNumber: text('receipt_number').notNull(),
    paymentDate: date('payment_date').notNull(),
    paymentMethod: text('payment_method').notNull().default('BANK_TRANSFER'), // BANK_TRANSFER | CASH | MOBILE_MONEY | CARD | CHEQUE
    depositAccountId: uuid('deposit_account_id')
      .notNull()
      .references(() => chartOfAccounts.id, { onDelete: 'restrict' }),
    reference: text('reference'),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    notes: text('notes'),
    status: text('status').notNull().default('POSTED'), // POSTED | REVERSED
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_cpay_biz_num').on(t.businessId, t.receiptNumber),
    index('idx_cpay_biz_customer').on(t.businessId, t.customerId),
  ],
);

export const customerPaymentAllocations = pgTable(
  'customer_payment_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => customerPayments.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => salesInvoices.id, { onDelete: 'restrict' }),
    allocatedAmount: numeric('allocated_amount', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_cpay_alloc_pay').on(t.paymentId), index('idx_cpay_alloc_inv').on(t.invoiceId)],
);
