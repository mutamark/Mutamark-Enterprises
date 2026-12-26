export interface OpsSummary {
  activeAssets: number;
  totalNbv: string;
  openMaintenance: number;
  activeProjects: number;
  openTasks: number;
  openWarrantyClaims: number;
  activeDocuments: number;
}

export interface AssetCategoryItem {
  id: string;
  code: string;
  name: string;
  depreciationMethod: string;
  usefulLifeMonths: number;
  annualRatePercent: string;
  salvagePercent: string;
}

export interface FixedAssetItem {
  id: string;
  assetCode: string;
  name: string;
  description: string | null;
  serialNumber: string | null;
  location: string | null;
  purchaseDate: string;
  inServiceDate: string;
  purchaseCost: string;
  salvageValue: string;
  accumulatedDepreciation: string;
  netBookValue: string;
  usefulLifeMonths: number;
  depreciationMethod: string;
  warrantyExpiryDate: string | null;
  lastVerifiedDate: string | null;
  status: string;
  disposalDate: string | null;
  disposalProceeds: string | null;
  categoryId: string;
  categoryName: string;
  branchName: string | null;
  departmentName: string | null;
  custodianName: string | null;
}

export interface MaintenanceLogItem {
  id: string;
  assetId: string;
  assetCode: string;
  assetName: string;
  maintenanceType: string;
  scheduledDate: string;
  completedDate: string | null;
  vendorName: string | null;
  cost: string;
  status: string;
  notes: string | null;
  nextDueDate: string | null;
}

export interface ProjectItem {
  id: string;
  projectCode: string;
  name: string;
  clientName: string | null;
  managerName: string | null;
  startDate: string;
  endDate: string | null;
  budgetAmount: string;
  actualCost: string;
  recognizedRevenue: string;
  profit: string;
  budgetVariance: string;
  status: string;
  description: string | null;
}

export interface TaskItem {
  id: string;
  taskNumber: string;
  projectId: string | null;
  projectName: string | null;
  assigneeEmployeeId: string | null;
  assigneeName: string | null;
  dependsOnTaskId: string | null;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  dueDate: string | null;
  estimatedHours: string;
  actualHours: string;
}

export interface WarrantyRecordItem {
  id: string;
  warrantyNumber: string;
  itemName: string;
  productName: string | null;
  contactName: string | null;
  invoiceRef: string | null;
  serialNumber: string | null;
  startDate: string;
  endDate: string;
  coverageTerms: string | null;
  status: string;
}

export interface WarrantyClaimItem {
  id: string;
  warrantyId: string;
  warrantyNumber: string;
  itemName: string;
  claimNumber: string;
  claimDate: string;
  issueDescription: string;
  resolutionType: string | null;
  resolutionNotes: string | null;
  serviceCost: string;
  status: string;
}

export interface DocumentFolderItem {
  id: string;
  code: string;
  name: string;
  accessScope: string;
  description: string | null;
}

export interface RepositoryDocumentItem {
  id: string;
  documentNumber: string;
  folderId: string | null;
  folderName: string | null;
  category: string;
  title: string;
  tags: string | null;
  contentHtml: string;
  currentVersion: number;
  accessLevel: string;
  retentionYears: number;
  retentionUntil: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentVersionItem {
  id: string;
  versionNumber: number;
  fileName: string | null;
  fileReference: string | null;
  contentHtml: string;
  changeSummary: string | null;
  createdAt: string;
}

export interface SimpleOption {
  id: string;
  label: string;
}

export interface GlAccountOption {
  id: string;
  code: string;
  name: string;
  accountType: string;
}
