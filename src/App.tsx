import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useParams } from 'react-router-dom';
import { motion } from 'framer-motion';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Ban,
  Check,
  Copy,
  ExternalLink,
  ImagePlus,
  LogOut,
  Share2,
  Trash2,
} from 'lucide-react';
import {
  copyToClipboard,
  deleteGift,
  findCreatorGift,
  findGift,
  listGifts,
  revokeGift,
  type Gift,
} from './data';
import { AuthProvider, useAuth } from './AuthContext';
import { ForgotPasswordPage, LoginPage, ProtectedRoute, ResetPasswordPage, SignupPage } from './AuthPages';
import BloomingFlowers from './BloomingFlowers';
import AbstractHeroVisual from './AbstractHeroVisual';

const Creator = lazy(() => import('./Creator'));
const DustPortrait = lazy(() => import('./DustPortrait'));

function Brand() {
  return (
    <Link to="/" className="brand">
      <span className="brand-mark">s</span>
      <span>solenne</span>
    </Link>
  );
}

function Header() {
  const { user, signOut } = useAuth();
  return (
    <header className="topbar">
      <Brand />
      <nav>
        <Link to="/">The feeling</Link>
        <Link to="/create">
          Create a gift <span className="nav-arrow">↗</span>
        </Link>
      </nav>
      <div className="nav-auth">
        {user ? (
          <>
            <Link to="/dashboard" className="nav-dash">
              My gifts <ArrowRight size={14} />
            </Link>
            <button type="button" className="nav-signout" onClick={() => void signOut()} title={user.email || 'Sign out'}>
              <LogOut size={13} />
              <span>Sign out</span>
            </button>
          </>
        ) : (
          <Link to="/login" className="nav-dash">
            Sign in <ArrowRight size={14} />
          </Link>
        )}
      </div>
    </header>
  );
}

function Footer() {
  return (
    <footer className="footer">
      <Brand />
      <p>A little light, made for someone.</p>
      <span>© 2026 Solenne Studio</span>
    </footer>
  );
}

function Landing() {
  return (
    <main>
      <section className="hero">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="live-dot" /> A NEW WAY TO SAY, “I’M THINKING OF YOU”
          </div>
          <h1>
            Make someone’s day
            <br />
            feel like a <em>little universe.</em>
          </h1>
          <p className="hero-sub">
            A personal photograph, rebuilt in living light, framed by blooming flowers.
            <br className="desktop-only" /> Sent in one private link they’ll want to keep.
          </p>
          <div className="hero-actions">
            <Link className="button button-gold" to="/create">
              Create an experience <ArrowRight size={16} />
            </Link>
            <a href="#how" className="text-link">
              See how it works <ArrowDown size={14} />
            </a>
          </div>
          <div className="hero-note">
            <span className="note-line" />
            <span>Made with care, sent in a moment.</span>
          </div>
        </div>

        <div className="hero-art" aria-label="Abstract golden light and blooming floral animation">
          <div className="orbit orbit-one" />
          <div className="orbit orbit-two" />
          <div className="art-caption">
            <span>01 / LIGHT &amp; BLOOM</span>
            <span>
              <i className="live-dot" /> PRIVATE GIFTING
            </span>
          </div>
          <BloomingFlowers active compact interactive staggerOffset={0.15} className="hero-flowers" />
          <AbstractHeroVisual className="hero-abstract-light" />
          <div className="art-glow" />
          <div className="art-label">
            <span className="label-spark">✳</span>
            <span>made for someone special</span>
          </div>
        </div>
        <span className="hero-index">01 — 03</span>
      </section>

      <section className="manifesto">
        <div className="section-kicker">A GIFT THAT FEELS DIFFERENT</div>
        <p>
          Some things are hard to say.
          <br />
          <span>So we made a world for them.</span>
        </p>
        <div className="manifesto-foot">
          Not another card. A quiet, luminous moment
          <br />
          that belongs to just the two of you.
        </div>
      </section>

      <section className="template-section">
        <div className="section-head">
          <div>
            <div className="section-kicker">ONE SIGNATURE EXPERIENCE</div>
            <h2>A portrait in light &amp; bloom.</h2>
          </div>
          <Link to="/create" className="text-link">
            Create yours now <ArrowRight size={14} />
          </Link>
        </div>
        <Link to="/create" className="template-card">
          <div className="template-picture">
            <BloomingFlowers active compact reduced className="template-flowers" />
            <div className="portrait-prompt template-prompt">
              <span className="template-spark">✳</span>
              <span>
                YOUR PHOTOGRAPH,
                <br />
                REIMAGINED IN LIGHT
              </span>
            </div>
            <div className="template-circle" />
          </div>
          <div className="template-info">
            <span className="template-number">01</span>
            <div>
              <h3>Living portrait with blooming flowers</h3>
              <p>Their photograph gathers from light while flowers open organically on both sides.</p>
            </div>
            <span className="card-arrow">
              <ArrowRight size={18} />
            </span>
          </div>
          <span className="template-tag">
            <ImagePlus size={12} /> MADE FROM YOUR PHOTO
          </span>
        </Link>
      </section>

      <section id="how" className="how">
        <div className="section-kicker">THOUGHTFUL, WITHOUT THE FUSS</div>
        <h2>
          Three gentle steps.
          <br />
          <em>One lasting feeling.</em>
        </h2>
        <div className="steps">
          <div>
            <span>01</span>
            <h3>Upload &amp; frame</h3>
            <p>Choose a photograph, adjust the framing, and add their name with your heartfelt message.</p>
          </div>
          <div>
            <span>02</span>
            <h3>Watch it bloom</h3>
            <p>Preview the animated portrait as light gathers and flowers bloom organically on both sides.</p>
          </div>
          <div>
            <span>03</span>
            <h3>Send their link</h3>
            <p>Unlock and share a private permanent link on WhatsApp or anywhere else. No recipient sign-up needed.</p>
          </div>
        </div>
        <Link to="/create" className="button button-outline">
          Make your first experience <ArrowRight size={15} />
        </Link>
      </section>
      <Footer />
    </main>
  );
}

function Create() {
  return <Creator />;
}

function Experience({ gift, preview = false }: { gift: Gift; preview?: boolean }) {
  const scrollTrackRef = useRef<HTMLDivElement>(null);
  const scrollProgressRef = useRef(0);
  const [started, setStarted] = useState(false);
  const [settled, setSettled] = useState(false);
  const [portraitError, setPortraitError] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const updateScroll = () => {
      const el = scrollTrackRef.current;
      if (!el) return;
      const maxScroll = Math.max(1, el.offsetHeight - window.innerHeight);
      const rect = el.getBoundingClientRect();
      const traveled = Math.max(0, -rect.top);
      scrollProgressRef.current = Math.max(0, Math.min(1, traveled / maxScroll));
    };
    updateScroll();
    window.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('resize', updateScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('resize', updateScroll);
    };
  }, []);

  useEffect(() => {
    const title = `A portrait for ${gift.recipient} — Solenne`;
    document.title = title;
    const description = `Someone made a living portrait experience just for ${gift.recipient}.`;
    for (const [key, value] of [
      ['og:title', title],
      ['og:description', description],
      ['twitter:title', title],
      ['twitter:description', description],
    ]) {
      let tag = document.querySelector(`meta[property="${key}"],meta[name="${key}"]`) as HTMLMetaElement | null;
      if (!tag) {
        tag = document.createElement('meta');
        tag.setAttribute(key.startsWith('og:') ? 'property' : 'name', key);
        document.head.appendChild(tag);
      }
      tag.content = value;
    }
  }, [gift]);

  const handleStart = useCallback(() => setStarted(true), []);
  const handleComplete = useCallback(() => setSettled(true), []);
  const handleError = useCallback(() => setPortraitError(true), []);

  const shareUrl = `${window.location.origin}/e/${gift.slug}`;

  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: `A portrait for ${gift.recipient} — Solenne`,
          text: 'Someone made a little universe just for you.',
          url: shareUrl,
        });
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      }
    }
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  const whatsapp = `https://wa.me/?text=${encodeURIComponent(
    `A little universe made just for you, ${gift.recipient} ✨\n${shareUrl}`,
  )}`;

  const showMessage = started || !gift.photo || portraitError;
  const showReveal = settled || !gift.photo || portraitError;

  return (
    <div ref={scrollTrackRef} className="experience-track">
      <main className={`experience ${settled ? 'is-settled' : ''} ${started ? 'is-started' : ''}`}>
        {preview && (
          <div className="preview-banner">
            <span>CREATOR DRAFT PREVIEW</span>
            <Link to={`/create?draft=${encodeURIComponent(gift.id)}`}>
              <ArrowLeft size={13} /> Return to studio
            </Link>
          </div>
        )}

        <div className="experience-ambient" aria-hidden="true" />
        <BloomingFlowers
          active={started}
          staggerOffset={0.9}
          scrollRef={scrollProgressRef}
          className="experience-flowers"
        />

        {gift.photo && !portraitError ? (
          <DustPortrait
            imageUrl={gift.photo}
            scrollRef={scrollProgressRef}
            className="experience-portrait"
            onStart={handleStart}
            onComplete={handleComplete}
            onError={handleError}
          />
        ) : (
          <div className="portrait-missing">
            <ImagePlus size={22} />
            <span>
              {portraitError
                ? 'The portrait could not be gathered. Check your connection and try refreshing.'
                : 'Add a photograph to create this portrait.'}
            </span>
          </div>
        )}

        <div className="experience-vignette" />

        <header className="recipient-header">
          <motion.span
            className="eyebrow"
            initial={{ opacity: 0, y: 6 }}
            animate={showReveal ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }}
            transition={{ duration: 1.2, ease: 'easeOut' }}
          >
            <span className="live-dot" /> MADE FOR {gift.recipient.toUpperCase()}
          </motion.span>
          {gift.message && (
            <motion.p
              className="recipient-message"
              initial={{ opacity: 0, y: 12 }}
              animate={showMessage ? { opacity: 1, y: 0 } : { opacity: 0, y: 12 }}
              transition={{ duration: 1.4, delay: started && !settled ? 2.6 : 0, ease: 'easeOut' }}
            >
              “{gift.message}”
            </motion.p>
          )}
        </header>

        <motion.footer
          className="experience-bottom"
          initial={{ opacity: 0, y: 10 }}
          animate={showReveal ? { opacity: 1, y: 0 } : { opacity: 0, y: 10 }}
          transition={{ duration: 1.2, delay: 0.25, ease: 'easeOut' }}
        >
          <div className="experience-signoff-group">
            <div className="experience-signoff">
              <span className="signoff-mark">✳</span>
              <span>With love, always</span>
              {gift.sender && <span className="signoff-sender">— {gift.sender}</span>}
            </div>
            <Link to="/create" className="experience-create-cta">
              Create your own moment <ArrowRight size={11} />
            </Link>
          </div>

          {!preview && (
            <div className="share-actions">
              <button type="button" className="experience-share" onClick={() => void share()} aria-label="Share this moment">
                {copied ? <Check size={14} /> : <Share2 size={14} />}
                <span>{copied ? 'LINK COPIED' : 'SHARE THIS MOMENT'}</span>
              </button>
              <a className="experience-share whatsapp-share" href={whatsapp} target="_blank" rel="noreferrer">
                <span>SEND ON WHATSAPP</span>
                <ArrowRight size={13} />
              </a>
            </div>
          )}
        </motion.footer>
      </main>
    </div>
  );
}

function Preview() {
  const params = new URLSearchParams(location.search);
  const id = params.get('id') || '';
  const slug = params.get('slug') || '';
  const [gift, setGift] = useState<Gift>();
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    const loader = id ? findCreatorGift(id) : findGift(slug);
    loader
      .then(setGift)
      .catch(() => setGift(undefined))
      .finally(() => setLoaded(true));
  }, [id, slug]);

  if (!loaded) {
    return (
      <main className="experience">
        <span className="canvas-loading">gathering your portrait</span>
      </main>
    );
  }
  if (!gift) {
    return (
      <main className="empty-state">
        <ImagePlus size={26} />
        <h1>Your preview is waiting.</h1>
        <p>Upload a photograph to begin creating an experience.</p>
        <Link to="/create" className="button button-gold">
          Start creating <ArrowRight size={15} />
        </Link>
      </main>
    );
  }
  return <Experience key={gift.id} gift={gift} preview />;
}

function Recipient() {
  const { slug = '' } = useParams();
  const [gift, setGift] = useState<Gift>();
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    setLoaded(false);
    setError(false);
    findGift(slug)
      .then(setGift)
      .catch(() => {
        setGift(undefined);
        setError(true);
      })
      .finally(() => setLoaded(true));
  }, [slug]);

  if (!loaded) {
    return (
      <main className="experience">
        <span className="canvas-loading">opening your gift</span>
      </main>
    );
  }
  if (error) {
    return (
      <main className="empty-state">
        <ImagePlus size={26} />
        <h1>Could not load this experience.</h1>
        <p>Please check your connection and refresh the page.</p>
        <button type="button" className="button button-outline" onClick={() => window.location.reload()}>
          Try again
        </button>
      </main>
    );
  }
  if (!gift) {
    return (
      <main className="empty-state">
        <ImagePlus size={26} />
        <h1>This little portrait could not be found.</h1>
        <p>It may have been revoked, removed, or the link might be incomplete.</p>
        <Link to="/" className="button button-outline">
          Back to Solenne
        </Link>
      </main>
    );
  }
  return <Experience key={gift.slug} gift={gift} />;
}

function Dashboard() {
  const { user } = useAuth();
  const [items, setItems] = useState<Gift[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [confirmAction, setConfirmAction] = useState<{ id: string; type: 'revoke' | 'delete' } | null>(null);
  const [busyId, setBusyId] = useState('');

  const refresh = useCallback(() => {
    setLoading(true);
    setError('');
    listGifts()
      .then(setItems)
      .catch(e => setError(e instanceof Error ? e.message : 'Could not load your gifts.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const copy = async (slug: string) => {
    const ok = await copyToClipboard(`${window.location.origin}/e/${slug}`);
    if (ok) {
      setCopied(slug);
      window.setTimeout(() => setCopied(''), 1800);
    }
  };

  const handleConfirm = async (id: string, type: 'revoke' | 'delete') => {
    setBusyId(id);
    setError('');
    try {
      if (type === 'revoke') {
        await revokeGift(id);
        setItems(prev => prev.map(item => (item.id === id ? { ...item, status: 'revoked' } : item)));
      } else {
        await deleteGift(id);
        setItems(prev => prev.filter(item => item.id !== id));
      }
      setConfirmAction(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action could not be completed.');
    } finally {
      setBusyId('');
    }
  };

  return (
    <main className="dashboard">
      <div className="dashboard-head">
        <div>
          <div className="section-kicker">YOUR LITTLE WORLDS · {user?.email?.toUpperCase()}</div>
          <h1>
            Gifts you’ve <em>made.</em>
          </h1>
          <p>Manage drafts, publish links, revoke access, or permanently delete uploaded photos.</p>
        </div>
        <Link to="/create" className="button button-gold">
          Make another <ArrowRight size={14} />
        </Link>
      </div>

      {error && <p className="form-error">{error}</p>}

      {loading ? (
        <div className="dashboard-empty">
          <span className="empty-star">✳</span>
          <h2>Gathering your gifts…</h2>
        </div>
      ) : items.length === 0 ? (
        <div className="dashboard-empty">
          <span className="empty-star">✳</span>
          <h2>A little space for what you make.</h2>
          <p>Your first gift is just around the corner.</p>
          <Link to="/create" className="text-link">
            Create your first experience <ArrowRight size={14} />
          </Link>
        </div>
      ) : (
        <div className="gift-list">
          {items.map(g => {
            const isConfirming = confirmAction?.id === g.id;
            const isBusy = busyId === g.id;
            return (
              <article key={g.id} className="gift-row">
                <div className="gift-icon">
                  <ImagePlus size={19} />
                </div>
                <div className="gift-meta">
                  <div className="gift-meta-top">
                    <span>MADE FOR {g.recipient.toUpperCase()}</span>
                    <em className={`gift-status status-${g.status}`}>{g.status.replace('_', ' ').toUpperCase()}</em>
                  </div>
                  <h2>A portrait in light</h2>
                  <p>
                    {new Date(g.createdAt).toLocaleDateString()} · {g.message || 'With love, always'}
                  </p>
                </div>
                <div className="gift-actions">
                  {isConfirming ? (
                    <div className="confirm-inline">
                      <span>{confirmAction.type === 'delete' ? 'Delete permanently?' : 'Revoke public link?'}</span>
                      <button
                        type="button"
                        className="icon-action danger"
                        disabled={isBusy}
                        onClick={() => void handleConfirm(g.id, confirmAction.type)}
                      >
                        {isBusy ? 'Working…' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        className="icon-action"
                        disabled={isBusy}
                        onClick={() => setConfirmAction(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      {g.status === 'published' && (
                        <>
                          <button type="button" onClick={() => void copy(g.slug)} className="icon-action">
                            {copied === g.slug ? <Check size={15} /> : <Copy size={15} />}
                            <span>{copied === g.slug ? 'Copied' : 'Copy link'}</span>
                          </button>
                          <Link className="icon-action" to={`/e/${g.slug}`}>
                            <ExternalLink size={15} />
                            <span>Open</span>
                          </Link>
                          <button
                            type="button"
                            className="icon-action"
                            onClick={() => setConfirmAction({ id: g.id, type: 'revoke' })}
                          >
                            <Ban size={14} />
                            <span>Revoke</span>
                          </button>
                        </>
                      )}
                      {(g.status === 'draft' || g.status === 'pending_reward' || g.status === 'reward_verified') && (
                        <Link className="icon-action" to={`/create?draft=${encodeURIComponent(g.id)}`}>
                          <ExternalLink size={15} />
                          <span>Resume</span>
                        </Link>
                      )}
                      <button
                        type="button"
                        className="icon-action danger"
                        onClick={() => setConfirmAction({ id: g.id, type: 'delete' })}
                      >
                        <Trash2 size={14} />
                        <span>Delete</span>
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      <Footer />
    </main>
  );
}

function NotFound() {
  return (
    <main className="empty-state">
      <h1>Somewhere else, perhaps.</h1>
      <p>We can’t find that page.</p>
      <Link to="/" className="button button-outline">
        Return home
      </Link>
    </main>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <Suspense
        fallback={
          <main className="experience">
            <span className="canvas-loading">assembling the portrait</span>
          </main>
        }
      >
        <Routes>
          <Route
            path="/"
            element={
              <>
                <Header />
                <Landing />
              </>
            }
          />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route
            path="/create"
            element={
              <ProtectedRoute>
                <Create />
              </ProtectedRoute>
            }
          />
          <Route
            path="/preview"
            element={
              <ProtectedRoute>
                <Preview />
              </ProtectedRoute>
            }
          />
          <Route path="/e/:slug" element={<Recipient />} />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <>
                  <Header />
                  <Dashboard />
                </>
              </ProtectedRoute>
            }
          />
          <Route
            path="*"
            element={
              <>
                <Header />
                <NotFound />
              </>
            }
          />
        </Routes>
      </Suspense>
    </AuthProvider>
  );
}
