import React, { useEffect, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Placeholder } from '@tiptap/extensions';
import TextAlign from '@tiptap/extension-text-align';
import Highlight from '@tiptap/extension-highlight';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import DOMPurify from 'dompurify';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  Code2,
  Eye,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  Minus,
  Palette,
  Pilcrow,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Table2,
  Underline,
  Undo2,
  Unlink,
} from 'lucide-react';
import { isRichTextEmpty, sanitizeUrl, stripHtmlToText } from '../../lib/rich-text.ts';

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'strike',
  'code',
  'pre',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'hr',
  'a',
  'span',
  'mark',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
];

const ALLOWED_ATTR = ['href', 'target', 'rel', 'style', 'colspan', 'rowspan', 'data-color'];

const TEXT_COLORS = [
  { label: 'Default', value: '' },
  { label: 'Navy', value: '#112240' },
  { label: 'Slate', value: '#475569' },
  { label: 'Blue', value: '#1d4ed8' },
  { label: 'Emerald', value: '#047857' },
  { label: 'Amber', value: '#b45309' },
  { label: 'Red', value: '#b91c1c' },
  { label: 'Purple', value: '#6d28d9' },
];

const HIGHLIGHT_COLORS = [
  { label: 'None', value: '' },
  { label: 'Yellow', value: '#fef08a' },
  { label: 'Green', value: '#bbf7d0' },
  { label: 'Blue', value: '#bfdbfe' },
  { label: 'Amber', value: '#fde68a' },
  { label: 'Rose', value: '#fecdd3' },
  { label: 'Slate', value: '#e2e8f0' },
];

export function sanitizeRichTextClient(raw: string): string {
  if (!raw) return '';
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|\/|#)/i,
    ALLOW_DATA_ATTR: false,
  });
}

function parseSafeStyle(styleAttr: string | null): React.CSSProperties | undefined {
  if (!styleAttr) return undefined;
  const out: React.CSSProperties = {};
  for (const decl of styleAttr.split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!val || /url\(|expression|javascript:|vbscript:/i.test(val)) continue;
    if (prop === 'color') out.color = val;
    else if (prop === 'background-color') out.backgroundColor = val;
    else if (prop === 'text-align' && ['left', 'center', 'right', 'justify'].includes(val)) {
      out.textAlign = val as React.CSSProperties['textAlign'];
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function domNodeToReact(node: ChildNode, key: string): React.ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (!ALLOWED_TAGS.includes(tag)) {
    return Array.from(el.childNodes).map((c, i) => domNodeToReact(c, `${key}-${i}`));
  }

  const children = Array.from(el.childNodes).map((c, i) => domNodeToReact(c, `${key}-${i}`));
  const props: Record<string, unknown> = { key };
  const style = parseSafeStyle(el.getAttribute('style'));
  if (style) props.style = style;

  if (tag === 'a') {
    const safeHref = sanitizeUrl(el.getAttribute('href') ?? '');
    if (safeHref) {
      props.href = safeHref;
      props.target = '_blank';
      props.rel = 'noopener noreferrer nofollow';
    }
  }
  if (tag === 'td' || tag === 'th') {
    const colspan = Number(el.getAttribute('colspan'));
    const rowspan = Number(el.getAttribute('rowspan'));
    if (Number.isInteger(colspan) && colspan > 1) props.colSpan = colspan;
    if (Number.isInteger(rowspan) && rowspan > 1) props.rowSpan = rowspan;
  }

  if (tag === 'br' || tag === 'hr') {
    return React.createElement(tag, props);
  }
  return React.createElement(tag, props, ...children);
}

/**
 * Renders sanitized rich-text HTML as safe React elements without raw HTML injection.
 */
export function RichTextPreview({ html, className = '' }: { html: string; className?: string }) {
  const nodes = useMemo(() => {
    if (isRichTextEmpty(html)) return null;
    const clean = sanitizeRichTextClient(html);
    const parser = new DOMParser();
    const doc = parser.parseFromString(clean, 'text/html');
    return Array.from(doc.body.childNodes).map((n, idx) => domNodeToReact(n, `n-${idx}`));
  }, [html]);

  if (!nodes) {
    return <p className="text-xs text-slate-400 italic">No content entered yet.</p>;
  }
  return <div className={`mmk-rte-content text-sm text-slate-800 ${className}`}>{nodes}</div>;
}

function ToolbarButton({
  active,
  disabled,
  title,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => {
        // Keep focus/selection inside editor while clicking toolbar actions
        e.preventDefault();
      }}
      onClick={onClick}
      className={`inline-flex items-center justify-center h-7 w-7 rounded text-xs transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
        active
          ? 'bg-[#112240] text-white'
          : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
      }`}
    >
      {children}
    </button>
  );
}

function Divider() {
  return <span className="h-4 w-px bg-slate-200 mx-0.5 shrink-0" aria-hidden="true" />;
}

export interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  disabled?: boolean;
  compact?: boolean;
  minHeightClass?: string;
  required?: boolean;
}

export function RichTextEditor({
  value,
  onChange,
  placeholder = 'Write formatted text, bullet points, links, or tables...',
  disabled = false,
  compact = false,
  minHeightClass,
  required = false,
}: RichTextEditorProps) {
  const [expanded, setExpanded] = useState(false);
  const [previewMode, setPreviewMode] = useState(false);
  const [openMenu, setOpenMenu] = useState<'color' | 'highlight' | 'link' | 'table' | null>(null);
  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState('');
  const lastEmittedRef = useRef<string>(value ?? '');
  const wrapperRef = useRef<HTMLDivElement>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          protocols: ['http', 'https', 'mailto', 'tel'],
          HTMLAttributes: {
            rel: 'noopener noreferrer nofollow',
            target: '_blank',
          },
        },
      }),
      TextStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({ placeholder }),
    ],
    content: sanitizeRichTextClient(value || ''),
    editable: !disabled,
    onUpdate: ({ editor: ed }) => {
      const rawHtml = ed.getHTML();
      const normalized = isRichTextEmpty(rawHtml) ? '' : sanitizeRichTextClient(rawHtml);
      lastEmittedRef.current = normalized;
      onChange(normalized);
    },
  });

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor) return;
    const incoming = value ?? '';
    if (incoming === lastEmittedRef.current) return;
    lastEmittedRef.current = incoming;
    editor.commands.setContent(sanitizeRichTextClient(incoming), { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    if (!openMenu) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [openMenu]);

  const plainText = useMemo(() => stripHtmlToText(value), [value]);
  const wordCount = plainText ? plainText.split(/\s+/).filter(Boolean).length : 0;
  const charCount = plainText.length;

  const applyLink = () => {
    if (!editor) return;
    const safe = sanitizeUrl(linkInput);
    if (!safe) {
      setLinkError('Enter a valid http://, https://, mailto:, or tel: URL.');
      return;
    }
    setLinkError('');
    editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
    setOpenMenu(null);
    setLinkInput('');
  };

  const heightCls = expanded
    ? 'min-h-[300px] max-h-[520px]'
    : minHeightClass ?? (compact ? 'min-h-[96px] max-h-[260px]' : 'min-h-[130px] max-h-[340px]');

  return (
    <div
      ref={wrapperRef}
      className={`rounded-md border bg-white transition-colors ${
        disabled
          ? 'border-slate-200 bg-slate-50 opacity-85'
          : 'border-slate-300 focus-within:border-[#112240] focus-within:ring-2 focus-within:ring-[#112240]/10'
      }`}
    >
      {/* Hidden input for native required form validation when needed */}
      {required && (
        <input
          type="text"
          tabIndex={-1}
          aria-hidden="true"
          required
          value={plainText}
          onChange={() => {}}
          className="sr-only"
        />
      )}

      {/* Toolbar */}
      <div className="relative flex flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50/90 px-2 py-1.5 rounded-t-md">
        {!previewMode && editor && (
          <>
            <ToolbarButton
              title="Undo"
              disabled={disabled || !editor.can().undo()}
              onClick={() => editor.chain().focus().undo().run()}
            >
              <Undo2 className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Redo"
              disabled={disabled || !editor.can().redo()}
              onClick={() => editor.chain().focus().redo().run()}
            >
              <Redo2 className="h-3.5 w-3.5" />
            </ToolbarButton>

            <Divider />

            <ToolbarButton
              title="Paragraph"
              active={editor.isActive('paragraph')}
              disabled={disabled}
              onClick={() => editor.chain().focus().setParagraph().run()}
            >
              <Pilcrow className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Heading 1"
              active={editor.isActive('heading', { level: 1 })}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
            >
              <Heading1 className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Heading 2"
              active={editor.isActive('heading', { level: 2 })}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <Heading2 className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Heading 3"
              active={editor.isActive('heading', { level: 3 })}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              <Heading3 className="h-3.5 w-3.5" />
            </ToolbarButton>

            <Divider />

            <ToolbarButton
              title="Bold"
              active={editor.isActive('bold')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleBold().run()}
            >
              <Bold className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Italic"
              active={editor.isActive('italic')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleItalic().run()}
            >
              <Italic className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Underline"
              active={editor.isActive('underline')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleUnderline().run()}
            >
              <Underline className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Strikethrough"
              active={editor.isActive('strike')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleStrike().run()}
            >
              <Strikethrough className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Inline Code"
              active={editor.isActive('code')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleCode().run()}
            >
              <Code className="h-3.5 w-3.5" />
            </ToolbarButton>

            <Divider />

            {/* Text Color */}
            <div className="relative">
              <ToolbarButton
                title="Text Color"
                active={openMenu === 'color'}
                disabled={disabled}
                onClick={() => setOpenMenu(openMenu === 'color' ? null : 'color')}
              >
                <Palette className="h-3.5 w-3.5" />
              </ToolbarButton>
              {openMenu === 'color' && (
                <div className="absolute left-0 top-8 z-30 w-40 rounded-md border border-slate-200 bg-white p-2 shadow-lg">
                  <p className="text-[11px] font-medium text-slate-500 mb-1.5">Text color</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {TEXT_COLORS.map((c) => (
                      <button
                        key={c.label}
                        type="button"
                        title={c.label}
                        onClick={() => {
                          if (!c.value) editor.chain().focus().unsetColor().run();
                          else editor.chain().focus().setColor(c.value).run();
                          setOpenMenu(null);
                        }}
                        className="h-6 w-full rounded border border-slate-200 cursor-pointer flex items-center justify-center text-[10px] font-bold hover:border-[#112240]"
                        style={c.value ? { backgroundColor: c.value } : undefined}
                      >
                        {!c.value && 'A'}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Highlight Color */}
            <div className="relative">
              <ToolbarButton
                title="Highlight"
                active={openMenu === 'highlight' || editor.isActive('highlight')}
                disabled={disabled}
                onClick={() => setOpenMenu(openMenu === 'highlight' ? null : 'highlight')}
              >
                <Highlighter className="h-3.5 w-3.5" />
              </ToolbarButton>
              {openMenu === 'highlight' && (
                <div className="absolute left-0 top-8 z-30 w-40 rounded-md border border-slate-200 bg-white p-2 shadow-lg">
                  <p className="text-[11px] font-medium text-slate-500 mb-1.5">Highlight</p>
                  <div className="grid grid-cols-4 gap-1.5">
                    {HIGHLIGHT_COLORS.map((c) => (
                      <button
                        key={c.label}
                        type="button"
                        title={c.label}
                        onClick={() => {
                          if (!c.value) editor.chain().focus().unsetHighlight().run();
                          else editor.chain().focus().toggleHighlight({ color: c.value }).run();
                          setOpenMenu(null);
                        }}
                        className="h-6 w-full rounded border border-slate-200 cursor-pointer flex items-center justify-center text-[10px] text-slate-600 hover:border-[#112240]"
                        style={c.value ? { backgroundColor: c.value } : undefined}
                      >
                        {!c.value && '×'}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <Divider />

            <ToolbarButton
              title="Align Left"
              active={editor.isActive({ textAlign: 'left' })}
              disabled={disabled}
              onClick={() => editor.chain().focus().setTextAlign('left').run()}
            >
              <AlignLeft className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Align Center"
              active={editor.isActive({ textAlign: 'center' })}
              disabled={disabled}
              onClick={() => editor.chain().focus().setTextAlign('center').run()}
            >
              <AlignCenter className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Align Right"
              active={editor.isActive({ textAlign: 'right' })}
              disabled={disabled}
              onClick={() => editor.chain().focus().setTextAlign('right').run()}
            >
              <AlignRight className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Justify"
              active={editor.isActive({ textAlign: 'justify' })}
              disabled={disabled}
              onClick={() => editor.chain().focus().setTextAlign('justify').run()}
            >
              <AlignJustify className="h-3.5 w-3.5" />
            </ToolbarButton>

            <Divider />

            <ToolbarButton
              title="Bullet List"
              active={editor.isActive('bulletList')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleBulletList().run()}
            >
              <List className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Numbered List"
              active={editor.isActive('orderedList')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Quote"
              active={editor.isActive('blockquote')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleBlockquote().run()}
            >
              <Quote className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Code Block"
              active={editor.isActive('codeBlock')}
              disabled={disabled}
              onClick={() => editor.chain().focus().toggleCodeBlock().run()}
            >
              <Code2 className="h-3.5 w-3.5" />
            </ToolbarButton>
            <ToolbarButton
              title="Horizontal Divider"
              disabled={disabled}
              onClick={() => editor.chain().focus().setHorizontalRule().run()}
            >
              <Minus className="h-3.5 w-3.5" />
            </ToolbarButton>

            <Divider />

            {/* Link Popover */}
            <div className="relative">
              <ToolbarButton
                title="Insert Link"
                active={openMenu === 'link' || editor.isActive('link')}
                disabled={disabled}
                onClick={() => {
                  const currentHref = (editor.getAttributes('link').href as string) || '';
                  setLinkInput(currentHref);
                  setLinkError('');
                  setOpenMenu(openMenu === 'link' ? null : 'link');
                }}
              >
                <Link2 className="h-3.5 w-3.5" />
              </ToolbarButton>
              {openMenu === 'link' && (
                <div className="absolute right-0 sm:left-0 top-8 z-30 w-64 rounded-md border border-slate-200 bg-white p-2.5 shadow-lg space-y-2">
                  <p className="text-[11px] font-medium text-slate-600">Insert link URL</p>
                  <input
                    type="url"
                    value={linkInput}
                    onChange={(e) => {
                      setLinkInput(e.target.value);
                      setLinkError('');
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        applyLink();
                      }
                    }}
                    placeholder="https://example.com"
                    className="w-full rounded border border-slate-300 px-2 py-1 text-xs focus:border-[#112240] focus:outline-none"
                  />
                  {linkError && <p className="text-[11px] text-red-600">{linkError}</p>}
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setOpenMenu(null)}
                      className="px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={applyLink}
                      className="px-2.5 py-1 text-xs font-medium text-white bg-[#112240] hover:bg-[#1b365d] rounded cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                </div>
              )}
            </div>
            {editor.isActive('link') && (
              <ToolbarButton
                title="Remove Link"
                disabled={disabled}
                onClick={() => editor.chain().focus().unsetLink().run()}
              >
                <Unlink className="h-3.5 w-3.5" />
              </ToolbarButton>
            )}

            {/* Table Menu */}
            <div className="relative">
              <ToolbarButton
                title="Table Tools"
                active={openMenu === 'table' || editor.isActive('table')}
                disabled={disabled}
                onClick={() => setOpenMenu(openMenu === 'table' ? null : 'table')}
              >
                <Table2 className="h-3.5 w-3.5" />
              </ToolbarButton>
              {openMenu === 'table' && (
                <div className="absolute right-0 top-8 z-30 w-44 rounded-md border border-slate-200 bg-white p-1.5 shadow-lg text-xs space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                      setOpenMenu(null);
                    }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 cursor-pointer"
                  >
                    Insert 3×3 table
                  </button>
                  {editor.isActive('table') && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().addRowAfter().run();
                          setOpenMenu(null);
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 cursor-pointer"
                      >
                        Add row below
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().addColumnAfter().run();
                          setOpenMenu(null);
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 cursor-pointer"
                      >
                        Add column right
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().deleteRow().run();
                          setOpenMenu(null);
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 cursor-pointer"
                      >
                        Delete row
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().deleteColumn().run();
                          setOpenMenu(null);
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-100 cursor-pointer"
                      >
                        Delete column
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          editor.chain().focus().deleteTable().run();
                          setOpenMenu(null);
                        }}
                        className="w-full text-left px-2 py-1.5 rounded text-red-600 hover:bg-red-50 cursor-pointer"
                      >
                        Delete table
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            <ToolbarButton
              title="Clear Formatting"
              disabled={disabled}
              onClick={() => editor.chain().focus().clearNodes().unsetAllMarks().run()}
            >
              <RemoveFormatting className="h-3.5 w-3.5" />
            </ToolbarButton>
          </>
        )}

        <div className="ml-auto flex items-center gap-0.5 pl-1">
          <ToolbarButton
            title={previewMode ? 'Back to Editor' : 'Preview Formatted Output'}
            active={previewMode}
            onClick={() => {
              setOpenMenu(null);
              setPreviewMode((p) => !p);
            }}
          >
            <Eye className="h-3.5 w-3.5" />
          </ToolbarButton>
          <ToolbarButton
            title={expanded ? 'Collapse Editor' : 'Expand Editor'}
            active={expanded}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </ToolbarButton>
        </div>
      </div>

      {/* Editor Surface / Safe Preview */}
      {previewMode ? (
        <div className={`px-3 py-2.5 overflow-y-auto ${heightCls}`}>
          <RichTextPreview html={value} />
        </div>
      ) : (
        <div className={`mmk-rte overflow-y-auto ${heightCls}`}>
          <EditorContent editor={editor} />
        </div>
      )}

      {/* Footer stats */}
      <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/50 px-3 py-1 rounded-b-md text-[11px] text-slate-400">
        <span>{previewMode ? 'Formatted preview' : 'Rich text editor'}</span>
        <span className="font-mono tabular-nums">
          {wordCount} {wordCount === 1 ? 'word' : 'words'} · {charCount} chars
        </span>
      </div>
    </div>
  );
}
