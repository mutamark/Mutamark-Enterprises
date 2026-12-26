/**
 * Shared deterministic SKU & EAN-13 barcode generators + RFC-4180 CSV parser
 * for Mutamark ERP Products & Services.
 */

const STOP_WORDS = new Set(['THE', 'AND', 'FOR', 'WITH', 'OF', 'IN', 'TO', 'A', 'AN', 'BY']);

function fnv1aHash(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function generateCodeFromName(name: string, maxLen = 10): string {
  const clean = name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (clean.length === 0) return 'ITEM';
  if (clean.length === 1) return clean[0].slice(0, maxLen);
  const combined = clean.map((w) => w.slice(0, 3)).join('');
  return combined.slice(0, maxLen);
}

export function generateSkuFromName(name: string, existingSkus?: Iterable<string>): string {
  const tokens = name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));

  let prefix: string;
  if (tokens.length === 0) {
    prefix = 'PRD';
  } else if (tokens.length === 1) {
    prefix = tokens[0].slice(0, 6);
  } else if (tokens.length === 2) {
    prefix = `${tokens[0].slice(0, 4)}-${tokens[1].slice(0, 4)}`;
  } else {
    prefix = `${tokens[0].slice(0, 3)}-${tokens[1].slice(0, 3)}-${tokens[2].slice(0, 4)}`;
  }

  prefix = prefix.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'PRD';
  const taken = new Set<string>();
  if (existingSkus) {
    for (const s of existingSkus) taken.add(s.toUpperCase());
  }

  for (let seq = 1; seq <= 9999; seq += 1) {
    const candidate = `${prefix}-${String(seq).padStart(3, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${prefix}-${Date.now().toString().slice(-4)}`;
}

/**
 * Computes standard GS1 EAN-13 check digit for a 12-digit numeric string.
 */
export function computeEan13CheckDigit(twelveDigits: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = Number(twelveDigits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const mod = sum % 10;
  return String(mod === 0 ? 0 : 10 - mod);
}

/**
 * Generates a valid 13-digit EAN-13 internal barcode (prefix 200) derived from item name.
 */
export function generateEan13Barcode(name: string, existingBarcodes?: Iterable<string>): string {
  const taken = new Set<string>();
  if (existingBarcodes) {
    for (const b of existingBarcodes) {
      if (b) taken.add(b.trim());
    }
  }

  const baseHash = fnv1aHash(name.trim().toLowerCase() || 'product');
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const mixed = ((baseHash + attempt * 7919) >>> 0) % 1_000_000_000;
    const body9 = String(mixed).padStart(9, '0');
    const twelve = `200${body9}`;
    const candidate = `${twelve}${computeEan13CheckDigit(twelve)}`;
    if (!taken.has(candidate)) return candidate;
  }
  const fallback = `200${String(Date.now()).slice(-9)}`;
  return `${fallback}${computeEan13CheckDigit(fallback)}`;
}

/**
 * Parses CSV text safely (supports quoted values, escaped quotes "", commas in fields, CRLF/LF).
 */
export function parseCsvText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, ''); // strip UTF-8 BOM
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

/**
 * Generates a collision-safe uppercase alphanumeric code derived from a name.
 */
export function generateUniqueCodeFromName(
  name: string,
  existingCodes?: Iterable<string>,
  maxLen = 16,
  fallback = 'ITEM',
): string {
  const taken = new Set<string>();
  if (existingCodes) {
    for (const c of existingCodes) taken.add(c.toUpperCase());
  }
  const base = generateCodeFromName(name, Math.max(2, maxLen - 4)) || fallback;
  if (!taken.has(base)) return base;
  for (let i = 1; i <= 999; i += 1) {
    const suffix = `-${String(i).padStart(2, '0')}`;
    const candidate = `${base.slice(0, maxLen - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, maxLen - 4)}${Date.now().toString().slice(-4)}`;
}

/**
 * Generates an UPPER_SNAKE_CASE code from a label (used for custom roles, etc.).
 */
export function generateUpperSnakeCode(
  name: string,
  existingCodes?: Iterable<string>,
  maxLen = 36,
): string {
  const taken = new Set<string>();
  if (existingCodes) {
    for (const c of existingCodes) taken.add(c.toUpperCase());
  }
  const clean = name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w))
    .join('_');

  const base = (clean || 'ROLE').slice(0, maxLen).replace(/_+$/, '') || 'ROLE';
  if (!taken.has(base)) return base;
  for (let i = 2; i <= 999; i += 1) {
    const suffix = `_${i}`;
    const candidate = `${base.slice(0, maxLen - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, maxLen - 4)}_${Date.now().toString().slice(-3)}`;
}

export const ACCOUNT_TYPE_RANGES: Record<string, { start: number; end: number }> = {
  ASSET: { start: 1000, end: 1999 },
  LIABILITY: { start: 2000, end: 2999 },
  EQUITY: { start: 3000, end: 3999 },
  REVENUE: { start: 4000, end: 4999 },
  COGS: { start: 5000, end: 5999 },
  EXPENSE: { start: 6000, end: 6999 },
};

/**
 * Suggests the next standard numeric account code in the account type series (stepping by 10).
 */
export function suggestNextAccountCode(accountType: string, existingCodes: Iterable<string>): string {
  const range = ACCOUNT_TYPE_RANGES[accountType] ?? ACCOUNT_TYPE_RANGES.EXPENSE;
  const taken = new Set<string>();
  let maxInRange = range.start - 10;

  for (const raw of existingCodes) {
    const code = raw.trim();
    taken.add(code.toUpperCase());
    if (/^\d{4}$/.test(code)) {
      const n = Number(code);
      if (n >= range.start && n <= range.end && n > maxInRange) {
        maxInRange = n;
      }
    }
  }

  let candidate = maxInRange < range.start ? range.start : Math.ceil((maxInRange + 1) / 10) * 10;
  while (candidate <= range.end && taken.has(String(candidate))) {
    candidate += 10;
  }
  if (candidate <= range.end) return String(candidate);

  for (let n = range.start; n <= range.end; n += 1) {
    if (!taken.has(String(n))) return String(n);
  }
  return String(range.end);
}

export const CONTACT_SEQUENCE_MAP = {
  CUSTOMER: { documentType: 'CUSTOMER', prefix: 'CUS-', label: 'Customer Contact', padding: 4 },
  SUPPLIER: { documentType: 'SUPPLIER', prefix: 'SUP-', label: 'Supplier Contact', padding: 4 },
  BOTH: { documentType: 'CONTACT_BOTH', prefix: 'PRT-', label: 'Customer & Supplier Contact', padding: 4 },
} as const;

