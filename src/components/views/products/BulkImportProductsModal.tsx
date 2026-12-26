import React, { useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { apiRequest, exportToCsv, formatMoney } from '../../../lib/api.ts';
import { generateEan13Barcode, generateSkuFromName, parseCsvText } from '../../../lib/sku-barcode.ts';
import { Button, Modal } from '../../ui/Primitives.tsx';

export const PRODUCT_TEMPLATE_HEADERS = [
  'name',
  'sku',
  'barcode',
  'productType',
  'category',
  'brand',
  'unitCode',
  'unitName',
  'taxCode',
  'costPrice',
  'sellingPrice',
  'wholesalePrice',
  'minSellingPrice',
  'reorderLevel',
  'trackInventory',
  'description',
];

export function downloadProductTemplate() {
  exportToCsv(
    'mutamark-products-template.csv',
    PRODUCT_TEMPLATE_HEADERS,
    [
      ['Portland Cement 50kg Bag', '', '', 'SINGLE', 'Building Materials', 'Twiga', 'BAG', 'Bag', 'VAT18', '16500', '19000', '18200', '17500', '20', 'YES', 'Standard 42.5N Portland cement'],
      ['A4 Photocopy Paper Ream', '', '', 'SINGLE', 'Stationery', 'Double A', 'RM', 'Ream', 'VAT18', '11500', '14000', '13000', '12500', '15', 'YES', '80gsm white A4 paper 500 sheets'],
      ['Delivery & Installation Service', '', '', 'SERVICE', 'Services', '', 'SRV', 'Service', 'VAT18', '0', '50000', '45000', '40000', '0', 'NO', 'Standard Dar es Salaam delivery'],
    ],
  );
}

interface ParsedRow {
  rowNumber: number;
  name: string;
  sku: string;
  previewSku: string;
  barcode: string;
  previewBarcode: string;
  productType: 'SINGLE' | 'SERVICE' | 'COMBO';
  categoryName: string;
  brandName: string;
  unitCode: string;
  unitName: string;
  taxCode: string;
  costPrice: number;
  sellingPrice: number;
  wholesalePrice: number;
  minSellingPrice: number;
  reorderLevel: number;
  trackInventory: boolean;
  description: string;
  error?: string;
}

interface ImportResultRow {
  rowNumber: number;
  name: string;
  sku: string;
  barcode: string;
  status: string;
  reason?: string;
}

export function BulkImportProductsModal({
  open,
  onClose,
  businessId,
  currency,
  existingSkus,
  existingBarcodes,
  onImported,
  onNotify,
}: {
  open: boolean;
  onClose: () => void;
  businessId: string;
  currency: string;
  existingSkus: string[];
  existingBarcodes: string[];
  onImported: () => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([]);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<{ createdCount: number; skippedCount: number; results: ImportResultRow[] } | null>(null);

  const reset = () => {
    setFileName('');
    setParsedRows([]);
    setResult(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setResult(null);
    setFileName(file.name);

    try {
      const text = await file.text();
      const matrix = parseCsvText(text);
      if (matrix.length < 2) {
        onNotify('error', 'CSV file must contain a header row and at least one product row.');
        setParsedRows([]);
        return;
      }

      const headers = matrix[0].map((h) => h.trim().toLowerCase().replace(/[^a-z0-9]/g, ''));
      const col = (cells: string[], aliases: string[]) => {
        for (const alias of aliases) {
          const idx = headers.indexOf(alias);
          if (idx >= 0 && cells[idx] !== undefined) return cells[idx].trim();
        }
        return '';
      };

      const seenSkus = new Set(existingSkus.map((s) => s.toUpperCase()));
      const seenBarcodes = new Set(existingBarcodes.filter(Boolean));
      const rows: ParsedRow[] = [];

      for (let i = 1; i < matrix.length; i += 1) {
        const c = matrix[i];
        const name = col(c, ['name', 'productname', 'itemname', 'product']);
        const rawSku = col(c, ['sku', 'code', 'itemcode']).toUpperCase();
        const rawBarcode = col(c, ['barcode', 'ean', 'upc']);
        const rawType = col(c, ['producttype', 'type']).toUpperCase();
        const productType: ParsedRow['productType'] =
          rawType === 'SERVICE' ? 'SERVICE' : rawType === 'COMBO' ? 'COMBO' : 'SINGLE';

        const categoryName = col(c, ['category', 'categoryname']);
        const brandName = col(c, ['brand', 'brandname']);
        const unitCode = col(c, ['unitcode', 'unit', 'uom']).toUpperCase();
        const unitName = col(c, ['unitname']);
        const taxCode = col(c, ['taxcode', 'tax', 'vat']).toUpperCase();

        const num = (val: string) => {
          const cleaned = val.replace(/[^0-9.-]/g, '');
          const n = Number(cleaned);
          return Number.isFinite(n) && n >= 0 ? n : 0;
        };

        const costPrice = num(col(c, ['costprice', 'cost', 'purchaseprice']));
        const sellingPrice = num(col(c, ['sellingprice', 'price', 'retailprice']));
        const wholesalePrice = num(col(c, ['wholesaleprice', 'wholesale']));
        const minSellingPrice = num(col(c, ['minsellingprice', 'minprice']));
        const reorderLevel = num(col(c, ['reorderlevel', 'reorder']));
        const trackRaw = col(c, ['trackinventory', 'trackstock']).toUpperCase();
        const trackInventory =
          productType === 'SERVICE' ? false : trackRaw === '' ? true : !['NO', 'FALSE', '0', 'N'].includes(trackRaw);
        const description = col(c, ['description', 'desc', 'notes']);

        let error: string | undefined;
        if (!name || name.length < 2) {
          error = 'Product name is required (min 2 chars)';
        }

        const previewSku = rawSku || generateSkuFromName(name || 'ITEM', seenSkus);
        const previewBarcode = rawBarcode || generateEan13Barcode(name || 'ITEM', seenBarcodes);
        if (!error) {
          seenSkus.add(previewSku);
          seenBarcodes.add(previewBarcode);
        }

        rows.push({
          rowNumber: i,
          name,
          sku: rawSku,
          previewSku,
          barcode: rawBarcode,
          previewBarcode,
          productType,
          categoryName,
          brandName,
          unitCode,
          unitName,
          taxCode,
          costPrice,
          sellingPrice,
          wholesalePrice,
          minSellingPrice,
          reorderLevel,
          trackInventory,
          description,
          error,
        });
      }

      if (rows.length > 500) {
        onNotify('error', 'Maximum 500 products per upload batch. Split larger files.');
        setParsedRows(rows.slice(0, 500));
        return;
      }

      setParsedRows(rows);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to read CSV file.');
    }
  };

  const validRows = parsedRows.filter((r) => !r.error);

  const handleImport = async () => {
    if (validRows.length === 0) return;
    setImporting(true);
    try {
      const res = await apiRequest<{ createdCount: number; skippedCount: number; results: ImportResultRow[] }>(
        `/api/v1/businesses/${businessId}/products/bulk-import`,
        {
          method: 'POST',
          body: JSON.stringify({
            rows: validRows.map((r) => ({
              sku: r.sku,
              barcode: r.barcode,
              name: r.name,
              description: r.description,
              productType: r.productType,
              categoryName: r.categoryName,
              brandName: r.brandName,
              unitCode: r.unitCode,
              unitName: r.unitName,
              taxCode: r.taxCode,
              costPrice: r.costPrice,
              sellingPrice: r.sellingPrice,
              wholesalePrice: r.wholesalePrice,
              minSellingPrice: r.minSellingPrice,
              reorderLevel: r.reorderLevel,
              trackInventory: r.trackInventory,
            })),
          }),
        },
      );
      setResult(res);
      onNotify('success', `Imported ${res.createdCount} product(s)${res.skippedCount > 0 ? ` (${res.skippedCount} skipped)` : ''}.`);
      onImported();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Bulk upload failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      title="Bulk Upload Products (CSV Template)"
      subtitle="Leave SKU or Barcode blank to auto-generate from the item name. Unknown categories, brands, and units are created automatically."
      maxWidth="max-w-5xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <div className="space-y-0.5">
            <p className="text-xs font-semibold text-slate-900">Step 1: Download the system CSV template</p>
            <p className="text-xs text-slate-500">Fill in your items (up to 500 rows per upload). SKU and EAN-13 Barcode are optional.</p>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={downloadProductTemplate}>
            <Download className="h-3.5 w-3.5" />
            Download Template
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 bg-white p-4">
          <div>
            <p className="text-xs font-semibold text-slate-900">Step 2: Select completed CSV file</p>
            <p className="text-xs text-slate-500">{fileName ? `Selected: ${fileName} (${parsedRows.length} row(s) detected)` : 'Supports UTF-8 CSV files exported from Excel or Google Sheets.'}</p>
          </div>
          <div className="flex items-center gap-2">
            <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={handleFile} className="hidden" />
            <Button type="button" variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" />
              Choose CSV File
            </Button>
            {parsedRows.length > 0 && (
              <Button type="button" variant="ghost" size="sm" onClick={reset}>
                Clear
              </Button>
            )}
          </div>
        </div>

        {result ? (
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-800">
              Import finished: <span className="font-semibold text-emerald-700">{result.createdCount} created</span> ·{' '}
              <span className="font-semibold text-amber-700">{result.skippedCount} skipped</span>
            </div>
            <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-left">Row</th>
                    <th className="px-3 py-2 text-left">Product Name</th>
                    <th className="px-3 py-2 text-left">Assigned SKU</th>
                    <th className="px-3 py-2 text-left">Assigned Barcode</th>
                    <th className="px-3 py-2 text-left">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.results.map((r) => (
                    <tr key={r.rowNumber}>
                      <td className="px-3 py-2 font-mono text-slate-500">{r.rowNumber}</td>
                      <td className="px-3 py-2 text-slate-900">{r.name}</td>
                      <td className="px-3 py-2 font-mono text-slate-700">{r.sku}</td>
                      <td className="px-3 py-2 font-mono text-slate-600">{r.barcode}</td>
                      <td className={`px-3 py-2 font-medium ${r.status === 'CREATED' ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {r.status}{r.reason ? ` · ${r.reason}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : parsedRows.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <span>Previewing {parsedRows.length} rows ({validRows.length} valid, {parsedRows.length - validRows.length} errors)</span>
              <span className="text-slate-400">Blank SKU/Barcode values show auto-generated preview</span>
            </div>
            <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 text-left">Row</th>
                    <th className="px-3 py-2 text-left">Name</th>
                    <th className="px-3 py-2 text-left">SKU</th>
                    <th className="px-3 py-2 text-left">Barcode (EAN-13)</th>
                    <th className="px-3 py-2 text-left">Category / Unit</th>
                    <th className="px-3 py-2 text-right">Cost</th>
                    <th className="px-3 py-2 text-right">Selling</th>
                    <th className="px-3 py-2 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {parsedRows.map((r) => (
                    <tr key={r.rowNumber} className={r.error ? 'bg-red-50/60' : ''}>
                      <td className="px-3 py-2 font-mono text-slate-500">{r.rowNumber}</td>
                      <td className="px-3 py-2 font-medium text-slate-900">{r.name || '—'}</td>
                      <td className="px-3 py-2 font-mono text-slate-700">
                        {r.previewSku}
                        {!r.sku && <span className="ml-1 text-[10px] text-slate-400">auto</span>}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-600">
                        {r.previewBarcode}
                        {!r.barcode && <span className="ml-1 text-[10px] text-slate-400">auto</span>}
                      </td>
                      <td className="px-3 py-2 text-slate-600">{[r.categoryName, r.unitCode || r.unitName].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-600">{formatMoney(r.costPrice, currency, 0)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-slate-900">{formatMoney(r.sellingPrice, currency, 0)}</td>
                      <td className={`px-3 py-2 ${r.error ? 'text-red-700 font-medium' : 'text-emerald-700'}`}>
                        {r.error ?? 'Ready'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            {result ? 'Done' : 'Cancel'}
          </Button>
          {!result && (
            <Button type="button" disabled={importing || validRows.length === 0} onClick={handleImport}>
              {importing ? 'Importing...' : `Import ${validRows.length} Product${validRows.length === 1 ? '' : 's'}`}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
