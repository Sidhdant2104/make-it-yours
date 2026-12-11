import { useEffect, useRef } from 'react';
import { subscribeFrame } from './animationLoop';

type LightMote = {
  angle: number;
  radiusFrac: number;
  speed: number;
  size: number;
  phase: number;
  alpha: number;
  glyph: string;
};

const MOTES_GLYPHS = ['.', ':', '*', '+'];

function clamp(n: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, n));
}

function hash(n: number) {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}

/**
 * Abstract golden light constellation & ambient particle animation for the public landing hero.
 * Contains no photographs, faces, or recipient-specific data.
 */
export default function AbstractHeroVisual({ className = '' }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let motes: LightMote[] = [];
    let cursorX = 0;
    let cursorY = 0;
    let targetX = 0;
    let targetY = 0;
    let presence = 0;
    let pointerActive = false;
    let staticDrawn = false;
    const startTime = performance.now();

    const prefersReduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    const onPointerMove = (e: PointerEvent) => {
      const rect = host.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
        targetX = x;
        targetY = y;
        pointerActive = true;
      } else {
        pointerActive = false;
      }
    };
    const onPointerLeave = () => {
      pointerActive = false;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave);

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const nextW = Math.max(1, rect.width);
      const nextH = Math.max(1, rect.height);
      if (motes.length && Math.abs(nextW - width) < 2 && Math.abs(nextH - height) < 2) return;
      width = nextW;
      height = nextH;
      if (!pointerActive) {
        cursorX = width * 0.5;
        cursorY = height * 0.48;
        targetX = cursorX;
        targetY = cursorY;
      }
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      motes = Array.from({ length: 42 }, (_, i) => ({
        angle: hash(i * 19 + 3) * Math.PI * 2,
        radiusFrac: 0.08 + Math.pow(hash(i * 37 + 11), 0.72) * 0.34,
        speed: (i % 2 === 0 ? 1 : -1) * (0.04 + hash(i * 53 + 7) * 0.08),
        size: 6 + (i % 3) * 1.8,
        phase: hash(i * 71 + 17) * Math.PI * 2,
        alpha: 0.28 + hash(i * 89 + 29) * 0.48,
        glyph: MOTES_GLYPHS[i % MOTES_GLYPHS.length],
      }));
      staticDrawn = false;
    };

    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const unsubscribe = subscribeFrame((now, dt) => {
      const motionOff = prefersReduced();
      if (motionOff && staticDrawn) return;

      const elapsed = motionOff ? 4 : (now - startTime) / 1000;
      const targetPresence = !motionOff && pointerActive ? 1 : 0;
      presence += (targetPresence - presence) * (1 - Math.exp(-dt * (pointerActive ? 9 : 2.5)));
      if (!motionOff && pointerActive) {
        const lerp = 1 - Math.exp(-dt * 12);
        cursorX += (targetX - cursorX) * lerp;
        cursorY += (targetY - cursorY) * lerp;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.48;
      const minDim = Math.min(width, height);
      const breath = motionOff ? 1 : 0.88 + 0.12 * Math.sin(elapsed * 0.9);

      // Soft warm golden light aura in the center
      const coreGlow = ctx.createRadialGradient(cx, cy, 4, cx, cy, minDim * 0.36);
      coreGlow.addColorStop(0, `rgba(255, 236, 178, ${0.18 * breath})`);
      coreGlow.addColorStop(0.35, `rgba(246, 196, 83, ${0.09 * breath})`);
      coreGlow.addColorStop(1, 'rgba(246, 196, 83, 0)');
      ctx.fillStyle = coreGlow;
      ctx.beginPath();
      ctx.arc(cx, cy, minDim * 0.36, 0, Math.PI * 2);
      ctx.fill();

      // Subtle cursor golden light field
      if (presence > 0.01) {
        const cGlow = ctx.createRadialGradient(cursorX, cursorY, 2, cursorX, cursorY, 96);
        cGlow.addColorStop(0, `rgba(246, 196, 83, ${0.15 * presence})`);
        cGlow.addColorStop(0.5, `rgba(246, 196, 83, ${0.05 * presence})`);
        cGlow.addColorStop(1, 'rgba(246, 196, 83, 0)');
        ctx.fillStyle = cGlow;
        ctx.beginPath();
        ctx.arc(cursorX, cursorY, 96, 0, Math.PI * 2);
        ctx.fill();
      }

      // Delicate rotating orbital light arcs
      const arcRot = motionOff ? 0 : elapsed * 0.14;
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = `rgba(246, 196, 83, ${0.22 * breath})`;
      ctx.beginPath();
      ctx.arc(cx, cy, minDim * 0.24, arcRot, arcRot + Math.PI * 1.15);
      ctx.stroke();

      ctx.strokeStyle = `rgba(255, 242, 214, ${0.14 * breath})`;
      ctx.beginPath();
      ctx.arc(cx, cy, minDim * 0.17, -arcRot * 1.3 + 1.1, -arcRot * 1.3 + 1.1 + Math.PI * 0.9);
      ctx.stroke();

      // Minimal floating golden light particles & ASCII glints
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const m of motes) {
        const a = m.angle + elapsed * m.speed;
        const r = minDim * m.radiusFrac * (motionOff ? 1 : 0.96 + 0.04 * Math.sin(elapsed * 0.8 + m.phase));
        let x = cx + Math.cos(a) * r;
        let y = cy + Math.sin(a) * r * 1.12;

        if (presence > 0.01) {
          const dx = x - cursorX;
          const dy = y - cursorY;
          const dist2 = dx * dx + dy * dy;
          const sigma = 64;
          if (dist2 < sigma * sigma * 4) {
            const g = Math.exp(-dist2 / (2 * sigma * sigma)) * presence;
            x += (dx / sigma) * g * 8;
            y += (dy / sigma) * g * 8;
          }
        }

        const twinkle = motionOff ? 0.75 : 0.45 + 0.55 * Math.sin(elapsed * 1.7 + m.phase);
        ctx.globalAlpha = clamp(m.alpha * twinkle);
        ctx.fillStyle = m.glyph === '*' ? '#f6c453' : '#fff2d6';
        ctx.font = `${m.size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillText(m.glyph, x, y);
      }
      ctx.globalAlpha = 1;

      if (motionOff) staticDrawn = true;
    });

    return () => {
      unsubscribe();
      observer.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerleave', onPointerLeave);
    };
  }, []);

  return (
    <div ref={hostRef} className={`abstract-hero-visual ${className}`} aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
