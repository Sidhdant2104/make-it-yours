import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { remoteEnabled, supabase } from './data';

type AuthResult = {
  ok: boolean;
  needsEmailConfirmation?: boolean;
  error?: string;
};

type AuthContextValue = {
  user: User | null;
  session: Session | null;
  loading: boolean;
  configured: boolean;
  signIn: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  signUp: (email: string, password: string, captchaToken?: string) => Promise<AuthResult>;
  signInWithGoogle: (nextPath?: string) => Promise<AuthResult>;
  signOut: () => Promise<void>;
  requestPasswordReset: (email: string, captchaToken?: string) => Promise<AuthResult>;
  updatePassword: (newPassword: string) => Promise<AuthResult>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function sanitizeAuthMessage(err: unknown, fallback: string): string {
  const msg = typeof (err as { message?: unknown })?.message === 'string' ? (err as { message: string }).message : '';
  if (/invalid login credentials/i.test(msg)) return 'Invalid email or password.';
  if (/email not confirmed/i.test(msg)) return 'Please confirm your email address before signing in.';
  if (/already registered/i.test(msg)) return 'An account with this email already exists.';
  if (/captcha/i.test(msg)) return 'Please complete the human verification challenge and try again.';
  if (/rate limit|too many/i.test(msg)) return 'Too many attempts. Please wait a moment and try again.';
  if (/provider.*not enabled|unsupported provider/i.test(msg)) {
    return 'Google sign-in is not enabled in Supabase Authentication settings yet.';
  }
  if (/password.*least/i.test(msg)) return msg;
  return fallback;
}

export function sanitizeNextPath(raw: string | null): string {
  if (!raw) return '/create';
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')) {
    return raw;
  }
  return '/create';
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    let active = true;

    const applySession = async (nextSession: Session | null) => {
      if (!active) return;
      if (!nextSession) {
        setSession(null);
        setUser(null);
        setLoading(false);
        return;
      }
      const isAnon = Boolean((nextSession.user as User & { is_anonymous?: boolean }).is_anonymous);
      if (isAnon) {
        await supabase!.auth.signOut().catch(() => {});
        if (active) {
          setSession(null);
          setUser(null);
          setLoading(false);
        }
        return;
      }
      setSession(nextSession);
      setUser(nextSession.user);
      setLoading(false);
    };

    void supabase.auth
      .getSession()
      .then(({ data }) => applySession(data.session))
      .catch(() => {
        if (active) {
          setSession(null);
          setUser(null);
          setLoading(false);
        }
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      void applySession(nextSession);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const signIn = useCallback(async (email: string, password: string, captchaToken?: string): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: 'Authentication service is not configured.' };
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
      options: captchaToken ? { captchaToken } : undefined,
    });
    if (error || !data.session) {
      return { ok: false, error: sanitizeAuthMessage(error, 'Could not sign in. Please try again.') };
    }
    return { ok: true };
  }, []);

  const signUp = useCallback(async (email: string, password: string, captchaToken?: string): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: 'Authentication service is not configured.' };
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/login`,
        ...(captchaToken ? { captchaToken } : {}),
      },
    });
    if (error) {
      return { ok: false, error: sanitizeAuthMessage(error, 'Could not create your account. Please try again.') };
    }
    return {
      ok: true,
      needsEmailConfirmation: !data.session,
    };
  }, []);

  const signInWithGoogle = useCallback(async (nextPath = '/create'): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: 'Authentication service is not configured.' };
    const safeNext = sanitizeNextPath(nextPath);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${window.location.origin}${safeNext}`,
      },
    });
    if (error) {
      return { ok: false, error: sanitizeAuthMessage(error, 'Could not start Google sign-in.') };
    }
    return { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    await supabase.auth.signOut().catch(() => {});
    setSession(null);
    setUser(null);
  }, []);

  const requestPasswordReset = useCallback(async (email: string, captchaToken?: string): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: 'Authentication service is not configured.' };
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
      ...(captchaToken ? { captchaToken } : {}),
    });
    if (error) {
      return { ok: false, error: sanitizeAuthMessage(error, 'Could not send reset email. Please try again.') };
    }
    return { ok: true };
  }, []);

  const updatePassword = useCallback(async (newPassword: string): Promise<AuthResult> => {
    if (!supabase) return { ok: false, error: 'Authentication service is not configured.' };
    const { error } = await supabase.auth.updateUser({ password: newPassword });
    if (error) {
      return { ok: false, error: sanitizeAuthMessage(error, 'Could not update password. Please try again.') };
    }
    return { ok: true };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        configured: remoteEnabled,
        signIn,
        signUp,
        signInWithGoogle,
        signOut,
        requestPasswordReset,
        updatePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
