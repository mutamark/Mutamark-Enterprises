import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Download,
  Eye,
  FilePlus2,
  FileText,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { apiRequest, exportToCsv } from '../../../lib/api.ts';
import { generateUpperSnakeCode } from '../../../lib/sku-barcode.ts';
import {
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Select,
  StatusText,
} from '../../ui/Primitives.tsx';
import { RichTextEditor, RichTextPreview } from '../../ui/RichTextEditor.tsx';
import type {
  EmployeeDocumentItem,
  EmployeeItem,
  HrDocumentTemplateItem,
  MergeFieldItem,
} from './HrmTypes.ts';

const DOC_CATEGORIES = [
  'OFFER',
  'CONTRACT',
  'ONBOARDING',
  'POLICY',
  'COMPENSATION',
  'DISCIPLINARY',
  'CERTIFICATE',
  'EXIT',
  'GENERAL',
] as const;

const todayStr = () => new Date().toISOString().slice(0, 10);

function categoryLabel(cat: string): string {
  return cat.charAt(0) + cat.slice(1).toLowerCase();
}

export function HrTemplateEditorModal({
  open,
  businessId,
  editing,
  mergeFields,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  editing: HrDocumentTemplateItem | null;
  mergeFields: MergeFieldItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('OFFER');
  const [subject, setSubject] = useState('');
  const [description, setDescription] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [autoCode, setAutoCode] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setAutoCode(false);
      setCode(editing.code);
      setName(editing.name);
      setCategory(editing.category);
      setSubject(editing.subject);
      setDescription(editing.description ?? '');
      setBodyHtml(editing.bodyHtml);
    } else {
      setAutoCode(true);
      setCode('');
      setName('');
      setCategory('GENERAL');
      setSubject('{{fullName}} — Document Title');
      setDescription('');
      setBodyHtml(
        '<h2>{{companyName}}</h2><p><strong>Date:</strong> {{issueDate}} | <strong>Ref:</strong> {{documentNumber}}</p><p><strong>To:</strong> {{fullName}} ({{employeeCode}})</p><p>Dear {{firstName}},</p><p>Enter template content here using merge fields such as {{position}}, {{department}}, and {{baseSalary}}.</p>',
      );
    }
  }, [open, editing]);

  const insertMergeTag = (key: string) => {
    const token = `{{${key}}}`;
    setBodyHtml((prev) => {
      if (!prev.trim()) return `<p>${token}</p>`;
      const lastClose = prev.lastIndexOf('</p>');
      if (lastClose !== -1 && lastClose === prev.trimEnd().length - 4) {
        return `${prev.slice(0, lastClose)} ${token}</p>`;
      }
      return `${prev}<p>${token}</p>`;
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bodyHtml.trim()) {
      onNotify('error', 'Template content cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await apiRequest(`/api/v1/businesses/${businessId}/hrm/document-templates/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name,
            category,
            subject,
            description: description || null,
            bodyHtml,
          }),
        });
        onNotify('success', `Template "${name}" updated (version incremented).`);
      } else {
        await apiRequest(`/api/v1/businesses/${businessId}/hrm/document-templates`, {
          method: 'POST',
          body: JSON.stringify({
            code: code.toUpperCase().replace(/\s+/g, '_'),
            name,
            category,
            subject,
            description: description || null,
            bodyHtml,
          }),
        });
        onNotify('success', `Template "${name}" created.`);
      }
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save HR document template.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={editing ? `Edit Template — ${editing.code} (v${editing.version})` : 'New HR Document Template'}
      subtitle="Use placeholders like {{fullName}} or {{baseSalary}} to auto-fill employee details when generating documents."
      onClose={onClose}
      maxWidth="max-w-4xl"
    >
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Template Code" hint={editing ? 'Immutable code' : autoCode ? 'Auto from name' : 'Custom code'}>
            <Input
              value={code}
              onChange={(e) => {
                setAutoCode(false);
                setCode(e.target.value.toUpperCase());
              }}
              placeholder="Auto-generated if blank"
              disabled={Boolean(editing)}
            />
          </Field>
          <Field label="Template Name" required>
            <Input
              value={name}
              onChange={(e) => {
                const nextName = e.target.value;
                setName(nextName);
                if (!editing && autoCode) {
                  setCode(nextName.trim() ? generateUpperSnakeCode(nextName, [], 40) : '');
                }
              }}
              placeholder="e.g. Internship Offer Letter"
              required
            />
          </Field>
          <Field label="Category" required>
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              {DOC_CATEGORIES.map((c) => (
                <option key={c} value={c}>{categoryLabel(c)}</option>
              ))}
            </Select>
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Document Title / Subject" required>
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Offer of Employment — {{position}}" required />
          </Field>
          <Field label="Short Description">
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="When should HR use this template?" />
          </Field>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-700">Click to Insert Merge Field into Body</span>
            <span className="text-[11px] text-slate-400">Escaped safely on generation</span>
          </div>
          <div className="flex flex-wrap gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-2 max-h-28 overflow-y-auto">
            {mergeFields.map((mf) => (
              <button
                key={mf.key}
                type="button"
                onClick={() => insertMergeTag(mf.key)}
                title={`Insert {{${mf.key}}}`}
                className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-mono text-slate-700 hover:border-[#112240] hover:text-[#112240] cursor-pointer transition-colors"
              >
                {`{{${mf.key}}}`}
              </button>
            ))}
          </div>
        </div>

        <Field label="Template Content" required>
          <RichTextEditor value={bodyHtml} onChange={setBodyHtml} minHeightClass="min-h-[240px] max-h-[420px]" />
        </Field>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : editing ? 'Save New Version' : 'Create Template'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function GenerateHrDocumentModal({
  open,
  businessId,
  employees,
  templates,
  presetEmployeeId,
  presetTemplateId,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  employees: EmployeeItem[];
  templates: HrDocumentTemplateItem[];
  presetEmployeeId?: string;
  presetTemplateId?: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [employeeId, setEmployeeId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const [issueDate, setIssueDate] = useState(todayStr());
  const [expiryDate, setExpiryDate] = useState('');
  const [fileReference, setFileReference] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('GENERAL');
  const [contentHtml, setContentHtml] = useState('');
  const [merging, setMerging] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const emp = presetEmployeeId || employees[0]?.id || '';
    const tpl = presetTemplateId || templates[0]?.id || '';
    setEmployeeId(emp);
    setTemplateId(tpl);
    setIssueDate(todayStr());
    setExpiryDate('');
    setFileReference('');
    setTitle('');
    setContentHtml('');
  }, [open, presetEmployeeId, presetTemplateId, employees, templates]);

  const loadMergedPreview = useCallback(
    async (empId: string, tplId: string, dateVal: string) => {
      if (!empId || !tplId) return;
      setMerging(true);
      try {
        const res = await apiRequest<{ title: string; category: string; contentHtml: string }>(
          `/api/v1/businesses/${businessId}/hrm/documents/preview-merge`,
          {
            method: 'POST',
            body: JSON.stringify({ employeeId: empId, templateId: tplId, issueDate: dateVal }),
          },
        );
        setTitle(res.title);
        setCategory(res.category);
        setContentHtml(res.contentHtml);
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Unable to merge template.');
      } finally {
        setMerging(false);
      }
    },
    [businessId, onNotify],
  );

  useEffect(() => {
    if (open && employeeId && templateId) {
      loadMergedPreview(employeeId, templateId, issueDate);
    }
  }, [open, employeeId, templateId]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveDocument = async (status: 'DRAFT' | 'ISSUED') => {
    if (!employeeId) {
      onNotify('error', 'Select an employee first.');
      return;
    }
    if (!title.trim() || !contentHtml.trim()) {
      onNotify('error', 'Document title and content are required.');
      return;
    }
    setSaving(true);
    try {
      const res = await apiRequest<{ document: EmployeeDocumentItem }>(`/api/v1/businesses/${businessId}/hrm/documents`, {
        method: 'POST',
        body: JSON.stringify({
          employeeId,
          templateId: templateId || null,
          category,
          title,
          contentHtml,
          issueDate,
          expiryDate: expiryDate || null,
          fileReference: fileReference || null,
          status,
        }),
      });
      onNotify('success', `Document ${res.document.documentNumber} saved as ${status}.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save HR document.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Generate Employee Document from Template"
      subtitle="Automatically populates employee, salary, department, and statutory fields. Review or customize before saving or issuing."
      onClose={onClose}
      maxWidth="max-w-4xl"
    >
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Employee" required>
            <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
              <option value="">Select employee...</option>
              {employees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.employeeCode} — {emp.fullName}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Document Template">
            <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
              <option value="">Blank custom document</option>
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name} (v{tpl.version})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Issue Date" required>
            <div className="flex gap-2">
              <Input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
              {templateId && employeeId && (
                <Button
                  size="sm"
                  variant="secondary"
                  title="Re-merge template with latest employee data"
                  onClick={() => loadMergedPreview(employeeId, templateId, issueDate)}
                  disabled={merging}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${merging ? 'animate-spin' : ''}`} />
                </Button>
              )}
            </div>
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Document Title" required>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Offer of Employment" />
          </Field>
          <Field label="Expiry Date (Optional)">
            <Input type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
          </Field>
          <Field label="External / File Ref (Optional)">
            <Input value={fileReference} onChange={(e) => setFileReference(e.target.value)} placeholder="e.g. HR-Cabinet-A3 / Signed scan" />
          </Field>
        </div>

        <Field label={merging ? 'Merging template fields...' : 'Personalized Document Content'} required>
          <RichTextEditor value={contentHtml} onChange={setContentHtml} minHeightClass="min-h-[240px] max-h-[420px]" />
        </Field>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="secondary" disabled={saving || merging} onClick={() => saveDocument('DRAFT')}>
            Save as Draft
          </Button>
          <Button disabled={saving || merging} onClick={() => saveDocument('ISSUED')}>
            Save &amp; Issue
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function HrDocumentViewerModal({
  document: doc,
  businessId,
  canApprove,
  canEdit,
  onClose,
  onChanged,
  onNotify,
}: {
  document: EmployeeDocumentItem | null;
  businessId: string;
  canApprove: boolean;
  canEdit: boolean;
  onClose: () => void;
  onChanged: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftBody, setDraftBody] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!doc) return;
    setEditing(false);
    setDraftTitle(doc.title);
    setDraftBody(doc.contentHtml);
  }, [doc]);

  if (!doc) return null;

  const updateDraft = async () => {
    setBusy(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/documents/${doc.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: draftTitle,
          contentHtml: draftBody,
          expiryDate: doc.expiryDate,
          fileReference: doc.fileReference,
        }),
      });
      onNotify('success', `Draft ${doc.documentNumber} saved.`);
      setEditing(false);
      onChanged();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update draft.');
    } finally {
      setBusy(false);
    }
  };

  const transition = async (status: 'ISSUED' | 'SIGNED' | 'ARCHIVED') => {
    setBusy(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/documents/${doc.id}/status`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      });
      onNotify('success', `${doc.documentNumber} marked ${status}.`);
      onChanged();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to update status.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={Boolean(doc)}
      title={doc.title}
      subtitle={`${doc.documentNumber} · ${doc.employeeCode} — ${doc.employeeName} · Status: ${doc.status}`}
      onClose={onClose}
      maxWidth="max-w-4xl"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 border-b border-slate-200 pb-3 no-print">
          <div className="flex flex-wrap items-center gap-4">
            <span>Issue Date: <strong className="font-mono text-slate-800">{doc.issueDate}</strong></span>
            <span>Category: <strong className="text-slate-800">{categoryLabel(doc.category)}</strong></span>
            {doc.expiryDate && <span>Expiry: <strong className="font-mono text-slate-800">{doc.expiryDate}</strong></span>}
            {doc.fileReference && <span>Ref: <strong className="font-mono text-slate-800">{doc.fileReference}</strong></span>}
          </div>
          <Button size="sm" variant="secondary" onClick={() => window.print()}>
            <Printer className="h-3.5 w-3.5" /> Print
          </Button>
        </div>

        {editing ? (
          <div className="space-y-3">
            <Field label="Document Title"><Input value={draftTitle} onChange={(e) => setDraftTitle(e.target.value)} /></Field>
            <RichTextEditor value={draftBody} onChange={setDraftBody} minHeightClass="min-h-[260px]" />
          </div>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-white p-6 print:border-0 print:p-0">
            <RichTextPreview html={doc.contentHtml} />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 no-print">
          <div className="flex items-center gap-2">
            {doc.status === 'DRAFT' && canEdit && !editing && (
              <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                <Pencil className="h-3.5 w-3.5" /> Edit Draft
              </Button>
            )}
            {doc.status === 'DRAFT' && canEdit && editing && (
              <>
                <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>Cancel Edit</Button>
                <Button size="sm" disabled={busy} onClick={updateDraft}>Save Changes</Button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            {canApprove && doc.status === 'DRAFT' && !editing && (
              <Button size="sm" disabled={busy} onClick={() => transition('ISSUED')}>
                <Check className="h-3.5 w-3.5" /> Issue Document
              </Button>
            )}
            {canApprove && doc.status === 'ISSUED' && (
              <Button size="sm" disabled={busy} onClick={() => transition('SIGNED')}>
                <Check className="h-3.5 w-3.5" /> Mark Signed
              </Button>
            )}
            {canApprove && doc.status !== 'ARCHIVED' && !editing && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => transition('ARCHIVED')}>
                Archive
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

export function HrDocumentsPanel({
  businessId,
  employees,
  canCreate,
  canEdit,
  canApprove,
  canDelete = false,
  onNotify,
}: {
  businessId: string;
  employees: EmployeeItem[];
  canCreate: boolean;
  canEdit: boolean;
  canApprove: boolean;
  canDelete?: boolean;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [subTab, setSubTab] = useState<'documents' | 'templates'>('documents');
  const [templates, setTemplates] = useState<HrDocumentTemplateItem[]>([]);
  const [mergeFields, setMergeFields] = useState<MergeFieldItem[]>([]);
  const [documents, setDocuments] = useState<EmployeeDocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [editingTpl, setEditingTpl] = useState<HrDocumentTemplateItem | null>(null);
  const [openTplModal, setOpenTplModal] = useState(false);
  const [openGenModal, setOpenGenModal] = useState(false);
  const [presetTplId, setPresetTplId] = useState<string | undefined>(undefined);
  const [viewDoc, setViewDoc] = useState<EmployeeDocumentItem | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      const [tplRes, docRes] = await Promise.all([
        apiRequest<{ templates: HrDocumentTemplateItem[]; mergeFields: MergeFieldItem[] }>(
          `/api/v1/businesses/${businessId}/hrm/document-templates`,
        ),
        apiRequest<{ documents: EmployeeDocumentItem[] }>(
          `/api/v1/businesses/${businessId}/hrm/documents${qs.toString() ? `?${qs.toString()}` : ''}`,
        ),
      ]);
      setTemplates(tplRes.templates);
      setMergeFields(tplRes.mergeFields);
      setDocuments(docRes.documents);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to load HR documents.');
    } finally {
      setLoading(false);
    }
  }, [businessId, search, statusFilter, onNotify]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const archiveTemplate = async (tpl: HrDocumentTemplateItem) => {
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/hrm/document-templates/${tpl.id}`, { method: 'DELETE' });
      onNotify('success', `Template "${tpl.name}" archived.`);
      await loadAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to archive template.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSubTab('documents')}
            className={`px-3 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
              subTab === 'documents' ? 'bg-[#112240] text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Employee Documents ({documents.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('templates')}
            className={`px-3 py-1.5 rounded-md font-medium cursor-pointer transition-colors ${
              subTab === 'templates' ? 'bg-[#112240] text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Document Templates ({templates.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {subTab === 'documents' && (
            <>
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search title, #, employee..."
                className="w-48"
              />
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-32">
                <option value="">All Status</option>
                <option value="DRAFT">Draft</option>
                <option value="ISSUED">Issued</option>
                <option value="SIGNED">Signed</option>
                <option value="ARCHIVED">Archived</option>
              </Select>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  exportToCsv(
                    'hr-employee-documents.csv',
                    ['Document Number', 'Employee Code', 'Employee Name', 'Category', 'Title', 'Template', 'Issue Date', 'Expiry Date', 'Status', 'File Ref'],
                    documents.map((d) => [
                      d.documentNumber,
                      d.employeeCode,
                      d.employeeName,
                      d.category,
                      d.title,
                      d.templateName ?? 'Custom',
                      d.issueDate,
                      d.expiryDate ?? '',
                      d.status,
                      d.fileReference ?? '',
                    ]),
                  )
                }
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </Button>
              {canCreate && (
                <Button
                  size="sm"
                  onClick={() => {
                    setPresetTplId(undefined);
                    setOpenGenModal(true);
                  }}
                >
                  <FilePlus2 className="h-3.5 w-3.5" /> Generate from Template
                </Button>
              )}
            </>
          )}
          {subTab === 'templates' && canCreate && (
            <Button
              size="sm"
              onClick={() => {
                setEditingTpl(null);
                setOpenTplModal(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" /> New Template
            </Button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="rounded-lg border border-slate-200 bg-white px-6 py-10 text-center text-sm text-slate-400">
          Loading HR documents &amp; templates...
        </div>
      ) : subTab === 'documents' ? (
        documents.length === 0 ? (
          <EmptyState
            title="No employee HR documents yet"
            description="Select any reusable template (Offer Letter, Employment Contract, NDA, Confirmation, Warning, or Clearance Form) to auto-generate personalized employee records."
            action={
              canCreate ? (
                <Button onClick={() => { setPresetTplId(undefined); setOpenGenModal(true); }}>
                  <FilePlus2 className="h-4 w-4" /> Generate from Template
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="rounded-lg border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                <tr>
                  <th className="px-4 py-2.5 text-left">Doc #</th>
                  <th className="px-4 py-2.5 text-left">Employee</th>
                  <th className="px-4 py-2.5 text-left">Title</th>
                  <th className="px-4 py-2.5 text-left">Category</th>
                  <th className="px-4 py-2.5 text-left">Issue Date</th>
                  <th className="px-4 py-2.5 text-left">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {documents.map((doc) => (
                  <tr key={doc.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 font-mono text-slate-600">{doc.documentNumber}</td>
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{doc.employeeName}</span>
                      <span className="block font-mono text-[11px] text-slate-400">{doc.employeeCode}</span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-900">
                      <span className="font-medium">{doc.title}</span>
                      {doc.templateName && <span className="block text-[11px] text-slate-400">From: {doc.templateName}</span>}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">{categoryLabel(doc.category)}</td>
                    <td className="px-4 py-2.5 font-mono text-slate-600">{doc.issueDate}</td>
                    <td className="px-4 py-2.5"><StatusText status={doc.status} /></td>
                    <td className="px-4 py-2.5 text-right">
                      <Button size="sm" variant="ghost" onClick={() => setViewDoc(doc)}>
                        <Eye className="h-3.5 w-3.5" /> View
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {templates.map((tpl) => (
            <div key={tpl.id} className="rounded-lg border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileText className="h-4 w-4 text-[#112240] shrink-0" />
                    <h4 className="text-sm font-semibold text-slate-900 truncate">{tpl.name}</h4>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">v{tpl.version}</span>
                </div>
                <p className="text-[11px] font-mono text-slate-500">{tpl.code} · {categoryLabel(tpl.category)}</p>
                {tpl.description && <p className="text-xs text-slate-600">{tpl.description}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-1.5">
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setEditingTpl(tpl);
                        setOpenTplModal(true);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5" /> Edit
                    </Button>
                  )}
                  {canDelete && (
                    <Button size="sm" variant="ghost" onClick={() => archiveTemplate(tpl)} title="Archive template">
                      <Trash2 className="h-3.5 w-3.5 text-slate-500" />
                    </Button>
                  )}
                </div>
                {canCreate && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setPresetTplId(tpl.id);
                      setOpenGenModal(true);
                    }}
                  >
                    <FilePlus2 className="h-3.5 w-3.5" /> Use Template
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <HrTemplateEditorModal
        open={openTplModal}
        businessId={businessId}
        editing={editingTpl}
        mergeFields={mergeFields}
        onClose={() => setOpenTplModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <GenerateHrDocumentModal
        open={openGenModal}
        businessId={businessId}
        employees={employees}
        templates={templates}
        presetTemplateId={presetTplId}
        onClose={() => setOpenGenModal(false)}
        onSaved={loadAll}
        onNotify={onNotify}
      />
      <HrDocumentViewerModal
        document={viewDoc}
        businessId={businessId}
        canApprove={canApprove}
        canEdit={canEdit}
        onClose={() => setViewDoc(null)}
        onChanged={loadAll}
        onNotify={onNotify}
      />
    </div>
  );
}
