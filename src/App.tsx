import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  BarChart3,
  BookOpen,
  Boxes,
  Building2,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  FolderKanban,
  GitBranch,
  Globe,
  Hash,
  Landmark,
  LayoutDashboard,
  LogOut,
  Menu,
  Network,
  Package,
  Percent,
  Receipt,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Stamp,
  Store,
  UserCheck,
  Users,
  UsersRound,
  Warehouse,
  X,
} from 'lucide-react';
import { auth, getSessionToken, logOut, setSessionToken } from './lib/firebase.ts';
import { apiRequest } from './lib/api.ts';
import type { AuthUser, Business, NavView } from './types/erp.ts';
import { LoginView } from './components/LoginView.tsx';
import { LandingPageView } from './components/public/LandingPageView.tsx';
import { StorefrontView } from './components/public/StorefrontView.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/ui/PwaControls.tsx';
import { ToastBanner } from './components/ui/Primitives.tsx';
import { DashboardView } from './components/views/DashboardView.tsx';
import { BusinessesView } from './components/views/BusinessesView.tsx';
import { BranchesView, DepartmentsView, WarehousesView } from './components/views/OrganizationViews.tsx';
import { RolesView, UsersView } from './components/views/AccessControlViews.tsx';
import {
  FiscalYearsView,
  SequencesView,
  SettingsView,
  TaxCodesView,
} from './components/views/ConfigurationViews.tsx';
import { AuditLogsView } from './components/views/AuditLogsView.tsx';
import { ContactsView } from './components/views/ContactsView.tsx';
import { ProductsView } from './components/views/ProductsView.tsx';
import { InventoryView } from './components/views/InventoryView.tsx';
import { AccountingCoreView } from './components/views/AccountingCoreView.tsx';
import { FinanceView } from './components/views/FinanceView.tsx';
import { HrmView } from './components/views/HrmView.tsx';
import { OperationsPhase7View } from './components/views/OperationsPhase7View.tsx';
import { ApprovalsPortalsView } from './components/views/ApprovalsPortalsView.tsx';
import { CommerceIntegrationsView } from './components/views/CommerceIntegrationsView.tsx';
import { BiReadinessView } from './components/views/BiReadinessView.tsx';
import { ProcurementView } from './components/views/ProcurementView.tsx';
import { SalesView } from './components/views/SalesView.tsx';
import { PosView } from './components/views/PosView.tsx';

interface SearchResult {
  id: string;
  title: string;
  subtitle: string;
  type: string;
  view: NavView;
}

const NAV_GROUPS: Array<{
  label: string;
  items: Array<{ id: NavView; label: string; icon: typeof LayoutDashboard; requiresBusiness?: boolean }>;
}> = [
  {
    label: 'Overview',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
      { id: 'bi', label: 'BI, Security & Readiness', icon: BarChart3, requiresBusiness: true },
      { id: 'businesses', label: 'Businesses', icon: Building2 },
    ],
  },
  {
    label: 'Master Data',
    items: [
      { id: 'contacts', label: 'Customers & Suppliers', icon: UsersRound, requiresBusiness: true },
      { id: 'products', label: 'Products & Services', icon: Package, requiresBusiness: true },
    ],
  },
  {
    label: 'Operations & GL',
    items: [
      { id: 'sales', label: 'Sales & Invoicing', icon: Receipt, requiresBusiness: true },
      { id: 'pos', label: 'Point of Sale', icon: Store, requiresBusiness: true },
      { id: 'procurement', label: 'Procurement', icon: ShoppingCart, requiresBusiness: true },
      { id: 'inventory', label: 'Inventory', icon: Boxes, requiresBusiness: true },
      { id: 'accounting', label: 'Accounting & GL', icon: BookOpen, requiresBusiness: true },
      { id: 'finance', label: 'Finance, Tax & Banking', icon: Landmark, requiresBusiness: true },
      { id: 'hrm', label: 'HRM & Payroll', icon: UserCheck, requiresBusiness: true },
      { id: 'ops', label: 'Assets, Projects & Docs', icon: FolderKanban, requiresBusiness: true },
      { id: 'approvals', label: 'Approvals, Sign & Portals', icon: Stamp, requiresBusiness: true },
      { id: 'commerce', label: 'E-Commerce & Integrations', icon: Globe, requiresBusiness: true },
    ],
  },
  {
    label: 'Organization',
    items: [
      { id: 'branches', label: 'Branches', icon: GitBranch, requiresBusiness: true },
      { id: 'warehouses', label: 'Warehouses', icon: Warehouse, requiresBusiness: true },
      { id: 'departments', label: 'Departments', icon: Network, requiresBusiness: true },
    ],
  },
  {
    label: 'Security & Access',
    items: [
      { id: 'users', label: 'Users', icon: Users, requiresBusiness: true },
      { id: 'roles', label: 'Roles & Permissions', icon: ShieldCheck, requiresBusiness: true },
      { id: 'audit', label: 'Audit Logs', icon: ScrollText, requiresBusiness: true },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { id: 'tax', label: 'Tax Rules & VAT', icon: Percent, requiresBusiness: true },
      { id: 'fiscal', label: 'Fiscal Periods', icon: CalendarRange, requiresBusiness: true },
      { id: 'sequences', label: 'Document Numbers', icon: Hash, requiresBusiness: true },
      { id: 'settings', label: 'System Settings', icon: Settings, requiresBusiness: true },
    ],
  },
];

const VIEW_LABELS: Record<NavView, string> = {
  dashboard: 'Dashboard',
  bi: 'BI, Security & Readiness',
  businesses: 'Businesses',
  contacts: 'Customers & Suppliers',
  products: 'Products & Services',
  sales: 'Sales & Invoicing',
  pos: 'Point of Sale',
  procurement: 'Procurement',
  inventory: 'Inventory',
  accounting: 'Accounting & GL',
  finance: 'Finance, Tax & Banking',
  hrm: 'HRM & Payroll',
  ops: 'Assets, Projects & Docs',
  approvals: 'Approvals, Sign & Portals',
  commerce: 'E-Commerce & Integrations',
  branches: 'Branches',
  warehouses: 'Warehouses',
  departments: 'Departments',
  users: 'Users',
  roles: 'Roles & Permissions',
  tax: 'Tax Rules & VAT',
  fiscal: 'Fiscal Periods',
  sequences: 'Document Numbers',
  settings: 'System Settings',
  audit: 'Audit Logs',
};

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [permissionsByBusiness, setPermissionsByBusiness] = useState<Record<string, string[]>>({});
  const [activeBusinessId, setActiveBusinessId] = useState<string | null>(null);

  const [view, setView] = useState<NavView>('dashboard');
  const [publicPage, setPublicPage] = useState<'landing' | 'store' | 'login'>('landing');
  const [overlayPublic, setOverlayPublic] = useState<'landing' | 'store' | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [openCreateBusiness, setOpenCreateBusiness] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Global search state
  const [globalQuery, setGlobalQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);

  const notify = useCallback((type: 'success' | 'error', message: string) => {
    setNotice({ type, message });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.message === message ? null : prev));
    }, 5000);
  }, []);

  const fetchSession = useCallback(async (preferredBusinessId?: string) => {
    setSessionError(null);
    const data = await apiRequest<{
      user: AuthUser;
      businesses: Business[];
      permissionsByBusiness: Record<string, string[]>;
    }>('/api/v1/auth/me');
    const bizListRes = await apiRequest<{ businesses: Business[] }>('/api/v1/businesses');
    setUser(data.user);
    setBusinesses(bizListRes.businesses);
    setPermissionsByBusiness(data.permissionsByBusiness);

    setActiveBusinessId((prev) => {
      const target = preferredBusinessId || prev;
      if (target && bizListRes.businesses.some((b) => b.id === target)) return target;
      return bizListRes.businesses[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        if (getSessionToken()) {
          setAuthLoading(false);
          return;
        }
        setUser(null);
        setBusinesses([]);
        setActiveBusinessId(null);
        setAuthLoading(false);
        return;
      }
      try {
        setSessionToken(null);
        await fetchSession();
      } catch (err) {
        setSessionError(err instanceof Error ? err.message : 'Unable to initialize ERP session.');
        setUser(null);
      } finally {
        setAuthLoading(false);
      }
    });
    return () => unsub();
  }, [fetchSession]);

  // Debounced global database search
  useEffect(() => {
    if (!activeBusinessId || globalQuery.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{ results: SearchResult[] }>(
          `/api/v1/businesses/${activeBusinessId}/search?q=${encodeURIComponent(globalQuery.trim())}`,
        );
        setSearchResults(res.results);
      } catch {
        setSearchResults([]);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [activeBusinessId, globalQuery]);

  const activeBusiness = businesses.find((b) => b.id === activeBusinessId) ?? null;
  const activePerms = new Set(activeBusinessId ? permissionsByBusiness[activeBusinessId] ?? [] : []);
  const can = (perm: string) => Boolean(user?.isSuperAdmin || activePerms.has(perm));

  const handlePasswordLoginSuccess = async (token: string) => {
    setSessionToken(token);
    setSessionError(null);
    setAuthLoading(true);
    try {
      await fetchSession();
    } catch (err) {
      setSessionToken(null);
      setSessionError(err instanceof Error ? err.message : 'Unable to initialize ERP session.');
      setUser(null);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSignOut = async () => {
    await logOut();
    setUser(null);
    setBusinesses([]);
    setActiveBusinessId(null);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="text-center space-y-2">
          <div className="h-9 w-9 mx-auto rounded-lg bg-[#112240] text-white flex items-center justify-center font-bold">
            M
          </div>
          <p className="text-sm text-slate-600">Loading Mutamark ERP...</p>
        </div>
      </div>
    );
  }

  if (!user) {
    if (publicPage === 'store') {
      return (
        <>
          <StorefrontView
            onBackHome={() => setPublicPage('landing')}
            onOpenLogin={() => setPublicPage('login')}
          />
          <OfflineIndicator />
        </>
      );
    }
    if (publicPage === 'login' || sessionError) {
      return (
        <>
          <LoginView
            errorMessage={sessionError}
            onBackHome={() => setPublicPage('landing')}
            onPasswordLogin={handlePasswordLoginSuccess}
          />
          <OfflineIndicator />
        </>
      );
    }
    return (
      <>
        <LandingPageView
          onOpenLogin={() => setPublicPage('login')}
          onOpenStore={() => setPublicPage('store')}
        />
        <OfflineIndicator />
      </>
    );
  }

  if (overlayPublic === 'store') {
    return (
      <>
        <StorefrontView
          onBackHome={() => setOverlayPublic(null)}
          onOpenLogin={() => setOverlayPublic(null)}
        />
        <OfflineIndicator />
      </>
    );
  }
  if (overlayPublic === 'landing') {
    return (
      <>
        <LandingPageView
          onOpenLogin={() => setOverlayPublic(null)}
          onOpenStore={() => setOverlayPublic('store')}
        />
        <OfflineIndicator />
      </>
    );
  }

  const navigate = (next: NavView) => {
    setView(next);
    setMobileMenuOpen(false);
    setSearchOpen(false);
    setGlobalQuery('');
  };

  const renderSidebarContent = (collapsed: boolean) => (
    <div className="flex h-full flex-col bg-[#0b1628] text-slate-200">
      <div className="flex h-16 items-center justify-between px-4 border-b border-white/10 shrink-0">
        <button
          type="button"
          onClick={() => navigate('dashboard')}
          className="flex items-center gap-2.5 min-w-0 cursor-pointer"
        >
          <div className="h-8 w-8 rounded-lg bg-white text-[#0b1628] flex items-center justify-center font-bold text-sm shrink-0">
            M
          </div>
          {!collapsed && (
            <span className="font-[Plus_Jakarta_Sans] text-base font-semibold text-white truncate">
              Mutamark ERP
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden text-slate-400 hover:text-white p-1"
          aria-label="Close navigation"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className="space-y-1">
            {!collapsed && (
              <p className="px-2.5 pb-1 text-[11px] font-medium text-slate-400">
                {group.label}
              </p>
            )}
            {group.items.map((item) => {
              const Icon = item.icon;
              const disabled = Boolean(item.requiresBusiness && !activeBusiness);
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => navigate(item.id)}
                  title={collapsed ? item.label : undefined}
                  className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                    active
                      ? 'bg-[#1d63b8] text-white font-medium'
                      : 'text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="border-t border-white/10 p-3 shrink-0 space-y-1">
        <button
          type="button"
          onClick={() => setSidebarCollapsed((c) => !c)}
          className="hidden lg:flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          {!collapsed && <span>Collapse sidebar</span>}
        </button>
        <button
          type="button"
          onClick={handleSignOut}
          className="w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Sign out</span>}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className={`hidden lg:block shrink-0 transition-[width] duration-150 ${sidebarCollapsed ? 'w-16' : 'w-60'}`}>
        <div className="sticky top-0 h-screen">{renderSidebarContent(sidebarCollapsed)}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full">{renderSidebarContent(false)}</div>
          <div className="flex-1 bg-slate-950/50" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Header */}
        <header className="sticky top-0 z-30 h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden rounded-lg p-2 text-slate-600 hover:bg-slate-100"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">Mutamark ERP</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-semibold text-slate-900 truncate">{VIEW_LABELS[view]}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Global Search */}
            {activeBusiness && (
              <div className="relative hidden md:block w-56 lg:w-64">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={globalQuery}
                  onFocus={() => setSearchOpen(true)}
                  onBlur={() => window.setTimeout(() => setSearchOpen(false), 180)}
                  onChange={(e) => {
                    setGlobalQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  placeholder="Search branches, stores..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[#1d63b8] focus:outline-none"
                />
                {searchOpen && searchResults.length > 0 && (
                  <div className="absolute right-0 mt-1.5 w-72 rounded-lg border border-slate-200 bg-white shadow-lg overflow-hidden z-40">
                    {searchResults.map((res) => (
                      <button
                        key={`${res.type}-${res.id}`}
                        type="button"
                        onMouseDown={() => navigate(res.view)}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-slate-50 flex items-center justify-between gap-2 border-b border-slate-100 last:border-0 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-900 truncate">{res.title}</p>
                          <p className="font-mono text-[11px] text-slate-500">{res.subtitle}</p>
                        </div>
                        <span className="text-[11px] text-slate-400 shrink-0">{res.type}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Business Switcher */}
            {businesses.length > 0 && (
              <select
                aria-label="Active business"
                value={activeBusinessId ?? ''}
                onChange={(e) => setActiveBusinessId(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 max-w-[180px] focus:border-[#1d63b8] focus:outline-none"
              >
                {businesses.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.tradingName}
                  </option>
                ))}
              </select>
            )}

            {/* PWA Install */}
            <PWAInstallButton className="hidden sm:inline-flex" />

            {/* User Profile */}
            <div className="flex items-center gap-2 pl-2 border-l border-slate-200">
              {user.avatarUrl ? (
                <img
                  src={user.avatarUrl}
                  alt={user.fullName}
                  referrerPolicy="no-referrer"
                  className="h-8 w-8 rounded-full object-cover border border-slate-200"
                />
              ) : (
                <div className="h-8 w-8 rounded-full bg-slate-200 text-slate-700 flex items-center justify-center text-xs font-semibold">
                  {user.fullName.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="hidden xl:block text-left leading-tight">
                <p className="text-xs font-semibold text-slate-900 truncate max-w-[140px]">{user.fullName}</p>
                <p className="text-[11px] text-slate-500">{user.isSuperAdmin ? 'Super Admin' : 'User'}</p>
              </div>
            </div>
          </div>
        </header>

        {/* Page Body */}
        <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {view === 'dashboard' && (
            <DashboardView
              business={activeBusiness}
              isSuperAdmin={user.isSuperAdmin}
              canCreateBranch={can('foundation.branches.create')}
              onNavigate={navigate}
              onOpenNewBusiness={() => {
                setView('businesses');
                setOpenCreateBusiness(true);
              }}
            />
          )}

          {activeBusiness && view === 'bi' && (
            <BiReadinessView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canManageSettings={can('foundation.settings.manage_settings')}
              isSuperAdmin={user.isSuperAdmin}
              onNotify={notify}
            />
          )}

          {view === 'businesses' && (
            <BusinessesView
              businesses={businesses}
              activeBusinessId={activeBusinessId}
              isSuperAdmin={user.isSuperAdmin}
              canEdit={can('foundation.businesses.edit')}
              onSelectBusiness={(id) => {
                setActiveBusinessId(id);
                notify('success', 'Switched active business context.');
              }}
              onRefresh={fetchSession}
              onNotify={notify}
              openCreateExternal={openCreateBusiness}
              onCloseCreateExternal={() => setOpenCreateBusiness(false)}
            />
          )}

          {activeBusiness && view === 'contacts' && (
            <ContactsView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('master_data.contacts_products.create')}
              canEdit={can('master_data.contacts_products.edit')}
              canDelete={can('master_data.contacts_products.delete')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'products' && (
            <ProductsView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('master_data.contacts_products.create')}
              canEdit={can('master_data.contacts_products.edit')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'sales' && (
            <SalesView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('sales.sales_pos.create')}
              canApprove={can('sales.sales_pos.approve')}
              canPay={can('sales.sales_pos.pay')}
              canReverse={can('sales.sales_pos.reverse')}
              onNotify={notify}
              onOpenPos={() => navigate('pos')}
              onOpenJournal={() => navigate('accounting')}
            />
          )}

          {activeBusiness && view === 'pos' && (
            <PosView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('sales.sales_pos.create')}
              canApprove={can('sales.sales_pos.approve')}
              canPay={can('sales.sales_pos.pay')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'procurement' && (
            <ProcurementView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('procurement.purchasing.create')}
              canApprove={can('procurement.purchasing.approve')}
              canPay={can('procurement.purchasing.pay')}
              onNotify={notify}
              onOpenJournal={() => navigate('accounting')}
            />
          )}

          {activeBusiness && view === 'inventory' && (
            <InventoryView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              valuationMethod={activeBusiness.inventoryValuationMethod}
              canCreate={can('inventory.stock.create')}
              onNotify={notify}
              onOpenJournal={() => navigate('accounting')}
            />
          )}

          {activeBusiness && view === 'accounting' && (
            <AccountingCoreView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreateJournal={can('accounting.ledger.create')}
              canReverse={can('accounting.ledger.reverse')}
              canManage={can('accounting.ledger.manage_settings')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'finance' && (
            <FinanceView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('accounting.ledger.create')}
              canApprove={can('accounting.ledger.approve')}
              canPay={can('accounting.ledger.pay')}
              canReverse={can('accounting.ledger.reverse')}
              canManage={can('accounting.ledger.manage_settings')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'hrm' && (
            <HrmView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('hrm.payroll.create')}
              canEdit={can('hrm.payroll.edit')}
              canApprove={can('hrm.payroll.approve')}
              canPay={can('hrm.payroll.pay')}
              canDelete={can('hrm.payroll.delete')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'ops' && (
            <OperationsPhase7View
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreateAsset={can('projects.projects_assets.create')}
              canEditAsset={can('projects.projects_assets.edit')}
              canApproveAsset={can('projects.projects_assets.approve')}
              canViewDocs={can('documents.approvals_docs.view')}
              canCreateDoc={can('documents.approvals_docs.create')}
              canEditDoc={can('documents.approvals_docs.edit')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'approvals' && (
            <ApprovalsPortalsView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canCreate={can('documents.approvals_docs.create')}
              canEdit={can('documents.approvals_docs.edit')}
              canDelete={can('documents.approvals_docs.delete')}
              canApprove={can('documents.approvals_docs.approve')}
              canReject={can('documents.approvals_docs.reject')}
              canSign={can('documents.approvals_docs.sign')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'commerce' && (
            <CommerceIntegrationsView
              businessId={activeBusiness.id}
              currency={activeBusiness.baseCurrency}
              canManage={can('foundation.settings.manage_settings')}
              onNotify={notify}
              onPreviewStore={() => setOverlayPublic('store')}
              onPreviewLanding={() => setOverlayPublic('landing')}
            />
          )}

          {activeBusiness && view === 'branches' && (
            <BranchesView
              businessId={activeBusiness.id}
              canCreate={can('foundation.branches.create')}
              canEdit={can('foundation.branches.edit')}
              canDelete={can('foundation.branches.delete')}
              onNotify={notify}
              onChanged={() => fetchSession(activeBusiness.id)}
            />
          )}

          {activeBusiness && view === 'warehouses' && (
            <WarehousesView
              businessId={activeBusiness.id}
              canCreate={can('foundation.warehouses.create')}
              canEdit={can('foundation.warehouses.edit')}
              canDelete={can('foundation.warehouses.delete')}
              onNotify={notify}
              onChanged={() => fetchSession(activeBusiness.id)}
            />
          )}

          {activeBusiness && view === 'departments' && (
            <DepartmentsView
              businessId={activeBusiness.id}
              canCreate={can('foundation.departments.create')}
              canEdit={can('foundation.departments.edit')}
              canDelete={can('foundation.departments.delete')}
              onNotify={notify}
              onChanged={() => fetchSession(activeBusiness.id)}
            />
          )}

          {activeBusiness && view === 'users' && (
            <UsersView
              businessId={activeBusiness.id}
              currentUserId={user.id}
              isSuperAdmin={user.isSuperAdmin}
              canCreate={can('foundation.users.create')}
              canEdit={can('foundation.users.edit')}
              canManageRoles={can('foundation.roles.manage_settings')}
              onNotify={notify}
              onChanged={() => fetchSession(activeBusiness.id)}
            />
          )}

          {activeBusiness && view === 'roles' && (
            <RolesView
              businessId={activeBusiness.id}
              isSuperAdmin={user.isSuperAdmin}
              canManage={can('foundation.roles.manage_settings')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'tax' && (
            <TaxCodesView
              businessId={activeBusiness.id}
              canCreate={can('foundation.tax.create')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'fiscal' && (
            <FiscalYearsView
              businessId={activeBusiness.id}
              canCreate={can('foundation.fiscal.create')}
              canManage={can('foundation.fiscal.manage_settings')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'sequences' && (
            <SequencesView
              businessId={activeBusiness.id}
              canEdit={can('foundation.sequences.edit')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'settings' && (
            <SettingsView
              businessId={activeBusiness.id}
              canManage={can('foundation.settings.manage_settings')}
              onNotify={notify}
            />
          )}

          {activeBusiness && view === 'audit' && (
            <AuditLogsView
              businessId={activeBusiness.id}
              isSuperAdmin={user.isSuperAdmin}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <ToastBanner notice={notice} onDismiss={() => setNotice(null)} />
      <OfflineIndicator />
    </div>
  );
}
