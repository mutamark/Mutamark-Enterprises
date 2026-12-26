import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Decimal from 'decimal.js';
import { and, asc, desc, eq, gte, isNull, lte, ne, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  accountingPeriods,
  apiKeys,
  approvalRequests,
  backupVerifications,
  bankAccounts,
  branches,
  businesses,
  businessSettings,
  chartOfAccounts,
  contacts,
  departments,
  documentSignatures,
  employees,
  expenses,
  fiscalYears,
  fixedAssets,
  integrationConfigs,
  journalEntries,
  journalEntryLines,
  loginHistory,
  otherIncomes,
  payrollRuns,
  performanceBenchmarks,
  products,
  projects,
  purchaseOrders,
  salesInvoiceLines,
  salesInvoices,
  securityAuditRuns,
  stockBalances,
  storeOrders,
  supplierBankChangeRequests,
  supplierInvoices,
  tasks,
  taxCodes,
  userBusinessRoles,
  users,
  warehouses,
  webhooks,
} from '../../db/schema.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class Phase10Error extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'Phase10Error';
    this.status = status;
  }
}

// =============================================================================
// 1. DETERMINISTIC CANONICAL JSON & BACKUP CHECKSUM ENGINE
// =============================================================================

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const parts = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`);
  return `{${parts.join(',')}}`;
}

export function computePayloadChecksum(payload: unknown): {
  canonical: string;
  byteLength: number;
  sha256: string;
} {
  const canonical = canonicalJsonStringify(payload);
  const byteLength = Buffer.byteLength(canonical, 'utf8');
  const sha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
  return { canonical, byteLength, sha256 };
}

export interface BackupArchiveEnvelope {
  format: 'MUTAMARK_ERP_BACKUP_V1';
  backupCode: string;
  scope: 'BUSINESS_FULL' | 'ACCOUNTING_ONLY' | 'INVENTORY_MASTER';
  businessId: string;
  businessCode: string;
  exportedAt: string;
  checksumSha256?: string;
  data: Record<string, unknown[]>;
}

export function verifyBackupEnvelopeIntegrity(envelope: unknown): {
  valid: boolean;
  checksumMatch: boolean;
  computedSha256: string;
  declaredSha256: string | null;
  tableCount: number;
  recordCount: number;
  issues: string[];
} {
  const issues: string[] = [];
  if (!envelope || typeof envelope !== 'object') {
    return {
      valid: false,
      checksumMatch: false,
      computedSha256: '',
      declaredSha256: null,
      tableCount: 0,
      recordCount: 0,
      issues: ['Backup payload must be a JSON object.'],
    };
  }

  const obj = envelope as Record<string, unknown>;
  if (obj['format'] !== 'MUTAMARK_ERP_BACKUP_V1') {
    issues.push('Unrecognized backup format header (expected MUTAMARK_ERP_BACKUP_V1).');
  }
  if (typeof obj['businessId'] !== 'string' || !obj['businessId']) {
    issues.push('Missing businessId in backup envelope.');
  }
  const data = obj['data'];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    issues.push('Missing data collection dictionary.');
  }

  let tableCount = 0;
  let recordCount = 0;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const [tableName, rows] of Object.entries(data as Record<string, unknown>)) {
      if (!Array.isArray(rows)) {
        issues.push(`Table "${tableName}" is not an array.`);
        continue;
      }
      tableCount++;
      recordCount += rows.length;
    }
  }

  const bodyForHash = {
    format: obj['format'] ?? null,
    backupCode: obj['backupCode'] ?? null,
    scope: obj['scope'] ?? null,
    businessId: obj['businessId'] ?? null,
    businessCode: obj['businessCode'] ?? null,
    exportedAt: obj['exportedAt'] ?? null,
    data: data ?? {},
  };

  const { sha256 } = computePayloadChecksum(bodyForHash);
  const declared = typeof obj['checksumSha256'] === 'string' ? obj['checksumSha256'].toLowerCase() : null;
  const checksumMatch = Boolean(declared && declared === sha256);
  if (!declared) {
    issues.push('Backup envelope does not include checksumSha256.');
  } else if (!checksumMatch) {
    issues.push('SHA-256 checksum mismatch: archive content does not match declared digest.');
  }

  return {
    valid: issues.length === 0,
    checksumMatch,
    computedSha256: sha256,
    declaredSha256: declared,
    tableCount,
    recordCount,
    issues,
  };
}

// =============================================================================
// 2. EXECUTIVE BI REPORT ENGINE (REAL CROSS-MODULE POSTGRESQL AGGREGATIONS)
// =============================================================================

export async function computeExecutiveBiReport(params: {
  businessId: string;
  days: number;
  branchId?: string | null;
}) {
  const safeDays = Math.min(Math.max(Math.trunc(params.days || 90), 7), 730);
  const cutoffDate = new Date(Date.now() - safeDays * 86400 * 1000);
  const cutoffDateStr = cutoffDate.toISOString().slice(0, 10);
  const todayStr = new Date().toISOString().slice(0, 10);

  const [biz] = await db
    .select({
      id: businesses.id,
      tradingName: businesses.tradingName,
      baseCurrency: businesses.baseCurrency,
    })
    .from(businesses)
    .where(eq(businesses.id, params.businessId))
    .limit(1);

  if (!biz) throw new Phase10Error('Business not found.', 404);

  // Branch filter condition helper
  const invConditions = [
    eq(salesInvoices.businessId, params.businessId),
    ne(salesInvoices.status, 'VOIDED'),
    gte(salesInvoices.invoiceDate, cutoffDateStr),
  ];
  if (params.branchId) {
    invConditions.push(eq(salesInvoices.branchId, params.branchId));
  }

  const invoiceRows = await db
    .select({
      id: salesInvoices.id,
      branchId: salesInvoices.branchId,
      saleChannel: salesInvoices.saleChannel,
      invoiceDate: salesInvoices.invoiceDate,
      subtotal: salesInvoices.subtotal,
      taxAmount: salesInvoices.taxAmount,
      totalAmount: salesInvoices.totalAmount,
      totalCogs: salesInvoices.totalCogs,
      balanceDue: salesInvoices.balanceDue,
      dueDate: salesInvoices.dueDate,
    })
    .from(salesInvoices)
    .where(and(...invConditions));

  // Total open AR across all invoices (not limited by date window)
  const arAllRows = await db
    .select({
      balanceDue: salesInvoices.balanceDue,
      dueDate: salesInvoices.dueDate,
      branchId: salesInvoices.branchId,
    })
    .from(salesInvoices)
    .where(
      and(
        eq(salesInvoices.businessId, params.businessId),
        ne(salesInvoices.status, 'VOIDED'),
        ...(params.branchId ? [eq(salesInvoices.branchId, params.branchId)] : []),
      ),
    );

  // Storefront web orders in window
  const webOrderRows = await db
    .select({
      totalAmount: storeOrders.totalAmount,
      createdAt: storeOrders.createdAt,
      fulfillmentStatus: storeOrders.fulfillmentStatus,
    })
    .from(storeOrders)
    .where(
      and(
        eq(storeOrders.businessId, params.businessId),
        ne(storeOrders.fulfillmentStatus, 'CANCELLED'),
        gte(storeOrders.createdAt, cutoffDate),
      ),
    );

  // Other income in window
  const otherIncRows = await db
    .select({
      totalAmount: otherIncomes.totalAmount,
      incomeDate: otherIncomes.incomeDate,
    })
    .from(otherIncomes)
    .where(
      and(
        eq(otherIncomes.businessId, params.businessId),
        gte(otherIncomes.incomeDate, cutoffDateStr),
        ...(params.branchId ? [eq(otherIncomes.branchId, params.branchId)] : []),
      ),
    );

  // Expenses in window (APPROVED or PAID)
  const expenseRows = await db
    .select({
      branchId: expenses.branchId,
      expenseDate: expenses.expenseDate,
      totalAmount: expenses.totalAmount,
      status: expenses.status,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.businessId, params.businessId),
        gte(expenses.expenseDate, cutoffDateStr),
        ...(params.branchId ? [eq(expenses.branchId, params.branchId)] : []),
      ),
    );

  // Supplier invoices (purchases + AP)
  const supInvRows = await db
    .select({
      branchId: supplierInvoices.branchId,
      invoiceDate: supplierInvoices.invoiceDate,
      dueDate: supplierInvoices.dueDate,
      totalAmount: supplierInvoices.totalAmount,
      balanceDue: supplierInvoices.balanceDue,
    })
    .from(supplierInvoices)
    .where(
      and(
        eq(supplierInvoices.businessId, params.businessId),
        ...(params.branchId ? [eq(supplierInvoices.branchId, params.branchId)] : []),
      ),
    );

  // Payroll runs in window
  const payrollRows = await db
    .select({
      totalGross: payrollRuns.totalGross,
      totalNet: payrollRuns.totalNet,
      payDate: payrollRuns.payDate,
      status: payrollRuns.status,
    })
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.businessId, params.businessId),
        gte(payrollRuns.payDate, cutoffDateStr),
        ...(params.branchId ? [eq(payrollRuns.branchId, params.branchId)] : []),
      ),
    );

  // Compute exact Decimal KPI totals
  let salesRevenue = new Decimal(0);
  let posRevenue = new Decimal(0);
  let cogsTotal = new Decimal(0);
  let vatOutput = new Decimal(0);

  const monthlyMap = new Map<
    string,
    { month: string; revenue: Decimal; cogs: Decimal; expenses: Decimal; purchases: Decimal }
  >();

  const ensureMonth = (ym: string) => {
    let bucket = monthlyMap.get(ym);
    if (!bucket) {
      bucket = {
        month: ym,
        revenue: new Decimal(0),
        cogs: new Decimal(0),
        expenses: new Decimal(0),
        purchases: new Decimal(0),
      };
      monthlyMap.set(ym, bucket);
    }
    return bucket;
  };

  for (const inv of invoiceRows) {
    const amt = new Decimal(inv.totalAmount || 0);
    const cogs = new Decimal(inv.totalCogs || 0);
    const tax = new Decimal(inv.taxAmount || 0);
    salesRevenue = salesRevenue.plus(amt);
    if (inv.saleChannel === 'POS') posRevenue = posRevenue.plus(amt);
    cogsTotal = cogsTotal.plus(cogs);
    vatOutput = vatOutput.plus(tax);

    const ym = String(inv.invoiceDate).slice(0, 7);
    const b = ensureMonth(ym);
    b.revenue = b.revenue.plus(amt);
    b.cogs = b.cogs.plus(cogs);
  }

  let onlineRevenue = new Decimal(0);
  for (const wo of webOrderRows) {
    const amt = new Decimal(wo.totalAmount || 0);
    onlineRevenue = onlineRevenue.plus(amt);
    const ym = wo.createdAt.toISOString().slice(0, 7);
    const b = ensureMonth(ym);
    b.revenue = b.revenue.plus(amt);
  }

  let otherIncomeTotal = new Decimal(0);
  for (const oi of otherIncRows) {
    const amt = new Decimal(oi.totalAmount || 0);
    otherIncomeTotal = otherIncomeTotal.plus(amt);
  }

  let expenseTotal = new Decimal(0);
  for (const ex of expenseRows) {
    if (ex.status !== 'APPROVED' && ex.status !== 'PAID') continue;
    const amt = new Decimal(ex.totalAmount || 0);
    expenseTotal = expenseTotal.plus(amt);
    const ym = String(ex.expenseDate).slice(0, 7);
    const b = ensureMonth(ym);
    b.expenses = b.expenses.plus(amt);
  }

  let purchasesTotal = new Decimal(0);
  let apBalance = new Decimal(0);
  let overdueApCount = 0;
  for (const si of supInvRows) {
    const bal = new Decimal(si.balanceDue || 0);
    apBalance = apBalance.plus(bal);
    if (bal.gt(0) && String(si.dueDate) < todayStr) overdueApCount++;
    if (String(si.invoiceDate) >= cutoffDateStr) {
      const amt = new Decimal(si.totalAmount || 0);
      purchasesTotal = purchasesTotal.plus(amt);
      const ym = String(si.invoiceDate).slice(0, 7);
      const b = ensureMonth(ym);
      b.purchases = b.purchases.plus(amt);
    }
  }

  let payrollGrossTotal = new Decimal(0);
  for (const pr of payrollRows) {
    if (pr.status === 'APPROVED' || pr.status === 'PAID') {
      payrollGrossTotal = payrollGrossTotal.plus(pr.totalGross || 0);
    }
  }

  let arBalance = new Decimal(0);
  let overdueArCount = 0;
  for (const ar of arAllRows) {
    const bal = new Decimal(ar.balanceDue || 0);
    arBalance = arBalance.plus(bal);
    if (bal.gt(0) && String(ar.dueDate) < todayStr) overdueArCount++;
  }

  const totalRevenue = salesRevenue.plus(onlineRevenue).plus(otherIncomeTotal);
  const grossProfit = totalRevenue.minus(cogsTotal);
  const netOperatingProfit = grossProfit.minus(expenseTotal).minus(payrollGrossTotal);
  const grossMarginPct = totalRevenue.gt(0)
    ? grossProfit.div(totalRevenue).mul(100).toDecimalPlaces(2).toFixed(2)
    : '0.00';

  // Inventory Valuation & Low-Stock Risk
  const stockAgg = await db
    .select({
      productId: stockBalances.productId,
      qtyOnHand: sql<string>`COALESCE(SUM(${stockBalances.qtyOnHand}), 0)::text`,
      totalValue: sql<string>`COALESCE(SUM(${stockBalances.totalValue}), 0)::text`,
    })
    .from(stockBalances)
    .where(eq(stockBalances.businessId, params.businessId))
    .groupBy(stockBalances.productId);

  const productList = await db
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      reorderLevel: products.reorderLevel,
      trackInventory: products.trackInventory,
    })
    .from(products)
    .where(and(eq(products.businessId, params.businessId), isNull(products.deletedAt), eq(products.isActive, true)));

  const stockByProd = new Map(stockAgg.map((s) => [s.productId, s]));
  let inventoryValuation = new Decimal(0);
  let lowStockCount = 0;
  const lowStockItems: Array<{ sku: string; name: string; qtyOnHand: string; reorderLevel: string }> = [];

  for (const p of productList) {
    const s = stockByProd.get(p.id);
    const val = new Decimal(s?.totalValue || 0);
    const qty = new Decimal(s?.qtyOnHand || 0);
    const reorder = new Decimal(p.reorderLevel || 0);
    inventoryValuation = inventoryValuation.plus(val);
    if (p.trackInventory && reorder.gt(0) && qty.lte(reorder)) {
      lowStockCount++;
      if (lowStockItems.length < 8) {
        lowStockItems.push({
          sku: p.sku,
          name: p.name,
          qtyOnHand: qty.toDecimalPlaces(2).toFixed(2),
          reorderLevel: reorder.toDecimalPlaces(2).toFixed(2),
        });
      }
    }
  }

  // Top Selling Products (by sales invoice lines in window)
  const topProdRows = await db
    .select({
      productId: salesInvoiceLines.productId,
      sku: products.sku,
      name: products.name,
      qtySold: sql<string>`COALESCE(SUM(${salesInvoiceLines.quantity}), 0)::text`,
      revenue: sql<string>`COALESCE(SUM(${salesInvoiceLines.lineTotal}), 0)::text`,
    })
    .from(salesInvoiceLines)
    .innerJoin(salesInvoices, eq(salesInvoiceLines.invoiceId, salesInvoices.id))
    .innerJoin(products, eq(salesInvoiceLines.productId, products.id))
    .where(and(...invConditions))
    .groupBy(salesInvoiceLines.productId, products.sku, products.name)
    .orderBy(desc(sql`SUM(${salesInvoiceLines.lineTotal})`))
    .limit(8);

  // Branch Comparison Breakdown
  const bizBranches = await db
    .select({ id: branches.id, code: branches.code, name: branches.name, branchType: branches.branchType })
    .from(branches)
    .where(and(eq(branches.businessId, params.businessId), isNull(branches.deletedAt)));

  const bizWarehouses = await db
    .select({ id: warehouses.id, branchId: warehouses.branchId })
    .from(warehouses)
    .where(and(eq(warehouses.businessId, params.businessId), isNull(warehouses.deletedAt)));

  const branchPerf = bizBranches.map((br) => {
    let brRev = new Decimal(0);
    let brExp = new Decimal(0);
    let brInvCount = 0;
    for (const inv of invoiceRows) {
      if (inv.branchId === br.id) {
        brRev = brRev.plus(inv.totalAmount || 0);
        brInvCount++;
      }
    }
    for (const ex of expenseRows) {
      if (ex.branchId === br.id && (ex.status === 'APPROVED' || ex.status === 'PAID')) {
        brExp = brExp.plus(ex.totalAmount || 0);
      }
    }
    const whCount = bizWarehouses.filter((w) => w.branchId === br.id).length;
    return {
      branchId: br.id,
      code: br.code,
      name: br.name,
      branchType: br.branchType,
      warehouses: whCount,
      invoiceCount: brInvCount,
      revenue: brRev.toFixed(2),
      expenses: brExp.toFixed(2),
      netContribution: brRev.minus(brExp).toFixed(2),
    };
  });

  // Operational & HR Snapshot
  const [empCount] = await db
    .select({ count: sql<number>`COUNT(*) FILTER (WHERE ${employees.status} = 'ACTIVE')::int` })
    .from(employees)
    .where(eq(employees.businessId, params.businessId));

  const [assetAgg] = await db
    .select({
      count: sql<number>`COUNT(*) FILTER (WHERE ${fixedAssets.status} = 'ACTIVE')::int`,
      nbv: sql<string>`COALESCE(SUM(CASE WHEN ${fixedAssets.status} = 'ACTIVE' THEN ${fixedAssets.netBookValue} ELSE 0 END), 0)::text`,
    })
    .from(fixedAssets)
    .where(eq(fixedAssets.businessId, params.businessId));

  const [projStats] = await db
    .select({
      active: sql<number>`COUNT(*) FILTER (WHERE ${projects.status} IN ('PLANNING', 'ACTIVE'))::int`,
    })
    .from(projects)
    .where(eq(projects.businessId, params.businessId));

  const [taskStats] = await db
    .select({
      open: sql<number>`COUNT(*) FILTER (WHERE ${tasks.status} <> 'DONE')::int`,
    })
    .from(tasks)
    .where(eq(tasks.businessId, params.businessId));

  const [apprStats] = await db
    .select({
      pending: sql<number>`COUNT(*) FILTER (WHERE ${approvalRequests.status} = 'PENDING')::int`,
    })
    .from(approvalRequests)
    .where(eq(approvalRequests.businessId, params.businessId));

  const [poStats] = await db
    .select({
      open: sql<number>`COUNT(*) FILTER (WHERE ${purchaseOrders.status} IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_RECEIVED'))::int`,
    })
    .from(purchaseOrders)
    .where(eq(purchaseOrders.businessId, params.businessId));

  const [cashAgg] = await db
    .select({
      accountsCount: sql<number>`COUNT(*) FILTER (WHERE ${bankAccounts.isActive} = true)::int`,
    })
    .from(bankAccounts)
    .where(eq(bankAccounts.businessId, params.businessId));

  const monthlySeries = Array.from(monthlyMap.values())
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((m) => ({
      month: m.month,
      revenue: Number(m.revenue.toFixed(2)),
      cogs: Number(m.cogs.toFixed(2)),
      expenses: Number(m.expenses.toFixed(2)),
      purchases: Number(m.purchases.toFixed(2)),
    }));

  return {
    currency: biz.baseCurrency,
    days: safeDays,
    branchId: params.branchId ?? null,
    kpis: {
      totalRevenue: totalRevenue.toFixed(2),
      salesRevenue: salesRevenue.toFixed(2),
      posRevenue: posRevenue.toFixed(2),
      onlineRevenue: onlineRevenue.toFixed(2),
      cogsTotal: cogsTotal.toFixed(2),
      grossProfit: grossProfit.toFixed(2),
      grossMarginPct,
      expenseTotal: expenseTotal.toFixed(2),
      payrollGrossTotal: payrollGrossTotal.toFixed(2),
      purchasesTotal: purchasesTotal.toFixed(2),
      netOperatingProfit: netOperatingProfit.toFixed(2),
      vatOutput: vatOutput.toFixed(2),
      arBalance: arBalance.toFixed(2),
      overdueArCount,
      apBalance: apBalance.toFixed(2),
      overdueApCount,
      inventoryValuation: inventoryValuation.toFixed(2),
      lowStockCount,
      activeEmployees: empCount?.count ?? 0,
      activeAssetsCount: assetAgg?.count ?? 0,
      assetsNetBookValue: new Decimal(assetAgg?.nbv || 0).toFixed(2),
      activeProjects: projStats?.active ?? 0,
      openTasks: taskStats?.open ?? 0,
      pendingApprovals: apprStats?.pending ?? 0,
      openPurchaseOrders: poStats?.open ?? 0,
      activeBankAccounts: cashAgg?.accountsCount ?? 0,
    },
    monthlySeries,
    branchPerformance: branchPerf,
    topProducts: topProdRows.map((r) => ({
      sku: r.sku,
      name: r.name,
      qtySold: new Decimal(r.qtySold || 0).toFixed(2),
      revenue: new Decimal(r.revenue || 0).toFixed(2),
    })),
    lowStockItems,
  };
}

// =============================================================================
// 3. REAL AUTOMATED SECURITY & INTEGRITY AUDIT ENGINE
// =============================================================================

export interface SecurityFinding {
  key: string;
  category: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
  remediation: string;
}

export async function runSecurityAndIntegrityAudit(businessId: string): Promise<{
  overallStatus: 'PASS' | 'ATTENTION' | 'FAIL';
  checksTotal: number;
  checksPassed: number;
  checksWarn: number;
  checksFail: number;
  findings: SecurityFinding[];
  durationMs: number;
}> {
  const started = Date.now();
  const findings: SecurityFinding[] = [];

  // 1. Governance & Maker-Checker Settings
  const [settings] = await db
    .select()
    .from(businessSettings)
    .where(eq(businessSettings.businessId, businessId))
    .limit(1);

  findings.push({
    key: 'GOVERNANCE_MAKER_CHECKER',
    category: 'Internal Controls',
    title: 'Maker-Checker & Three-Way Match Enforcement',
    status:
      settings && settings.enforceMakerChecker && settings.requireThreeWayMatching
        ? 'PASS'
        : 'WARN',
    detail: settings
      ? `Maker-checker=${settings.enforceMakerChecker}, Three-way match=${settings.requireThreeWayMatching}, Negative stock allowed=${settings.allowNegativeStock}.`
      : 'Business settings row missing.',
    remediation: 'Enable Maker-Checker and Three-Way Matching in System Settings before production go-live.',
  });

  // 2. Negative Stock Prevention
  findings.push({
    key: 'INVENTORY_NEGATIVE_STOCK',
    category: 'Inventory Controls',
    title: 'Negative Stock Protection',
    status: settings && !settings.allowNegativeStock ? 'PASS' : 'WARN',
    detail: settings?.allowNegativeStock
      ? 'Allow negative stock is currently enabled.'
      : 'Negative stock is blocked at database transaction level.',
    remediation: 'Disable Allow Negative Stock in System Settings to protect FIFO cost layer accuracy.',
  });

  // 3. Double-Entry General Ledger Balance Integrity
  const unbalancedEntries = await db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.businessId, businessId),
        sql`${journalEntries.totalDebit} <> ${journalEntries.totalCredit}`,
      ),
    );

  const lineMismatch = await db.execute(sql`
    SELECT je.id
    FROM journal_entries je
    LEFT JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
    WHERE je.business_id = ${businessId}
    GROUP BY je.id, je.total_debit, je.total_credit
    HAVING COALESCE(SUM(jel.debit), 0) <> je.total_debit OR COALESCE(SUM(jel.credit), 0) <> je.total_credit
  `);

  const glErrors = unbalancedEntries.length + lineMismatch.rows.length;
  findings.push({
    key: 'GL_DOUBLE_ENTRY_BALANCE',
    category: 'Accounting Integrity',
    title: 'Double-Entry Ledger Balance Verification',
    status: glErrors === 0 ? 'PASS' : 'FAIL',
    detail:
      glErrors === 0
        ? 'All posted journal headers and entry lines balance exactly (Debits = Credits).'
        : `Detected ${glErrors} unbalanced journal entries requiring investigation.`,
    remediation: 'Inspect flagged journal entries in Accounting & GL and post mirror corrections.',
  });

  // 4. Open Fiscal Period Coverage
  const openPeriods = await db
    .select({ id: accountingPeriods.id })
    .from(accountingPeriods)
    .where(and(eq(accountingPeriods.businessId, businessId), eq(accountingPeriods.status, 'OPEN')));

  findings.push({
    key: 'FISCAL_PERIOD_CONTROL',
    category: 'Accounting Integrity',
    title: 'Active Open Accounting Periods',
    status: openPeriods.length > 0 && openPeriods.length <= 12 ? 'PASS' : 'WARN',
    detail: `${openPeriods.length} open accounting period(s) currently active for posting.`,
    remediation: 'Ensure old fiscal periods are Closed/Locked in Fiscal Periods while keeping the active month Open.',
  });

  // 5. Failed Login Spike Detection (Last 24h)
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);
  const [deniedLogins] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(loginHistory)
    .where(and(eq(loginHistory.eventType, 'LOGIN_DENIED'), gte(loginHistory.createdAt, dayAgo)));

  findings.push({
    key: 'AUTH_LOGIN_FAILURES',
    category: 'Authentication',
    title: '24-Hour Unauthorized Sign-In Monitor',
    status: (deniedLogins?.count ?? 0) >= 10 ? 'WARN' : 'PASS',
    detail: `${deniedLogins?.count ?? 0} denied login event(s) recorded in the last 24 hours.`,
    remediation: 'Review Login History in Audit Logs if unexpected denied sign-in attempts appear.',
  });

  // 6. RBAC Assignments & Inactive User Hygiene
  const [roleStats] = await db
    .select({
      activeAssignments: sql<number>`COUNT(*) FILTER (WHERE ${userBusinessRoles.isActive} = true)::int`,
    })
    .from(userBusinessRoles)
    .where(eq(userBusinessRoles.businessId, businessId));

  findings.push({
    key: 'RBAC_BUSINESS_SCOPING',
    category: 'Access Control',
    title: 'Scoped Role Assignments',
    status: (roleStats?.activeAssignments ?? 0) > 0 ? 'PASS' : 'WARN',
    detail: `${roleStats?.activeAssignments ?? 0} active business-scoped role assignment(s) configured.`,
    remediation: 'Assign explicit branch/warehouse roles to all team members in Users & Roles.',
  });

  // 7. Outbound Webhook HTTPS & API Key Expiry Hygiene
  const keyRows = await db
    .select({ id: apiKeys.id, expiresAt: apiKeys.expiresAt, isActive: apiKeys.isActive })
    .from(apiKeys)
    .where(and(eq(apiKeys.businessId, businessId), eq(apiKeys.isActive, true)));

  const nonExpiringKeys = keyRows.filter((k) => !k.expiresAt).length;
  const whRows = await db
    .select({ id: webhooks.id, targetUrl: webhooks.targetUrl, isActive: webhooks.isActive })
    .from(webhooks)
    .where(and(eq(webhooks.businessId, businessId), eq(webhooks.isActive, true)));
  const plainHttpHooks = whRows.filter((w) => w.targetUrl.startsWith('http://')).length;

  findings.push({
    key: 'API_WEBHOOK_TRANSPORT',
    category: 'API & Integration Security',
    title: 'API Key Rotation & Webhook HTTPS Transport',
    status: plainHttpHooks > 0 ? 'WARN' : nonExpiringKeys > 0 ? 'WARN' : 'PASS',
    detail: `${keyRows.length} active API key(s) (${nonExpiringKeys} without expiry); ${whRows.length} active webhook(s) (${plainHttpHooks} using unencrypted http://).`,
    remediation: 'Use https:// endpoints for all production webhooks and set expiry dates on API keys.',
  });

  // 8. Integration Secret Completeness
  const liveConfigs = await db
    .select({
      providerCode: integrationConfigs.providerCode,
      envKeyName: integrationConfigs.envKeyName,
      mode: integrationConfigs.mode,
      isEnabled: integrationConfigs.isEnabled,
    })
    .from(integrationConfigs)
    .where(and(eq(integrationConfigs.businessId, businessId), eq(integrationConfigs.isEnabled, true)));

  const missingLiveSecrets = liveConfigs.filter(
    (c) => c.mode === 'LIVE' && (!c.envKeyName || !process.env[c.envKeyName]?.trim()),
  );

  findings.push({
    key: 'INTEGRATION_ENV_SECRETS',
    category: 'Secrets Hygiene',
    title: 'External Provider Secret Separation',
    status: missingLiveSecrets.length === 0 ? 'PASS' : 'FAIL',
    detail:
      missingLiveSecrets.length === 0
        ? `${liveConfigs.length} enabled connector(s) verified with environment-isolated secret handling.`
        : `${missingLiveSecrets.length} LIVE integration(s) missing server environment secrets: ${missingLiveSecrets.map((m) => m.envKeyName).join(', ')}.`,
    remediation: 'Keep LIVE integrations in SANDBOX or set their server secrets before enabling LIVE traffic.',
  });

  // 9. Cryptographic Signature Verification Status
  const sigRows = await db
    .select({
      verificationClass: documentSignatures.verificationClass,
    })
    .from(documentSignatures)
    .where(eq(documentSignatures.businessId, businessId));

  const failedCrypto = sigRows.filter((s) => s.verificationClass === 'CRYPTOGRAPHIC_VERIFICATION_FAILED').length;
  findings.push({
    key: 'DIGITAL_SIGNATURE_TRUST',
    category: 'Cryptographic Integrity',
    title: 'Digital Signature Verification Status',
    status: failedCrypto === 0 ? 'PASS' : 'FAIL',
    detail: `${sigRows.length} recorded signature(s); ${failedCrypto} failed cryptographic verification.`,
    remediation: 'Inspect any failed signature certificates in Approvals, Sign & Portals.',
  });

  // 10. Dual-Control Supplier Bank Change Backlog
  const [pendingBank] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(supplierBankChangeRequests)
    .where(
      and(
        eq(supplierBankChangeRequests.businessId, businessId),
        eq(supplierBankChangeRequests.status, 'PENDING_VERIFICATION'),
      ),
    );

  findings.push({
    key: 'SUPPLIER_BANK_DUAL_CONTROL',
    category: 'Fraud Prevention',
    title: 'Dual-Control Supplier Bank Change Queue',
    status: (pendingBank?.count ?? 0) > 0 ? 'WARN' : 'PASS',
    detail: `${pendingBank?.count ?? 0} unverified supplier bank change request(s) pending dual-control review.`,
    remediation: 'Verify callback authenticity in Approvals, Sign & Portals before authorizing bank changes.',
  });

  const checksTotal = findings.length;
  const checksPassed = findings.filter((f) => f.status === 'PASS').length;
  const checksWarn = findings.filter((f) => f.status === 'WARN').length;
  const checksFail = findings.filter((f) => f.status === 'FAIL').length;
  const overallStatus = checksFail > 0 ? 'FAIL' : checksWarn > 0 ? 'ATTENTION' : 'PASS';

  return {
    overallStatus,
    checksTotal,
    checksPassed,
    checksWarn,
    checksFail,
    findings,
    durationMs: Date.now() - started,
  };
}

// =============================================================================
// 4. REAL POSTGRESQL PERFORMANCE DIAGNOSTICS ENGINE
// =============================================================================

export async function measureDbPerformanceSnapshot() {
  const pingStart = Date.now();
  await db.execute(sql`SELECT 1 AS ok`);
  const dbLatencyMs = Math.max(1, Date.now() - pingStart);

  const connRes = await db.execute(sql`
    SELECT COUNT(*)::int AS active_connections
    FROM pg_stat_activity
    WHERE datname = current_database()
  `);
  const activeConnections = Number((connRes.rows[0] as { active_connections?: number })?.active_connections ?? 1);

  const tableCountRes = await db.execute(sql`
    SELECT COUNT(*)::int AS tbl_count
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
  `);
  const publicTableCount = Number((tableCountRes.rows[0] as { tbl_count?: number })?.tbl_count ?? 0);

  const dbSizeRes = await db.execute(sql`
    SELECT ROUND((pg_database_size(current_database())::numeric / (1024 * 1024)), 2)::text AS size_mb
  `);
  const databaseSizeMb = String((dbSizeRes.rows[0] as { size_mb?: string })?.size_mb ?? '0.00');

  const hitRes = await db.execute(sql`
    SELECT
      COALESCE(SUM(heap_blks_hit), 0)::bigint AS hits,
      COALESCE(SUM(heap_blks_read), 0)::bigint AS reads
    FROM pg_statio_user_tables
  `);
  const hits = Number((hitRes.rows[0] as { hits?: string | number })?.hits ?? 0);
  const reads = Number((hitRes.rows[0] as { reads?: string | number })?.reads ?? 0);
  const indexHitRatio =
    hits + reads > 0 ? new Decimal(hits).div(hits + reads).mul(100).toDecimalPlaces(2).toFixed(2) : '100.00';

  const statsRes = await db.execute(sql`
    SELECT
      relname AS table_name,
      COALESCE(n_live_tup, 0)::int AS row_estimate,
      COALESCE(seq_scan, 0)::int AS seq_scan,
      COALESCE(idx_scan, 0)::int AS idx_scan
    FROM pg_stat_user_tables
    ORDER BY n_live_tup DESC, relname ASC
    LIMIT 12
  `);

  const rowsSumRes = await db.execute(sql`
    SELECT COALESCE(SUM(n_live_tup), 0)::int AS total_rows
    FROM pg_stat_user_tables
  `);
  const totalRowsEstimate = Number((rowsSumRes.rows[0] as { total_rows?: number })?.total_rows ?? 0);

  const topTables = statsRes.rows.map((r) => {
    const row = r as { table_name?: string; row_estimate?: number; seq_scan?: number; idx_scan?: number };
    return {
      tableName: String(row.table_name ?? ''),
      rowEstimate: Number(row.row_estimate ?? 0),
      seqScan: Number(row.seq_scan ?? 0),
      idxScan: Number(row.idx_scan ?? 0),
    };
  });

  return {
    dbLatencyMs,
    activeConnections,
    publicTableCount,
    totalRowsEstimate,
    indexHitRatio,
    metricsJson: {
      topTables,
      databaseSizeMb,
    },
  };
}

// =============================================================================
// 5. AUTHORITATIVE BUSINESS BACKUP EXPORT (EXCLUDES ALL SECRETS/HASHES)
// =============================================================================

export async function buildSafeBusinessBackupEnvelope(params: {
  businessId: string;
  backupCode: string;
  scope: 'BUSINESS_FULL' | 'ACCOUNTING_ONLY' | 'INVENTORY_MASTER';
}): Promise<BackupArchiveEnvelope> {
  const [biz] = await db
    .select()
    .from(businesses)
    .where(eq(businesses.id, params.businessId))
    .limit(1);

  if (!biz) throw new Phase10Error('Business not found.', 404);

  const data: Record<string, unknown[]> = {
    businesses: [biz],
  };

  if (params.scope === 'BUSINESS_FULL' || params.scope === 'ACCOUNTING_ONLY') {
    const [
      coaRows,
      taxRows,
      fyRows,
      periodRows,
      bankRows,
      jeRows,
      jelRows,
    ] = await Promise.all([
      db.select().from(chartOfAccounts).where(eq(chartOfAccounts.businessId, params.businessId)),
      db.select().from(taxCodes).where(eq(taxCodes.businessId, params.businessId)),
      db.select().from(fiscalYears).where(eq(fiscalYears.businessId, params.businessId)),
      db.select().from(accountingPeriods).where(eq(accountingPeriods.businessId, params.businessId)),
      db.select().from(bankAccounts).where(eq(bankAccounts.businessId, params.businessId)),
      db.select().from(journalEntries).where(eq(journalEntries.businessId, params.businessId)),
      db.select().from(journalEntryLines).where(eq(journalEntryLines.businessId, params.businessId)),
    ]);
    data['chart_of_accounts'] = coaRows;
    data['tax_codes'] = taxRows;
    data['fiscal_years'] = fyRows;
    data['accounting_periods'] = periodRows;
    data['bank_accounts'] = bankRows;
    data['journal_entries'] = jeRows;
    data['journal_entry_lines'] = jelRows;
  }

  if (params.scope === 'BUSINESS_FULL' || params.scope === 'INVENTORY_MASTER') {
    const [
      branchRows,
      whRows,
      deptRows,
      contactRows,
      productRows,
      stockRows,
    ] = await Promise.all([
      db.select().from(branches).where(eq(branches.businessId, params.businessId)),
      db.select().from(warehouses).where(eq(warehouses.businessId, params.businessId)),
      db.select().from(departments).where(eq(departments.businessId, params.businessId)),
      db.select().from(contacts).where(eq(contacts.businessId, params.businessId)),
      db.select().from(products).where(eq(products.businessId, params.businessId)),
      db.select().from(stockBalances).where(eq(stockBalances.businessId, params.businessId)),
    ]);
    data['branches'] = branchRows;
    data['warehouses'] = whRows;
    data['departments'] = deptRows;
    data['contacts'] = contactRows;
    data['products'] = productRows;
    data['stock_balances'] = stockRows;
  }

  if (params.scope === 'BUSINESS_FULL') {
    const [
      settingsRows,
      sInvRows,
      pInvRows,
      empRows,
      assetRows,
    ] = await Promise.all([
      db.select().from(businessSettings).where(eq(businessSettings.businessId, params.businessId)),
      db.select().from(salesInvoices).where(eq(salesInvoices.businessId, params.businessId)),
      db.select().from(supplierInvoices).where(eq(supplierInvoices.businessId, params.businessId)),
      db.select().from(employees).where(eq(employees.businessId, params.businessId)),
      db.select().from(fixedAssets).where(eq(fixedAssets.businessId, params.businessId)),
    ]);
    data['business_settings'] = settingsRows;
    data['sales_invoices'] = sInvRows;
    data['supplier_invoices'] = pInvRows;
    data['employees'] = empRows;
    data['fixed_assets'] = assetRows;
  }

  const envelopeBase: BackupArchiveEnvelope = {
    format: 'MUTAMARK_ERP_BACKUP_V1',
    backupCode: params.backupCode,
    scope: params.scope,
    businessId: biz.id,
    businessCode: biz.code,
    exportedAt: new Date().toISOString(),
    data,
  };

  const { sha256 } = computePayloadChecksum(envelopeBase);
  return {
    ...envelopeBase,
    checksumSha256: sha256,
  };
}

// =============================================================================
// 6. PRODUCTION READINESS CHECKLIST
// =============================================================================

export async function computeProductionReadiness(businessId: string) {
  const [biz] = await db
    .select({
      id: businesses.id,
      tradingName: businesses.tradingName,
      tinNumber: businesses.tinNumber,
      baseCurrency: businesses.baseCurrency,
      timezone: businesses.timezone,
    })
    .from(businesses)
    .where(eq(businesses.id, businessId))
    .limit(1);

  if (!biz) throw new Phase10Error('Business not found.', 404);

  const [latestAudit] = await db
    .select()
    .from(securityAuditRuns)
    .where(eq(securityAuditRuns.businessId, businessId))
    .orderBy(desc(securityAuditRuns.createdAt))
    .limit(1);

  const [latestBackup] = await db
    .select()
    .from(backupVerifications)
    .where(eq(backupVerifications.businessId, businessId))
    .orderBy(desc(backupVerifications.createdAt))
    .limit(1);

  const [latestPerf] = await db
    .select()
    .from(performanceBenchmarks)
    .where(eq(performanceBenchmarks.businessId, businessId))
    .orderBy(desc(performanceBenchmarks.createdAt))
    .limit(1);

  const [coaCount] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.businessId, businessId));

  const [vat18] = await db
    .select({ id: taxCodes.id })
    .from(taxCodes)
    .where(and(eq(taxCodes.businessId, businessId), eq(taxCodes.code, 'VAT18'), eq(taxCodes.isActive, true)))
    .limit(1);

  const [activeUsersCount] = await db
    .select({ count: sql<number>`COUNT(*) FILTER (WHERE ${users.status} = 'ACTIVE')::int` })
    .from(users);

  const publicDir = path.resolve(process.cwd(), 'public');
  const pwaManifestOk = fs.existsSync(path.join(publicDir, 'manifest.webmanifest'));
  const pwaSwOk = fs.existsSync(path.join(publicDir, 'sw.js'));
  const appUrlConfigured = Boolean(process.env['APP_URL'] && process.env['APP_URL'] !== 'MY_APP_URL');

  const items: Array<{
    key: string;
    domain: string;
    title: string;
    ready: boolean;
    status: 'READY' | 'ACTION_NEEDED';
    detail: string;
  }> = [
    {
      key: 'POSTGRES_SCHEMA',
      domain: 'Database',
      title: 'PostgreSQL Multi-Phase Schema & Chart of Accounts',
      ready: (coaCount?.count ?? 0) >= 10,
      status: (coaCount?.count ?? 0) >= 10 ? 'READY' : 'ACTION_NEEDED',
      detail: `${coaCount?.count ?? 0} Chart of Accounts ledger account(s) provisioned for ${biz.tradingName}.`,
    },
    {
      key: 'TAX_LOCALIZATION',
      domain: 'Localization',
      title: 'Tanzania Fiscal & Tax Compliance',
      ready: Boolean(vat18) && biz.baseCurrency === 'TZS',
      status: Boolean(vat18) && biz.baseCurrency === 'TZS' ? 'READY' : 'ACTION_NEEDED',
      detail: `Currency ${biz.baseCurrency}, Timezone ${biz.timezone}, VAT18 active=${Boolean(vat18)}${biz.tinNumber ? `, TIN ${biz.tinNumber}` : ' (TIN optional/not set)'}.`,
    },
    {
      key: 'AUTH_RBAC',
      domain: 'Identity',
      title: 'Firebase Authentication & PostgreSQL RBAC',
      ready: (activeUsersCount?.count ?? 0) >= 1,
      status: (activeUsersCount?.count ?? 0) >= 1 ? 'READY' : 'ACTION_NEEDED',
      detail: `${activeUsersCount?.count ?? 0} active authenticated ERP user account(s).`,
    },
    {
      key: 'SECURITY_AUDIT',
      domain: 'Security',
      title: 'Latest Security & Ledger Integrity Audit',
      ready: Boolean(latestAudit && latestAudit.checksFail === 0),
      status: latestAudit && latestAudit.checksFail === 0 ? 'READY' : 'ACTION_NEEDED',
      detail: latestAudit
        ? `${latestAudit.auditNumber}: ${latestAudit.overallStatus} (${latestAudit.checksPassed}/${latestAudit.checksTotal} passed, ${latestAudit.checksFail} failed).`
        : 'No security audit run recorded yet — run one in the Security Audit tab.',
    },
    {
      key: 'BACKUP_RESTORE',
      domain: 'Resilience',
      title: 'Backup Export & Checksum Restore Verification',
      ready: Boolean(latestBackup && (latestBackup.status === 'RESTORE_TEST_PASSED' || latestBackup.status === 'VERIFIED')),
      status:
        latestBackup && (latestBackup.status === 'RESTORE_TEST_PASSED' || latestBackup.status === 'VERIFIED')
          ? 'READY'
          : 'ACTION_NEEDED',
      detail: latestBackup
        ? `${latestBackup.backupCode}: ${latestBackup.status} (${latestBackup.recordCount} records, SHA-256 ${latestBackup.checksumSha256.slice(0, 12)}...).`
        : 'Export and verify a business backup archive in the Backup & Restore tab.',
    },
    {
      key: 'DB_PERFORMANCE',
      domain: 'Performance',
      title: 'PostgreSQL Latency & Cache Hit Benchmark',
      ready: Boolean(latestPerf && latestPerf.dbLatencyMs < 500),
      status: latestPerf && latestPerf.dbLatencyMs < 500 ? 'READY' : 'ACTION_NEEDED',
      detail: latestPerf
        ? `Measured ${latestPerf.dbLatencyMs}ms query ping, ${latestPerf.indexHitRatio}% cache hit ratio across ${latestPerf.publicTableCount} tables.`
        : 'Run a performance diagnostic snapshot in the Performance tab.',
    },
    {
      key: 'PWA_ASSETS',
      domain: 'Frontend & PWA',
      title: 'PWA Manifest & Offline Service Worker',
      ready: pwaManifestOk && pwaSwOk,
      status: pwaManifestOk && pwaSwOk ? 'READY' : 'ACTION_NEEDED',
      detail: `manifest.webmanifest=${pwaManifestOk}, sw.js=${pwaSwOk}, APP_URL configured=${appUrlConfigured}.`,
    },
  ];

  const readyCount = items.filter((i) => i.ready).length;
  return {
    businessName: biz.tradingName,
    nodeEnv: process.env['NODE_ENV'] || 'development',
    readyCount,
    totalCount: items.length,
    items,
  };
}
