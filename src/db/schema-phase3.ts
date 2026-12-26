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
import { branches, businesses, departments, taxCodes, users, warehouses } from './schema.ts';
import {
  chartOfAccounts,
  contacts,
  journalEntries,
  products,
  stockDocuments,
} from './schema-phase2.ts';

// =============================================================================
// MUTAMARK ERP — PHASE 3 SCHEMA:
// Procurement, Purchasing, 3-Way Matching, Returns & Supplier Payments
// All monetary values use NUMERIC(19, 4); quantities & unit costs use NUMERIC(19, 6).
// =============================================================================

export const procurementPolicies = pgTable('procurement_policies', {
  businessId: uuid('business_id')
    .primaryKey()
    .references(() => businesses.id, { onDelete: 'restrict' }),
  minQuotationsRequired: integer('min_quotations_required').notNull().default(1),
  approvalThresholdLevel1: numeric('approval_threshold_level1', { precision: 19, scale: 4 })
    .notNull()
    .default('500000.0000'),
  approvalThresholdLevel2: numeric('approval_threshold_level2', { precision: 19, scale: 4 })
    .notNull()
    .default('5000000.0000'),
  threeWayMatchTolerancePercent: numeric('three_way_match_tolerance_percent', { precision: 7, scale: 4 })
    .notNull()
    .default('1.0000'),
  requirePoForGrn: boolean('require_po_for_grn').notNull().default(false),
  requireQuotationComparison: boolean('require_quotation_comparison').notNull().default(false),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// -----------------------------------------------------------------------------
// 1. PURCHASE REQUISITIONS (PR)
// -----------------------------------------------------------------------------
export const purchaseRequisitions = pgTable(
  'purchase_requisitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    departmentId: uuid('department_id').references(() => departments.id, { onDelete: 'set null' }),
    prNumber: text('pr_number').notNull(),
    requisitionDate: date('requisition_date').notNull(),
    requiredByDate: date('required_by_date'),
    priority: text('priority').notNull().default('NORMAL'), // LOW | NORMAL | HIGH | URGENT
    status: text('status').notNull().default('DRAFT'), // DRAFT | SUBMITTED | APPROVED_L1 | APPROVED | REJECTED | CONVERTED | CANCELLED
    purpose: text('purpose'),
    totalEstimated: numeric('total_estimated', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    approvalLevelRequired: integer('approval_level_required').notNull().default(1),
    rejectedReason: text('rejected_reason'),
    requestedBy: uuid('requested_by').references(() => users.id, { onDelete: 'set null' }),
    approvedL1By: uuid('approved_l1_by').references(() => users.id, { onDelete: 'set null' }),
    approvedL1At: timestamp('approved_l1_at', { withTimezone: true }),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_pr_biz_num').on(t.businessId, t.prNumber),
    index('idx_pr_biz_status').on(t.businessId, t.status),
  ],
);

export const purchaseRequisitionLines = pgTable(
  'purchase_requisition_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    requisitionId: uuid('requisition_id')
      .notNull()
      .references(() => purchaseRequisitions.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    estimatedUnitCost: numeric('estimated_unit_cost', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    estimatedLineTotal: numeric('estimated_line_total', { precision: 19, scale: 4 }).notNull().default('0.0000'),
  },
  (t) => [index('idx_pr_lines_req').on(t.requisitionId)],
);

// -----------------------------------------------------------------------------
// 2. REQUEST FOR QUOTATIONS (RFQ) & SUPPLIER QUOTATIONS
// -----------------------------------------------------------------------------
export const rfqs = pgTable(
  'rfqs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, { onDelete: 'restrict' }),
    requisitionId: uuid('requisition_id').references(() => purchaseRequisitions.id, { onDelete: 'set null' }),
    rfqNumber: text('rfq_number').notNull(),
    title: text('title').notNull(),
    issueDate: date('issue_date').notNull(),
    dueDate: date('due_date'),
    status: text('status').notNull().default('SENT'), // DRAFT | SENT | CLOSED | AWARDED | CANCELLED
    awardedQuoteId: uuid('awarded_quote_id'),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_rfq_biz_num').on(t.businessId, t.rfqNumber)],
);

export const rfqSuppliers = pgTable(
  'rfq_suppliers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rfqId: uuid('rfq_id')
      .notNull()
      .references(() => rfqs.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    status: text('status').notNull().default('INVITED'), // INVITED | QUOTED | DECLINED
    invitedAt: timestamp('invited_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_rfq_supplier').on(t.rfqId, t.supplierId)],
);

export const rfqLines = pgTable(
  'rfq_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    rfqId: uuid('rfq_id')
      .notNull()
      .references(() => rfqs.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    notes: text('notes'),
  },
  (t) => [index('idx_rfq_lines_rfq').on(t.rfqId)],
);

export const supplierQuotations = pgTable(
  'supplier_quotations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    rfqId: uuid('rfq_id')
      .notNull()
      .references(() => rfqs.id, { onDelete: 'cascade' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    quoteNumber: text('quote_number').notNull(),
    supplierRef: text('supplier_ref'),
    quoteDate: date('quote_date').notNull(),
    validUntil: date('valid_until'),
    leadTimeDays: integer('lead_time_days').notNull().default(7),
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('SUBMITTED'), // SUBMITTED | SELECTED | REJECTED
    evaluationScore: numeric('evaluation_score', { precision: 5, scale: 2 }),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_sup_quote_biz_num').on(t.businessId, t.quoteNumber),
    index('idx_sup_quote_rfq').on(t.rfqId),
  ],
);

export const supplierQuotationLines = pgTable(
  'supplier_quotation_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    quotationId: uuid('quotation_id')
      .notNull()
      .references(() => supplierQuotations.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    rfqLineId: uuid('rfq_line_id').references(() => rfqLines.id, { onDelete: 'set null' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    bonusQuantity: numeric('bonus_quantity', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_sup_quote_lines_q').on(t.quotationId)],
);

// -----------------------------------------------------------------------------
// 3. PURCHASE ORDERS (PO)
// -----------------------------------------------------------------------------
export const purchaseOrders = pgTable(
  'purchase_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    requisitionId: uuid('requisition_id').references(() => purchaseRequisitions.id, { onDelete: 'set null' }),
    rfqId: uuid('rfq_id').references(() => rfqs.id, { onDelete: 'set null' }),
    quotationId: uuid('quotation_id').references(() => supplierQuotations.id, { onDelete: 'set null' }),
    poNumber: text('po_number').notNull(),
    orderDate: date('order_date').notNull(),
    expectedDeliveryDate: date('expected_delivery_date'),
    status: text('status').notNull().default('DRAFT'), // DRAFT | APPROVED | PARTIALLY_RECEIVED | RECEIVED | CLOSED | CANCELLED
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    notes: text('notes'),
    approvedBy: uuid('approved_by').references(() => users.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_po_biz_num').on(t.businessId, t.poNumber),
    index('idx_po_biz_status').on(t.businessId, t.status),
    index('idx_po_biz_supplier').on(t.businessId, t.supplierId),
  ],
);

export const purchaseOrderLines = pgTable(
  'purchase_order_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    purchaseOrderId: uuid('purchase_order_id')
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    bonusQuantity: numeric('bonus_quantity', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    qtyReceived: numeric('qty_received', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    qtyBilled: numeric('qty_billed', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_po_lines_po').on(t.purchaseOrderId)],
);

// -----------------------------------------------------------------------------
// 4. GOODS RECEIVED NOTES (GRN)
// -----------------------------------------------------------------------------
export const goodsReceivedNotes = pgTable(
  'goods_received_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    purchaseOrderId: uuid('purchase_order_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
    grnNumber: text('grn_number').notNull(),
    receivedDate: date('received_date').notNull(),
    deliveryNoteRef: text('delivery_note_ref'),
    status: text('status').notNull().default('POSTED'), // POSTED | INVOICED
    subtotalValue: numeric('subtotal_value', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    stockDocumentId: uuid('stock_document_id').references(() => stockDocuments.id, { onDelete: 'restrict' }),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    onTimeRating: integer('on_time_rating'),
    qualityRating: integer('quality_rating'),
    notes: text('notes'),
    receivedBy: uuid('received_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_grn_biz_num').on(t.businessId, t.grnNumber),
    index('idx_grn_biz_po').on(t.businessId, t.purchaseOrderId),
  ],
);

export const goodsReceivedNoteLines = pgTable(
  'goods_received_note_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    grnId: uuid('grn_id')
      .notNull()
      .references(() => goodsReceivedNotes.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    purchaseOrderLineId: uuid('purchase_order_line_id').references(() => purchaseOrderLines.id, {
      onDelete: 'set null',
    }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    orderedQty: numeric('ordered_qty', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    receivedQty: numeric('received_qty', { precision: 19, scale: 6 }).notNull(),
    bonusQty: numeric('bonus_qty', { precision: 19, scale: 6 }).notNull().default('0.000000'),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull(),
    lineValue: numeric('line_value', { precision: 19, scale: 4 }).notNull(),
    batchNumber: text('batch_number'),
    expiryDate: date('expiry_date'),
    notes: text('notes'),
  },
  (t) => [index('idx_grn_lines_grn').on(t.grnId)],
);

// -----------------------------------------------------------------------------
// 5. SUPPLIER INVOICES & 3-WAY MATCHING
// -----------------------------------------------------------------------------
export const supplierInvoices = pgTable(
  'supplier_invoices',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    purchaseOrderId: uuid('purchase_order_id').references(() => purchaseOrders.id, { onDelete: 'set null' }),
    grnId: uuid('grn_id').references(() => goodsReceivedNotes.id, { onDelete: 'set null' }),
    invoiceNumber: text('invoice_number').notNull(),
    supplierInvoiceRef: text('supplier_invoice_ref').notNull(),
    invoiceDate: date('invoice_date').notNull(),
    dueDate: date('due_date').notNull(),
    status: text('status').notNull().default('POSTED'), // POSTED | PARTIALLY_PAID | PAID
    matchStatus: text('match_status').notNull().default('DIRECT'), // MATCHED | VARIANCE | DIRECT | BYPASSED
    matchSummary: text('match_summary'),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    amountPaid: numeric('amount_paid', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    balanceDue: numeric('balance_due', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    notes: text('notes'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_sinv_biz_num').on(t.businessId, t.invoiceNumber),
    index('idx_sinv_biz_supplier').on(t.businessId, t.supplierId),
    index('idx_sinv_biz_due').on(t.businessId, t.dueDate),
  ],
);

export const supplierInvoiceLines = pgTable(
  'supplier_invoice_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => supplierInvoices.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    purchaseOrderLineId: uuid('purchase_order_line_id').references(() => purchaseOrderLines.id, {
      onDelete: 'set null',
    }),
    grnLineId: uuid('grn_line_id').references(() => goodsReceivedNoteLines.id, { onDelete: 'set null' }),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'restrict' }),
    description: text('description').notNull(),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 6 }).notNull(),
    discountPercent: numeric('discount_percent', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineSubtotal: numeric('line_subtotal', { precision: 19, scale: 4 }).notNull(),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
    matchFlag: text('match_flag').notNull().default('OK'), // OK | QTY_VARIANCE | PRICE_VARIANCE | BOTH_VARIANCE | DIRECT
  },
  (t) => [index('idx_sinv_lines_inv').on(t.invoiceId)],
);

// -----------------------------------------------------------------------------
// 6. PURCHASE RETURNS (DEBIT NOTES)
// -----------------------------------------------------------------------------
export const purchaseReturns = pgTable(
  'purchase_returns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    grnId: uuid('grn_id').references(() => goodsReceivedNotes.id, { onDelete: 'set null' }),
    invoiceId: uuid('invoice_id').references(() => supplierInvoices.id, { onDelete: 'set null' }),
    returnNumber: text('return_number').notNull(),
    returnDate: date('return_date').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('POSTED'),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    totalAmount: numeric('total_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    stockDocumentId: uuid('stock_document_id').references(() => stockDocuments.id, { onDelete: 'restrict' }),
    journalEntryId: uuid('journal_entry_id').references(() => journalEntries.id, { onDelete: 'restrict' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    postedAt: timestamp('posted_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_pret_biz_num').on(t.businessId, t.returnNumber)],
);

export const purchaseReturnLines = pgTable(
  'purchase_return_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    returnId: uuid('return_id')
      .notNull()
      .references(() => purchaseReturns.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 6 }).notNull(),
    taxCodeId: uuid('tax_code_id').references(() => taxCodes.id, { onDelete: 'set null' }),
    taxRate: numeric('tax_rate', { precision: 7, scale: 4 }).notNull().default('0.0000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 }).notNull().default('0.0000'),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
    notes: text('notes'),
  },
  (t) => [index('idx_pret_lines_ret').on(t.returnId)],
);

// -----------------------------------------------------------------------------
// 7. SUPPLIER PAYMENTS (PAYMENT VOUCHERS) & ALLOCATIONS
// -----------------------------------------------------------------------------
export const supplierPayments = pgTable(
  'supplier_payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    paymentNumber: text('payment_number').notNull(),
    paymentDate: date('payment_date').notNull(),
    paymentMethod: text('payment_method').notNull().default('BANK_TRANSFER'), // BANK_TRANSFER | CASH | MOBILE_MONEY | CHEQUE
    creditAccountId: uuid('credit_account_id')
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
    uniqueIndex('uq_spay_biz_num').on(t.businessId, t.paymentNumber),
    index('idx_spay_biz_supplier').on(t.businessId, t.supplierId),
  ],
);

export const supplierPaymentAllocations = pgTable(
  'supplier_payment_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => supplierPayments.id, { onDelete: 'cascade' }),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => supplierInvoices.id, { onDelete: 'restrict' }),
    allocatedAmount: numeric('allocated_amount', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [index('idx_spay_alloc_pay').on(t.paymentId), index('idx_spay_alloc_inv').on(t.invoiceId)],
);

// -----------------------------------------------------------------------------
// 8. SUPPLIER EVALUATIONS
// -----------------------------------------------------------------------------
export const supplierEvaluations = pgTable(
  'supplier_evaluations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    businessId: uuid('business_id')
      .notNull()
      .references(() => businesses.id, { onDelete: 'restrict' }),
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'restrict' }),
    grnId: uuid('grn_id').references(() => goodsReceivedNotes.id, { onDelete: 'set null' }),
    evaluationDate: date('evaluation_date').notNull(),
    onTimeScore: integer('on_time_score').notNull(), // 1-5
    qualityScore: integer('quality_score').notNull(), // 1-5
    priceScore: integer('price_score').notNull(), // 1-5
    overallScore: numeric('overall_score', { precision: 5, scale: 2 }).notNull(),
    comments: text('comments'),
    evaluatedBy: uuid('evaluated_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('idx_sup_eval_biz_sup').on(t.businessId, t.supplierId)],
);
