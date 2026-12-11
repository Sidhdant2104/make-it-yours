import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Check, Play, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { ApiError, checkRewardStatus, createRewardSession, publishVerifiedGift } from './data';

type AdPhase =
  | 'idle'
  | 'creating_session'
  | 'loading_ad'
  | 'watching_ad'
  | 'skipped'
  | 'verifying'
  | 'publishing'
  | 'error';

type GoogletagNamespace = {
  cmd: Array<() => void>;
  enums?: { OutOfPageFormat: { REWARDED: unknown } };
  defineOutOfPageSlot?: (adUnitPath: string, format: unknown) => GoogletagSlot | null;
  pubads?: () => {
    addEventListener: (eventType: string, cb: (event: GoogletagEvent) => void) => void;
    removeEventListener?: (eventType: string, cb: (event: GoogletagEvent) => void) => void;
    setTargeting?: (key: string, value: string | string[]) => void;
  };
  enableServices?: () => void;
  display?: (slot: GoogletagSlot) => void;
  destroySlots?: (slots?: GoogletagSlot[]) => boolean;
};

type GoogletagSlot = {
  addService?: (service: unknown) => GoogletagSlot;
  setTargeting?: (key: string, value: string | string[]) => GoogletagSlot;
};

type GoogletagEvent = {
  slot: GoogletagSlot;
  isEmpty?: boolean;
  makeRewardedVisible?: () => void;
};

declare global {
  interface Window {
    googletag?: GoogletagNamespace;
  }
}

const CLIENT_AD_UNIT = (import.meta.env.VITE_GAM_AD_UNIT_PATH as string | undefined)?.trim() || '';
let gptPromise: Promise<GoogletagNamespace> | null = null;

function loadGooglePublisherTag(): Promise<GoogletagNamespace> {
  if (window.googletag?.defineOutOfPageSlot && window.googletag.pubads) {
    return Promise.resolve(window.googletag);
  }
  if (!gptPromise) {
    gptPromise = new Promise((resolve, reject) => {
      window.googletag = window.googletag || { cmd: [] };
      const existing = document.querySelector<HTMLScriptElement>('script[data-gpt="1"]');
      if (!existing) {
        const script = document.createElement('script');
        script.src = 'https://securepubads.g.doubleclick.net/tag/js/gpt.js';
        script.async = true;
        script.dataset.gpt = '1';
        script.onerror = () => {
          gptPromise = null;
          reject(new Error('Could not load the advertisement script. Please disable any ad blocker and try again.'));
        };
        document.head.appendChild(script);
      }
      window.googletag.cmd.push(() => {
        if (window.googletag?.defineOutOfPageSlot && window.googletag.pubads) {
          resolve(window.googletag);
        } else {
          gptPromise = null;
          reject(new Error('Rewarded advertisement service is unavailable.'));
        }
      });
    });
  }
  return gptPromise;
}

export default function RewardedAdModal({
  open,
  experienceId,
  recipientName,
  onClose,
  onPublished,
}: {
  open: boolean;
  experienceId: string;
  recipientName: string;
  onClose: () => void;
  onPublished: (slug: string) => void;
}) {
  const [phase, setPhase] = useState<AdPhase>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const cancelledRef = useRef(false);
  const activeSlotRef = useRef<GoogletagSlot | null>(null);

  const cleanupSlot = () => {
    const slot = activeSlotRef.current;
    if (slot && window.googletag?.destroySlots) {
      window.googletag.destroySlots([slot]);
    }
    activeSlotRef.current = null;
  };

  useEffect(() => {
    if (!open) {
      cancelledRef.current = true;
      cleanupSlot();
      setPhase('idle');
      setErrorMessage('');
      setStatusMessage('');
    } else {
      cancelledRef.current = false;
    }
    return () => {
      cancelledRef.current = true;
      cleanupSlot();
    };
  }, [open]);

  if (!open) return null;

  const verifyAndPublish = async (transactionNonce: string) => {
    setPhase('verifying');
    setStatusMessage('Verifying reward completion with the server…');

    // Poll backend reward_transactions until Google SSV callback verifies the nonce
    const maxAttempts = 12;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (cancelledRef.current) return;
      const statusRes = await checkRewardStatus(experienceId, transactionNonce);
      if (statusRes.status === 'verified' || statusRes.status === 'consumed') {
        setPhase('publishing');
        setStatusMessage('Generating your permanent private shareable link…');
        const published = await publishVerifiedGift(experienceId, transactionNonce);
        if (!cancelledRef.current) {
          onPublished(published.slug);
        }
        return;
      }
      if (statusRes.status === 'expired' || statusRes.status === 'failed') {
        throw new Error('The reward session expired before verification completed. Please watch the ad again.');
      }
      await new Promise(resolve => window.setTimeout(resolve, 1500));
    }

    throw new Error(
      'Server-side reward verification did not arrive in time. Ensure Google Ad Manager SSV callbacks are configured for this ad unit and try again.',
    );
  };

  const startRewardFlow = async () => {
    cancelledRef.current = false;
    setErrorMessage('');
    setStatusMessage('');
    cleanupSlot();

    try {
      setPhase('creating_session');
      setStatusMessage('Preparing a unique reward transaction…');
      const session = await createRewardSession(experienceId);
      if (cancelledRef.current) return;

      const adUnitPath = session.adUnitPath || CLIENT_AD_UNIT;
      if (!adUnitPath) {
        throw new ApiError('Rewarded advertisement unit is not configured.');
      }

      setPhase('loading_ad');
      setStatusMessage('Loading short advertisement…');
      const googletag = await loadGooglePublisherTag();
      if (cancelledRef.current) return;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let granted = false;
        let readyTimeout: number | undefined;

        const finishReject = (msg: string) => {
          if (settled) return;
          settled = true;
          if (readyTimeout) window.clearTimeout(readyTimeout);
          cleanupSlot();
          reject(new Error(msg));
        };

        googletag.cmd.push(() => {
          if (cancelledRef.current) {
            finishReject('Cancelled.');
            return;
          }
          const pubads = googletag.pubads?.();
          const format = googletag.enums?.OutOfPageFormat?.REWARDED;
          if (!pubads || !format || !googletag.defineOutOfPageSlot || !googletag.enableServices || !googletag.display) {
            finishReject('Rewarded web advertisements are not supported in this browser.');
            return;
          }

          const slot = googletag.defineOutOfPageSlot(adUnitPath, format);
          if (!slot) {
            finishReject('Could not initialize the rewarded advertisement slot.');
            return;
          }
          activeSlotRef.current = slot;

          // Bind transaction nonce for Google Ad Manager SSV / targeting
          slot.setTargeting?.('solenne_nonce', session.transactionNonce);
          slot.setTargeting?.('solenne_custom_data', session.customData);
          slot.addService?.(pubads);

          const onReady = (event: GoogletagEvent) => {
            if (event.slot !== slot) return;
            if (readyTimeout) window.clearTimeout(readyTimeout);
            setPhase('watching_ad');
            setStatusMessage('Watch the advertisement until completion to unlock your link…');
            event.makeRewardedVisible?.();
          };

          const onGranted = (event: GoogletagEvent) => {
            if (event.slot !== slot) return;
            granted = true;
          };

          const onClosed = (event: GoogletagEvent) => {
            if (event.slot !== slot) return;
            if (settled) return;
            settled = true;
            if (readyTimeout) window.clearTimeout(readyTimeout);
            pubads.removeEventListener?.('rewardedSlotReady', onReady);
            pubads.removeEventListener?.('rewardedSlotGranted', onGranted);
            pubads.removeEventListener?.('rewardedSlotClosed', onClosed);
            pubads.removeEventListener?.('slotRenderEnded', onRenderEnded);
            cleanupSlot();

            if (!granted) {
              setPhase('skipped');
              setErrorMessage('The advertisement was closed before completion. Watch the full ad to unlock your link.');
              resolve();
              return;
            }
            verifyAndPublish(session.transactionNonce)
              .then(() => resolve())
              .catch(err => reject(err));
          };

          const onRenderEnded = (event: GoogletagEvent) => {
            if (event.slot !== slot) return;
            if (event.isEmpty) {
              pubads.removeEventListener?.('rewardedSlotReady', onReady);
              pubads.removeEventListener?.('rewardedSlotGranted', onGranted);
              pubads.removeEventListener?.('rewardedSlotClosed', onClosed);
              pubads.removeEventListener?.('slotRenderEnded', onRenderEnded);
              finishReject('No rewarded advertisement is available right now. Please try again in a moment.');
            }
          };

          pubads.addEventListener('rewardedSlotReady', onReady);
          pubads.addEventListener('rewardedSlotGranted', onGranted);
          pubads.addEventListener('rewardedSlotClosed', onClosed);
          pubads.addEventListener('slotRenderEnded', onRenderEnded);

          readyTimeout = window.setTimeout(() => {
            finishReject('The advertisement timed out while loading. Please try again.');
          }, 12000);

          googletag.enableServices();
          googletag.display(slot);
        });
      });
    } catch (err) {
      if (cancelledRef.current) return;
      setPhase('error');
      setErrorMessage(err instanceof Error ? err.message : 'Could not complete advertisement verification.');
    }
  };

  const busy = phase === 'creating_session' || phase === 'loading_ad' || phase === 'watching_ad' || phase === 'verifying' || phase === 'publishing';

  return (
    <div className="ad-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reward-modal-title">
      <div className="ad-modal">
        <button type="button" className="ad-modal-close" onClick={onClose} disabled={busy} aria-label="Close">
          <X size={16} />
        </button>

        <span className="step-kicker">UNLOCK PRIVATE SHARE LINK</span>
        <h2 id="reward-modal-title">Watch a short ad to unlock your shareable link.</h2>
        <p className="ad-modal-desc">
          Your gift for <strong>{recipientName}</strong> is saved as a private draft. Completing one short rewarded ad verifies and publishes their permanent link.
        </p>

        <div className="ad-progress-steps" aria-label="Unlock progress">
          <span className={phase !== 'idle' ? 'done' : ''}>01 · Session</span>
          <span className={phase === 'watching_ad' || phase === 'verifying' || phase === 'publishing' ? 'done' : ''}>02 · Watch Ad</span>
          <span className={phase === 'verifying' || phase === 'publishing' ? 'done' : ''}>03 · Verify</span>
          <span className={phase === 'publishing' ? 'done' : ''}>04 · Publish</span>
        </div>

        {statusMessage && busy && (
          <div className="ad-status-box" role="status">
            <ShieldCheck size={16} />
            <span>{statusMessage}</span>
          </div>
        )}

        {(phase === 'skipped' || phase === 'error') && errorMessage && (
          <div className="form-error ad-error-box" role="alert">
            <AlertCircle size={15} />
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="ad-modal-actions">
          {phase === 'idle' && (
            <button type="button" className="button button-gold" onClick={() => void startRewardFlow()}>
              <Play size={14} /> Watch Ad to Unlock Link
            </button>
          )}
          {(phase === 'skipped' || phase === 'error') && (
            <button type="button" className="button button-gold" onClick={() => void startRewardFlow()}>
              <RotateCcw size={14} /> Retry Rewarded Ad
            </button>
          )}
          {busy && (
            <button type="button" className="button button-gold" disabled>
              <Check size={14} /> {phase === 'publishing' ? 'Publishing link…' : phase === 'verifying' ? 'Verifying reward…' : 'Please wait…'}
            </button>
          )}
          <button type="button" className="button button-outline" onClick={onClose} disabled={busy}>
            Back to preview <ArrowRight size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
