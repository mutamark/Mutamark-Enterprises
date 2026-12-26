import Decimal from 'decimal.js';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  assetCategories,
  assetDepreciationSchedules,
  assetTransfers,
  chartOfAccounts,
  documentFolders,
  fixedAssets,
  projectFinancials,
  projects,
} from '../../db/schema.ts';
import { writeAuditLog } from '../audit.ts';
import { ensureBusinessAccountingDefaults, postJournalEntry } from './accounting-engine.ts';
import { nextDocumentNumber, type DbTx } from './sequence.ts';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export class Phase7Error extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Pure Decimal monthly depreciation calculator (Straight-Line or Declining Balance).
 * Caps output so net book value never falls below salvage value.
 */
export function calcMonthlyDepreciation(input: {
  method: string;
  purchaseCost: string | number;
  salvageValue: string | number;
  accumulatedDepreciation: string | number;
  usefulLifeMonths: number;
  annualRatePercent: string | number;
}): { depreciation: string; newAccumulated: string; newNbv: string } {
  const cost = new Decimal(input.purchaseCost || 0).toDecimalPlaces(4);
  const salvage = new Decimal(input.salvageValue || 0).toDecimalPlaces(4);
  const accum = new Decimal(input.accumulatedDepreciation || 0).toDecimalPlaces(4);
  const depreciableCap = Decimal.max(0, cost.minus(salvage));
  const remaining = Decimal.max(0, depreciableCap.minus(accum));
  const currentNbv = Decimal.max(salvage, cost.minus(accum));

  if (remaining.lte(0)) {
    return {
      depreciation: '0.0000',
      newAccumulated: accum.toFixed(4),
      newNbv: currentNbv.toFixed(4),
    };
  }

  let rawMonthly = new Decimal(0);
  if (input.method === 'DECLINING_BALANCE') {
    const rate = new Decimal(input.annualRatePercent || 0).div(100);
    rawMonthly = currentNbv.mul(rate).div(12);
  } else {
    const months = Math.max(1, Number(input.usefulLifeMonths || 1));
    rawMonthly = depreciableCap.div(months);
  }

  const dep = Decimal.min(remaining, rawMonthly.toDecimalPlaces(4));
  const newAccum = accum.plus(dep).toDecimalPlaces(4);
  const newNbv = cost.minus(newAccum).toDecimalPlaces(4);

  return {
    depreciation: dep.toFixed(4),
    newAccumulated: newAccum.toFixed(4),
    newNbv: newNbv.toFixed(4),
  };
}

const DEFAULT_GL_ACCOUNTS = [
  { code: '1500', name: 'Fixed Assets', accountType: 'ASSET', subType: 'FIXED_ASSET', normalBalance: 'DEBIT', description: 'Gross historical cost of capital assets.' },
  { code: '1510', name: 'Accumulated Depreciation', accountType: 'ASSET', subType: 'CONTRA_ASSET', normalBalance: 'CREDIT', description: 'Contra-asset cumulative depreciation balance.' },
  { code: '4200', name: 'Gain on Asset Disposal', accountType: 'REVENUE', subType: 'OTHER_INCOME', normalBalance: 'CREDIT', description: 'Gain realized on disposal of fixed assets above NBV.' },
  { code: '6300', name: 'Depreciation Expense', accountType: 'EXPENSE', subType: 'OPERATING', normalBalance: 'DEBIT', description: 'Periodic depreciation charge for fixed assets.' },
  { code: '6310', name: 'Loss on Asset Disposal', accountType: 'EXPENSE', subType: 'OPERATING', normalBalance: 'DEBIT', description: 'Loss realized on disposal or write-off below NBV.' },
];

const DEFAULT_ASSET_CATEGORIES = [
  { code: 'BUILDINGS', name: 'Buildings & Structures', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: 300, annualRatePercent: '4.0000', salvagePercent: '5.0000' },
  { code: 'MACHINERY', name: 'Plant & Machinery', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: 120, annualRatePercent: '12.5000', salvagePercent: '5.0000' },
  { code: 'VEHICLES', name: 'Motor Vehicles', depreciationMethod: 'DECLINING_BALANCE', usefulLifeMonths: 60, annualRatePercent: '25.0000', salvagePercent: '10.0000' },
  { code: 'IT_EQUIP', name: 'Computers & IT Equipment', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: 36, annualRatePercent: '33.3300', salvagePercent: '0.0000' },
  { code: 'FURNITURE', name: 'Furniture & Fixtures', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: 84, annualRatePercent: '12.5000', salvagePercent: '0.0000' },
];

const DEFAULT_DOCUMENT_FOLDERS = [
  { code: 'POLICIES', name: 'Policies & SOPs', accessScope: 'ALL_STAFF', description: 'Company policies, operating manuals, and guidelines.' },
  { code: 'CONTRACTS', name: 'Contracts & Legal', accessScope: 'MANAGEMENT', description: 'Supplier, customer, lease, and service agreements.' },
  { code: 'TAX', name: 'Tax & Compliance', accessScope: 'FINANCE', description: 'TRA filings, VAT receipts, licenses, and audit packs.' },
  { code: 'ASSETS', name: 'Fixed Assets & Deeds', accessScope: 'FINANCE', description: 'Title deeds, vehicle logbooks, and purchase warranties.' },
  { code: 'PROJECTS', name: 'Projects & Engineering', accessScope: 'ALL_STAFF', description: 'Proposals, BOQs, blueprints, and handover certificates.' },
  { code: 'GOVERNANCE', name: 'Board & Governance', accessScope: 'RESTRICTED', description: 'Board resolutions, registration certificates, and minutes.' },
];

async function getGlAccount(tx: DbTx, businessId: string, code: string) {
  const [acc] = await tx
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.businessId, businessId), eq(chartOfAccounts.code, code)))
    .limit(1);
  if (!acc) throw new Phase7Error(`Required GL account ${code} is missing.`, 409);
  return acc;
}

export async function ensurePhase7DefaultsTx(tx: DbTx, businessId: string): Promise<void> {
  await ensureBusinessAccountingDefaults(tx, businessId);

  for (const acc of DEFAULT_GL_ACCOUNTS) {
    await tx
      .insert(chartOfAccounts)
      .values({
        businessId,
        code: acc.code,
        name: acc.name,
        accountType: acc.accountType,
        subType: acc.subType,
        normalBalance: acc.normalBalance,
        isControlAccount: acc.code === '1500' || acc.code === '1510',
        isSystemAccount: true,
        isActive: true,
        description: acc.description,
      })
      .onConflictDoNothing();
  }

  const existingCats = await tx
    .select({ code: assetCategories.code })
    .from(assetCategories)
    .where(eq(assetCategories.businessId, businessId));
  if (existingCats.length === 0) {
    const assetAcc = await getGlAccount(tx, businessId, '1500');
    const accumAcc = await getGlAccount(tx, businessId, '1510');
    const depExpAcc = await getGlAccount(tx, businessId, '6300');
    await tx
      .insert(assetCategories)
      .values(
        DEFAULT_ASSET_CATEGORIES.map((c) => ({
          businessId,
          ...c,
          assetGlAccountId: assetAcc.id,
          accumulatedDepGlAccountId: accumAcc.id,
          depreciationExpGlAccountId: depExpAcc.id,
        })),
      )
      .onConflictDoNothing();
  }

  const existingFolders = await tx
    .select({ code: documentFolders.code })
    .from(documentFolders)
    .where(eq(documentFolders.businessId, businessId));
  if (existingFolders.length === 0) {
    await tx
      .insert(documentFolders)
      .values(DEFAULT_DOCUMENT_FOLDERS.map((f) => ({ businessId, ...f })))
      .onConflictDoNothing();
  }
}

export async function ensurePhase7Defaults(businessId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await ensurePhase7DefaultsTx(tx, businessId);
  });
}

export async function acquireFixedAsset(params: {
  businessId: string;
  categoryId: string;
  branchId?: string | null;
  departmentId?: string | null;
  custodianEmployeeId?: string | null;
  supplierContactId?: string | null;
  name: string;
  description?: string | null;
  serialNumber?: string | null;
  location?: string | null;
  purchaseDate: string;
  inServiceDate: string;
  purchaseCost: string | number;
  salvageValue?: string | number;
  warrantyExpiryDate?: string | null;
  creditGlAccountId?: string | null; // Optional: post acquisition JE Dr 1500 / Cr creditGlAccountId
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase7DefaultsTx(tx, params.businessId);

    const [cat] = await tx
      .select()
      .from(assetCategories)
      .where(and(eq(assetCategories.id, params.categoryId), eq(assetCategories.businessId, params.businessId)))
      .limit(1);
    if (!cat) throw new Phase7Error('Asset category not found.', 404);

    const cost = new Decimal(params.purchaseCost || 0).toDecimalPlaces(4);
    if (cost.lte(0)) throw new Phase7Error('Purchase cost must be greater than zero.', 400);

    const salvage =
      params.salvageValue !== undefined && params.salvageValue !== ''
        ? new Decimal(params.salvageValue).toDecimalPlaces(4)
        : cost.mul(new Decimal(cat.salvagePercent || 0).div(100)).toDecimalPlaces(4);
    if (salvage.lt(0) || salvage.gt(cost)) {
      throw new Phase7Error('Salvage value must be between 0 and purchase cost.', 400);
    }

    const assetCode = await nextDocumentNumber(tx, params.businessId, 'FIXED_ASSET', 'AST-', 'Fixed Asset', {
      padding: 4,
      includeYear: true,
      resetFrequency: 'YEARLY',
    });

    let acqJournalId: string | null = null;
    if (params.creditGlAccountId) {
      const assetAccId = cat.assetGlAccountId ?? (await getGlAccount(tx, params.businessId, '1500')).id;
      const [creditAcc] = await tx
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.id, params.creditGlAccountId), eq(chartOfAccounts.businessId, params.businessId)))
        .limit(1);
      if (!creditAcc) throw new Phase7Error('Selected funding/credit GL account not found.', 404);

      const je = await postJournalEntry(tx, {
        businessId: params.businessId,
        branchId: params.branchId ?? null,
        entryDate: params.purchaseDate,
        sourceModule: 'FIXED_ASSETS',
        sourceType: 'ASSET_ACQUISITION',
        reference: assetCode,
        description: `Fixed asset acquisition: ${assetCode} — ${params.name}`,
        idempotencyKey: `asset-acq-${params.businessId}-${assetCode}`,
        actorUserId: params.actorUserId,
        actorEmail: params.actorEmail,
        lines: [
          { accountId: assetAccId, description: `Capitalize ${assetCode} (${params.name})`, debit: cost, credit: 0 },
          { accountId: creditAcc.id, description: `Funding for ${assetCode}`, debit: 0, credit: cost },
        ],
      });
      acqJournalId = je.id;
    }

    const [created] = await tx
      .insert(fixedAssets)
      .values({
        businessId: params.businessId,
        categoryId: cat.id,
        branchId: params.branchId ?? null,
        departmentId: params.departmentId ?? null,
        custodianEmployeeId: params.custodianEmployeeId ?? null,
        supplierContactId: params.supplierContactId ?? null,
        assetCode,
        name: params.name,
        description: params.description ?? null,
        serialNumber: params.serialNumber ?? null,
        location: params.location ?? null,
        purchaseDate: params.purchaseDate,
        inServiceDate: params.inServiceDate,
        purchaseCost: cost.toFixed(4),
        salvageValue: salvage.toFixed(4),
        accumulatedDepreciation: '0.0000',
        netBookValue: cost.toFixed(4),
        usefulLifeMonths: cat.usefulLifeMonths,
        depreciationMethod: cat.depreciationMethod,
        warrantyExpiryDate: params.warrantyExpiryDate ?? null,
        status: 'ACTIVE',
        acquisitionJournalId: acqJournalId,
        createdBy: params.actorUserId,
      })
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'projects',
        entityType: 'fixed_asset',
        entityId: created.id,
        action: 'CREATE',
        summary: `Registered fixed asset ${assetCode} — ${params.name} (${cost.toFixed(2)})`,
        afterData: { assetCode, purchaseCost: cost.toFixed(4), acquisitionJournalId: acqJournalId },
      },
      tx,
    );

    return created;
  });
}

export async function runMonthlyDepreciation(params: {
  businessId: string;
  periodYear: number;
  periodMonth: number;
  depreciationDate: string;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase7DefaultsTx(tx, params.businessId);
    const accumAccDefault = await getGlAccount(tx, params.businessId, '1510');
    const expAccDefault = await getGlAccount(tx, params.businessId, '6300');

    const assets = await tx
      .select({
        asset: fixedAssets,
        catAnnualRate: assetCategories.annualRatePercent,
        catAccumAccId: assetCategories.accumulatedDepGlAccountId,
        catExpAccId: assetCategories.depreciationExpGlAccountId,
      })
      .from(fixedAssets)
      .innerJoin(assetCategories, eq(assetCategories.id, fixedAssets.categoryId))
      .where(and(eq(fixedAssets.businessId, params.businessId), eq(fixedAssets.status, 'ACTIVE')));

    let postedCount = 0;
    let totalDepreciation = new Decimal(0);
    const periodTag = `${params.periodYear}-${String(params.periodMonth).padStart(2, '0')}`;

    const journalLines: Array<{ accountId: string; description: string; debit: Decimal; credit: Decimal }> = [];
    const scheduleQueue: Array<{
      assetId: string;
      assetCode: string;
      amount: string;
      newAccumulated: string;
      newNbv: string;
    }> = [];

    for (const row of assets) {
      const a = row.asset;
      if (a.inServiceDate > params.depreciationDate) continue;

      const [already] = await tx
        .select({ id: assetDepreciationSchedules.id })
        .from(assetDepreciationSchedules)
        .where(
          and(
            eq(assetDepreciationSchedules.assetId, a.id),
            eq(assetDepreciationSchedules.periodYear, params.periodYear),
            eq(assetDepreciationSchedules.periodMonth, params.periodMonth),
          ),
        )
        .limit(1);
      if (already) continue;

      const calc = calcMonthlyDepreciation({
        method: a.depreciationMethod,
        purchaseCost: a.purchaseCost,
        salvageValue: a.salvageValue,
        accumulatedDepreciation: a.accumulatedDepreciation,
        usefulLifeMonths: a.usefulLifeMonths,
        annualRatePercent: row.catAnnualRate,
      });
      const depDec = new Decimal(calc.depreciation);
      if (depDec.lte(0)) continue;

      journalLines.push({
        accountId: row.catExpAccId ?? expAccDefault.id,
        description: `Depreciation ${periodTag}: ${a.assetCode}`,
        debit: depDec,
        credit: new Decimal(0),
      });
      journalLines.push({
        accountId: row.catAccumAccId ?? accumAccDefault.id,
        description: `Accum. dep. ${periodTag}: ${a.assetCode}`,
        debit: new Decimal(0),
        credit: depDec,
      });

      scheduleQueue.push({
        assetId: a.id,
        assetCode: a.assetCode,
        amount: calc.depreciation,
        newAccumulated: calc.newAccumulated,
        newNbv: calc.newNbv,
      });
      totalDepreciation = totalDepreciation.plus(depDec);
    }

    if (scheduleQueue.length === 0) {
      return { postedCount: 0, totalDepreciation: '0.0000', journalEntryId: null, periodTag };
    }

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: params.depreciationDate,
      sourceModule: 'FIXED_ASSETS',
      sourceType: 'DEPRECIATION_RUN',
      reference: `DEP-${periodTag}`,
      description: `Monthly fixed asset depreciation run for ${periodTag} (${scheduleQueue.length} assets)`,
      idempotencyKey: `asset-dep-${params.businessId}-${periodTag}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines: journalLines,
    });

    for (const s of scheduleQueue) {
      await tx.insert(assetDepreciationSchedules).values({
        businessId: params.businessId,
        assetId: s.assetId,
        periodYear: params.periodYear,
        periodMonth: params.periodMonth,
        depreciationDate: params.depreciationDate,
        amount: s.amount,
        accumulatedAfter: s.newAccumulated,
        nbvAfter: s.newNbv,
        journalEntryId: je.id,
        postedBy: params.actorUserId,
      });
      await tx
        .update(fixedAssets)
        .set({
          accumulatedDepreciation: s.newAccumulated,
          netBookValue: s.newNbv,
          updatedAt: new Date(),
        })
        .where(eq(fixedAssets.id, s.assetId));
      postedCount += 1;
    }

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'projects',
        entityType: 'depreciation_run',
        entityId: je.id,
        action: 'APPROVE',
        summary: `Posted depreciation for ${periodTag}: ${postedCount} asset(s), total ${totalDepreciation.toFixed(2)}`,
        afterData: { periodTag, postedCount, totalDepreciation: totalDepreciation.toFixed(4), journalEntryId: je.id },
      },
      tx,
    );

    return {
      postedCount,
      totalDepreciation: totalDepreciation.toFixed(4),
      journalEntryId: je.id,
      journalEntryNumber: je.entryNumber,
      periodTag,
    };
  });
}

export async function disposeFixedAsset(params: {
  businessId: string;
  assetId: string;
  disposalDate: string;
  proceeds: string | number;
  depositGlAccountId?: string | null;
  status: 'DISPOSED' | 'WRITTEN_OFF';
  notes?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    await ensurePhase7DefaultsTx(tx, params.businessId);
    const [assetRow] = await tx
      .select({ asset: fixedAssets, cat: assetCategories })
      .from(fixedAssets)
      .innerJoin(assetCategories, eq(assetCategories.id, fixedAssets.categoryId))
      .where(and(eq(fixedAssets.id, params.assetId), eq(fixedAssets.businessId, params.businessId)))
      .limit(1);
    if (!assetRow) throw new Phase7Error('Fixed asset not found.', 404);
    const a = assetRow.asset;
    if (a.status === 'DISPOSED' || a.status === 'WRITTEN_OFF') {
      throw new Phase7Error(`Asset ${a.assetCode} is already ${a.status}.`, 409);
    }

    const cost = new Decimal(a.purchaseCost);
    const accum = new Decimal(a.accumulatedDepreciation);
    const nbv = cost.minus(accum);
    const proceeds = params.status === 'WRITTEN_OFF' ? new Decimal(0) : new Decimal(params.proceeds || 0).toDecimalPlaces(4);
    if (proceeds.lt(0)) throw new Phase7Error('Disposal proceeds cannot be negative.', 400);

    const assetAccId = assetRow.cat.assetGlAccountId ?? (await getGlAccount(tx, params.businessId, '1500')).id;
    const accumAccId = assetRow.cat.accumulatedDepGlAccountId ?? (await getGlAccount(tx, params.businessId, '1510')).id;
    const gainAcc = await getGlAccount(tx, params.businessId, '4200');
    const lossAcc = await getGlAccount(tx, params.businessId, '6310');

    const lines: Array<{ accountId: string; description: string; debit: Decimal; credit: Decimal }> = [
      { accountId: assetAccId, description: `Remove gross cost of ${a.assetCode}`, debit: new Decimal(0), credit: cost },
    ];
    if (accum.gt(0)) {
      lines.push({
        accountId: accumAccId,
        description: `Clear accumulated depreciation for ${a.assetCode}`,
        debit: accum,
        credit: new Decimal(0),
      });
    }
    if (proceeds.gt(0)) {
      if (!params.depositGlAccountId) {
        throw new Phase7Error('Select a bank/cash GL account to receive disposal proceeds.', 400);
      }
      lines.push({
        accountId: params.depositGlAccountId,
        description: `Disposal proceeds for ${a.assetCode}`,
        debit: proceeds,
        credit: new Decimal(0),
      });
    }

    const gainOrLoss = proceeds.minus(nbv);
    if (gainOrLoss.gt(0)) {
      lines.push({
        accountId: gainAcc.id,
        description: `Gain on disposal of ${a.assetCode}`,
        debit: new Decimal(0),
        credit: gainOrLoss,
      });
    } else if (gainOrLoss.lt(0)) {
      lines.push({
        accountId: lossAcc.id,
        description: `Loss on disposal of ${a.assetCode}`,
        debit: gainOrLoss.abs(),
        credit: new Decimal(0),
      });
    }

    const je = await postJournalEntry(tx, {
      businessId: params.businessId,
      entryDate: params.disposalDate,
      sourceModule: 'FIXED_ASSETS',
      sourceType: 'ASSET_DISPOSAL',
      sourceId: a.id,
      reference: a.assetCode,
      description: `${params.status === 'WRITTEN_OFF' ? 'Write-off' : 'Disposal'} of ${a.assetCode} — ${a.name}`,
      idempotencyKey: `asset-disp-${a.id}`,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      lines,
    });

    const [updated] = await tx
      .update(fixedAssets)
      .set({
        status: params.status,
        disposalDate: params.disposalDate,
        disposalProceeds: proceeds.toFixed(4),
        disposalNotes: params.notes ?? null,
        disposalJournalId: je.id,
        netBookValue: '0.0000',
        updatedAt: new Date(),
      })
      .where(eq(fixedAssets.id, a.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'projects',
        entityType: 'fixed_asset',
        entityId: a.id,
        action: 'APPROVE',
        summary: `Marked ${a.assetCode} as ${params.status} (proceeds ${proceeds.toFixed(2)}, gain/loss ${gainOrLoss.toFixed(2)})`,
        afterData: { status: params.status, proceeds: proceeds.toFixed(4), gainOrLoss: gainOrLoss.toFixed(4), journalEntryId: je.id },
      },
      tx,
    );

    return { asset: updated, journalEntry: je, gainOrLoss: gainOrLoss.toFixed(4) };
  });
}

export async function transferFixedAsset(params: {
  businessId: string;
  assetId: string;
  transferDate: string;
  toBranchId?: string | null;
  toDepartmentId?: string | null;
  toCustodianId?: string | null;
  toLocation?: string | null;
  reason?: string | null;
  actorUserId: string;
  actorEmail: string;
}) {
  return db.transaction(async (tx) => {
    const [asset] = await tx
      .select()
      .from(fixedAssets)
      .where(and(eq(fixedAssets.id, params.assetId), eq(fixedAssets.businessId, params.businessId)))
      .limit(1);
    if (!asset) throw new Phase7Error('Fixed asset not found.', 404);

    const [transfer] = await tx
      .insert(assetTransfers)
      .values({
        businessId: params.businessId,
        assetId: asset.id,
        transferDate: params.transferDate,
        fromBranchId: asset.branchId,
        toBranchId: params.toBranchId ?? asset.branchId,
        fromDepartmentId: asset.departmentId,
        toDepartmentId: params.toDepartmentId ?? asset.departmentId,
        fromCustodianId: asset.custodianEmployeeId,
        toCustodianId: params.toCustodianId ?? asset.custodianEmployeeId,
        fromLocation: asset.location,
        toLocation: params.toLocation ?? asset.location,
        reason: params.reason ?? null,
        recordedBy: params.actorUserId,
      })
      .returning();

    const [updated] = await tx
      .update(fixedAssets)
      .set({
        branchId: params.toBranchId ?? asset.branchId,
        departmentId: params.toDepartmentId ?? asset.departmentId,
        custodianEmployeeId: params.toCustodianId ?? asset.custodianEmployeeId,
        location: params.toLocation ?? asset.location,
        updatedAt: new Date(),
      })
      .where(eq(fixedAssets.id, asset.id))
      .returning();

    await writeAuditLog(
      {
        businessId: params.businessId,
        userId: params.actorUserId,
        userEmail: params.actorEmail,
        module: 'projects',
        entityType: 'asset_transfer',
        entityId: transfer.id,
        action: 'CREATE',
        summary: `Transferred fixed asset ${asset.assetCode} to ${params.toLocation ?? 'new assignment'}`,
      },
      tx,
    );

    return { transfer, asset: updated };
  });
}

export async function recalculateProjectTotalsTx(tx: DbTx, businessId: string, projectId: string) {
  const rows = await tx
    .select({ entryType: projectFinancials.entryType, amount: projectFinancials.amount })
    .from(projectFinancials)
    .where(and(eq(projectFinancials.businessId, businessId), eq(projectFinancials.projectId, projectId)));

  let cost = new Decimal(0);
  let revenue = new Decimal(0);
  for (const r of rows) {
    if (r.entryType === 'REVENUE') revenue = revenue.plus(r.amount);
    else cost = cost.plus(r.amount);
  }

  await tx
    .update(projects)
    .set({
      actualCost: cost.toDecimalPlaces(4).toFixed(4),
      recognizedRevenue: revenue.toDecimalPlaces(4).toFixed(4),
      updatedAt: new Date(),
    })
    .where(eq(projects.id, projectId));
}
