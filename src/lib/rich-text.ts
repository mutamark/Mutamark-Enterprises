/**
 * Shared rich-text HTML utilities for Mutamark ERP.
 * Safe for both browser (React/Tiptap) and Node.js (Express validation).
 */

const ALLOWED_PROTOCOLS = /^(https?:|mailto:|tel:|\/|#)/i;

const DANGEROUS_BLOCK_RE = /<\s*(script|style|iframe|object|embed|applet|svg|math|noscript|template|form|textarea|select|button)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
const DANGEROUS_VOID_RE = /<\s*(script|style|iframe|object|embed|applet|svg|math|input|link|meta|base|frame|frameset)\b[^>]*\/?>/gi;
const EVENT_ATTR_RE = /\s+on[a-z0-9_-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const BAD_URI_ATTR_RE = /\s+(href|src|action|formaction|xlink:href)\s*=\s*(?:"\s*(?:javascript|vbscript|data):[^"]*"|'\s*(?:javascript|vbscript|data):[^']*'|(?:javascript|vbscript|data):[^\s>]+)/gi;
const BAD_STYLE_RE = /expression\s*\(|javascript\s*:|vbscript\s*:|url\s*\(/gi;

export function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(javascript|vbscript|data):/i.test(trimmed)) return null;
  if (ALLOWED_PROTOCOLS.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

/**
 * Server-safe HTML sanitization: removes executable tags, event handlers, and unsafe URLs.
 * Empty rich-text wrappers like "<p></p>" normalize to empty string.
 */
export function sanitizeRichTextServer(raw: string): string {
  if (!raw) return '';
  let cleaned = raw
    .replace(DANGEROUS_BLOCK_RE, '')
    .replace(DANGEROUS_VOID_RE, '')
    .replace(EVENT_ATTR_RE, '')
    .replace(BAD_URI_ATTR_RE, '')
    .replace(/style\s*=\s*"([^"]*)"/gi, (_m, val: string) =>
      BAD_STYLE_RE.test(val) ? '' : `style="${val}"`,
    )
    .replace(/style\s*=\s*'([^']*)'/gi, (_m, val: string) =>
      BAD_STYLE_RE.test(val) ? '' : `style='${val}'`,
    )
    .trim();

  if (stripHtmlToText(cleaned).length === 0 && !/<(img|hr|table)\b/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Converts HTML rich text into clean single-line plain text for table cells, search, and CSV exports.
 */
export function stripHtmlToText(input: string | null | undefined): string {
  if (!input) return '';
  return input
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, ' ')
    .replace(/<\/\s*(p|div|li|h[1-6]|tr|blockquote)\s*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function isRichTextEmpty(input: string | null | undefined): boolean {
  if (!input) return true;
  if (/<(hr|table)\b/i.test(input)) return false;
  return stripHtmlToText(input).length === 0;
}
