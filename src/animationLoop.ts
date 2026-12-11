type FrameListener = (nowMs: number, dt: number) => void;

const listeners = new Set<FrameListener>();
let rafId = 0;
let prevTimestamp = 0;

function tick(timestamp: number) {
  if (listeners.size === 0) {
    rafId = 0;
    prevTimestamp = 0;
    return;
  }
  const dt = prevTimestamp > 0 ? Math.min(0.05, Math.max(0.001, (timestamp - prevTimestamp) / 1000)) : 1 / 60;
  prevTimestamp = timestamp;

  for (const listener of listeners) {
    listener(timestamp, dt);
  }

  if (listeners.size > 0) {
    rafId = requestAnimationFrame(tick);
  } else {
    rafId = 0;
    prevTimestamp = 0;
  }
}

/**
 * Registers a callback on the single shared requestAnimationFrame loop.
 * Delivers frame-rate-independent delta time in seconds (clamped to <= 50ms).
 */
export function subscribeFrame(listener: FrameListener): () => void {
  listeners.add(listener);
  if (!rafId) {
    prevTimestamp = 0;
    rafId = requestAnimationFrame(tick);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
      prevTimestamp = 0;
    }
  };
}
