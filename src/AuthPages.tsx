import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, Lock, Mail, Sparkles } from 'lucide-react';
import { sanitizeNextPath, useAuth } from './AuthContext';
import TurnstileWidget, { captchaEnabled } from './TurnstileWidget';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { user, loading, configured } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <main className="experience">
        <span className="canvas-loading">verifying your session</span>
      </main>
    );
  }
  if (!configured) {
    return (
      <main className="empty-state">
        <Lock size={24} />
        <h1>Service configuration required.</h1>
        <p>Supabase environment variables are missing. Please configure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.</p>
        <Link to="/" className="button button-outline">
          Return home
        </Link>
      </main>
    );
  }
  if (!user) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <>{children}</>;
}

function GoogleButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button type="button" className="button button-outline auth-google-btn" onClick={onClick} disabled={disabled}>
      <span className="google-mark" aria-hidden="true">
        G
      </span>
      <span>Continue with Google</span>
    </button>
  );
}

export function LoginPage() {
  const { signIn, signInWithGoogle, user, configured } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const nextPath = sanitizeNextPath(params.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaReset, setCaptchaReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleToken = useCallback((token: string) => setCaptchaToken(token), []);

  if (user) {
    return <Navigate to={nextPath} replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    if (captchaEnabled && !captchaToken) {
      setError('Please complete the verification check.');
      return;
    }
    setBusy(true);
    const res = await signIn(email, password, captchaToken || undefined);
    setBusy(false);
    if (!res.ok) {
      setError(res.error || 'Could not sign in.');
      setCaptchaReset(k => k + 1);
      return;
    }
    navigate(nextPath, { replace: true });
  };

  const handleGoogle = async () => {
    setError('');
    setBusy(true);
    const res = await signInWithGoogle(nextPath);
    if (!res.ok) {
      setBusy(false);
      setError(res.error || 'Google sign-in could not start.');
    }
  };

  return (
    <main className="studio-page auth-page">
      <header className="studio-top">
        <Link className="back-link" to="/">
          <ArrowLeft size={14} /> Home
        </Link>
        <div className="studio-step">CREATOR ACCESS</div>
        <Link to="/signup" className="quiet-link">
          Create account <ArrowRight size={13} />
        </Link>
      </header>

      <section className="auth-card">
        <div className="eyebrow">
          <Sparkles size={13} /> WELCOME BACK
        </div>
        <h1>
          Sign in to <em>Solenne.</em>
        </h1>
        <p className="studio-intro">Sign in to craft a portrait gift, manage drafts, and share private links.</p>

        {!configured && (
          <p className="form-error" role="alert">
            Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to enable authentication.
          </p>
        )}

        <GoogleButton onClick={() => void handleGoogle()} disabled={busy || !configured} />

        <div className="auth-divider">
          <span>OR WITH EMAIL</span>
        </div>

        <form onSubmit={e => void handleSubmit(e)}>
          <label className="creator-field">
            <span>EMAIL ADDRESS</span>
            <input
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              required
            />
          </label>

          <label className="creator-field">
            <span>PASSWORD</span>
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              placeholder="Your password"
              autoComplete="current-password"
              required
            />
          </label>

          <TurnstileWidget onToken={handleToken} resetKey={captchaReset} />

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="button button-gold auth-submit" disabled={busy || !configured}>
            {busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={15} />
          </button>
        </form>

        <div className="auth-links">
          <Link to="/forgot-password" className="cropper-text-btn">
            Forgot password?
          </Link>
          <Link to={`/signup?next=${encodeURIComponent(nextPath)}`} className="text-link">
            New to Solenne? Sign up
          </Link>
        </div>
      </section>
    </main>
  );
}

export function SignupPage() {
  const { signUp, signInWithGoogle, user, configured } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const nextPath = sanitizeNextPath(params.get('next'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaReset, setCaptchaReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmedNotice, setConfirmedNotice] = useState(false);

  const handleToken = useCallback((token: string) => setCaptchaToken(token), []);

  if (user) {
    return <Navigate to={nextPath} replace />;
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim()) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Use a password of at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    if (captchaEnabled && !captchaToken) {
      setError('Please complete the verification check.');
      return;
    }
    setBusy(true);
    const res = await signUp(email, password, captchaToken || undefined);
    setBusy(false);
    if (!res.ok) {
      setError(res.error || 'Could not create account.');
      setCaptchaReset(k => k + 1);
      return;
    }
    if (res.needsEmailConfirmation) {
      setConfirmedNotice(true);
      return;
    }
    navigate(nextPath, { replace: true });
  };

  const handleGoogle = async () => {
    setError('');
    setBusy(true);
    const res = await signInWithGoogle(nextPath);
    if (!res.ok) {
      setBusy(false);
      setError(res.error || 'Google sign-in could not start.');
    }
  };

  return (
    <main className="studio-page auth-page">
      <header className="studio-top">
        <Link className="back-link" to="/">
          <ArrowLeft size={14} /> Home
        </Link>
        <div className="studio-step">CREATE ACCOUNT</div>
        <Link to="/login" className="quiet-link">
          Sign in <ArrowRight size={13} />
        </Link>
      </header>

      <section className="auth-card">
        <div className="eyebrow">
          <Sparkles size={13} /> JOIN SOLENNE
        </div>
        <h1>
          Create your <em>studio.</em>
        </h1>
        <p className="studio-intro">Your personal account keeps drafts private and lets you manage or revoke gifts anytime.</p>

        {confirmedNotice ? (
          <div className="auth-success" role="status">
            <Mail size={20} />
            <h2>Check your inbox</h2>
            <p>
              We sent a confirmation link to <strong>{email}</strong>. Verify your email, then sign in to begin creating.
            </p>
            <Link to="/login" className="button button-gold auth-submit">
              Go to sign in <ArrowRight size={15} />
            </Link>
          </div>
        ) : (
          <>
            <GoogleButton onClick={() => void handleGoogle()} disabled={busy || !configured} />

            <div className="auth-divider">
              <span>OR WITH EMAIL</span>
            </div>

            <form onSubmit={e => void handleSubmit(e)}>
              <label className="creator-field">
                <span>EMAIL ADDRESS</span>
                <input
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  required
                />
              </label>

              <label className="creator-field">
                <span>PASSWORD (MIN 8 CHARACTERS)</span>
                <input
                  type="password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="Create a strong password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </label>

              <label className="creator-field">
                <span>CONFIRM PASSWORD</span>
                <input
                  type="password"
                  value={confirm}
                  onChange={e => setConfirm(e.target.value)}
                  placeholder="Repeat password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                />
              </label>

              <TurnstileWidget onToken={handleToken} resetKey={captchaReset} />

              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}

              <button type="submit" className="button button-gold auth-submit" disabled={busy || !configured}>
                {busy ? 'Creating account…' : 'Create account'} <ArrowRight size={15} />
              </button>
            </form>

            <div className="auth-links">
              <span />
              <Link to={`/login?next=${encodeURIComponent(nextPath)}`} className="text-link">
                Already have an account? Sign in
              </Link>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

export function ForgotPasswordPage() {
  const { requestPasswordReset, configured } = useAuth();
  const [email, setEmail] = useState('');
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaReset, setCaptchaReset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  const handleToken = useCallback((token: string) => setCaptchaToken(token), []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim()) {
      setError('Enter your email address.');
      return;
    }
    if (captchaEnabled && !captchaToken) {
      setError('Please complete the verification check.');
      return;
    }
    setBusy(true);
    const res = await requestPasswordReset(email, captchaToken || undefined);
    setBusy(false);
    if (!res.ok) {
      setError(res.error || 'Could not send reset email.');
      setCaptchaReset(k => k + 1);
      return;
    }
    setSent(true);
  };

  return (
    <main className="studio-page auth-page">
      <header className="studio-top">
        <Link className="back-link" to="/login">
          <ArrowLeft size={14} /> Back to sign in
        </Link>
        <div className="studio-step">PASSWORD RESET</div>
        <span />
      </header>

      <section className="auth-card">
        <div className="eyebrow">
          <Lock size={13} /> RESET PASSWORD
        </div>
        <h1>
          Recover your <em>access.</em>
        </h1>
        <p className="studio-intro">Enter your account email and we will send you a secure link to choose a new password.</p>

        {sent ? (
          <div className="auth-success" role="status">
            <Check size={20} />
            <h2>Reset link sent</h2>
            <p>If an account exists for {email}, check your inbox for the reset link.</p>
            <Link to="/login" className="button button-outline auth-submit">
              Return to sign in
            </Link>
          </div>
        ) : (
          <form onSubmit={e => void handleSubmit(e)}>
            <label className="creator-field">
              <span>EMAIL ADDRESS</span>
              <input
                type="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                required
              />
            </label>

            <TurnstileWidget onToken={handleToken} resetKey={captchaReset} />

            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}

            <button type="submit" className="button button-gold auth-submit" disabled={busy || !configured}>
              {busy ? 'Sending link…' : 'Send reset link'} <ArrowRight size={15} />
            </button>
          </form>
        )}
      </section>
    </main>
  );
}

export function ResetPasswordPage() {
  const { updatePassword, session, loading } = useAuth();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  if (loading) {
    return (
      <main className="experience">
        <span className="canvas-loading">verifying reset link</span>
      </main>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    const res = await updatePassword(password);
    setBusy(false);
    if (!res.ok) {
      setError(res.error || 'Could not update password.');
      return;
    }
    setDone(true);
    window.setTimeout(() => navigate('/create', { replace: true }), 1400);
  };

  return (
    <main className="studio-page auth-page">
      <header className="studio-top">
        <Link className="back-link" to="/login">
          <ArrowLeft size={14} /> Sign in
        </Link>
        <div className="studio-step">NEW PASSWORD</div>
        <span />
      </header>

      <section className="auth-card">
        <h1>
          Set a new <em>password.</em>
        </h1>

        {!session ? (
          <div className="auth-success">
            <p>Your recovery link has expired or is invalid. Please request a new password reset link.</p>
            <Link to="/forgot-password" className="button button-gold auth-submit">
              Request new link
            </Link>
          </div>
        ) : done ? (
          <div className="auth-success" role="status">
            <Check size={20} />
            <h2>Password updated</h2>
            <p>Redirecting to your studio…</p>
          </div>
        ) : (
          <form onSubmit={e => void handleSubmit(e)}>
            <label className="creator-field">
              <span>NEW PASSWORD (MIN 8 CHARACTERS)</span>
              <input
                type="password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                minLength={8}
                autoComplete="new-password"
                required
              />
            </label>
            <label className="creator-field">
              <span>CONFIRM NEW PASSWORD</span>
              <input
                type="password"
                value={confirm}
                onChange={e => setConfirm(e.target.value)}
                minLength={8}
                autoComplete="new-password"
                required
              />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button type="submit" className="button button-gold auth-submit" disabled={busy}>
              {busy ? 'Updating…' : 'Update password'} <ArrowRight size={15} />
            </button>
          </form>
        )}
      </section>
    </main>
  );
}
