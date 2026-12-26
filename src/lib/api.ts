import { authFetch } from './firebase.ts';

export class ApiError extends Error {
  status: number;
  details?: Record<string, string[]>;

  constructor(message: string, status: number, details?: Record<string, string[]>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await authFetch(path, init);
  const contentType = res.headers.get('content-type') ?? '';
  const data = contentType.includes('application/json') ? await res.json() : null;

  if (!res.ok) {
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status, data?.details);
  }
  return data as T;
}

export function formatSequencePreview(seq: {
  prefix: string;
  suffix: string;
  padding: number;
  nextNumber: number;
  includeYear: boolean;
}): string {
  const yearPart = seq.includeYear ? `${new Date().getFullYear()}-` : '';
  const numPart = String(seq.nextNumber).padStart(seq.padding, '0');
  return `${seq.prefix}${yearPart}${numPart}${seq.suffix}`;
}

export function formatDateEAT(iso: string | null | undefined, dateFormat = 'DD/MM/YYYY'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Dar_es_Salaam',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const day = get('day');
  const month = get('month');
  const year = get('year');
  const dateStr =
    dateFormat === 'YYYY-MM-DD'
      ? `${year}-${month}-${day}`
      : dateFormat === 'MM/DD/YYYY'
        ? `${month}/${day}/${year}`
        : `${day}/${month}/${year}`;
  return `${dateStr} ${get('hour')}:${get('minute')}`;
}

export function exportToCsv(filename: string, headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>): void {
  const escape = (val: unknown) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function formatMoney(value: string | number | null | undefined, currency = 'TZS', decimals = 2): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return `${currency} 0.00`;
  return `${currency} ${num.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function formatQty(value: string | number | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
}
