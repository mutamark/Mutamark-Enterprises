import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiRequest, formatMoney } from '../../../lib/api.ts';
import { generateUpperSnakeCode } from '../../../lib/sku-barcode.ts';
import { Button, Field, Input, Modal, Select } from '../../ui/Primitives.tsx';
import { RichTextEditor } from '../../ui/RichTextEditor.tsx';
import type {
  BankAccountItem,
  ExpenseItem,
  FinanceCategoryItem,
  GlAccountOption,
  TaxCodeOption,
  TaxFilingItem,
} from './FinanceTypes.ts';

const todayStr = () => new Date().toISOString().slice(0, 10);

export function NewBankAccountModal({
  open,
  businessId,
  glAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  glAccounts: GlAccountOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [accountType, setAccountType] = useState<'BANK' | 'CASH' | 'MOBILE_MONEY'>('BANK');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [glAccountId, setGlAccountId] = useState('');
  const [institutionName, setInstitutionName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [branchName, setBranchName] = useState('');
  const [swiftCode, setSwiftCode] = useState('');
  const [currency, setCurrency] = useState('TZS');
  const [notes, setNotes] = useState('');
  const [autoCode, setAutoCode] = useState(true);
  const [saving, setSaving] = useState(false);

  const assetAccounts = glAccounts.filter((a) => a.accountType === 'ASSET' && a.isActive);

  useEffect(() => {
    if (open) setAutoCode(true);
  }, [open]);

  useEffect(() => {
    if (open && !glAccountId && assetAccounts.length > 0) {
      const preferred = assetAccounts.find((a) => a.subType === 'BANK' || a.subType === 'CASH') ?? assetAccounts[0];
      setGlAccountId(preferred.id);
    }
  }, [open, glAccountId, assetAccounts]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/bank-accounts`, {
        method: 'POST',
        body: JSON.stringify({
          code: code.trim(),
          name: name.trim(),
          accountType,
          glAccountId,
          institutionName: institutionName.trim() || null,
          accountNumber: accountNumber.trim() || null,
          branchName: branchName.trim() || null,
          swiftCode: swiftCode.trim() || null,
          currency: currency.trim() || 'TZS',
          notes: notes || null,
        }),
      });
      onNotify('success', `Account ${name} created.`);
      setCode('');
      setName('');
      setInstitutionName('');
      setAccountNumber('');
      setBranchName('');
      setSwiftCode('');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to create account.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Cash, Bank or Mobile Money Account" onClose={onClose} maxWidth="max-w-xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Account Type" required>
            <Select value={accountType} onChange={(e) => setAccountType(e.target.value as 'BANK' | 'CASH' | 'MOBILE_MONEY')}>
              <option value="BANK">Bank Account</option>
              <option value="CASH">Cash Drawer / Petty Cash</option>
              <option value="MOBILE_MONEY">Mobile Money (M-Pesa / Tigo / Airtel)</option>
            </Select>
          </Field>
          <Field label="Code" hint={autoCode ? 'Auto from name' : 'Custom code'}>
            <Input
              value={code}
              onChange={(e) => {
                setAutoCode(false);
                setCode(e.target.value.toUpperCase());
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Account Name" required>
            <Input
              value={name}
              onChange={(e) => {
                const nextName = e.target.value;
                setName(nextName);
                if (autoCode) setCode(nextName.trim() ? generateUpperSnakeCode(nextName, [], 30) : '');
              }}
              placeholder="e.g. CRDB Operating TZS"
              required
            />
          </Field>
          <Field label="Currency" required>
            <Input value={currency} onChange={(e) => setCurrency(e.target.value)} placeholder="TZS" required />
          </Field>
        </div>
        <Field label="Linked GL Control Account" required>
          <Select value={glAccountId} onChange={(e) => setGlAccountId(e.target.value)} required>
            <option value="">Select GL account...</option>
            {assetAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} — {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Institution / Provider">
            <Input value={institutionName} onChange={(e) => setInstitutionName(e.target.value)} placeholder="CRDB / NMB / Vodacom" />
          </Field>
          <Field label="Account / Till Number">
            <Input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} placeholder="0150..." />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Branch">
            <Input value={branchName} onChange={(e) => setBranchName(e.target.value)} placeholder="Dar es Salaam" />
          </Field>
          <Field label="SWIFT / BIC">
            <Input value={swiftCode} onChange={(e) => setSwiftCode(e.target.value)} placeholder="CORUTZTZ" />
          </Field>
        </div>
        <Field label="Notes">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Optional bank mandate or handling notes..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Account'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function CashBankTxModal({
  open,
  businessId,
  bankAccounts,
  glAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  bankAccounts: BankAccountItem[];
  glAccounts: GlAccountOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [txType, setTxType] = useState<'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'BANK_CHARGE' | 'INTEREST'>('TRANSFER');
  const [txDate, setTxDate] = useState(todayStr());
  const [bankAccountId, setBankAccountId] = useState('');
  const [counterpartyBankAccountId, setCounterpartyBankAccountId] = useState('');
  const [offsetGlAccountId, setOffsetGlAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !bankAccountId && bankAccounts.length > 0) {
      setBankAccountId(bankAccounts[0].id);
    }
  }, [open, bankAccountId, bankAccounts]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/cash-bank-transactions`, {
        method: 'POST',
        body: JSON.stringify({
          txType,
          txDate,
          bankAccountId,
          counterpartyBankAccountId: txType === 'TRANSFER' ? counterpartyBankAccountId : null,
          offsetGlAccountId: txType === 'TRANSFER' ? null : offsetGlAccountId || null,
          amount,
          reference: reference.trim() || null,
          description: description.trim(),
          notes: notes || null,
        }),
      });
      onNotify('success', 'Cash/bank transaction posted to General Ledger.');
      setAmount('');
      setReference('');
      setDescription('');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post transaction.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Post Cash or Bank Transaction" subtitle="Automatically generates a balanced General Ledger entry." onClose={onClose} maxWidth="max-w-xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Transaction Type" required>
            <Select value={txType} onChange={(e) => setTxType(e.target.value as typeof txType)}>
              <option value="TRANSFER">Internal Account Transfer</option>
              <option value="DEPOSIT">Cash Deposit / Capital Injection</option>
              <option value="WITHDRAWAL">Cash Withdrawal / Drawings</option>
              <option value="BANK_CHARGE">Bank / Mobile Money Charge</option>
              <option value="INTEREST">Bank Interest Earned</option>
            </Select>
          </Field>
          <Field label="Date" required>
            <Input type="date" value={txDate} onChange={(e) => setTxDate(e.target.value)} required />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label={txType === 'TRANSFER' ? 'Source Account' : 'Bank / Cash Account'} required>
            <Select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} required>
              <option value="">Select account...</option>
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
              ))}
            </Select>
          </Field>
          {txType === 'TRANSFER' ? (
            <Field label="Destination Account" required>
              <Select value={counterpartyBankAccountId} onChange={(e) => setCounterpartyBankAccountId(e.target.value)} required>
                <option value="">Select destination...</option>
                {bankAccounts.filter((b) => b.id !== bankAccountId).map((b) => (
                  <option key={b.id} value={b.id}>{b.name} ({b.code})</option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="Offset GL Account" hint="Leave blank to use default system mapping">
              <Select value={offsetGlAccountId} onChange={(e) => setOffsetGlAccountId(e.target.value)}>
                <option value="">Default mapping</option>
                {glAccounts.filter((a) => a.isActive).map((a) => (
                  <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Amount" required>
            <Input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" required />
          </Field>
          <Field label="Reference / Slip #">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. DEP-90812" />
          </Field>
        </div>
        <Field label="Description" required>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Brief reason for this entry" required />
        </Field>
        <Field label="Detailed Notes">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Supporting details or bank reference notes..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post Transaction'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewCategoryModal({
  open,
  businessId,
  glAccounts,
  taxCodes,
  defaultType,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  glAccounts: GlAccountOption[];
  taxCodes: TaxCodeOption[];
  defaultType: 'EXPENSE' | 'INCOME';
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [categoryType, setCategoryType] = useState<'EXPENSE' | 'INCOME'>(defaultType);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [glAccountId, setGlAccountId] = useState('');
  const [defaultTaxCodeId, setDefaultTaxCodeId] = useState('');
  const [description, setDescription] = useState('');
  const [autoCode, setAutoCode] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCategoryType(defaultType);
  }, [defaultType]);

  useEffect(() => {
    if (open) setAutoCode(true);
  }, [open]);

  const filteredGl = glAccounts.filter((a) =>
    categoryType === 'EXPENSE' ? a.accountType === 'EXPENSE' || a.accountType === 'COGS' : a.accountType === 'REVENUE',
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/categories`, {
        method: 'POST',
        body: JSON.stringify({
          categoryType,
          code: code.trim(),
          name: name.trim(),
          glAccountId,
          defaultTaxCodeId: defaultTaxCodeId || null,
          description: description || null,
        }),
      });
      onNotify('success', `Category ${name} added.`);
      setCode('');
      setName('');
      setDescription('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to save category.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Finance Category" onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Type" required>
            <Select value={categoryType} onChange={(e) => setCategoryType(e.target.value as 'EXPENSE' | 'INCOME')}>
              <option value="EXPENSE">Expense Category</option>
              <option value="INCOME">Other Income Category</option>
            </Select>
          </Field>
          <Field label="Code" hint={autoCode ? 'Auto from name' : 'Custom code'}>
            <Input
              value={code}
              onChange={(e) => {
                setAutoCode(false);
                setCode(e.target.value.toUpperCase());
              }}
              placeholder="Auto-generated if blank"
            />
          </Field>
        </div>
        <Field label="Category Name" required>
          <Input
            value={name}
            onChange={(e) => {
              const nextName = e.target.value;
              setName(nextName);
              if (autoCode) setCode(nextName.trim() ? generateUpperSnakeCode(nextName, [], 30) : '');
            }}
            placeholder="e.g. Software & Cloud Hosting"
            required
          />
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Mapped GL Account" required>
            <Select value={glAccountId} onChange={(e) => setGlAccountId(e.target.value)} required>
              <option value="">Select GL account...</option>
              {filteredGl.map((a) => (
                <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
              ))}
            </Select>
          </Field>
          <Field label="Default Tax Code">
            <Select value={defaultTaxCodeId} onChange={(e) => setDefaultTaxCodeId(e.target.value)}>
              <option value="">None / Exempt</option>
              {taxCodes.filter((t) => t.isActive).map((t) => (
                <option key={t.id} value={t.id}>{t.code} ({Number(t.rate)}%)</option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Description">
          <RichTextEditor value={description} onChange={setDescription} placeholder="Describe what belongs in this category..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Create Category'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewExpenseModal({
  open,
  businessId,
  categories,
  taxCodes,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  categories: FinanceCategoryItem[];
  taxCodes: TaxCodeOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const expenseCats = categories.filter((c) => c.categoryType === 'EXPENSE' && c.isActive);
  const [categoryId, setCategoryId] = useState('');
  const [payeeName, setPayeeName] = useState('');
  const [expenseDate, setExpenseDate] = useState(todayStr());
  const [amount, setAmount] = useState('');
  const [taxCodeId, setTaxCodeId] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'CARD'>('BANK_TRANSFER');
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && !categoryId && expenseCats.length > 0) setCategoryId(expenseCats[0].id);
  }, [open, categoryId, expenseCats]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/expenses`, {
        method: 'POST',
        body: JSON.stringify({
          categoryId,
          payeeName: payeeName.trim(),
          expenseDate,
          amount,
          taxCodeId: taxCodeId || null,
          taxInclusive,
          paymentMethod,
          reference: reference.trim() || null,
          description: description.trim(),
          notes: notes || null,
          submitImmediately: true,
        }),
      });
      onNotify('success', 'Expense voucher submitted for approval.');
      setPayeeName('');
      setAmount('');
      setReference('');
      setDescription('');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to submit expense.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="New Expense Voucher Request" subtitle="Follows maker-checker approval before posting to the ledger." onClose={onClose} maxWidth="max-w-xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Expense Category" required>
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
              <option value="">Select category...</option>
              {expenseCats.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.glCode})</option>
              ))}
            </Select>
          </Field>
          <Field label="Expense Date" required>
            <Input type="date" value={expenseDate} onChange={(e) => setExpenseDate(e.target.value)} required />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Payee / Vendor" required>
            <Input value={payeeName} onChange={(e) => setPayeeName(e.target.value)} placeholder="e.g. TANESCO, TotalEnergies" required />
          </Field>
          <Field label="Intended Payment Method">
            <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="MOBILE_MONEY">Mobile Money (M-Pesa / Tigo / Airtel)</option>
              <option value="CHEQUE">Cheque</option>
              <option value="CARD">Card</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Amount" required>
            <Input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" required />
          </Field>
          <Field label="Tax / VAT Code">
            <Select value={taxCodeId} onChange={(e) => setTaxCodeId(e.target.value)}>
              <option value="">No VAT / 0%</option>
              {taxCodes.filter((t) => t.isActive).map((t) => (
                <option key={t.id} value={t.id}>{t.code} ({Number(t.rate)}%)</option>
              ))}
            </Select>
          </Field>
          <Field label="Tax Mode">
            <Select value={taxInclusive ? 'INCL' : 'EXCL'} onChange={(e) => setTaxInclusive(e.target.value === 'INCL')}>
              <option value="EXCL">Tax Exclusive</option>
              <option value="INCL">Tax Inclusive</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Description" required>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Monthly showroom power bill" required />
          </Field>
          <Field label="Receipt / Invoice Ref">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="EFD / Receipt #" />
          </Field>
        </div>
        <Field label="Supporting Notes & Justification">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Attach context for the approver..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Submitting...' : 'Submit Request'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function PayExpenseModal({
  expense,
  businessId,
  currency,
  bankAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  expense: ExpenseItem | null;
  businessId: string;
  currency: string;
  bankAccounts: BankAccountItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [paidFromAccountId, setPaidFromAccountId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'CARD'>('BANK_TRANSFER');
  const [paymentDate, setPaymentDate] = useState(todayStr());
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (expense && bankAccounts.length > 0) {
      setPaidFromAccountId(bankAccounts[0].glAccountId);
      setPaymentMethod((expense.paymentMethod as typeof paymentMethod) || 'BANK_TRANSFER');
      setReference(expense.reference ?? '');
    }
  }, [expense, bankAccounts]);

  if (!expense) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/expenses/${expense.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          paidFromAccountId,
          paymentMethod,
          paymentDate,
          reference: reference.trim() || null,
        }),
      });
      onNotify('success', `Expense ${expense.expenseNumber} paid and posted to GL.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to pay expense.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(expense)} title={`Pay Expense ${expense.expenseNumber}`} subtitle={`${expense.payeeName} — ${formatMoney(expense.totalAmount, currency)}`} onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs space-y-1">
          <div className="flex justify-between"><span>Subtotal</span><span className="font-mono tabular-nums">{formatMoney(expense.subtotal, currency)}</span></div>
          <div className="flex justify-between"><span>Input VAT</span><span className="font-mono tabular-nums">{formatMoney(expense.taxAmount, currency)}</span></div>
          <div className="flex justify-between font-semibold text-slate-900 pt-1 border-t border-slate-200"><span>Total Payout</span><span className="font-mono tabular-nums">{formatMoney(expense.totalAmount, currency)}</span></div>
        </div>
        <Field label="Paid From Account" required>
          <Select value={paidFromAccountId} onChange={(e) => setPaidFromAccountId(e.target.value)} required>
            {bankAccounts.map((b) => (
              <option key={b.id} value={b.glAccountId}>{b.name} ({b.glCode})</option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Method" required>
            <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
              <option value="CASH">Cash</option>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="MOBILE_MONEY">Mobile Money</option>
              <option value="CHEQUE">Cheque</option>
              <option value="CARD">Card</option>
            </Select>
          </Field>
          <Field label="Payment Date" required>
            <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} required />
          </Field>
        </div>
        <Field label="Payment Reference">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Transfer / M-Pesa Ref #" />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Confirm & Post Payment'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewOtherIncomeModal({
  open,
  businessId,
  categories,
  bankAccounts,
  taxCodes,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  categories: FinanceCategoryItem[];
  bankAccounts: BankAccountItem[];
  taxCodes: TaxCodeOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const incomeCats = categories.filter((c) => c.categoryType === 'INCOME' && c.isActive);
  const [categoryId, setCategoryId] = useState('');
  const [payerName, setPayerName] = useState('');
  const [incomeDate, setIncomeDate] = useState(todayStr());
  const [amount, setAmount] = useState('');
  const [taxCodeId, setTaxCodeId] = useState('');
  const [taxInclusive, setTaxInclusive] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER' | 'MOBILE_MONEY' | 'CHEQUE' | 'CARD'>('BANK_TRANSFER');
  const [depositAccountId, setDepositAccountId] = useState('');
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      if (!categoryId && incomeCats.length > 0) setCategoryId(incomeCats[0].id);
      if (!depositAccountId && bankAccounts.length > 0) setDepositAccountId(bankAccounts[0].glAccountId);
    }
  }, [open, categoryId, incomeCats, depositAccountId, bankAccounts]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/income`, {
        method: 'POST',
        body: JSON.stringify({
          categoryId,
          payerName: payerName.trim(),
          incomeDate,
          amount,
          taxCodeId: taxCodeId || null,
          taxInclusive,
          paymentMethod,
          depositAccountId,
          reference: reference.trim() || null,
          description: description.trim(),
          notes: notes || null,
        }),
      });
      onNotify('success', 'Other income receipt posted to General Ledger.');
      setPayerName('');
      setAmount('');
      setReference('');
      setDescription('');
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post income.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Record Other Income Receipt" subtitle="Non-inventory income posted directly to cash/bank and revenue GL." onClose={onClose} maxWidth="max-w-xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Income Category" required>
            <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} required>
              <option value="">Select category...</option>
              {incomeCats.map((c) => (
                <option key={c.id} value={c.id}>{c.name} ({c.glCode})</option>
              ))}
            </Select>
          </Field>
          <Field label="Receipt Date" required>
            <Input type="date" value={incomeDate} onChange={(e) => setIncomeDate(e.target.value)} required />
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="Received From / Payer" required>
            <Input value={payerName} onChange={(e) => setPayerName(e.target.value)} placeholder="e.g. CRDB Interest, Supplier Rebate" required />
          </Field>
          <Field label="Deposit Account" required>
            <Select value={depositAccountId} onChange={(e) => setDepositAccountId(e.target.value)} required>
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.glAccountId}>{b.name} ({b.glCode})</option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Amount" required>
            <Input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
          </Field>
          <Field label="Output VAT">
            <Select value={taxCodeId} onChange={(e) => setTaxCodeId(e.target.value)}>
              <option value="">Exempt / 0%</option>
              {taxCodes.filter((t) => t.isActive).map((t) => (
                <option key={t.id} value={t.id}>{t.code} ({Number(t.rate)}%)</option>
              ))}
            </Select>
          </Field>
          <Field label="Tax Mode">
            <Select value={taxInclusive ? 'INCL' : 'EXCL'} onChange={(e) => setTaxInclusive(e.target.value === 'INCL')}>
              <option value="EXCL">Tax Exclusive</option>
              <option value="INCL">Tax Inclusive</option>
            </Select>
          </Field>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Field label="Method">
            <Select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as typeof paymentMethod)}>
              <option value="BANK_TRANSFER">Bank Transfer</option>
              <option value="CASH">Cash</option>
              <option value="MOBILE_MONEY">Mobile Money</option>
              <option value="CHEQUE">Cheque</option>
              <option value="CARD">Card</option>
            </Select>
          </Field>
          <Field label="Reference">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Slip / Ref #" />
          </Field>
          <Field label="Description" required>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Receipt description" required />
          </Field>
        </div>
        <Field label="Notes">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Additional details..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post Income Receipt'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function NewTaxFilingModal({
  open,
  businessId,
  defaultStart,
  defaultEnd,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  defaultStart: string;
  defaultEnd: string;
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [taxType, setTaxType] = useState<'VAT' | 'WITHHOLDING' | 'SDL'>('VAT');
  const [periodStart, setPeriodStart] = useState(defaultStart);
  const [periodEnd, setPeriodEnd] = useState(defaultEnd);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setPeriodStart(defaultStart);
    setPeriodEnd(defaultEnd);
  }, [defaultStart, defaultEnd]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/tax-filings`, {
        method: 'POST',
        body: JSON.stringify({ taxType, periodStart, periodEnd, notes: notes || null }),
      });
      onNotify('success', `${taxType} return draft created from live sales, purchases & expenses.`);
      setNotes('');
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to prepare tax return.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Prepare Statutory Tax Return" subtitle="Snapshots Output VAT, Input VAT and Net Tax Payable for the selected period." onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Tax Type" required>
          <Select value={taxType} onChange={(e) => setTaxType(e.target.value as typeof taxType)}>
            <option value="VAT">TRA Value Added Tax (VAT 18%)</option>
            <option value="WITHHOLDING">Withholding Tax</option>
            <option value="SDL">Skills & Development Levy (SDL)</option>
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Period Start" required>
            <Input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} required />
          </Field>
          <Field label="Period End" required>
            <Input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} required />
          </Field>
        </div>
        <Field label="Notes">
          <RichTextEditor value={notes} onChange={setNotes} placeholder="Filing reference or review comments..." compact />
        </Field>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Calculating...' : 'Generate Return Draft'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function SettleTaxFilingModal({
  filing,
  businessId,
  currency,
  bankAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  filing: TaxFilingItem | null;
  businessId: string;
  currency: string;
  bankAccounts: BankAccountItem[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [paymentDate, setPaymentDate] = useState(todayStr());
  const [paymentReference, setPaymentReference] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (filing && bankAccounts.length > 0) {
      setPaymentAccountId(bankAccounts[0].glAccountId);
      setPaymentReference(filing.paymentReference ?? '');
    }
  }, [filing, bankAccounts]);

  if (!filing) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/tax-filings/${filing.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({ paymentAccountId, paymentDate, paymentReference: paymentReference.trim() }),
      });
      onNotify('success', `Tax filing ${filing.filingNumber} settled and cleared in GL.`);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to settle tax filing.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={Boolean(filing)} title={`Settle ${filing.filingNumber}`} subtitle={`Clears GL 2100 Output VAT & GL 1300 Input VAT`} onClose={onClose} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs space-y-1">
          <div className="flex justify-between"><span>Output VAT (Dr 2100)</span><span className="font-mono tabular-nums">{formatMoney(filing.outputTax, currency)}</span></div>
          <div className="flex justify-between"><span>Input VAT (Cr 1300)</span><span className="font-mono tabular-nums">{formatMoney(filing.inputTax, currency)}</span></div>
          <div className="flex justify-between font-semibold text-slate-900 pt-1 border-t border-slate-200"><span>Net Tax Payable</span><span className="font-mono tabular-nums">{formatMoney(filing.netTaxPayable, currency)}</span></div>
        </div>
        <Field label="Remittance Account" required>
          <Select value={paymentAccountId} onChange={(e) => setPaymentAccountId(e.target.value)} required>
            {bankAccounts.map((b) => (
              <option key={b.id} value={b.glAccountId}>{b.name} ({b.glCode})</option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Payment Date" required>
            <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} required />
          </Field>
          <Field label="TRA Control / Ref #" required>
            <Input value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} placeholder="9910..." required />
          </Field>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Settling...' : 'Post Settlement Entry'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function OpeningBalanceModal({
  open,
  businessId,
  glAccounts,
  onClose,
  onSaved,
  onNotify,
}: {
  open: boolean;
  businessId: string;
  glAccounts: GlAccountOption[];
  onClose: () => void;
  onSaved: () => void;
  onNotify: (t: 'success' | 'error', m: string) => void;
}) {
  const [asOfDate, setAsOfDate] = useState(todayStr());
  const [description, setDescription] = useState('Initial GL Opening Balances');
  const [autoBalanceEquity, setAutoBalanceEquity] = useState(true);
  const [lines, setLines] = useState<Array<{ accountId: string; debit: string; credit: string }>>([
    { accountId: '', debit: '', credit: '' },
    { accountId: '', debit: '', credit: '' },
  ]);
  const [saving, setSaving] = useState(false);

  const updateLine = (idx: number, patch: Partial<{ accountId: string; debit: string; credit: string }>) => {
    setLines((prev) => prev.map((l, i) => (i === idx ? { ...l, ...patch } : l)));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = lines
      .filter((l) => l.accountId && (Number(l.debit || 0) > 0 || Number(l.credit || 0) > 0))
      .map((l) => ({ accountId: l.accountId, debit: l.debit || '0', credit: l.credit || '0' }));
    if (cleaned.length === 0) {
      onNotify('error', 'Enter at least one opening balance line.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/v1/businesses/${businessId}/finance/opening-balances`, {
        method: 'POST',
        body: JSON.stringify({ asOfDate, description: description.trim(), autoBalanceEquity, lines: cleaned }),
      });
      onNotify('success', 'Opening balance batch posted to General Ledger.');
      setLines([
        { accountId: '', debit: '', credit: '' },
        { accountId: '', debit: '', credit: '' },
      ]);
      onSaved();
      onClose();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to post opening balances.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} title="Post Controlled Opening Balances" subtitle="Creates a balanced GL opening journal entry with audit trail." onClose={onClose} maxWidth="max-w-2xl">
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Field label="As Of Date" required>
            <Input type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} required />
          </Field>
          <Field label="Description" required>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} required />
          </Field>
        </div>
        <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
          <div className="grid grid-cols-12 gap-2 px-3 py-2 bg-slate-50 text-[11px] font-semibold text-slate-600">
            <span className="col-span-6">GL Account</span>
            <span className="col-span-2 text-right">Debit</span>
            <span className="col-span-3 text-right">Credit</span>
            <span className="col-span-1" />
          </div>
          {lines.map((line, idx) => (
            <div key={idx} className="grid grid-cols-12 gap-2 px-3 py-2 items-center">
              <div className="col-span-6">
                <Select value={line.accountId} onChange={(e) => updateLine(idx, { accountId: e.target.value })}>
                  <option value="">Select account...</option>
                  {glAccounts.filter((a) => a.isActive).map((a) => (
                    <option key={a.id} value={a.id}>{a.code} — {a.name}</option>
                  ))}
                </Select>
              </div>
              <div className="col-span-2">
                <Input type="number" step="0.01" min="0" value={line.debit} onChange={(e) => updateLine(idx, { debit: e.target.value, credit: e.target.value ? '' : line.credit })} placeholder="0.00" className="text-right font-mono" />
              </div>
              <div className="col-span-3">
                <Input type="number" step="0.01" min="0" value={line.credit} onChange={(e) => updateLine(idx, { credit: e.target.value, debit: e.target.value ? '' : line.debit })} placeholder="0.00" className="text-right font-mono" />
              </div>
              <div className="col-span-1 flex justify-end">
                <button
                  type="button"
                  onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-slate-400 hover:text-red-600 cursor-pointer"
                  aria-label="Remove line"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={() => setLines((p) => [...p, { accountId: '', debit: '', credit: '' }])}>
            <Plus className="h-3.5 w-3.5" /> Add Line
          </Button>
          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" checked={autoBalanceEquity} onChange={(e) => setAutoBalanceEquity(e.target.checked)} />
            Auto-balance difference to 3100 Opening Balance Equity
          </label>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Posting...' : 'Post Opening Balances'}</Button>
        </div>
      </form>
    </Modal>
  );
}
