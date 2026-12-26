import React, { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Boxes,
  CheckCircle2,
  FolderKanban,
  Landmark,
  Receipt,
  ShieldCheck,
  ShoppingBag,
  Stamp,
  UserCheck,
} from 'lucide-react';
import { PWAInstallButton } from '../ui/PwaControls.tsx';

interface LandingPageViewProps {
  onOpenLogin: () => void;
  onOpenStore: () => void;
}

const CAPABILITIES = [
  {
    icon: Receipt,
    title: 'Sales, Invoicing & POS',
    detail: 'Quotations, sales orders, delivery notes, credit control, multi-tender POS with shift Z-reports, and printable A4/80mm receipts.',
  },
  {
    icon: Boxes,
    title: 'Inventory & Procurement',
    detail: 'Multi-warehouse FIFO/WAC cost layers, batch & expiry tracking, RFQs, comparative statements, GRNs, and 3-way invoice matching.',
  },
  {
    icon: BookOpen,
    title: 'Double-Entry Accounting',
    detail: 'Event-driven General Ledger, Tanzania 18% VAT control reconciliation, bank reconciliation, P&L, Balance Sheet, and period locking.',
  },
  {
    icon: UserCheck,
    title: 'HRM & Statutory Payroll',
    detail: 'Employee records, contracts, rich-text HR document templates, attendance, leave, staff loans, and NSSF/PAYE/SDL/WCF payroll runs.',
  },
  {
    icon: FolderKanban,
    title: 'Assets, Projects & Docs',
    detail: 'Fixed-asset depreciation journals, project budgets and tasks, warranties & claims, plus version-controlled document repositories.',
  },
  {
    icon: Stamp,
    title: 'Approvals, Sign & Portals',
    detail: 'Multi-level routing, delegations, cryptographic ECDSA P-256 signatures, customer/supplier portals, and dual-control bank changes.',
  },
];

const HERO_IMG = '/src/assets/images/landing_erp_hero_1798277599886.jpg';
const WAREHOUSE_IMG = '/src/assets/images/landing_warehouse_ops_1798277600913.jpg';

export function LandingPageView({ onOpenLogin, onOpenStore }: LandingPageViewProps) {
  const [heroFailed, setHeroFailed] = useState(false);
  const [opsFailed, setOpsFailed] = useState(false);

  const [fullName, setFullName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitState, setSubmitState] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const handleSubmitLead = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitState(null);
    setSubmitting(true);
    try {
      const resp = await fetch('/api/v1/public/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName, companyName, email, phone, message }),
      });
      const data = (await resp.json()) as { message?: string; error?: string };
      if (!resp.ok) {
        setSubmitState({ type: 'err', text: data.error || 'Unable to submit enquiry.' });
      } else {
        setSubmitState({
          type: 'ok',
          text: data.message || 'Thank you. Our Mutamark Enterprises team will reach out shortly.',
        });
        setFullName('');
        setCompanyName('');
        setEmail('');
        setPhone('');
        setMessage('');
      }
    } catch {
      setSubmitState({ type: 'err', text: 'Network error. Please try again.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900">
      {/* 3-Zone Header */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-6">
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="h-8 w-8 rounded-lg bg-[#0b1628] text-white flex items-center justify-center font-bold text-sm">
              M
            </div>
            <span className="font-[Plus_Jakarta_Sans] text-base font-semibold tracking-tight text-slate-900 whitespace-nowrap">
              Mutamark
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <a href="#capabilities" className="hover:text-slate-900 transition-colors whitespace-nowrap">
              Capabilities
            </a>
            <a href="#operations" className="hover:text-slate-900 transition-colors whitespace-nowrap">
              Operations
            </a>
            <button
              type="button"
              onClick={onOpenStore}
              className="hover:text-slate-900 transition-colors whitespace-nowrap cursor-pointer"
            >
              Online Store
            </button>
            <a href="#contact" className="hover:text-slate-900 transition-colors whitespace-nowrap">
              Contact
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenStore}
              className="md:hidden inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
            >
              <ShoppingBag className="h-4 w-4" />
              Store
            </button>
            <button
              type="button"
              onClick={onOpenLogin}
              className="inline-flex items-center justify-center rounded-lg bg-[#112240] px-4 py-2 text-sm font-medium text-white hover:bg-[#1b365d] transition-colors whitespace-nowrap cursor-pointer"
            >
              Sign in
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="relative bg-[#0b1628] text-white overflow-hidden">
        {!heroFailed && (
          <img
            src={HERO_IMG}
            alt="Mutamark Enterprises corporate headquarters in Dar es Salaam at dusk"
            onError={() => setHeroFailed(true)}
            className="absolute inset-0 h-full w-full object-cover object-center opacity-45"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-r from-[#0b1628] via-[#0b1628]/85 to-[#0b1628]/50" />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20 sm:py-28 lg:py-32">
          <div className="max-w-2xl space-y-6">
            <p className="font-mono text-xs tracking-wider uppercase text-slate-300">
              Mutamark Enterprises · Dar es Salaam, Tanzania
            </p>
            <h1 className="font-[Plus_Jakarta_Sans] text-4xl sm:text-5xl lg:text-[54px] font-semibold leading-[1.1] tracking-tight text-white text-balance">
              One integrated ledger for every branch, store, and business line.
            </h1>
            <p className="text-base sm:text-lg text-slate-200 leading-relaxed max-w-xl">
              Multi-business ERP engineered for Tanzania operations—connecting inventory costing, double-entry finance, statutory payroll, digital approvals, and direct online commerce on a single PostgreSQL source of truth.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onOpenLogin}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1d63b8] px-5 py-3 text-sm font-medium text-white hover:bg-[#1956a0] transition-colors cursor-pointer"
              >
                Open ERP Workspace
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onOpenStore}
                className="inline-flex items-center gap-2 rounded-lg border border-white/25 bg-white/5 px-5 py-3 text-sm font-medium text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <ShoppingBag className="h-4 w-4" />
                Browse Online Store
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Proof Strip — Concrete System Specifications */}
      <section className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 grid grid-cols-2 lg:grid-cols-4 gap-6 lg:gap-8">
          <div className="space-y-1">
            <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">133</p>
            <p className="text-xs sm:text-sm text-slate-600">Relational PostgreSQL tables</p>
          </div>
          <div className="space-y-1">
            <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">18%</p>
            <p className="text-xs sm:text-sm text-slate-600">Version-controlled Tanzania VAT</p>
          </div>
          <div className="space-y-1">
            <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">15</p>
            <p className="text-xs sm:text-sm text-slate-600">Granular RBAC permission actions</p>
          </div>
          <div className="space-y-1">
            <p className="font-mono text-2xl sm:text-3xl font-semibold text-slate-900 tabular-nums">TZS</p>
            <p className="text-xs sm:text-sm text-slate-600">FIFO costing &amp; East Africa Time</p>
          </div>
        </div>
      </section>

      {/* Capabilities Grid */}
      <section id="capabilities" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-24 space-y-10">
        <div className="max-w-2xl space-y-3">
          <p className="font-mono text-xs uppercase tracking-wider text-[#1d63b8]">Platform Architecture</p>
          <h2 className="font-[Plus_Jakarta_Sans] text-3xl sm:text-4xl font-semibold tracking-tight text-slate-900 text-balance">
            Enter information once. Reconcile across finance and stock automatically.
          </h2>
          <p className="text-base text-slate-600 leading-relaxed">
            Every operational document—from a goods receipt to a storefront checkout—posts deterministically with decimal precision, business isolation, and an append-only audit trail.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-px bg-slate-200 border border-slate-200 rounded-xl overflow-hidden">
          {CAPABILITIES.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="bg-white p-7 space-y-3">
                <Icon className="h-5 w-5 text-[#112240]" />
                <h3 className="text-base font-semibold text-slate-900">{item.title}</h3>
                <p className="text-sm text-slate-600 leading-relaxed">{item.detail}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Asymmetric Operations Showcase */}
      <section id="operations" className="bg-white border-y border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-24 grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-center">
          <div className="lg:col-span-6 space-y-5">
            <p className="font-mono text-xs uppercase tracking-wider text-[#1d63b8]">Warehouse &amp; Commerce</p>
            <h2 className="font-[Plus_Jakarta_Sans] text-3xl font-semibold tracking-tight text-slate-900 text-balance">
              Direct supply from Dar es Salaam warehouses to online buyers.
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Publish selected products straight from your ERP catalog to the public storefront with live stock availability, server-calculated VAT totals, promotional codes, and Mobile Money / Cash on Delivery order capture.
            </p>
            <div className="space-y-2.5 pt-2 text-sm text-slate-700">
              <div className="flex items-start gap-2.5">
                <Landmark className="h-4 w-4 text-[#112240] shrink-0 mt-0.5" />
                <span>M-Pesa, Airtel Money, Mixx by Yas, and Bank Transfer integration profiles ready for sandbox or live keys.</span>
              </div>
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="h-4 w-4 text-[#112240] shrink-0 mt-0.5" />
                <span>SHA-256 hashed REST API keys, HMAC-SHA256 signed webhooks, and strict SSRF protection on outbound calls.</span>
              </div>
            </div>
            <div className="pt-3">
              <button
                type="button"
                onClick={onOpenStore}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-900 hover:bg-slate-50 transition-colors cursor-pointer"
              >
                Visit Online Store
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="aspect-[4/3] w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
              {!opsFailed ? (
                <img
                  src={WAREHOUSE_IMG}
                  alt="Mutamark distribution warehouse operations with organized shelving"
                  onError={() => setOpsFailed(true)}
                  className="h-full w-full object-cover object-center"
                />
              ) : (
                <div className="h-full w-full flex items-center justify-center bg-[#0b1628] text-slate-200 text-sm">
                  Mutamark Distribution Operations
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Contact / Lead Capture Section */}
      <section id="contact" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 sm:py-24">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-14 items-start">
          <div className="lg:col-span-5 space-y-4">
            <p className="font-mono text-xs uppercase tracking-wider text-[#1d63b8]">Enterprise Enquiries</p>
            <h2 className="font-[Plus_Jakarta_Sans] text-3xl font-semibold tracking-tight text-slate-900 text-balance">
              Request corporate onboarding or bulk supply pricing.
            </h2>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Submit your contact details to reach the Mutamark Enterprises operations team. Enquiries are logged directly inside the ERP leads desk for follow-up.
            </p>
            <div className="pt-4 border-t border-slate-200 text-sm text-slate-600 space-y-1.5">
              <p className="font-medium text-slate-900">Head Office</p>
              <p>Samora Avenue, Dar es Salaam, Tanzania</p>
              <p className="font-mono text-xs text-slate-500">+255 22 211 0000 · sales@mutamark.co.tz</p>
            </div>
          </div>

          <form
            onSubmit={handleSubmitLead}
            className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-4"
          >
            {submitState && (
              <div
                className={`rounded-lg border px-4 py-3 text-sm flex items-start gap-2.5 ${
                  submitState.type === 'ok'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                {submitState.type === 'ok' && <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />}
                <span>{submitState.text}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Full name *</span>
                <input
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Amina Hassan"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#1d63b8] focus:outline-none focus:ring-2 focus:ring-[#1d63b8]/15"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Company</span>
                <input
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="Company or organization"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#1d63b8] focus:outline-none focus:ring-2 focus:ring-[#1d63b8]/15"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Work email *</span>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.co.tz"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#1d63b8] focus:outline-none focus:ring-2 focus:ring-[#1d63b8]/15"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-slate-700">Phone</span>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+255 7XX XXX XXX"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#1d63b8] focus:outline-none focus:ring-2 focus:ring-[#1d63b8]/15"
                />
              </label>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">How can we help? *</span>
              <textarea
                required
                minLength={8}
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Tell us about your branches, inventory, or supply requirements."
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm focus:border-[#1d63b8] focus:outline-none focus:ring-2 focus:ring-[#1d63b8]/15"
              />
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center rounded-lg bg-[#112240] px-5 py-2.5 text-sm font-medium text-white hover:bg-[#1b365d] transition-colors disabled:opacity-60 cursor-pointer"
            >
              {submitting ? 'Submitting...' : 'Send enquiry'}
            </button>
          </form>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-xs text-slate-500">
            © {new Date().getFullYear()} Mutamark Enterprises. Dar es Salaam, Tanzania.
          </p>
          <div className="flex items-center gap-5 text-xs font-medium text-slate-600">
            <button type="button" onClick={onOpenStore} className="hover:text-slate-900 cursor-pointer">
              Online Store
            </button>
            <button type="button" onClick={onOpenLogin} className="hover:text-slate-900 cursor-pointer">
              ERP Sign In
            </button>
            <PWAInstallButton variant="subtle" />
          </div>
        </div>
      </footer>
    </div>
  );
}
