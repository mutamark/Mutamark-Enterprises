import { useEffect, useState, type FormEvent } from 'react';
import { Building2, Eye, EyeOff, KeyRound, Layers, Lock, ShieldCheck } from 'lucide-react';
import { signInWithGoogle } from '../lib/firebase.ts';
import { Button, Field, Input } from './ui/Primitives.tsx';

export function LoginView({
  errorMessage,
  onBackHome,
  onPasswordLogin,
}: {
  errorMessage?: string | null;
  onBackHome?: () => void;
  onPasswordLogin?: (token: string) => Promise<void> | void;
}) {
  const [signingIn, setSigningIn] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [mode, setMode] = useState<'login' | 'setup'>('login');
  const [needsSetup, setNeedsSetup] = useState(false);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/v1/auth/login-status')
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            needsPasswordSetup?: boolean;
            bootstrapEmailHint?: string | null;
          } | null,
        ) => {
          if (!active || !data) return;
          if (data.needsPasswordSetup) {
            setNeedsSetup(true);
            setMode('setup');
            if (data.bootstrapEmailHint) {
              setEmail((prev) => prev || data.bootstrapEmailHint!);
            }
          }
        },
      )
      .catch(() => {
        // Non-blocking: default to standard sign-in form
      });
    return () => {
      active = false;
    };
  }, []);

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);

    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !password) {
      setLocalError('Please enter your email address and password.');
      return;
    }

    if (mode === 'setup') {
      if (password.length < 8) {
        setLocalError('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setLocalError('Passwords do not match.');
        return;
      }
    }

    setSigningIn(true);
    try {
      const endpoint = mode === 'setup' ? '/api/v1/auth/setup-password' : '/api/v1/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail, password }),
      });
      const data = (await res.json().catch(() => null)) as { token?: string; error?: string } | null;
      if (!res.ok || !data?.token) {
        throw new Error(data?.error || 'Sign-in failed. Please check your credentials.');
      }
      await onPasswordLogin?.(data.token);
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Unable to complete sign-in.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setLocalError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to complete Google sign-in.';
      if (msg.includes('popup-closed-by-user') || msg.includes('popup-blocked')) {
        setLocalError(
          'Google sign-in popup was blocked or closed by the browser preview frame. Use the Email & Password sign-in form above instead.',
        );
      } else {
        setLocalError(msg.replace(/^Firebase:\s*/i, ''));
      }
    } finally {
      setSigningIn(false);
    }
  };

  const displayError = localError || errorMessage;

  return (
    <div className="min-h-screen w-full grid grid-cols-1 lg:grid-cols-12 bg-white">
      {/* Left Architectural Visual Panel */}
      <div className="relative hidden lg:flex lg:col-span-6 xl:col-span-7 flex-col justify-between overflow-hidden bg-[#0b1628] text-white p-12">
        <img
          src="/src/assets/images/mutamark_login_architecture_1798268910760.jpg"
          alt="Mutamark Enterprises corporate headquarters in Dar es Salaam at dusk"
          referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover object-center opacity-70"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#0b1628] via-[#0b1628]/55 to-[#0b1628]/30" />

        <div className="relative z-10">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-white text-[#0b1628] font-bold text-lg tracking-tight">
              M
            </div>
            <span className="font-[Plus_Jakarta_Sans] text-xl font-semibold tracking-tight text-white">
              Mutamark ERP
            </span>
          </div>
        </div>

        <div className="relative z-10 max-w-xl space-y-6">
          <h1 className="text-4xl xl:text-5xl font-semibold leading-[1.12] tracking-tight text-white text-balance">
            Enter information once. Run the entire enterprise on one ledger.
          </h1>
          <p className="text-base text-slate-200 leading-relaxed max-w-lg">
            Integrated multi-business, multi-branch operations platform built for Mutamark Enterprises in Tanzania—unifying administration, inventory, procurement, sales, accounting, and audit governance.
          </p>

          <div className="grid grid-cols-3 gap-6 pt-6 border-t border-white/20 text-sm">
            <div>
              <p className="font-mono text-xs text-slate-300">Currency</p>
              <p className="font-semibold text-white mt-0.5 tabular-nums">TZS · VAT 18%</p>
            </div>
            <div>
              <p className="font-mono text-xs text-slate-300">Timezone</p>
              <p className="font-semibold text-white mt-0.5">Africa/Dar_es_Salaam</p>
            </div>
            <div>
              <p className="font-mono text-xs text-slate-300">Costing</p>
              <p className="font-semibold text-white mt-0.5">FIFO Default</p>
            </div>
          </div>
        </div>
      </div>

      {/* Right Authentication Form Panel */}
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-center px-6 py-10 sm:px-12 lg:px-16 bg-slate-50">
        <div className="w-full max-w-md mx-auto space-y-6">
          <div className="lg:hidden flex items-center gap-3 pb-1">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#112240] text-white font-bold text-base">
              M
            </div>
            <span className="font-[Plus_Jakarta_Sans] text-lg font-semibold text-slate-900">Mutamark ERP</span>
          </div>

          <div className="space-y-1.5">
            {onBackHome && (
              <button
                type="button"
                onClick={onBackHome}
                className="text-xs font-medium text-slate-500 hover:text-slate-900 mb-2 cursor-pointer"
              >
                ← Back to Mutamark website
              </button>
            )}
            <h2 className="text-2xl font-semibold tracking-tight text-slate-900">
              {mode === 'setup' ? 'Set your workspace password' : 'Sign in to your workspace'}
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              {mode === 'setup'
                ? 'Create a password for your authorized administrator email so you can sign in directly without popups.'
                : 'Enter your authorized work email and password to access Mutamark Enterprises businesses and operations.'}
            </p>
          </div>

          {displayError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {displayError}
            </div>
          )}

          {/* Email & Password Login / First-Run Password Setup Form */}
          <form onSubmit={handlePasswordSubmit} className="space-y-4 rounded-xl border border-slate-200 bg-white p-5">
            <Field label="Work Email" required>
              <Input
                type="email"
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@mutamark.co.tz"
                required
              />
            </Field>

            <Field
              label={mode === 'setup' ? 'New Password (minimum 8 characters)' : 'Password'}
              required
            >
              <div className="relative">
                <Input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'setup' ? 'Choose a strong password' : 'Enter your password'}
                  className="pr-10"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>

            {mode === 'setup' && (
              <Field label="Confirm Password" required>
                <Input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  required
                />
              </Field>
            )}

            <Button
              type="submit"
              disabled={signingIn}
              className="w-full min-h-[44px] justify-center text-sm bg-[#112240] hover:bg-[#1b365d]"
            >
              <KeyRound className="h-4 w-4" />
              {signingIn
                ? 'Signing in...'
                : mode === 'setup'
                  ? 'Set Password & Sign In'
                  : 'Sign In'}
            </Button>

            {needsSetup && (
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setLocalError(null);
                    setMode((m) => (m === 'setup' ? 'login' : 'setup'));
                  }}
                  className="text-xs font-medium text-[#1d63b8] hover:underline cursor-pointer"
                >
                  {mode === 'setup'
                    ? 'Already configured a password? Switch to Sign In'
                    : 'First time setting a password? Create administrator password'}
                </button>
              </div>
            )}
          </form>

          <div className="flex items-center gap-3">
            <div className="h-px flex-1 bg-slate-200" />
            <span className="text-xs text-slate-400">or continue with</span>
            <div className="h-px flex-1 bg-slate-200" />
          </div>

          <div className="space-y-3">
            <Button
              variant="secondary"
              onClick={handleGoogleSignIn}
              disabled={signingIn}
              className="w-full min-h-[44px] justify-center text-sm"
            >
              <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#EA4335"
                  d="M12 10.2v3.9h5.4c-.2 1.3-1.6 3.9-5.4 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"
                />
              </svg>
              Continue with Google
            </Button>

            <p className="text-xs text-slate-500 leading-relaxed">
              Access is enforced by role-based permissions and business-level isolation. Unauthorized sign-in attempts are recorded in the login audit history.
            </p>
          </div>

          <div className="pt-5 border-t border-slate-200 space-y-2.5 text-xs text-slate-600">
            <div className="flex items-start gap-2.5">
              <Building2 className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              <span>Multi-business, branch, warehouse, and department isolation enforced server-side.</span>
            </div>
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              <span>Granular 15-action permission matrix across all 11 standard ERP roles.</span>
            </div>
            <div className="flex items-start gap-2.5">
              <Layers className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              <span>Shared PostgreSQL foundation engineered for double-entry accounting and FIFO inventory.</span>
            </div>
            <div className="flex items-start gap-2.5">
              <Lock className="h-4 w-4 text-slate-400 shrink-0 mt-0.5" />
              <span>Salted scrypt credentials and short-lived signed tokens with immutable audit trails.</span>
            </div>
          </div>

          <p className="text-xs text-slate-400 pt-1">
            © {new Date().getFullYear()} Mutamark Enterprises. All rights reserved.
          </p>
        </div>
      </div>
    </div>
  );
}
