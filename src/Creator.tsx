import { useCallback, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  ImagePlus,
  Monitor,
  RotateCcw,
  Share2,
  Smartphone,
  Sparkles,
} from 'lucide-react';
import { copyToClipboard, createGift, slugify, type Gift } from './data';
import DustPortrait from './DustPortrait';
import BloomingFlowers from './BloomingFlowers';
import PhotoCropper, { defaultCrop, exportCroppedCanvas, type CropState } from './PhotoCropper';

const STEP_NAMES = ['Photograph', 'Personalize', 'Preview', 'Share'];

const CURATED_MESSAGES = [
  "Somehow, we became each other's sunlight.",
  "You'll always be the one that feels like home.",
  'If the world gets heavy, I hope you remember how loved you are.',
  "In every version of my life, I'm grateful our paths crossed.",
  'You make ordinary moments feel like something worth remembering.',
  "Some people feel like a little piece of peace. You're that person to me.",
  'No matter how far life takes us, a part of my heart will always be with you.',
  'I hope life gives you the same warmth you bring into mine.',
  'You are one of my favorite reasons to believe in beautiful things.',
  'Even on the quiet days, you mean more than words can say.',
];

function cropSignature(rawPhoto: string, crop: CropState) {
  return `${rawPhoto.slice(0, 64)}:${rawPhoto.length}:${crop.x.toFixed(4)}:${crop.y.toFixed(4)}:${crop.zoom.toFixed(3)}`;
}

export default function Creator() {
  const fileRef = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLElement>(null);

  const [step, setStep] = useState(0);
  const [rawPhoto, setRawPhoto] = useState('');
  const [crop, setCrop] = useState<CropState>(defaultCrop);
  const [cutoutPhoto, setCutoutPhoto] = useState('');
  const [cutoutSig, setCutoutSig] = useState('');

  const [recipient, setRecipient] = useState('');
  const [message, setMessage] = useState('');
  const [sender, setSender] = useState('');

  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [draggingFile, setDraggingFile] = useState(false);

  const [mobilePreview, setMobilePreview] = useState(false);
  const [replay, setReplay] = useState(0);
  const [bloomActive, setBloomActive] = useState(false);

  const [createdSlug, setCreatedSlug] = useState('');
  const [copied, setCopied] = useState(false);

  const currentSig = useMemo(() => (rawPhoto ? cropSignature(rawPhoto, crop) : ''), [rawPhoto, crop]);
  const hasFreshCutout = Boolean(cutoutPhoto && cutoutSig === currentSig);
  const shareUrl = createdSlug ? `${window.location.origin}/e/${createdSlug}` : '';

  const ingestFile = (file?: File) => {
    if (!file) return;
    const looksLikeImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(file.name);
    if (!looksLikeImage) {
      setError('Please choose a JPG, PNG, or WebP photograph.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Please choose an image under 15 MB.');
      return;
    }
    setError('');
    setCreatedSlug('');
    const reader = new FileReader();
    reader.onerror = () => setError('Could not read this photograph. Please choose another.');
    reader.onload = () => {
      setRawPhoto(String(reader.result));
      setCrop(defaultCrop);
      setCutoutPhoto('');
      setCutoutSig('');
    };
    reader.readAsDataURL(file);
  };

  const prepareCutout = async (): Promise<string | undefined> => {
    if (!rawPhoto) {
      setError('Upload a photograph to continue.');
      return undefined;
    }
    if (cutoutPhoto && cutoutSig === currentSig) {
      return cutoutPhoto;
    }
    setBusy(true);
    setError('');
    try {
      const croppedCanvas = await exportCroppedCanvas(rawPhoto, crop, 1280);
      const { createForegroundPng } = await import('./portraitSegmentation');
      const cutoutBlob = await createForegroundPng(croppedCanvas);
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not prepare the portrait image.'));
        reader.readAsDataURL(cutoutBlob);
      });
      setCutoutPhoto(dataUrl);
      setCutoutSig(currentSig);
      return dataUrl;
    } catch (e) {
      setError(
        e instanceof Error && /foreground|subject/i.test(e.message)
          ? 'Could not isolate the subject. Try a clear photo with one person.'
          : 'Could not prepare the photograph. Check your connection and try again.',
      );
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const handleContinueFromPhoto = async () => {
    const ready = await prepareCutout();
    if (ready) setStep(1);
  };

  const handleGeneratePreview = () => {
    setError('');
    if (!recipient.trim()) {
      setError("Enter the recipient's name to personalize their gift.");
      return;
    }
    if (!message.trim()) {
      setError('Write a heartfelt message to accompany their portrait.');
      return;
    }
    setBloomActive(false);
    setReplay(n => n + 1);
    setStep(2);
    if (window.innerWidth <= 680) {
      window.setTimeout(() => {
        previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  };

  const handleCreateAndShare = async () => {
    const readyPhoto = await prepareCutout();
    if (!readyPhoto) {
      setStep(0);
      return;
    }
    if (!recipient.trim() || !message.trim()) {
      setStep(1);
      setError('Please complete the recipient name and message.');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const slug = slugify(recipient);
      const gift: Gift = {
        id: crypto.randomUUID(),
        slug,
        recipient: recipient.trim(),
        message: message.trim(),
        sender: sender.trim() || undefined,
        photo: readyPhoto,
        createdAt: new Date().toISOString(),
      };
      await createGift(gift);
      setCreatedSlug(slug);
      setStep(3);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your gift. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleReplay = () => {
    setBloomActive(false);
    setReplay(n => n + 1);
  };

  const handlePortraitStart = useCallback(() => {
    setBloomActive(true);
  }, []);

  const copyShareLink = async () => {
    if (!shareUrl) return;
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } else {
      setError('Could not copy automatically. Please copy the link directly.');
    }
  };

  const shareMoment = async () => {
    if (!shareUrl) return;
    if (navigator.share) {
      try {
        await navigator.share({
          title: `A portrait made for ${recipient.trim() || 'you'} — Solenne`,
          text: `I made a little portrait experience for you.`,
          url: shareUrl,
        });
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      }
    }
    await copyShareLink();
  };

  const whatsappHref = shareUrl
    ? `https://wa.me/?text=${encodeURIComponent(
        `I made a little animated portrait just for you, ${recipient.trim() || 'love'} ✨\n${shareUrl}`,
      )}`
    : '#';

  const resetCreator = () => {
    setStep(0);
    setRawPhoto('');
    setCrop(defaultCrop);
    setCutoutPhoto('');
    setCutoutSig('');
    setRecipient('');
    setMessage('');
    setSender('');
    setCreatedSlug('');
    setError('');
    setBloomActive(false);
    if (fileRef.current) fileRef.current.value = '';
  };

  const canJumpToStep = (target: number) => {
    if (target === 0) return true;
    if (target === 1) return hasFreshCutout;
    if (target === 2) return Boolean(hasFreshCutout && recipient.trim() && message.trim());
    if (target === 3) return Boolean(createdSlug);
    return false;
  };

  return (
    <main className="studio-page creator-page">
      <header className="studio-top">
        <Link className="back-link" to="/">
          <ArrowLeft size={14} /> Back
        </Link>
        <div className="studio-step">
          YOUR CREATION <span>0{step + 1} — 04</span>
        </div>
        <Link to="/dashboard" className="quiet-link">
          My gifts <ArrowRight size={13} />
        </Link>
      </header>

      <div className={`creator-wrap ${step >= 2 ? 'creator-wrap-stage' : ''}`}>
        <section className="creator-main">
          <div className="eyebrow">
            <Sparkles size={13} /> A GIFT MADE IN LIGHT
          </div>
          <h1>
            {step === 3 ? (
              <>
                Ready to <em>share.</em>
              </>
            ) : (
              <>
                Make it <em>theirs.</em>
              </>
            )}
          </h1>
          <p className="studio-intro">
            {step === 3
              ? 'Send this private link to open their portrait and blooming flowers.'
              : 'Upload a photograph, write a heartfelt note, and send a moment made just for them.'}
          </p>

          <nav className="creator-steps creator-steps-4" aria-label="Creation steps">
            {STEP_NAMES.map((name, index) => (
              <button
                type="button"
                key={name}
                className={step === index ? 'active' : step > index ? 'complete' : ''}
                onClick={() => {
                  if (canJumpToStep(index)) {
                    setError('');
                    if (index === 2) {
                      setBloomActive(false);
                      setReplay(n => n + 1);
                    }
                    setStep(index);
                  }
                }}
              >
                <span>{step > index ? <Check size={12} /> : `0${index + 1}`}</span>
                {name}
              </button>
            ))}
          </nav>

          {/* STEP 1 — UPLOAD PHOTOGRAPH & CROP */}
          {step === 0 && (
            <section className="creator-panel">
              <div className="creator-panel-head">
                <span className="step-kicker">STEP 01</span>
                <h2>Upload a photograph.</h2>
                <p>Choose a portrait of someone you love. Drag to reposition or zoom if needed.</p>
              </div>

              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={e => {
                  ingestFile(e.target.files?.[0]);
                  e.currentTarget.value = '';
                }}
              />

              {!rawPhoto ? (
                <div
                  className={`upload-zone ${draggingFile ? 'dragging' : ''}`}
                  onDragOver={e => {
                    e.preventDefault();
                    setDraggingFile(true);
                  }}
                  onDragLeave={() => setDraggingFile(false)}
                  onDrop={e => {
                    e.preventDefault();
                    setDraggingFile(false);
                    ingestFile(e.dataTransfer.files[0]);
                  }}
                  onClick={() => !busy && fileRef.current?.click()}
                  role="button"
                  tabIndex={0}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileRef.current?.click();
                    }
                  }}
                >
                  <span className="upload-orb">
                    <ImagePlus size={20} />
                  </span>
                  <strong>Drop a photograph here</strong>
                  <span>or tap to choose · JPG, PNG, WebP</span>
                  <span className="upload-pick">Choose photograph</span>
                </div>
              ) : (
                <PhotoCropper
                  imageUrl={rawPhoto}
                  crop={crop}
                  onChange={next => {
                    setCrop(next);
                    setCreatedSlug('');
                  }}
                  onReplace={() => fileRef.current?.click()}
                  onError={() => {
                    setRawPhoto('');
                    setError('Could not open this image format. Please choose a JPG, PNG, or WebP photograph.');
                  }}
                />
              )}

              {busy && (
                <div className="upload-busy-bar" role="status">
                  <span>Isolating the subject for their portrait…</span>
                  <i className="upload-progress">
                    <b />
                  </i>
                </div>
              )}

              <div className="creator-tip">
                <span>GOOD TO KNOW</span>
                <p>One clear face and shoulders in soft light creates the sharpest portrait.</p>
              </div>
            </section>
          )}

          {/* STEP 2 — PERSONALIZE */}
          {step === 1 && (
            <section className="creator-panel">
              <div className="creator-panel-head">
                <span className="step-kicker">STEP 02</span>
                <h2>Personalize their gift.</h2>
                <p>Your words appear above the portrait as it forms and flowers bloom around them.</p>
              </div>

              <label className="creator-field">
                <span>RECIPIENT’S NAME</span>
                <input
                  value={recipient}
                  maxLength={40}
                  onChange={e => {
                    setRecipient(e.target.value);
                    setCreatedSlug('');
                  }}
                  placeholder="Their name"
                  autoComplete="off"
                />
              </label>

              <div className="curated-notes">
                <div className="curated-notes-head">
                  <span>CURATED NOTES · TAP TO USE OR EDIT</span>
                  {message.trim() && (
                    <button
                      type="button"
                      className="cropper-text-btn"
                      onClick={() => {
                        setMessage('');
                        setCreatedSlug('');
                      }}
                    >
                      Write my own
                    </button>
                  )}
                </div>
                <div className="curated-notes-grid" role="listbox" aria-label="Curated heartfelt messages">
                  {CURATED_MESSAGES.map(preset => {
                    const selected = message.trim() === preset;
                    return (
                      <button
                        type="button"
                        key={preset}
                        role="option"
                        aria-selected={selected}
                        className={`note-card ${selected ? 'selected' : ''}`}
                        onClick={() => {
                          setMessage(preset);
                          setCreatedSlug('');
                          setError('');
                        }}
                      >
                        “{preset}”
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="creator-field">
                <span>HEARTFELT MESSAGE</span>
                <textarea
                  value={message}
                  maxLength={240}
                  onChange={e => {
                    setMessage(e.target.value);
                    setCreatedSlug('');
                  }}
                  placeholder="Write your own words, or tap a curated note above to customize…"
                  rows={4}
                />
                <small>{message.length} / 240</small>
              </label>

              <label className="creator-field">
                <span>
                  YOUR NAME <i>OPTIONAL</i>
                </span>
                <input
                  value={sender}
                  maxLength={40}
                  onChange={e => {
                    setSender(e.target.value);
                    setCreatedSlug('');
                  }}
                  placeholder="From… (optional)"
                  autoComplete="off"
                />
              </label>
            </section>
          )}

          {/* STEP 3 — GENERATE & PREVIEW */}
          {step === 2 && (
            <section className="creator-panel">
              <div className="creator-panel-head">
                <span className="step-kicker">STEP 03</span>
                <h2>Preview the experience.</h2>
                <p>Watch their portrait assemble from points of light as flowers bloom on both sides.</p>
              </div>

              <div className="preview-tools">
                <span>VIEW</span>
                <div>
                  <button type="button" className={!mobilePreview ? 'selected' : ''} onClick={() => setMobilePreview(false)}>
                    <Monitor size={12} /> Desktop
                  </button>
                  <button type="button" className={mobilePreview ? 'selected' : ''} onClick={() => setMobilePreview(true)}>
                    <Smartphone size={12} /> Mobile
                  </button>
                </div>
                <button type="button" className="replay-button" onClick={handleReplay}>
                  <RotateCcw size={13} /> Replay
                </button>
              </div>

              <div className="creator-tip">
                <span>READY TO SEND</span>
                <p>When it feels just right, create a permanent private link to share with {recipient.trim() || 'them'}.</p>
              </div>
            </section>
          )}

          {/* STEP 4 — CREATE & SHARE */}
          {step === 3 && (
            <section className="creator-panel share-panel">
              <div className="creator-panel-head">
                <span className="step-kicker">STEP 04</span>
                <h2>Your gift for {recipient.trim() || 'them'} is ready.</h2>
                <p>Anyone with this private link can open the gift immediately — no sign-up required.</p>
              </div>

              <div className="share-url-box">
                <span className="share-url-label">PERMANENT SHAREABLE LINK</span>
                <div className="share-url-row">
                  <input type="text" readOnly value={shareUrl} aria-label="Shareable gift URL" onFocus={e => e.currentTarget.select()} />
                  <button type="button" className="copy-pill" onClick={() => void copyShareLink()}>
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className="share-cta-stack">
                <button type="button" className="button button-gold" onClick={() => void shareMoment()}>
                  {copied ? <Check size={15} /> : <Share2 size={15} />}
                  <span>{copied ? 'Link copied to clipboard' : 'Share this moment'}</span>
                </button>

                <a className="button button-whatsapp" href={whatsappHref} target="_blank" rel="noreferrer">
                  <span>Send on WhatsApp</span>
                  <ArrowRight size={15} />
                </a>

                <div className="share-secondary-links">
                  <Link className="text-link" to={`/e/${createdSlug}`}>
                    Open gift experience <ExternalLink size={13} />
                  </Link>
                  <button type="button" className="cropper-text-btn" onClick={resetCreator}>
                    Create another gift
                  </button>
                </div>
              </div>
            </section>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          {step < 3 && (
            <div className="creator-navigation">
              {step > 0 ? (
                <button
                  type="button"
                  className="button button-outline"
                  onClick={() => {
                    setError('');
                    setStep(step - 1);
                  }}
                >
                  <ArrowLeft size={14} /> Back
                </button>
              ) : (
                <span />
              )}

              {step === 0 && (
                <button
                  type="button"
                  className="button button-gold"
                  disabled={busy || !rawPhoto}
                  onClick={() => void handleContinueFromPhoto()}
                >
                  {busy ? 'Preparing portrait…' : 'Continue'} <ArrowRight size={15} />
                </button>
              )}

              {step === 1 && (
                <button type="button" className="button button-gold" onClick={handleGeneratePreview}>
                  Generate experience <ArrowRight size={15} />
                </button>
              )}

              {step === 2 && (
                <button
                  type="button"
                  className="button button-gold"
                  disabled={saving || busy || !cutoutPhoto}
                  onClick={() => void handleCreateAndShare()}
                >
                  {saving ? 'Creating private link…' : 'Create & get share link'} <ArrowRight size={15} />
                </button>
              )}
            </div>
          )}

          <p className="privacy-note">
            <span className="privacy-dot" /> Private by default. Only people with this link can open the experience.
          </p>
        </section>

        {/* RIGHT COLUMN — LIVE STAGE / PREVIEW */}
        <aside ref={previewRef} className="creator-preview-column">
          <div className="preview-label">
            <span>{step >= 2 ? 'CINEMATIC EXPERIENCE PREVIEW' : 'GIFT PREVIEW'}</span>
            <span>
              <span className="live-dot" /> {step >= 2 ? 'LIVE ANIMATION' : 'DRAFT'}
            </span>
          </div>

          <div className={`creator-preview-shell ${mobilePreview ? 'mobile' : ''}`}>
            <div className="creator-preview-inner">
              {step >= 2 && cutoutPhoto ? (
                <>
                  <BloomingFlowers active={bloomActive} replayKey={replay} compact className="preview-flowers" />
                  <DustPortrait
                    imageUrl={cutoutPhoto}
                    compact
                    replayKey={replay}
                    onStart={handlePortraitStart}
                    className="creator-live-portrait"
                  />
                </>
              ) : rawPhoto ? (
                <div className="draft-photo-stage">
                  <img
                    src={hasFreshCutout ? cutoutPhoto : rawPhoto}
                    alt="Draft portrait preview"
                    className={hasFreshCutout ? 'draft-cutout-img' : 'draft-raw-img'}
                  />
                </div>
              ) : (
                <div className="portrait-prompt">
                  <ImagePlus size={22} />
                  <span>
                    YOUR PHOTOGRAPH
                    <br />
                    WILL GATHER HERE
                  </span>
                </div>
              )}

              <div className="creator-preview-caption">
                <span>MADE FOR {(recipient.trim() || 'SOMEONE SPECIAL').toUpperCase()}</span>
                <p>{message.trim() || 'Your heartfelt message will appear here above their portrait.'}</p>
              </div>

              <div className="preview-footer">
                <span>WITH LOVE, ALWAYS{sender.trim() ? ` · ${sender.trim().toUpperCase()}` : ''}</span>
                <span>✳</span>
              </div>
            </div>
          </div>

          <div className="creator-preview-note">
            <span>{step >= 2 ? '✳' : '01'}</span>
            <p>
              {step >= 2
                ? 'As the portrait gathers from light, flowers grow from buds and bloom petal by petal on both sides.'
                : 'Your recipient opens straight into the experience with no account or app required.'}
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
