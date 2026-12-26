import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import JSZip from 'jszip';
import { sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';

// =============================================================================
// MUTAMARK ERP — COMPLETE CODE + POSTGRESQL DATABASE ZIP PACKAGER
// Combines the clean source codebase (excluding node_modules, dist, .env secrets)
// with full PostgreSQL DDL (schema.sql), dependency-ordered SQL seed/data
// (data.sql), structured JSON snapshot, SHA-256 manifest, and restore guide.
// =============================================================================

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.aistudio',
  'exports',
  'drizzle',
]);

const EXCLUDED_FILES = new Set(['.DS_Store']);

const REDACTED_COLUMNS: Record<string, Record<string, 'NULL' | 'PLACEHOLDER'>> = {
  user_credentials: {
    password_hash: 'PLACEHOLDER',
  },
  portal_accounts: {
    invite_token_hash: 'NULL',
  },
  api_keys: {
    key_hash: 'PLACEHOLDER',
  },
  webhooks: {
    signing_secret_hash: 'PLACEHOLDER',
    signing_secret_sealed: 'NULL',
  },
};

function isSafeSourceFile(relativePosixPath: string): boolean {
  const base = path.posix.basename(relativePosixPath);
  if (EXCLUDED_FILES.has(base)) return false;
  if (base.endsWith('.log') || base.endsWith('.zip')) return false;
  // Never package runtime .env files or local private key files; always allow .env.example
  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) return false;
  if (base.endsWith('.pem') || base.endsWith('.key')) return false;
  return true;
}

async function collectWorkspaceFiles(rootDir: string): Promise<Array<{ relPath: string; absPath: string }>> {
  const resolvedRoot = path.resolve(rootDir);
  const results: Array<{ relPath: string; absPath: string }> = [];

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absCandidate = path.resolve(currentDir, entry.name);
      // Path confinement check
      if (!absCandidate.startsWith(resolvedRoot + path.sep)) {
        continue;
      }

      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        await walk(absCandidate, relPath);
      } else if (entry.isFile()) {
        if (!isSafeSourceFile(relPath)) continue;
        results.push({ relPath, absPath: absCandidate });
      }
    }
  }

  await walk(resolvedRoot, '');
  return results;
}

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function formatSqlType(col: {
  data_type: string;
  udt_name: string;
  numeric_precision: number | null;
  numeric_scale: number | null;
  character_maximum_length: number | null;
}): string {
  if (col.data_type === 'ARRAY') {
    const elem = col.udt_name.startsWith('_') ? col.udt_name.slice(1) : 'text';
    return `${elem}[]`;
  }
  if (col.data_type === 'numeric' && col.numeric_precision !== null) {
    return col.numeric_scale !== null
      ? `numeric(${col.numeric_precision},${col.numeric_scale})`
      : `numeric(${col.numeric_precision})`;
  }
  if (col.character_maximum_length !== null && (col.data_type === 'character varying' || col.data_type === 'character')) {
    return `${col.data_type}(${col.character_maximum_length})`;
  }
  return col.data_type;
}

function escapeSqlString(val: string): string {
  // Strip NUL bytes which PostgreSQL text literals cannot contain
  const cleaned = val.replace(/\0/g, '');
  return `'${cleaned.replace(/'/g, "''")}'`;
}

function formatSqlLiteral(val: unknown, dataType: string, udtName: string): string {
  if (val === null || val === undefined) return 'NULL';

  if (dataType === 'ARRAY' || udtName.startsWith('_')) {
    const arr = Array.isArray(val) ? val : [];
    if (arr.length === 0) return `ARRAY[]::text[]`;
    return `ARRAY[${arr.map((v) => escapeSqlString(String(v ?? ''))).join(', ')}]::text[]`;
  }

  if (dataType === 'jsonb' || dataType === 'json') {
    const jsonText = typeof val === 'string' ? val : JSON.stringify(val);
    return `${escapeSqlString(jsonText)}::${dataType}`;
  }

  if (typeof val === 'boolean' || dataType === 'boolean') {
    return val ? 'TRUE' : 'FALSE';
  }

  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }

  if (val instanceof Date) {
    if (dataType === 'date') {
      return `${escapeSqlString(val.toISOString().slice(0, 10))}::date`;
    }
    return `${escapeSqlString(val.toISOString())}::timestamptz`;
  }

  if (dataType === 'numeric' && typeof val === 'string' && /^-?\d+(\.\d+)?$/.test(val)) {
    return val;
  }

  if (dataType === 'uuid') {
    return `${escapeSqlString(String(val))}::uuid`;
  }

  if (dataType === 'timestamp with time zone') {
    return `${escapeSqlString(String(val))}::timestamptz`;
  }

  if (dataType === 'date') {
    return `${escapeSqlString(String(val).slice(0, 10))}::date`;
  }

  return escapeSqlString(String(val));
}

function sanitizeRowForExport(
  tableName: string,
  row: Record<string, unknown>,
  redactedFieldsOut: Set<string>,
): Record<string, unknown> {
  const rules = REDACTED_COLUMNS[tableName];
  if (!rules) return row;

  const copy: Record<string, unknown> = { ...row };
  const rowId = typeof row['id'] === 'string' ? row['id'] : crypto.randomUUID();
  for (const [colName, mode] of Object.entries(rules)) {
    if (colName in copy) {
      redactedFieldsOut.add(`${tableName}.${colName}`);
      copy[colName] = mode === 'NULL' ? null : `REDACTED_ROTATE_AFTER_RESTORE_${rowId}`;
    }
  }
  return copy;
}

interface ColumnMeta {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
  column_default: string | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
  character_maximum_length: number | null;
  ordinal_position: number;
}

interface ConstraintMeta {
  table_name: string;
  constraint_name: string;
  contype: 'p' | 'u' | 'f' | 'c';
  definition: string;
  ref_table: string | null;
}

interface IndexMeta {
  tablename: string;
  indexname: string;
  indexdef: string;
}

function topologicalSortTables(tableNames: string[], fkEdges: Array<{ child: string; parent: string }>): string[] {
  const set = new Set(tableNames);
  const inDegree = new Map<string, number>();
  const childrenMap = new Map<string, Set<string>>();

  for (const t of tableNames) {
    inDegree.set(t, 0);
    childrenMap.set(t, new Set());
  }

  for (const edge of fkEdges) {
    if (!set.has(edge.child) || !set.has(edge.parent) || edge.child === edge.parent) continue;
    const children = childrenMap.get(edge.parent)!;
    if (!children.has(edge.child)) {
      children.add(edge.child);
      inDegree.set(edge.child, (inDegree.get(edge.child) ?? 0) + 1);
    }
  }

  const queue: string[] = tableNames.filter((t) => (inDegree.get(t) ?? 0) === 0).sort();
  const ordered: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    ordered.push(current);
    for (const child of childrenMap.get(current) ?? []) {
      const nextDeg = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, nextDeg);
      if (nextDeg === 0) {
        queue.push(child);
        queue.sort();
      }
    }
  }

  // Append any remaining tables involved in multi-table cycles deterministically
  for (const t of tableNames) {
    if (!ordered.includes(t)) ordered.push(t);
  }
  return ordered;
}

export interface FullPackageBuildResult {
  buffer: Buffer;
  filename: string;
  codeFileCount: number;
  tableCount: number;
  totalRowCount: number;
  payloadBytes: number;
  manifestSha256: string;
}

export async function buildFullCodeAndDatabaseZip(options?: {
  projectRoot?: string;
}): Promise<FullPackageBuildResult> {
  const projectRoot = path.resolve(options?.projectRoot || process.cwd());
  const generatedAtIso = new Date().toISOString();
  const dateStamp = generatedAtIso.slice(0, 10).replace(/-/g, '');
  const filename = `mutamark-erp-code-and-db-${dateStamp}.zip`;

  // 1. Collect source codebase files safely
  const codeFiles = await collectWorkspaceFiles(projectRoot);

  // 2. Inspect live PostgreSQL schema & constraints from pg_catalog / information_schema
  const tablesRes = await db.execute(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name ASC
  `);
  const rawTableNames = tablesRes.rows.map((r) => String((r as { table_name: string }).table_name));

  const colsRes = await db.execute(sql`
    SELECT
      table_name,
      column_name,
      data_type,
      udt_name,
      is_nullable,
      column_default,
      numeric_precision,
      numeric_scale,
      character_maximum_length,
      ordinal_position
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name ASC, ordinal_position ASC
  `);
  const colsByTable = new Map<string, ColumnMeta[]>();
  for (const r of colsRes.rows) {
    const col = r as unknown as ColumnMeta;
    const list = colsByTable.get(col.table_name) ?? [];
    list.push(col);
    colsByTable.set(col.table_name, list);
  }

  const consRes = await db.execute(sql`
    SELECT
      cls.relname AS table_name,
      con.conname AS constraint_name,
      con.contype::text AS contype,
      pg_get_constraintdef(con.oid, true) AS definition,
      refcls.relname AS ref_table
    FROM pg_constraint con
    JOIN pg_class cls ON cls.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = cls.relnamespace
    LEFT JOIN pg_class refcls ON refcls.oid = con.confrelid
    WHERE nsp.nspname = 'public' AND con.contype IN ('p', 'u', 'f', 'c')
    ORDER BY cls.relname ASC, con.contype ASC, con.conname ASC
  `);
  const constraints = consRes.rows as unknown as ConstraintMeta[];

  const fkEdges = constraints
    .filter((c) => c.contype === 'f' && c.ref_table)
    .map((c) => ({ child: c.table_name, parent: c.ref_table! }));

  const orderedTables = topologicalSortTables(rawTableNames, fkEdges);

  const idxRes = await db.execute(sql`
    SELECT tablename, indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public'
    ORDER BY tablename ASC, indexname ASC
  `);
  const allIndexes = idxRes.rows as unknown as IndexMeta[];

  // Track constraint-backed index names so we don't duplicate PK/UNIQUE indexes
  const constraintNames = new Set(constraints.map((c) => `${c.table_name}:${c.constraint_name}`));

  // 3. Build schema.sql
  const schemaLines: string[] = [
    '-- =============================================================================',
    '-- Mutamark ERP — PostgreSQL Full Schema DDL',
    `-- Generated: ${generatedAtIso}`,
    `-- Tables: ${orderedTables.length}`,
    '-- =============================================================================',
    '',
    'CREATE EXTENSION IF NOT EXISTS pgcrypto;',
    '',
  ];

  for (const tableName of orderedTables) {
    const cols = colsByTable.get(tableName) ?? [];
    const pks = constraints.filter((c) => c.table_name === tableName && c.contype === 'p');
    const checks = constraints.filter((c) => c.table_name === tableName && c.contype === 'c');

    const colDefs = cols.map((c) => {
      const sqlType = formatSqlType(c);
      const nullClause = c.is_nullable === 'NO' ? 'NOT NULL' : '';
      const defClause = c.column_default ? `DEFAULT ${c.column_default}` : '';
      return `  ${quoteIdent(c.column_name)} ${sqlType} ${defClause} ${nullClause}`.replace(/\s+/g, ' ').replace(/^ /, '  ');
    });

    for (const pk of pks) {
      colDefs.push(`  CONSTRAINT ${quoteIdent(pk.constraint_name)} ${pk.definition}`);
    }
    for (const chk of checks) {
      colDefs.push(`  CONSTRAINT ${quoteIdent(chk.constraint_name)} ${chk.definition}`);
    }

    schemaLines.push(`CREATE TABLE IF NOT EXISTS "public".${quoteIdent(tableName)} (`);
    schemaLines.push(colDefs.join(',\n'));
    schemaLines.push(');');
    schemaLines.push('');
  }

  // Unique constraints & Secondary indexes
  const uniques = constraints.filter((c) => c.contype === 'u');
  if (uniques.length > 0) {
    schemaLines.push('-- Unique Constraints');
    for (const u of uniques) {
      schemaLines.push(
        `ALTER TABLE "public".${quoteIdent(u.table_name)} ADD CONSTRAINT ${quoteIdent(u.constraint_name)} ${u.definition};`,
      );
    }
    schemaLines.push('');
  }

  const extraIndexes = allIndexes.filter((ix) => !constraintNames.has(`${ix.tablename}:${ix.indexname}`));
  if (extraIndexes.length > 0) {
    schemaLines.push('-- Indexes & Unique Indexes');
    for (const ix of extraIndexes) {
      const def = ix.indexdef
        .replace(/^CREATE UNIQUE INDEX /, 'CREATE UNIQUE INDEX IF NOT EXISTS ')
        .replace(/^CREATE INDEX /, 'CREATE INDEX IF NOT EXISTS ');
      schemaLines.push(`${def};`);
    }
    schemaLines.push('');
  }

  // Foreign Keys applied after tables & unique indexes exist
  const fks = constraints.filter((c) => c.contype === 'f');
  if (fks.length > 0) {
    schemaLines.push('-- Foreign Key Constraints');
    for (const fk of fks) {
      schemaLines.push(
        `ALTER TABLE "public".${quoteIdent(fk.table_name)} ADD CONSTRAINT ${quoteIdent(fk.constraint_name)} ${fk.definition};`,
      );
    }
    schemaLines.push('');
  }

  const schemaSql = schemaLines.join('\n');

  // 4. Dump live PostgreSQL data in topological parent-first order
  const dataLines: string[] = [
    '-- =============================================================================',
    '-- Mutamark ERP — PostgreSQL Database Snapshot Data',
    `-- Generated: ${generatedAtIso}`,
    `-- Tables (dependency-ordered): ${orderedTables.length}`,
    '-- Note: API key hashes, webhook secrets, and portal invite tokens are sanitized.',
    '-- =============================================================================',
    '',
    'BEGIN;',
    '',
  ];

  const jsonSnapshotTables: Record<string, unknown[]> = {};
  const rowCounts: Record<string, number> = {};
  const redactedColumnsUsed = new Set<string>();
  let totalRowCount = 0;

  for (const tableName of orderedTables) {
    const cols = colsByTable.get(tableName) ?? [];
    if (cols.length === 0) continue;

    // tableName comes strictly from information_schema.tables; quoteIdent protects identifier boundary
    const hasParentCol = cols.some((c) => c.column_name === 'parent_id');
    const hasCreatedCol = cols.some((c) => c.column_name === 'created_at');
    const orderExpr = hasParentCol
      ? `${quoteIdent('parent_id')} ASC NULLS FIRST${hasCreatedCol ? `, ${quoteIdent('created_at')} ASC` : ''}`
      : hasCreatedCol
        ? `${quoteIdent('created_at')} ASC`
        : '1';

    const rowsRes = await db.execute(
      sql.raw(`SELECT * FROM "public".${quoteIdent(tableName)} ORDER BY ${orderExpr}`),
    );
    const sanitizedRows = rowsRes.rows.map((r) =>
      sanitizeRowForExport(tableName, r as Record<string, unknown>, redactedColumnsUsed),
    );

    jsonSnapshotTables[tableName] = sanitizedRows;
    rowCounts[tableName] = sanitizedRows.length;
    totalRowCount += sanitizedRows.length;

    if (sanitizedRows.length === 0) continue;

    dataLines.push(`-- Table: ${tableName} (${sanitizedRows.length} rows)`);
    const colListSql = cols.map((c) => quoteIdent(c.column_name)).join(', ');

    for (const row of sanitizedRows) {
      const valsSql = cols
        .map((c) => formatSqlLiteral(row[c.column_name], c.data_type, c.udt_name))
        .join(', ');
      dataLines.push(`INSERT INTO "public".${quoteIdent(tableName)} (${colListSql}) VALUES (${valsSql}) ON CONFLICT DO NOTHING;`);
    }
    dataLines.push('');
  }

  dataLines.push('COMMIT;');
  dataLines.push('');
  const dataSql = dataLines.join('\n');

  const snapshotJson = JSON.stringify(
    {
      format: 'MUTAMARK_ERP_FULL_DB_SNAPSHOT_V1',
      generatedAt: generatedAtIso,
      tableCount: orderedTables.length,
      totalRowCount,
      redactedColumns: Array.from(redactedColumnsUsed).sort(),
      rowCounts,
      tables: jsonSnapshotTables,
    },
    null,
    2,
  );

  // 5. Build SHA-256 Manifest + Developer Restore Guide
  const sha = (content: string | Buffer) => crypto.createHash('sha256').update(content).digest('hex');

  const manifestObj = {
    project: 'Mutamark ERP',
    owner: 'Mutamark Enterprises',
    generatedAtUtc: generatedAtIso,
    codeFilesCount: codeFiles.length,
    databaseTablesCount: orderedTables.length,
    databaseRowsCount: totalRowCount,
    redactedColumns: Array.from(redactedColumnsUsed).sort(),
    checksumsSha256: {
      'database/schema.sql': sha(schemaSql),
      'database/data.sql': sha(dataSql),
      'database/database-snapshot.json': sha(snapshotJson),
    },
  };
  const manifestJson = JSON.stringify(manifestObj, null, 2);

  const readmeText = `# Mutamark ERP — Complete Code & Database Bundle

**Generated (UTC):** ${generatedAtIso}
**Contents:**
- \`code/\` — Complete TypeScript, React, Express, Drizzle ORM, and PWA source codebase (${codeFiles.length} files; excludes \`node_modules/\`, \`dist/\`, and runtime \`.env\` secrets).
- \`database/schema.sql\` — Full PostgreSQL DDL across all ${orderedTables.length} tables, primary keys, unique constraints, indexes, and foreign keys.
- \`database/data.sql\` — Dependency-ordered SQL \`INSERT\` statements (${totalRowCount} rows across ${orderedTables.length} tables).
- \`database/database-snapshot.json\` — Structured JSON export of all ${orderedTables.length} tables.
- \`MANIFEST.json\` — SHA-256 verification checksums and row counts.

---

## 1. Local Setup & Modification

\`\`\`bash
cd code
npm install
cp .env.example .env
# Edit .env with your PostgreSQL credentials (SQL_HOST, SQL_DB_NAME, SQL_USER, SQL_PASSWORD,
# SQL_ADMIN_USER, SQL_ADMIN_PASSWORD) and optional integration keys.
\`\`\`

Start the development server (port 3000):

\`\`\`bash
npm run dev
\`\`\`

Build for production:

\`\`\`bash
npm run build
npm run lint
\`\`\`

---

## 2. Database Restore Options

### Option A: Restore from \`database/schema.sql\` + \`database/data.sql\` (Fresh PostgreSQL Database)

\`\`\`bash
psql -h "$SQL_HOST" -U "$SQL_ADMIN_USER" -d "$SQL_DB_NAME" -f database/schema.sql
psql -h "$SQL_HOST" -U "$SQL_ADMIN_USER" -d "$SQL_DB_NAME" -f database/data.sql
\`\`\`

### Option B: Push Schema with Drizzle ORM, then Load Data

\`\`\`bash
cd code
npx drizzle-kit push --config=src/db/drizzle.config.ts
psql -h "$SQL_HOST" -U "$SQL_ADMIN_USER" -d "$SQL_DB_NAME" -f ../database/data.sql
\`\`\`

---

## 3. Security Notes

- Runtime \`.env\` secrets, private key files, and \`node_modules\` are excluded from \`code/\`.
- Sensitive credential hashes/envelopes (\`api_keys.key_hash\`, \`webhooks.signing_secret_hash\`, \`webhooks.signing_secret_sealed\`, \`portal_accounts.invite_token_hash\`) are redacted in the database export. Re-issue API keys, webhook secrets, or pending portal invites after restoring to a new environment.
`;

  // 6. Assemble ZIP in memory
  const zip = new JSZip();
  const codeFolder = zip.folder('code')!;
  for (const f of codeFiles) {
    const data = await fs.readFile(f.absPath);
    codeFolder.file(f.relPath, data);
  }

  const dbFolder = zip.folder('database')!;
  dbFolder.file('schema.sql', schemaSql);
  dbFolder.file('data.sql', dataSql);
  dbFolder.file('database-snapshot.json', snapshotJson);

  zip.file('MANIFEST.json', manifestJson);
  zip.file('README_RESTORE_AND_DEV.md', readmeText);

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    buffer,
    filename,
    codeFileCount: codeFiles.length,
    tableCount: orderedTables.length,
    totalRowCount,
    payloadBytes: buffer.byteLength,
    manifestSha256: sha(manifestJson),
  };
}
