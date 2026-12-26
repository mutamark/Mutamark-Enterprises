import { db } from '../../db/index.ts';
import { brands, customerGroups, pricingGroups, productCategories, unitsOfMeasure } from '../../db/schema.ts';
import { ensureBusinessAccountingDefaults } from './accounting-engine.ts';
import type { DbTx } from './sequence.ts';

const DEFAULT_UOMS = [
  { code: 'PCS', name: 'Pieces', allowDecimal: false },
  { code: 'BOX', name: 'Box', allowDecimal: false },
  { code: 'CTN', name: 'Carton', allowDecimal: false },
  { code: 'PKT', name: 'Packet', allowDecimal: false },
  { code: 'SET', name: 'Set', allowDecimal: false },
  { code: 'BAG', name: 'Bag', allowDecimal: false },
  { code: 'KG', name: 'Kilogram', allowDecimal: true },
  { code: 'LTR', name: 'Litre', allowDecimal: true },
  { code: 'MTR', name: 'Metre', allowDecimal: true },
  { code: 'HR', name: 'Hour (Service)', allowDecimal: true },
];

const DEFAULT_CUSTOMER_GROUPS = [
  { code: 'RETAIL', name: 'Retail Customers', discountPercent: '0.0000', description: 'Walk-in and individual retail buyers' },
  { code: 'WHOLESALE', name: 'Wholesale Buyers', discountPercent: '5.0000', description: 'Bulk trade resellers and distributors' },
  { code: 'CORPORATE', name: 'Corporate Accounts', discountPercent: '0.0000', description: 'B2B contract clients with credit terms' },
];

const DEFAULT_PRICING_GROUPS = [
  { code: 'STANDARD', name: 'Standard Retail Price', description: 'Default selling price tier' },
  { code: 'WHOLESALE', name: 'Wholesale Price', description: 'Trade and bulk buyers' },
];

const DEFAULT_CATEGORIES = [
  { code: 'GENERAL', name: 'General Merchandise', description: 'Default product category' },
  { code: 'SERVICES', name: 'Services', description: 'Non-inventory billable services' },
];

const ensuredBusinesses = new Set<string>();

export async function ensureBusinessPhase2Defaults(businessId: string): Promise<void> {
  if (ensuredBusinesses.has(businessId)) return;

  await db.transaction(async (tx) => {
    await ensureBusinessPhase2DefaultsTx(tx, businessId);
  });

  ensuredBusinesses.add(businessId);
}

export async function ensureBusinessPhase2DefaultsTx(tx: DbTx, businessId: string): Promise<void> {
  await tx
    .insert(unitsOfMeasure)
    .values(DEFAULT_UOMS.map((u) => ({ businessId, ...u })))
    .onConflictDoNothing();

  await tx
    .insert(customerGroups)
    .values(DEFAULT_CUSTOMER_GROUPS.map((g) => ({ businessId, ...g })))
    .onConflictDoNothing();

  await tx
    .insert(pricingGroups)
    .values(DEFAULT_PRICING_GROUPS.map((g) => ({ businessId, ...g })))
    .onConflictDoNothing();

  await tx
    .insert(productCategories)
    .values(DEFAULT_CATEGORIES.map((c) => ({ businessId, ...c })))
    .onConflictDoNothing();

  await tx
    .insert(brands)
    .values([{ businessId, code: 'GENERIC', name: 'Generic / Unbranded', description: 'Default brand entry' }])
    .onConflictDoNothing();

  await ensureBusinessAccountingDefaults(tx, businessId);
}
