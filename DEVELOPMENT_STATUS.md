# Mutamark ERP — Development Status Report

**Owner:** Mutamark Enterprises  
**Localization:** Tanzania · Currency `TZS` · Timezone `Africa/Dar_es_Salaam` · Default VAT `18%` (version-controlled) · Default Costing `FIFO` (configurable per business)  
**Database:** Cloud SQL for PostgreSQL (`europe-west2`) with Drizzle ORM  
**Authentication:** Firebase Authentication (Google Sign-In verified server-side via `firebase-admin`) + PostgreSQL RBAC  
**Reference:** `MUTAMARK_ERP_SYSTEM_0f6d952f.pdf` (20-page SRS)

---

## Completed Modules

### Phase 1 — System Foundation, Administration, Businesses & Permissions
- **Multi-Business Registration & Management** (`businesses`, `business_settings`)
  - TIN, VRN, BRELA registration, TZS currency, `Africa/Dar_es_Salaam`, configurable VAT rate, FIFO/Weighted Average costing, fiscal year start month, decimal precision.
  - Atomic business provisioning (Head Office branch, Main Warehouse, 6 core departments, 3 Tanzania VAT tax codes, 19 document numbering sequences, current Fiscal Year + 12 monthly periods).
- **Organizational Structure** (`branches`, `warehouses`, `departments`)
  - Full CRUD, search, CSV export, soft delete/archival with dependency checks, cross-tenant foreign-key validation.
- **User Management & Scoped RBAC** (`users`, `roles`, `permissions`, `role_permissions`, `user_business_roles`)
  - All **15 SRS permission actions** (`VIEW`, `CREATE`, `EDIT`, `DELETE`, `APPROVE`, `REJECT`, `PRINT`, `EXPORT`, `IMPORT`, `DOWNLOAD`, `SIGN`, `PAY`, `CANCEL`, `REVERSE`, `MANAGE_SETTINGS`).
  - All **11 SRS system roles** (`Super Administrator`, `Business Administrator`, `Branch Manager`, `Accountant`, `Procurement Officer`, `Salesperson`, `Cashier`, `Storekeeper`, `HR Officer`, `Project Manager`, `Auditor`) + custom business roles.
  - Pre-invitation workflow, suspend/activate controls, and business/branch/warehouse/department role scoping.
- **Version-Controlled Tax Codes** (`tax_codes`) — Tanzania `VAT18`, `ZERO`, `EXEMPT` seeded per business; reusing a code bumps version without mutating historical rates.
- **Fiscal Years & Accounting Periods** (`fiscal_years`, `accounting_periods`) — Open, Closed, and Locked states (locked periods require Super Admin to reopen).
- **Document Numbering Sequences** (`document_sequences`) — 19 pre-configured document types with live formatted preview and reset frequency rules.
- **System & Operational Settings** (`business_settings`) — Date format, EN/SW language preference, session timeout, negative-stock control, adjustment approvals, three-way matching, maker-checker, invoice QR codes, barcode standard, backup schedule, invoice terms & receipt footer.
- **Immutable Audit Trail & Login History** (`audit_logs`, `login_history`) — Paginated, filterable, searchable audit log with before/after JSON snapshots (secret fields redacted) and CSV export.
- **Corporate UI Shell** — Split-screen login page, collapsible navy sidebar, business switcher, live database global search, breadcrumb header, responsive mobile drawer, and notification toasts.

### Phase 2 — Master Data, Inventory (FIFO/WAC) & Shared Double-Entry Accounting Core
- **Customers, Suppliers & Master Lookups** (`customer_groups`, `contacts`, `product_categories`, `brands`, `units_of_measure`, `pricing_groups`)
  - Unified Customer, Supplier, and Both contact directory with Tanzania TIN/VRN, payment terms, credit limits, opening balances, loyalty points, customer groups, search, CSV export, and archival.
  - Seeded defaults per business: 10 Units of Measure, 3 Customer Groups, 2 Pricing Groups, 2 Product Categories, and 1 default Brand.
- **Products & Services Catalog** (`products`)
  - Single products, services, and combos with SKU/barcode, category, brand, UoM, tax code link, purchase/selling/wholesale/minimum selling prices, reorder level, and batch/serial/expiry/warranty tracking flags.
- **Inventory & FIFO/WAC Cost Layer Engine** (`stock_balances`, `stock_batches`, `stock_documents`, `stock_document_lines`, `stock_movements`, `stock_cost_layers`)
  - Real-time stock balances locked with `SELECT ... FOR UPDATE`, negative-stock enforcement driven by `business_settings`, FIFO layer consumption (`received_at ASC, created_at ASC`), and configurable Weighted Average costing.
  - Atomic stock document posting for Opening Stock, Goods Receipt, Stock Transfer (preserving exact FIFO cost layers across warehouses), Stock Adjustment, Stock Count, Damaged, Lost, and Expired stock — with automatic balanced General Ledger posting via configurable posting rules.
  - Low-stock and expiring-batch alerts, immutable movement ledger, and CSV exports.
- **Shared Double-Entry Accounting Core** (`chart_of_accounts`, `account_posting_rules`, `journal_entries`, `journal_entry_lines`)
  - Tanzania default Chart of Accounts (21 accounts, `1000`–`6200`) and 10 configurable event-driven posting rules.
  - Atomic journal engine powered by `decimal.js` (`NUMERIC(19,4)` money / `NUMERIC(19,6)` qty & unit cost), open accounting period guard, idempotency key protection, cross-tenant account ownership checks, controlled reversals via mirror entries, Trial Balance view, and live Inventory Subledger vs. General Ledger Reconciliation.
- **Atomic Document Numbering Service** (`src/server/services/sequence.ts`) — row-locked sequential numbering for all document types using `document_sequences`.

### Phase 3 — Procurement, Purchasing & Supplier Payments
- **Procurement Policy & Multi-Level Approvals** (`procurement_policies`) — Configurable minimum quotation count, Level 1/Level 2 approval thresholds, 3-way match price tolerance percentage, PO requirement for GRNs, and maker-checker enforcement.
- **Purchase Requisitions (PR)** (`purchase_requisitions`, `purchase_requisition_lines`) — Multi-line requests with warehouse/department links, priority levels, automatic approval-level routing, submit/approve/reject actions, and audit logs.
- **RFQs, Supplier Quotations & Comparative Statements** (`rfqs`, `rfq_suppliers`, `rfq_lines`, `supplier_quotations`, `supplier_quotation_lines`) — Multi-supplier RFQ issuance, quotation capture with lead time/bonus items/taxes, side-by-side Comparative Statement highlighting the lowest offer, and atomic awarding into a Draft Purchase Order.
- **Purchase Orders (PO)** (`purchase_orders`, `purchase_order_lines`) — Discounts, bonus items, VAT tax codes, approval/cancel workflow, partial receipt tracking, and direct GRN handoff.
- **Goods Received Notes (GRN) & Supplier Evaluation** (`goods_received_notes`, `goods_received_note_lines`, `supplier_evaluations`) — Partial or direct receipts, batch/expiry tracking, zero-cost bonus items feeding FIFO cost layers, automatic GL posting (`Dr 1200 Inventory / Cr 1210 GRNI`), and on-time/quality supplier ratings.
- **Supplier Invoices & 3-Way Matching** (`supplier_invoices`, `supplier_invoice_lines`) — Automatic PO vs. GRN vs. Invoice quantity and price-tolerance verification, price variance posting, Input VAT Receivable (`1300`) recognition, GRNI clearing to Accounts Payable (`2000`), direct expense bills, and CSV export.
- **Purchase Returns / Debit Notes** (`purchase_returns`, `purchase_return_lines`) — Atomic FIFO stock issue out, balanced AP/Inventory/Input VAT reversal journal, and optional invoice balance reduction.
- **Supplier Payment Vouchers & Aging Reports** (`supplier_payments`, `supplier_payment_allocations`) — Full/partial allocations across open invoices, Bank/Cash/Mobile Money/Cheque methods (`Dr 2000 AP / Cr Cash/Bank`), live AP Aging report (`Current / 1–30 / 31–60 / 60+`), and Supplier Performance summary.

### Phase 4 — Sales, Quotations, Invoicing & Point of Sale (POS)
- **Quotations & Proforma Invoices** (`sales_quotations`, `sales_quotation_lines`) — Tax-inclusive and tax-exclusive pricing, line discounts, rich-text terms/notes, approval/rejection workflow, and atomic conversion into confirmed Sales Orders.
- **Sales Orders & Delivery Notes** (`sales_orders`, `sales_order_lines`, `delivery_notes`, `delivery_note_lines`) — Multi-line order tracking with delivered/invoiced quantities, driver/vehicle dispatch metadata, automatic FIFO/WAC inventory deduction, and COGS General Ledger posting (`Dr 5000 COGS / Cr 1200 Inventory`).
- **Sales Invoices, Credit Control & Printing** (`sales_invoices`, `sales_invoice_lines`, `sales_invoice_payments`) — Cash, Credit, and Split-Tender sales, automatic customer credit-limit enforcement, idempotency protection, skipped double-deduction when linked to a Delivery Note, balanced double-entry posting (`Cash/Bank/Mobile Money/AR`, `4000 Sales Revenue`, `2100 Output VAT`, `5000 COGS`, `1200 Inventory`), gift receipts, verification QR payload string, and printable A4 invoice / 80mm thermal receipt preview.
- **Sales Returns / Credit Notes** (`sales_returns`, `sales_return_lines`) — Optional warehouse restocking into inventory, balanced revenue/VAT/COGS reversals, and customer balance credit or cash/mobile money/bank refund.
- **Customer Payments, AR Aging & Statements** (`customer_payments`, `customer_payment_allocations`) — Row-locked multi-invoice receipt allocations, live AR Aging report (`Current / 1–30 / 31–60 / 60+`), CSV export, and printable customer ledger statement.
- **Point of Sale Terminal** (`pos_registers`, `pos_sessions`, `pos_held_sales`) — Register setup, shift open/close with Tanzania cash denominations (`10,000`–`50 TZS`), immutable Z-report numbering, fast barcode Enter-to-add lookup, Hold/Resume suspended sales, multi-tender split checkout with change calculation, and offline checkout queue guarded by unique `idempotency_key` replay protection.

### Phase 5 — Accounting, Finance, Tax, Cash & Banking
- **Bank, Cash & Mobile Money Accounts** (`bank_accounts`) — Linked directly to GL control accounts (`1000` Cash on Hand, `1010` Main Bank TZS, `1020` Mobile Money Clearing) with live book balances derived from `journal_entry_lines`.
- **Cash & Bank Transactions and Cash Book** (`cash_bank_transactions`) — Atomic deposits, withdrawals, internal transfers, bank charges, and interest receipts with balanced GL entries and running-balance Cash Book register + CSV export.
- **Bank Reconciliation** (`bank_reconciliations`, `bank_reconciliation_lines`) — Load uncleared GL bank lines as of statement date, tick cleared entries, save drafts, and finalize only when statement balance matches cleared items (`difference = 0.00`).
- **Expense & Other Income Workflows** (`finance_categories`, `expenses`, `other_incomes`) — Configurable GL/VAT-mapped categories, Tanzania tax-inclusive/exclusive calculation via `decimal.js`, maker-checker approval enforcement (`business_settings.enforceMakerChecker`), payout posting (`Dr Expense + Dr 1300 Input VAT / Cr Cash/Bank`), controlled refund reversals, and non-inventory income receipts.
- **Financial Statements & GL Drill-Down** — Real-time Profit & Loss (Gross Profit & Net Profit), Balance Sheet (Assets = Liabilities + Equity + Unclosed Earnings with balance variance check), Cash Flow Statement (opening/inflows/outflows/closing grouped by module), and Account-level General Ledger statement with running balances, print view, and CSV export.
- **Tax Management & TRA VAT Filings** (`tax_filings`) — Live subledger vs. GL control account reconciliation (`1300` Input VAT / `2100` Output VAT across sales invoices/returns, supplier invoices/returns, paid expenses, and other income), draft return snapshots, mark filed, and atomic settlement journals.
- **Controlled Opening Balances & Year-End Closing** (`opening_balance_batches`) — Balanced cut-over opening journal batches (optional auto-balance to `3100 Opening Balance Equity`) and fiscal year-end close transferring net Revenue/COGS/Expenses to `3200 Retained Earnings` while locking all periods in the fiscal year.

### Phase 6 — HRM, Attendance, Leave & Payroll
- **Employee Lifecycle, Positions & Contracts** (`job_positions`, `employees`, `employee_contracts`, `employee_history_events`, `performance_reviews`) — Auto-generated employee codes (`EMP-0001`), department/position assignment, Tanzania statutory identifiers (NSSF, TIN, NIDA), bank/mobile money payout details, initial employment contract creation, immutable career/history event log, and performance review records.
- **HR Document Templates & Employee Documents** (`hr_document_templates`, `employee_documents`) — 8 pre-seeded Tanzania-ready templates (Offer Letter, Employment Contract, Probation Confirmation, NDA, Written Warning, Promotion & Salary Revision, Notice of Termination, Exit Clearance Form), rich-text template editor with clickable `{{mergeField}}` placeholders and version tracking, XSS-safe server-side merge preview/generation (`HRD-YYYY-XXXX`), `DRAFT → ISSUED → SIGNED → ARCHIVED` lifecycle linked to employee history, printable A4 view, and CSV export.
- **Attendance & Overtime Tracking** (`attendance_records`) — Daily clock-in/out and status tracking (`PRESENT`, `ABSENT`, `LATE`, `LEAVE`, `HALF_DAY`), working/overtime hours feeding directly into monthly payroll runs.
- **Leave Management** (`leave_types`, `leave_requests`) — Configurable leave types (6 seeded Tanzania defaults), balance/request submission, approval/rejection workflow with audit trails.
- **Staff Loans & Salary Advances** (`employee_loans`) — Request, maker-checker disbursement (`Dr 1150 Staff Loans & Advances / Cr Bank/Cash/Mobile Money`), monthly installment recovery integrated into payroll, and live outstanding balance tracking.
- **Salary Structure & Configurable Tanzania Payroll** (`payroll_settings`, `salary_components`, `employee_salary_components`, `payroll_runs`, `payroll_run_lines`) — Configurable Tanzania Mainland statutory rules (NSSF 10%/10%, SDL 3.5%, WCF 0.5%, progressive PAYE bands, 1.5x OT multiplier, 195 std monthly hours), recurring allowances/deductions, `decimal.js` payslip engine (`PAY-YYYY-XXXXXX`), maker-checker approval posting accrual journal (`Dr 6100 Salaries & Wages / Cr 2200 Salaries & Statutory Payables + Cr 1150 Staff Loans`), loan balance reductions, payment disbursement (`Dr 2200 / Cr Bank/Cash`), printable payslips, and CSV exports.

### Phase 7 — Fixed Assets, Projects, Tasks, Warranties, Maintenance & Document Management
- **Fixed Assets & GL Depreciation** (`asset_categories`, `fixed_assets`, `asset_depreciation_schedules`, `asset_transfers`, `asset_maintenance_logs`) — 5 seeded capital categories linked to GL (`1500` Fixed Assets, `1510` Accumulated Depreciation, `6300` Depreciation Expense, `4200`/`6310` Disposal Gain/Loss), auto-coded `AST-YYYY-XXXX`, optional acquisition JE, Straight-Line & Declining-Balance monthly depreciation capped at salvage value with idempotency, transfers with immutable history, physical verification timestamps, preventive/corrective maintenance scheduling, and disposal/write-off journals.
- **Projects, Milestones & Profitability** (`projects`, `project_milestones`, `project_financials`) — Auto-coded `PRJ-YYYY-XXXX`, budgets, client/manager links, milestone tracking, revenue/expense entries rolling up into live profit and budget variance calculations.
- **Tasks, Checklists & Comments** (`tasks`, `task_checklists`, `task_comments`) — Auto-coded `TSK-YYYY-XXXX`, project or general tasks, priorities, status workflow, task dependencies, checklists, and team comment threads.
- **Warranties & Service Claims** (`warranty_records`, `warranty_claims`) — Auto-coded `WRN-YYYY-XXXX` certificates and `CLM-YYYY-XXXX` repair/replace/refund/reject claim resolution.
- **Central Document Management Repository** (`document_folders`, `documents`, `document_versions`) — 6 seeded folders, auto-coded `DOC-YYYY-XXXX`, rich-text version control (`v1`, `v2`, …) with change summaries, access classifications, and retention policy expiry tracking.

### Phase 8 — Approval Workflows, Digital Signatures & Customer/Supplier Portals
- **Configurable Multi-Level Approval Engine** (`approval_workflows`, `approval_workflow_steps`, `approval_requests`, `approval_actions`, `approval_delegations`, `workflow_notifications`) — 4 seeded Tanzania-oriented default workflows (`WF-PO-STD`, `WF-EXP-STD`, `WF-PAY-RUN`, `WF-BANK-CHG`), amount thresholds, SLA deadlines, signature gates, maker-checker checks, date-scoped delegations, escalations, immutable action logs, and in-app notification inbox.
- **Digital Signatures with Explicit SRS p.13 Distinction** (`signature_profiles`, `document_signatures`) — Strict separation between **Visual Signature Images** (HTML5 canvas/PNG/JPEG, SVG blocked, labeled `Visual Only (Not Cryptographic)`), **Electronic Approvals** (authenticated user sign-off + SHA-256 document digest), and **Cryptographic Digital Signatures** (browser-generated ECDSA P-256 keypairs keeping private keys client-side + server-side Node `crypto.verify` over SPKI PEM public keys), linked via tamper-evident SHA-256 chain hashes and live integrity verification.
- **Customer & Supplier Portals + Dual-Control Bank Details** (`portal_accounts`, `portal_requests`, `supplier_bank_change_requests`, `supplier_bank_accounts`) — Scoped portal account registration with SHA-256-hashed one-time invite tokens, customer workspace (quotes, orders, invoices, payments, AR statement summary, standard documents, enquiries/service requests), supplier workspace (invited RFQs, quotations, POs, invoices, payments, delivery/invoice submissions, authorized bank account), and mandatory two-step verification + separate authorization for supplier bank detail updates before mutating the authoritative supplier bank master.

### Phase 9 — E-Commerce, Integrations, Notifications, PWA & Landing Page
- **Public Landing Page & Lead Capture** (`landing_leads`) — Editorial Mutamark Enterprises landing page showcasing Tanzania ERP capabilities, warehouse & commerce operations, and a validated enquiry form feeding directly into the ERP Leads desk.
- **Public E-Commerce Storefront & Order Management** (`store_settings`, `store_products`, `store_promotions`, `store_orders`, `store_order_lines`) — Published catalog projection (zero internal cost/margin leakage), promo code validation, slide-over bag & checkout drawer, **server-authoritative `decimal.js` VAT/discount/delivery calculation**, idempotency protection, phone-verified order tracker, and conversion to ERP Sales Orders (`SO`).
- **Payment, Mobile Money & Messaging Integrations** (`integration_configs`) — Tanzania-ready provider profiles (`MPESA_TZ`, `AIRTEL_MONEY_TZ`, `MIX_BY_YAS`, `SMTP`, `SMS_TZ`, `WHATSAPP_CLOUD`) running safely in `SANDBOX` mode until environment secrets are configured (zero secrets stored in database).
- **Notifications, REST API Keys & Webhooks** (`notification_templates`, `notification_logs`, `api_keys`, `webhooks`, `webhook_deliveries`) — 6 seeded multi-channel templates, outbound delivery logs, SHA-256-hashed API keys (raw shown once on creation, revocation supported), and HMAC-SHA256-signed webhooks guarded by strict SSRF blocking (blocks localhost, RFC1918, link-local, metadata IPs, and redirects).
- **Progressive Web App (PWA) & Offline Support** — `public/manifest.webmanifest` (separate `any` and `maskable` PNG icons + `apple-touch-icon.png`), safe `public/sw.js` service worker (network-first navigation, API bypass, static caching), install prompt button with iOS guide, and live offline indicator.

### Phase 10 — Advanced BI, Security Audits, Performance, Backup Verification & Production Readiness
- **Executive BI & Saved Views** (`bi_saved_views`) — Real cross-module PostgreSQL aggregations powered by `decimal.js` across configurable reporting horizons (`30d`–`365d`) and branches: Total Revenue (Invoice + POS + Storefront + Other Income), Gross Profit & Margin %, Operating Expenses & Payroll, Net Operating Profit, Output VAT, Open AR/AP exposure & overdue counts, Inventory Valuation & Low-Stock Reorder Watchlist, Fixed Assets NBV, Branch Performance Comparison, Top Selling Products, Monthly Revenue/COGS/Expenses SVG trend chart, saved filter views, and CSV export.
- **Automated Security & Ledger Integrity Audit** (`security_audit_runs`) — Sequential audit numbering (`SEC-YYYY-XXXX`) checking 10 live internal controls: Maker-Checker & 3-Way Match settings, Negative Stock protection, Double-Entry GL Debit/Credit balance across headers and lines, Open Fiscal Period count, 24h Denied Login spikes, Active Business-Scoped RBAC assignments, API Key expiry & HTTPS Webhook transport, LIVE integration environment secret separation, Cryptographic Digital Signature integrity, and Supplier Bank Dual-Control backlog.
- **PostgreSQL Performance Telemetry** (`performance_benchmarks`) — Live diagnostics querying `pg_stat_activity`, `pg_stat_user_tables`, `pg_statio_user_tables`, and `pg_database_size` to track query ping latency, buffer cache hit ratio, active connections, public table count, database size (MB), and top populated tables with sequential vs. index scan ratios.
- **Verified Business Backup Export & Dry-Run Restore** (`backup_verifications`) — Deterministic `MUTAMARK_ERP_BACKUP_V1` JSON export (`BKP-YYYY-XXXX`) across `BUSINESS_FULL`, `ACCOUNTING_ONLY`, and `INVENTORY_MASTER` scopes signed with canonical SHA-256 checksums (never exporting password hashes, API keys, or webhook secrets), plus an interactive Dry-Run Restore Verifier validating uploaded or stored backup archives.
- **Production Deployment Readiness Dashboard** — Live 7-point readiness checklist verifying Chart of Accounts provisioning, Tanzania fiscal/VAT18 localization, Firebase Auth + PostgreSQL RBAC users, latest Security Audit pass status, Backup & Restore checksum verification, PostgreSQL latency benchmark, and PWA asset availability.

---

## Database Schema Applied
137 tables verified in `public` schema via Drizzle push + PostgreSQL `information_schema`:
- **Phase 1 (16 tables):** `accounting_periods`, `audit_logs`, `branches`, `business_settings`, `businesses`, `departments`, `document_sequences`, `fiscal_years`, `login_history`, `permissions`, `role_permissions`, `roles`, `tax_codes`, `user_business_roles`, `users`, `warehouses`.
- **Phase 2 (17 tables):** `account_posting_rules`, `brands`, `chart_of_accounts`, `contacts`, `customer_groups`, `journal_entries`, `journal_entry_lines`, `pricing_groups`, `product_categories`, `products`, `stock_balances`, `stock_batches`, `stock_cost_layers`, `stock_document_lines`, `stock_documents`, `stock_movements`, `units_of_measure`.
- **Phase 3 (19 tables):** `goods_received_note_lines`, `goods_received_notes`, `procurement_policies`, `purchase_order_lines`, `purchase_orders`, `purchase_requisition_lines`, `purchase_requisitions`, `purchase_return_lines`, `purchase_returns`, `rfq_lines`, `rfq_suppliers`, `rfqs`, `supplier_evaluations`, `supplier_invoice_lines`, `supplier_invoices`, `supplier_payment_allocations`, `supplier_payments`, `supplier_quotation_lines`, `supplier_quotations`.
- **Phase 4 (16 tables):** `customer_payment_allocations`, `customer_payments`, `delivery_note_lines`, `delivery_notes`, `pos_held_sales`, `pos_registers`, `pos_sessions`, `sales_invoice_lines`, `sales_invoice_payments`, `sales_invoices`, `sales_order_lines`, `sales_orders`, `sales_quotation_lines`, `sales_quotations`, `sales_return_lines`, `sales_returns`.
- **Phase 5 (9 tables):** `bank_accounts`, `bank_reconciliation_lines`, `bank_reconciliations`, `cash_bank_transactions`, `expenses`, `finance_categories`, `opening_balance_batches`, `other_incomes`, `tax_filings`.
- **Phase 6 (16 tables):** `attendance_records`, `employee_contracts`, `employee_documents`, `employee_history_events`, `employee_loans`, `employee_salary_components`, `employees`, `hr_document_templates`, `job_positions`, `leave_requests`, `leave_types`, `payroll_run_lines`, `payroll_runs`, `payroll_settings`, `performance_reviews`, `salary_components`.
- **Phase 7 (16 tables):** `asset_categories`, `asset_depreciation_schedules`, `asset_maintenance_logs`, `asset_transfers`, `document_folders`, `document_versions`, `documents`, `fixed_assets`, `project_financials`, `project_milestones`, `projects`, `task_checklists`, `task_comments`, `tasks`, `warranty_claims`, `warranty_records`.
- **Phase 8 (12 tables):** `approval_actions`, `approval_delegations`, `approval_requests`, `approval_workflow_steps`, `approval_workflows`, `document_signatures`, `portal_accounts`, `portal_requests`, `signature_profiles`, `supplier_bank_accounts`, `supplier_bank_change_requests`, `workflow_notifications`.
- **Phase 9 (12 tables):** `api_keys`, `integration_configs`, `landing_leads`, `notification_logs`, `notification_templates`, `store_order_lines`, `store_orders`, `store_products`, `store_promotions`, `store_settings`, `webhook_deliveries`, `webhooks`.
- **Phase 10 (4 tables):** `backup_verifications`, `bi_saved_views`, `performance_benchmarks`, `security_audit_runs`.

---

## Pending Modules (Per SRS Section 29)
- None — all **10 SRS implementation phases** are implemented and connected to PostgreSQL.

---

## Known Limitations & Next Steps
- **Authentication Providers:** Google Sign-In is active out of the box. Email/password and 2FA/TOTP enrollment can be enabled in Firebase Console as an additional configuration step.
- **External Provider Secrets:** Mobile Money (M-Pesa, Airtel Money, Mixx by Yas), SMS, WhatsApp Business Cloud, and SMTP integrations run in `SANDBOX` mode until real credentials are provided via server environment variables (`MPESA_API_KEY`, `AIRTEL_MONEY_KEY`, `SMS_API_KEY`, `WHATSAPP_TOKEN`, `SMTP_URL`, `WEBHOOK_ENCRYPTION_KEY`).
- **End-to-End Authenticated Browser Testing:** Schema migrations (137 tables), TypeScript/Vite builds, Decimal/checksum/SSRF unit tests, static security scans, PWA assets, public storefront/lead endpoints, and unauthenticated `401` enforcement across Phase 1–10 endpoints are verified. Signed-in interactive review of the Executive BI, Security Audit, Performance, Backup & Restore, and Production Readiness tabs is recommended in the live preview before publishing.
