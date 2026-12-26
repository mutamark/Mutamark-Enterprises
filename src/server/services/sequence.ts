import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documentSequences } from '../../db/schema.ts';

export type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type SequenceOptions = {
  padding?: number;
  includeYear?: boolean;
  resetFrequency?: 'NEVER' | 'YEARLY' | 'MONTHLY';
};

type SequenceRow = {
  id: string;
  prefix: string;
  suffix: string;
  padding: number;
  next_number: number;
  include_year: boolean;
  reset_frequency?: string;
};

export function formatSequenceNumber(
  row: { prefix: string; suffix: string; padding: number; includeYear: boolean },
  num: number,
): string {
  const yearPart = row.includeYear ? `${new Date().getUTCFullYear()}-` : '';
  const numPart = String(num).padStart(Number(row.padding), '0');
  return `${row.prefix}${yearPart}${numPart}${row.suffix}`;
}

/**
 * Generates a gap-safe sequential document number inside an active DB transaction
 * using row-level locking on document_sequences.
 */
export async function nextDocumentNumber(
  tx: DbTx,
  businessId: string,
  documentType: string,
  fallbackPrefix: string,
  fallbackLabel: string,
  options?: SequenceOptions,
): Promise<string> {
  // Ensure sequence row exists
  const existing = await tx.execute(
    sql`SELECT id, prefix, suffix, padding, next_number, include_year FROM document_sequences WHERE business_id = ${businessId} AND document_type = ${documentType} FOR UPDATE`,
  );

  let row = existing.rows[0] as SequenceRow | undefined;

  if (!row) {
    const [inserted] = await tx
      .insert(documentSequences)
      .values({
        businessId,
        documentType,
        label: fallbackLabel,
        prefix: fallbackPrefix,
        suffix: '',
        padding: options?.padding ?? 6,
        nextNumber: 1,
        includeYear: options?.includeYear ?? true,
        resetFrequency: options?.resetFrequency ?? 'YEARLY',
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      row = {
        id: inserted.id,
        prefix: inserted.prefix,
        suffix: inserted.suffix,
        padding: inserted.padding,
        next_number: inserted.nextNumber,
        include_year: inserted.includeYear,
      };
    } else {
      const retry = await tx.execute(
        sql`SELECT id, prefix, suffix, padding, next_number, include_year FROM document_sequences WHERE business_id = ${businessId} AND document_type = ${documentType} FOR UPDATE`,
      );
      row = retry.rows[0] as SequenceRow | undefined;
    }
  }

  if (!row) {
    throw new Error(`Unable to allocate document sequence for ${documentType}.`);
  }

  const currentNumber = Number(row.next_number);
  await tx
    .update(documentSequences)
    .set({ nextNumber: currentNumber + 1, updatedAt: new Date() })
    .where(and(eq(documentSequences.id, row.id), eq(documentSequences.businessId, businessId)));

  return formatSequenceNumber(
    { prefix: row.prefix, suffix: row.suffix, padding: Number(row.padding), includeYear: row.include_year },
    currentNumber,
  );
}

/**
 * Allocates the next sequential master-data code while skipping any values
 * that were manually entered earlier.
 */
export async function nextUniqueMasterCode(
  tx: DbTx,
  businessId: string,
  documentType: string,
  fallbackPrefix: string,
  fallbackLabel: string,
  options: SequenceOptions,
  isTaken: (candidate: string) => Promise<boolean>,
): Promise<string> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const candidate = await nextDocumentNumber(tx, businessId, documentType, fallbackPrefix, fallbackLabel, options);
    const taken = await isTaken(candidate);
    if (!taken) return candidate;
  }
  throw new Error(`Unable to find an unused code for ${documentType}.`);
}

/**
 * Read-only preview of the next code in a sequence without incrementing it.
 * Ensures the sequence row exists for the business so admins can inspect/configure it.
 */
export async function peekDocumentNumber(
  businessId: string,
  documentType: string,
  fallbackPrefix: string,
  fallbackLabel: string,
  options?: SequenceOptions,
  isTaken?: (candidate: string) => Promise<boolean>,
): Promise<{ code: string; sequence: typeof documentSequences.$inferSelect }> {
  let [seq] = await db
    .select()
    .from(documentSequences)
    .where(and(eq(documentSequences.businessId, businessId), eq(documentSequences.documentType, documentType)))
    .limit(1);

  if (!seq) {
    const [inserted] = await db
      .insert(documentSequences)
      .values({
        businessId,
        documentType,
        label: fallbackLabel,
        prefix: fallbackPrefix,
        suffix: '',
        padding: options?.padding ?? 6,
        nextNumber: 1,
        includeYear: options?.includeYear ?? true,
        resetFrequency: options?.resetFrequency ?? 'YEARLY',
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      seq = inserted;
    } else {
      [seq] = await db
        .select()
        .from(documentSequences)
        .where(and(eq(documentSequences.businessId, businessId), eq(documentSequences.documentType, documentType)))
        .limit(1);
    }
  }

  if (!seq) {
    throw new Error(`Sequence ${documentType} is unavailable.`);
  }

  let candidateNum = Number(seq.nextNumber);
  let code = formatSequenceNumber(seq, candidateNum);
  if (isTaken) {
    for (let i = 0; i < 500; i += 1) {
      if (!(await isTaken(code))) break;
      candidateNum += 1;
      code = formatSequenceNumber(seq, candidateNum);
    }
  }

  return { code, sequence: seq };
}

