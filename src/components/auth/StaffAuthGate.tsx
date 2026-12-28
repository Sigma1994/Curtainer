import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import { LogOut, ShieldCheck } from 'lucide-react';
import { auth, authFetch, logOut, signInWithGoogle } from '../../lib/firebase.ts';

interface StaffProfile {
  uid: string;
  email: string;
  fullName: string;
  role: 'owner' | 'rep' | 'staff' | 'fundi' | 'pending';
}

interface StaffAuthGateProps {
  title: string;
  subtitle: string;
  allowedRoles: Array<'owner' | 'rep' | 'staff' | 'fundi'>;
  children: (ctx: { user: StaffProfile; signOut: () => Promise<void> }) => React.ReactNode;
}

export function StaffAuthGate({ title, subtitle, allowedRoles, children }: StaffAuthGateProps) {
  const [checking, setChecking] = useState(true);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<StaffProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setFbUser(u);
      setAuthError(null);
      if (!u) {
        setProfile(null);
        setChecking(false);
        return;
      }
      try {
        const res = await authFetch('/api/auth/me');
        const data = await res.json();
        if (!res.ok) {
          setAuthError(data.error || 'Could not verify staff access.');
          setProfile(null);
        } else {
          setProfile(data.user as StaffProfile);
        }
      } catch (err) {
        setAuthError((err as Error).message);
        setProfile(null);
      } finally {
        setChecking(false);
      }
    });
    return () => unsub();
  }, []);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError((err as Error).message || 'Sign-in cancelled or failed.');
    } finally {
      setSigningIn(false);
    }
  };

  if (checking) {
    return (
      <div className="max-w-lg mx-auto px-4 py-20 text-center">
        <p className="text-sm text-[var(--ink-secondary)]">Checking staff session…</p>
      </div>
    );
  }

  if (!fbUser || !profile) {
    return (
      <div className="max-w-md mx-auto px-4 py-16">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 shadow-[var(--shadow-ambient)] text-center">
          <div className="w-11 h-11 mx-auto rounded-lg bg-[var(--ink-primary)] text-[var(--accent-brass)] flex items-center justify-center mb-4">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h1 className="font-serif-editorial text-3xl font-semibold text-[var(--ink-primary)]">{title}</h1>
          <p className="mt-2 text-sm text-[var(--ink-secondary)] leading-relaxed">{subtitle}</p>

          {authError && (
            <p className="mt-4 text-xs font-medium text-[var(--status-crimson)] bg-[var(--status-crimson-bg)] border border-[var(--status-crimson)]/25 rounded-lg px-3 py-2">
              {authError}
            </p>
          )}

          <button
            type="button"
            disabled={signingIn}
            onClick={handleSignIn}
            className="mt-6 w-full py-3 px-4 rounded-lg text-sm font-semibold bg-[var(--ink-primary)] text-[var(--ink-on-dark)] hover:bg-[#2F2A26] transition-colors disabled:opacity-60 cursor-pointer"
          >
            {signingIn ? 'Opening Google Sign-In…' : 'Sign in with Google'}
          </button>
          <p className="mt-4 text-[11px] text-[var(--ink-muted)]">
            Authorized Al-Noor Atelier team only. Access is verified on the server for every action.
          </p>
        </div>
      </div>
    );
  }

  const roleAllowed =
    allowedRoles.includes(profile.role as 'owner' | 'rep' | 'staff' | 'fundi') ||
    (profile.role === 'rep' && allowedRoles.includes('staff')) ||
    (profile.role === 'staff' && allowedRoles.includes('rep'));
  if (!roleAllowed) {
    const displayRole = profile.role === 'owner' ? 'OWNER' : profile.role === 'pending' ? 'pending' : 'REP';
    const requiredText = Array.from(new Set(allowedRoles.map((r) => (r === 'owner' ? 'OWNER' : 'REP')))).join(' or ');
    return (
      <div className="max-w-md mx-auto px-4 py-16">
        <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-linen)] p-8 text-center">
          <h2 className="font-serif-editorial text-2xl font-semibold text-[var(--ink-primary)]">
            Access Restricted
          </h2>
          <p className="mt-2 text-sm text-[var(--ink-secondary)]">
            Signed in as <span className="font-medium text-[var(--ink-primary)]">{profile.email}</span> (role:{' '}
            <span className="font-mono-code">{displayRole}</span>). This area requires{' '}
            {requiredText} permission.
          </p>
          <button
            type="button"
            onClick={() => logOut()}
            className="mt-5 px-4 py-2 rounded-lg text-xs font-semibold border border-[var(--border-strong)] hover:bg-[var(--bg-alabaster)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </div>
    );
  }

  return <>{children({ user: profile, signOut: logOut })}</>;
}
