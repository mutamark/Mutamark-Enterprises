export interface ExecutiveBiKpis {
  totalRevenue: string;
  salesRevenue: string;
  posRevenue: string;
  onlineRevenue: string;
  cogsTotal: string;
  grossProfit: string;
  grossMarginPct: string;
  expenseTotal: string;
  payrollGrossTotal: string;
  purchasesTotal: string;
  netOperatingProfit: string;
  vatOutput: string;
  arBalance: string;
  overdueArCount: number;
  apBalance: string;
  overdueApCount: number;
  inventoryValuation: string;
  lowStockCount: number;
  activeEmployees: number;
  activeAssetsCount: number;
  assetsNetBookValue: string;
  activeProjects: number;
  openTasks: number;
  pendingApprovals: number;
  openPurchaseOrders: number;
  activeBankAccounts: number;
}

export interface MonthlyBiPoint {
  month: string;
  revenue: number;
  cogs: number;
  expenses: number;
  purchases: number;
}

export interface BranchBiPerformance {
  branchId: string;
  code: string;
  name: string;
  branchType: string;
  warehouses: number;
  invoiceCount: number;
  revenue: string;
  expenses: string;
  netContribution: string;
}

export interface TopProductBiRow {
  sku: string;
  name: string;
  qtySold: string;
  revenue: string;
}

export interface LowStockBiRow {
  sku: string;
  name: string;
  qtyOnHand: string;
  reorderLevel: string;
}

export interface ExecutiveBiReport {
  currency: string;
  days: number;
  branchId: string | null;
  kpis: ExecutiveBiKpis;
  monthlySeries: MonthlyBiPoint[];
  branchPerformance: BranchBiPerformance[];
  topProducts: TopProductBiRow[];
  lowStockItems: LowStockBiRow[];
}

export interface BiSavedViewRow {
  id: string;
  businessId: string;
  name: string;
  reportType: 'EXECUTIVE_SUMMARY' | 'BRANCH_COMPARISON' | 'INVENTORY_RISK' | 'AR_AP_EXPOSURE';
  dateRangeDays: number;
  branchId: string | null;
  createdAt: string;
}

export interface SecurityFindingRow {
  key: string;
  category: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  detail: string;
  remediation: string;
}

export interface SecurityAuditRunRow {
  id: string;
  businessId: string;
  auditNumber: string;
  overallStatus: 'PASS' | 'ATTENTION' | 'FAIL';
  checksTotal: number;
  checksPassed: number;
  checksWarn: number;
  checksFail: number;
  findingsJson: SecurityFindingRow[];
  durationMs: number;
  runByEmail: string | null;
  createdAt: string;
}

export interface PerformanceBenchmarkRow {
  id: string;
  businessId: string;
  dbLatencyMs: number;
  activeConnections: number;
  publicTableCount: number;
  totalRowsEstimate: number;
  indexHitRatio: string;
  metricsJson: {
    topTables: Array<{
      tableName: string;
      rowEstimate: number;
      seqScan: number;
      idxScan: number;
    }>;
    databaseSizeMb: string;
  };
  createdAt: string;
}

export interface BackupVerificationRow {
  id: string;
  businessId: string;
  backupCode: string;
  scope: 'BUSINESS_FULL' | 'ACCOUNTING_ONLY' | 'INVENTORY_MASTER';
  tableCount: number;
  recordCount: number;
  payloadBytes: number;
  checksumSha256: string;
  status: 'VERIFIED' | 'RESTORE_TEST_PASSED' | 'FAILED';
  verifiedByEmail: string | null;
  verifiedAt: string;
  notes: string | null;
  createdAt: string;
}

export interface RestoreVerificationResult {
  valid: boolean;
  checksumMatch: boolean;
  computedSha256: string;
  declaredSha256: string | null;
  tableCount: number;
  recordCount: number;
  issues: string[];
}

export interface ProductionReadinessItem {
  key: string;
  domain: string;
  title: string;
  ready: boolean;
  status: 'READY' | 'ACTION_NEEDED';
  detail: string;
}

export interface ProductionReadinessPayload {
  businessName: string;
  nodeEnv: string;
  readyCount: number;
  totalCount: number;
  items: ProductionReadinessItem[];
}
