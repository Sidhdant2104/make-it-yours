import { useEffect, useRef, type RefObject } from 'react';
import { subscribeFrame } from './animationLoop';
import { getGlyphAtlas, type GlyphAtlas } from './glyphAtlas';

type Point = { x: number; y: number };
type LeafSpec = { t: number; side: -1 | 1; length: number; width: number; angle: number; delay: number };
type FlowerKind = 'hero' | 'companion' | 'bud';
type BlossomSpec = {
  kind: FlowerKind;
  size: number;
  baseTilt: number;
  budDelay: number;
  bloomDelay: number;
  petalCount: number;
  petalLength: number;
  petalWidth: number;
  petalStagger: number;
  tiltBias: number;
};
type StemSpec = {
  side: 'left' | 'right';
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
  thickness: number;
  delay: number;
  duration: number;
  leaves: LeafSpec[];
  blossom: BlossomSpec;
  swayPhase: number;
  swayFreq: number;
  swayAmp: number;
};

type FlowerSpring = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spread: number;
  spreadVel: number;
  tilt: number;
  tiltVel: number;
  pulse: number;
  pulseVel: number;
  sway: number;
  swayVel: number;
  hoverGlow: number;
};

type StemCell = {
  stemIdx: number;
  t: number;
  perp: number;
  glyph: number;
  alpha: number;
  luma: number;
  seed: number;
  startDx: number;
  startDy: number;
};

type LeafCell = {
  stemIdx: number;
  stemT: number;
  side: -1 | 1;
  baseAngle: number;
  delay: number;
  lx: number;
  ly: number;
  glyph: number;
  alpha: number;
  luma: number;
  seed: number;
  startDx: number;
  startDy: number;
};

type BudCell = {
  stemIdx: number;
  budDelay: number;
  bloomDelay: number;
  lx: number;
  ly: number;
  glyph: number;
  alpha: number;
  luma: number;
  seed: number;
  isSepal: boolean;
  sepalSide: number;
};

type PetalCell = {
  stemIdx: number;
  petalIdx: number;
  targetAngle: number;
  revealDelay: number;
  gap: number;
  lx: number;
  ly: number;
  glyph: number;
  alpha: number;
  luma: number;
  seed: number;
  startDx: number;
  startDy: number;
  isBudCup: boolean;
};

type CenterCell = {
  stemIdx: number;
  revealDelay: number;
  lx: number;
  ly: number;
  glyph: number;
  alpha: number;
  luma: number;
  seed: number;
};

type AmbientParticle = {
  x: number;
  y: number;
  radius: number;
  speedY: number;
  driftX: number;
  phase: number;
  alpha: number;
};

const ASCII_PALETTE = ' .,:;-=+*#%@';

function clamp(n: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, n));
}
function easeOutCubic(t: number) {
  const x = clamp(t);
  return 1 - Math.pow(1 - x, 3);
}
function easeInOutSine(t: number) {
  const x = clamp(t);
  return -(Math.cos(Math.PI * x) - 1) / 2;
}
function smooth(a: number, b: number, t: number) {
  const n = clamp((t - a) / (b - a));
  return n * n * (3 - 2 * n);
}
function hash(n: number) {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}
function cubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  return {
    x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + tt * t * p3.x,
    y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + tt * t * p3.y,
  };
}
function cubicTangent(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  return {
    x: 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
}

function buildArrangements(width: number, height: number, compact: boolean, staggerOffset: number): StemSpec[] {
  const mobile = width < 640;
  const baseScale = compact ? Math.min(width, height) / 500 : Math.min(width, height) / 680;
  const s = clamp(baseScale, 0.56, 1.32) * (mobile ? 0.76 : 1);

  const leftAnchorX = mobile ? width * 0.068 : width * 0.105;
  const rightAnchorX = mobile ? width * 0.932 : width * 0.895;
  const baseY = height * (mobile ? 0.985 : 0.975);

  const leftMain: StemSpec = {
    side: 'left',
    p0: { x: leftAnchorX - 6 * s, y: baseY },
    p1: { x: leftAnchorX + (mobile ? 10 : 38) * s, y: height * (mobile ? 0.83 : 0.77) },
    p2: { x: leftAnchorX + (mobile ? 6 : 28) * s, y: height * (mobile ? 0.7 : 0.58) },
    p3: { x: width * (mobile ? 0.118 : 0.174), y: height * (mobile ? 0.6 : 0.45) },
    thickness: 4.1 * s,
    delay: staggerOffset + 0.05,
    duration: 2.0,
    swayPhase: 0.4,
    swayFreq: 0.62,
    swayAmp: 1.0,
    leaves: [
      { t: 0.27, side: 1, length: 40 * s, width: 14 * s, angle: 0.54, delay: staggerOffset + 0.7 },
      { t: 0.49, side: -1, length: 36 * s, width: 13 * s, angle: -0.58, delay: staggerOffset + 1.05 },
      { t: 0.71, side: 1, length: 30 * s, width: 11 * s, angle: 0.46, delay: staggerOffset + 1.4 },
    ],
    blossom: {
      kind: 'hero',
      size: s,
      baseTilt: 0.18,
      budDelay: staggerOffset + 0.28,
      bloomDelay: staggerOffset + 1.65,
      petalCount: 6,
      petalLength: 42 * s,
      petalWidth: 20 * s,
      petalStagger: 0.18,
      tiltBias: 0.14,
    },
  };

  const leftSecondary: StemSpec = {
    side: 'left',
    p0: { x: leftAnchorX - 8 * s, y: baseY },
    p1: { x: leftAnchorX - 2 * s, y: height * (mobile ? 0.88 : 0.83) },
    p2: { x: leftAnchorX - 8 * s, y: height * (mobile ? 0.79 : 0.72) },
    p3: { x: width * (mobile ? 0.075 : 0.098), y: height * (mobile ? 0.73 : 0.62) },
    thickness: 3.3 * s,
    delay: staggerOffset + 0.38,
    duration: 1.85,
    swayPhase: 1.55,
    swayFreq: 0.74,
    swayAmp: 0.82,
    leaves: [
      { t: 0.4, side: -1, length: 28 * s, width: 10.5 * s, angle: -0.55, delay: staggerOffset + 1.1 },
      { t: 0.67, side: 1, length: 24 * s, width: 9 * s, angle: 0.48, delay: staggerOffset + 1.45 },
    ],
    blossom: {
      kind: 'companion',
      size: s * 0.76,
      baseTilt: -0.24,
      budDelay: staggerOffset + 0.6,
      bloomDelay: staggerOffset + 2.05,
      petalCount: 5,
      petalLength: 31 * s,
      petalWidth: 16 * s,
      petalStagger: 0.17,
      tiltBias: -0.22,
    },
  };

  const leftBudShoot: StemSpec = {
    side: 'left',
    p0: { x: leftAnchorX + 2 * s, y: height * (mobile ? 0.85 : 0.79) },
    p1: { x: leftAnchorX + (mobile ? 8 : 24) * s, y: height * (mobile ? 0.72 : 0.6) },
    p2: { x: width * (mobile ? 0.088 : 0.145), y: height * (mobile ? 0.6 : 0.44) },
    p3: { x: width * (mobile ? 0.092 : 0.135), y: height * (mobile ? 0.5 : 0.335) },
    thickness: 2.7 * s,
    delay: staggerOffset + 0.75,
    duration: 1.8,
    swayPhase: 2.4,
    swayFreq: 0.86,
    swayAmp: 0.92,
    leaves: [{ t: 0.54, side: -1, length: 23 * s, width: 8.5 * s, angle: -0.45, delay: staggerOffset + 1.55 }],
    blossom: {
      kind: 'bud',
      size: s * 0.62,
      baseTilt: 0.16,
      budDelay: staggerOffset + 0.95,
      bloomDelay: staggerOffset + 2.45,
      petalCount: 3,
      petalLength: 24 * s,
      petalWidth: 12 * s,
      petalStagger: 0.2,
      tiltBias: 0,
    },
  };

  const rightMain: StemSpec = {
    side: 'right',
    p0: { x: rightAnchorX + 6 * s, y: baseY },
    p1: { x: rightAnchorX - (mobile ? 12 : 40) * s, y: height * (mobile ? 0.82 : 0.76) },
    p2: { x: rightAnchorX - (mobile ? 6 : 26) * s, y: height * (mobile ? 0.69 : 0.56) },
    p3: { x: width * (mobile ? 0.882 : 0.822), y: height * (mobile ? 0.58 : 0.43) },
    thickness: 4.0 * s,
    delay: staggerOffset + 0.52,
    duration: 2.0,
    swayPhase: 3.3,
    swayFreq: 0.58,
    swayAmp: 1.04,
    leaves: [
      { t: 0.3, side: -1, length: 38 * s, width: 13.5 * s, angle: -0.52, delay: staggerOffset + 1.15 },
      { t: 0.53, side: 1, length: 34 * s, width: 12.5 * s, angle: 0.56, delay: staggerOffset + 1.5 },
      { t: 0.74, side: -1, length: 28 * s, width: 10.5 * s, angle: -0.44, delay: staggerOffset + 1.85 },
    ],
    blossom: {
      kind: 'hero',
      size: s * 0.96,
      baseTilt: -0.17,
      budDelay: staggerOffset + 0.74,
      bloomDelay: staggerOffset + 2.1,
      petalCount: 6,
      petalLength: 40 * s,
      petalWidth: 19.5 * s,
      petalStagger: 0.18,
      tiltBias: 0.38,
    },
  };

  const rightSecondary: StemSpec = {
    side: 'right',
    p0: { x: rightAnchorX + 8 * s, y: baseY },
    p1: { x: rightAnchorX + 2 * s, y: height * (mobile ? 0.87 : 0.82) },
    p2: { x: rightAnchorX + 8 * s, y: height * (mobile ? 0.77 : 0.7) },
    p3: { x: width * (mobile ? 0.925 : 0.902), y: height * (mobile ? 0.71 : 0.59) },
    thickness: 3.2 * s,
    delay: staggerOffset + 0.84,
    duration: 1.85,
    swayPhase: 4.1,
    swayFreq: 0.79,
    swayAmp: 0.8,
    leaves: [
      { t: 0.44, side: 1, length: 27 * s, width: 10 * s, angle: 0.54, delay: staggerOffset + 1.55 },
      { t: 0.69, side: -1, length: 23 * s, width: 8.5 * s, angle: -0.46, delay: staggerOffset + 1.9 },
    ],
    blossom: {
      kind: 'companion',
      size: s * 0.74,
      baseTilt: 0.26,
      budDelay: staggerOffset + 1.06,
      bloomDelay: staggerOffset + 2.5,
      petalCount: 5,
      petalLength: 30 * s,
      petalWidth: 15.5 * s,
      petalStagger: 0.17,
      tiltBias: 0.25,
    },
  };

  const rightBudShoot: StemSpec = {
    side: 'right',
    p0: { x: rightAnchorX - 4 * s, y: height * (mobile ? 0.84 : 0.78) },
    p1: { x: rightAnchorX - (mobile ? 8 : 26) * s, y: height * (mobile ? 0.71 : 0.59) },
    p2: { x: width * (mobile ? 0.912 : 0.855), y: height * (mobile ? 0.59 : 0.42) },
    p3: { x: width * (mobile ? 0.908 : 0.865), y: height * (mobile ? 0.49 : 0.325) },
    thickness: 2.6 * s,
    delay: staggerOffset + 1.18,
    duration: 1.8,
    swayPhase: 5.0,
    swayFreq: 0.9,
    swayAmp: 0.95,
    leaves: [{ t: 0.56, side: 1, length: 22 * s, width: 8 * s, angle: 0.44, delay: staggerOffset + 1.95 }],
    blossom: {
      kind: 'bud',
      size: s * 0.58,
      baseTilt: -0.15,
      budDelay: staggerOffset + 1.38,
      bloomDelay: staggerOffset + 2.85,
      petalCount: 3,
      petalLength: 23 * s,
      petalWidth: 11.5 * s,
      petalStagger: 0.2,
      tiltBias: 0,
    },
  };

  return [leftMain, leftSecondary, leftBudShoot, rightMain, rightSecondary, rightBudShoot];
}

type TintedAtlases = {
  cream: HTMLCanvasElement;
  sage: HTMLCanvasElement;
  gold: HTMLCanvasElement;
  mote: HTMLCanvasElement;
  base: GlyphAtlas;
};

let tintedCache: TintedAtlases | undefined;

function getTintedAtlases(): TintedAtlases {
  if (tintedCache) return tintedCache;
  const base = getGlyphAtlas(ASCII_PALETTE, 40);

  const tint = (color: string) => {
    const c = document.createElement('canvas');
    c.width = base.canvas.width;
    c.height = base.canvas.height;
    const g = c.getContext('2d')!;
    g.drawImage(base.canvas, 0, 0);
    g.globalCompositeOperation = 'source-in';
    g.fillStyle = color;
    g.fillRect(0, 0, c.width, c.height);
    return c;
  };

  const mote = document.createElement('canvas');
  mote.width = 48;
  mote.height = 48;
  const mg = mote.getContext('2d')!;
  const grad = mg.createRadialGradient(24, 24, 0, 24, 24, 24);
  grad.addColorStop(0, 'rgba(255, 234, 172, 1)');
  grad.addColorStop(0.42, 'rgba(246, 196, 83, 0.42)');
  grad.addColorStop(1, 'rgba(246, 196, 83, 0)');
  mg.fillStyle = grad;
  mg.fillRect(0, 0, 48, 48);

  tintedCache = {
    cream: tint('#f6ead2'),
    sage: tint('#c8c5b2'),
    gold: tint('#f8ca5a'),
    mote,
    base,
  };
  return tintedCache;
}

/**
 * Samples a local botanical shape once onto a cell grid (never called per frame).
 */
function sampleShapeCells(
  drawFn: (ctx: CanvasRenderingContext2D, originX: number, originY: number) => void,
  boxW: number,
  boxH: number,
  originX: number,
  originY: number,
  cellW: number,
  cellH: number,
  glyphCount: number,
  seedOffset: number,
) {
  const cols = Math.max(4, Math.ceil(boxW / cellW));
  const rows = Math.max(4, Math.ceil(boxH / cellH));
  const c = document.createElement('canvas');
  c.width = cols;
  c.height = rows;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.setTransform(cols / boxW, 0, 0, rows / boxH, 0, 0);
  drawFn(g, originX, originY);

  const data = g.getImageData(0, 0, cols, rows).data;
  const out: Array<{ lx: number; ly: number; glyph: number; alpha: number; luma: number; seed: number }> = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const p = idx * 4;
      const alpha = data[p + 3] / 255;
      if (alpha < 0.16) continue;
      const luma = (data[p] * 0.2126 + data[p + 1] * 0.7152 + data[p + 2] * 0.0722) / 255;
      const densityTone = clamp(Math.pow(luma, 0.85));
      const glyph = Math.max(1, Math.min(glyphCount - 1, Math.round(densityTone * (glyphCount - 1))));
      out.push({
        lx: (col + 0.5) * cellW - originX,
        ly: (row + 0.5) * cellH - originY,
        glyph,
        alpha: clamp(alpha * (0.36 + 0.64 * Math.pow(densityTone, 0.6))),
        luma,
        seed: hash(idx + seedOffset),
      });
    }
  }
  return out;
}

type PrecomputedBotany = {
  cellW: number;
  cellH: number;
  stems: StemSpec[];
  stemCells: StemCell[];
  leafCells: LeafCell[];
  budCells: BudCell[];
  petalCells: PetalCell[];
  centerCells: CenterCell[];
};

function precomputeBotany(width: number, height: number, compact: boolean, staggerOffset: number): PrecomputedBotany {
  const mobile = width < 640;
  const cellW = compact ? (mobile ? 2.1 : 2.3) : mobile ? 2.15 : 2.35;
  const cellH = cellW * 1.42;
  const glyphs = getTintedAtlases().base.glyphs;
  const gCount = glyphs.length;
  const stems = buildArrangements(width, height, compact, staggerOffset);

  const stemCells: StemCell[] = [];
  const leafCells: LeafCell[] = [];
  const budCells: BudCell[] = [];
  const petalCells: PetalCell[] = [];
  const centerCells: CenterCell[] = [];

  stems.forEach((stem, stemIdx) => {
    const baseSeed = stemIdx * 10000;
    // 1. Precompute stem ASCII cells along arc parameter t
    const segCount = Math.max(55, Math.round(height / (cellH * 1.25)));
    for (let i = 0; i <= segCount; i++) {
      const t = i / segCount;
      const halfThick = Math.max(0.9, stem.thickness * (1 - t * 0.42) * 0.5);
      const radialSteps = halfThick > 1.8 ? [-1, 0, 1] : [-0.45, 0.45];
      for (let r = 0; r < radialSteps.length; r++) {
        const perp = radialSteps[r] * Math.min(halfThick, cellW * 0.9);
        const luma = r === 1 || radialSteps.length === 2 ? 0.72 + t * 0.14 : 0.48 + t * 0.12;
        const glyph = Math.max(1, Math.min(gCount - 1, Math.round(luma * (gCount - 1))));
        const s = hash(baseSeed + i * 7 + r * 31);
        const ang = hash(baseSeed + i * 13 + r * 53) * Math.PI * 2;
        const dist = 8 + hash(baseSeed + i * 19 + r * 71) * 14;
        stemCells.push({
          stemIdx,
          t,
          perp,
          glyph,
          alpha: r === 1 ? 0.88 : 0.64,
          luma,
          seed: s,
          startDx: Math.cos(ang) * dist,
          startDy: Math.sin(ang) * dist - 6,
        });
      }
    }

    // 2. Precompute each leaf's local ASCII cells
    stem.leaves.forEach((leaf, leafIdx) => {
      const boxW = leaf.length * 1.3 + 20;
      const boxH = leaf.width * 2.6 + 20;
      const ox = 10;
      const oy = boxH * 0.5;
      const sampled = sampleShapeCells(
        (ctx, x, y) => {
          ctx.save();
          ctx.translate(x, y);
          const grad = ctx.createLinearGradient(0, 0, leaf.length, 0);
          grad.addColorStop(0, 'rgba(95, 98, 82, 0.9)');
          grad.addColorStop(0.55, 'rgba(150, 154, 130, 0.92)');
          grad.addColorStop(1, 'rgba(222, 214, 186, 0.96)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.bezierCurveTo(leaf.length * 0.28, -leaf.width, leaf.length * 0.72, -leaf.width * 0.65, leaf.length, 0);
          ctx.bezierCurveTo(leaf.length * 0.72, leaf.width * 0.65, leaf.length * 0.28, leaf.width, 0, 0);
          ctx.fill();
          ctx.strokeStyle = 'rgba(235, 226, 198, 0.82)';
          ctx.lineWidth = Math.max(1.1, leaf.width * 0.14);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(250, 244, 222, 0.95)';
          ctx.lineWidth = Math.max(1, leaf.width * 0.13);
          ctx.beginPath();
          ctx.moveTo(1, 0);
          ctx.lineTo(leaf.length * 0.88, 0);
          ctx.stroke();
          ctx.restore();
        },
        boxW,
        boxH,
        ox,
        oy,
        cellW,
        cellH,
        gCount,
        baseSeed + 2000 + leafIdx * 500,
      );
      for (const c of sampled) {
        const ang = hash(c.seed * 317) * Math.PI * 2;
        const dist = 8 + hash(c.seed * 613) * 14;
        leafCells.push({
          stemIdx,
          stemT: leaf.t,
          side: leaf.side,
          baseAngle: leaf.angle,
          delay: leaf.delay,
          lx: c.lx,
          ly: c.ly,
          glyph: c.glyph,
          alpha: c.alpha,
          luma: c.luma,
          seed: c.seed,
          startDx: Math.cos(ang) * dist,
          startDy: Math.sin(ang) * dist - 6,
        });
      }
    });

    const bl = stem.blossom;
    const bs = bl.size;

    // 3. Precompute closed bud + sepals
    const budBox = Math.max(50, Math.round(70 * bs));
    const budOriginX = budBox * 0.5;
    const budOriginY = budBox * 0.82;
    const sampledBud = sampleShapeCells(
      (ctx, x, y) => {
        ctx.save();
        ctx.translate(x, y);
        const grad = ctx.createLinearGradient(0, 4 * bs, 0, -26 * bs);
        grad.addColorStop(0, 'rgba(130, 126, 110, 0.94)');
        grad.addColorStop(0.55, 'rgba(218, 208, 182, 0.96)');
        grad.addColorStop(1, 'rgba(255, 238, 188, 1)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(0, 2 * bs);
        ctx.bezierCurveTo(-10 * bs, -4 * bs, -8.5 * bs, -18 * bs, 0, -26 * bs);
        ctx.bezierCurveTo(8.5 * bs, -18 * bs, 10 * bs, -4 * bs, 0, 2 * bs);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 246, 214, 0.94)';
        ctx.lineWidth = Math.max(1.2, 2 * bs);
        ctx.stroke();
        ctx.restore();
      },
      budBox,
      budBox,
      budOriginX,
      budOriginY,
      cellW,
      cellH,
      gCount,
      baseSeed + 4000,
    );
    for (const c of sampledBud) {
      budCells.push({
        stemIdx,
        budDelay: bl.budDelay,
        bloomDelay: bl.bloomDelay,
        lx: c.lx,
        ly: c.ly,
        glyph: c.glyph,
        alpha: c.alpha,
        luma: c.luma,
        seed: c.seed,
        isSepal: false,
        sepalSide: 0,
      });
    }

    for (const side of [-1, 1]) {
      const sampledSepal = sampleShapeCells(
        (ctx, x, y) => {
          ctx.save();
          ctx.translate(x, y);
          ctx.fillStyle = 'rgba(145, 152, 124, 0.92)';
          ctx.beginPath();
          ctx.moveTo(0, 2 * bs);
          ctx.quadraticCurveTo(side * 6.5 * bs, -8 * bs, 0, -17 * bs);
          ctx.quadraticCurveTo(-side * 3 * bs, -7 * bs, 0, 2 * bs);
          ctx.fill();
          ctx.restore();
        },
        budBox,
        budBox,
        budOriginX,
        budOriginY,
        cellW,
        cellH,
        gCount,
        baseSeed + 4600 + side * 99,
      );
      for (const c of sampledSepal) {
        budCells.push({
          stemIdx,
          budDelay: bl.budDelay,
          bloomDelay: bl.bloomDelay,
          lx: c.lx,
          ly: c.ly,
          glyph: c.glyph,
          alpha: c.alpha,
          luma: c.luma,
          seed: c.seed,
          isSepal: true,
          sepalSide: side,
        });
      }
    }

    // 4. Precompute single sculpted petal silhouette & replicate across blossom petals
    const pBoxW = Math.max(40, Math.round(bl.petalWidth * 2.5 + 18));
    const pBoxH = Math.max(48, Math.round(bl.petalLength * 1.25 + 18));
    const pOx = pBoxW * 0.5;
    const pOy = pBoxH - 8;
    const sampledPetal = sampleShapeCells(
      (ctx, x, y) => {
        ctx.save();
        ctx.translate(x, y);
        const l = bl.petalLength;
        const w = bl.petalWidth;
        const grad = ctx.createLinearGradient(0, 0, 0, -l);
        grad.addColorStop(0, 'rgba(72, 68, 58, 0.86)');
        grad.addColorStop(0.35, 'rgba(176, 168, 146, 0.92)');
        grad.addColorStop(0.82, 'rgba(244, 232, 200, 0.96)');
        grad.addColorStop(1, 'rgba(255, 245, 218, 1)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.bezierCurveTo(-w * 0.35, -l * 0.28, -w * 0.98, -l * 0.64, -w * 0.42, -l * 0.94);
        ctx.quadraticCurveTo(-w * 0.14, -l * 1.03, 0, -l * 0.95);
        ctx.quadraticCurveTo(w * 0.14, -l * 1.03, w * 0.42, -l * 0.94);
        ctx.bezierCurveTo(w * 0.98, -l * 0.64, w * 0.35, -l * 0.28, 0, 0);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 248, 224, 0.94)';
        ctx.lineWidth = Math.max(1.25, w * 0.11);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(84, 76, 62, 0.58)';
        ctx.lineWidth = Math.max(0.9, w * 0.07);
        ctx.beginPath();
        ctx.moveTo(0, -l * 0.12);
        ctx.lineTo(0, -l * 0.62);
        ctx.stroke();
        ctx.restore();
      },
      pBoxW,
      pBoxH,
      pOx,
      pOy,
      cellW,
      cellH,
      gCount,
      baseSeed + 5000,
    );

    const cupAngles = [-0.46, 0, 0.46];
    const centerGap = bl.kind === 'bud' ? 2 * bs : (bl.kind === 'hero' ? 7.5 : 5.8) * bs;

    for (let i = 0; i < bl.petalCount; i++) {
      const targetAngle =
        bl.kind === 'bud'
          ? cupAngles[i]
          : Math.atan2(
              Math.sin((i / bl.petalCount) * Math.PI * 2 + bl.tiltBias),
              Math.cos((i / bl.petalCount) * Math.PI * 2 + bl.tiltBias),
            );
      const revealDelay = bl.bloomDelay + i * bl.petalStagger;
      for (const c of sampledPetal) {
        const ang = hash(c.seed * 419 + i * 73) * Math.PI * 2;
        const dist = 9 + hash(c.seed * 709 + i * 97) * 16;
        petalCells.push({
          stemIdx,
          petalIdx: i,
          targetAngle,
          revealDelay,
          gap: centerGap,
          lx: c.lx,
          ly: c.ly,
          glyph: c.glyph,
          alpha: c.alpha,
          luma: c.luma,
          seed: hash(c.seed + i * 0.17),
          startDx: Math.cos(ang) * dist,
          startDy: Math.sin(ang) * dist - 6,
          isBudCup: bl.kind === 'bud',
        });
      }
    }

    // 5. Precompute golden flower center crown
    const cBox = Math.max(36, Math.round(32 * bs + 12));
    const cO = cBox * 0.5;
    const sampledCenter = sampleShapeCells(
      (ctx, x, y) => {
        ctx.save();
        ctx.translate(x, y);
        if (bl.kind === 'bud') {
          ctx.fillStyle = 'rgba(255, 224, 112, 1)';
          ctx.beginPath();
          ctx.arc(0, -10 * bs, Math.max(2.5, 4.2 * bs), 0, Math.PI * 2);
          ctx.fill();
        } else {
          const stamens = bl.kind === 'hero' ? 8 : 6;
          const sr = (bl.kind === 'hero' ? 8.5 : 6.5) * bs;
          for (let i = 0; i < stamens; i++) {
            const a = (i / stamens) * Math.PI * 2 + 0.2;
            const sx = Math.cos(a) * sr;
            const sy = Math.sin(a) * sr;
            ctx.strokeStyle = 'rgba(255, 212, 92, 0.9)';
            ctx.lineWidth = Math.max(1.1, 1.5 * bs);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(sx, sy);
            ctx.stroke();
            ctx.fillStyle = 'rgba(255, 228, 120, 1)';
            ctx.beginPath();
            ctx.arc(sx, sy, Math.max(1.6, 2.2 * bs), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = 'rgba(255, 224, 100, 1)';
          ctx.beginPath();
          ctx.arc(0, 0, Math.max(3.2, (bl.kind === 'hero' ? 5.6 : 4.4) * bs), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      },
      cBox,
      cBox,
      cO,
      cO,
      cellW,
      cellH,
      gCount,
      baseSeed + 7000,
    );
    for (const c of sampledCenter) {
      centerCells.push({
        stemIdx,
        revealDelay: bl.bloomDelay + 0.5,
        lx: c.lx,
        ly: c.ly,
        glyph: Math.min(gCount - 1, Math.max(c.glyph, Math.floor(gCount * 0.72))),
        alpha: c.alpha,
        luma: c.luma,
        seed: c.seed,
      });
    }
  });

  return { cellW, cellH, stems, stemCells, leafCells, budCells, petalCells, centerCells };
}

export default function BloomingFlowers({
  active = true,
  replayKey = 0,
  compact = false,
  reduced = false,
  interactive,
  staggerOffset = 0,
  scrollRef,
  className = '',
}: {
  active?: boolean;
  replayKey?: number;
  compact?: boolean;
  reduced?: boolean;
  interactive?: boolean;
  staggerOffset?: number;
  scrollRef?: RefObject<number>;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const atlases = getTintedAtlases();
    const { base: atlasBase, cream: creamAtlas, sage: sageAtlas, gold: goldAtlas, mote: moteSprite } = atlases;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let botany: PrecomputedBotany | undefined;
    let springs: FlowerSpring[] = [];
    let particles: AmbientParticle[] = [];
    let smoothScroll = 0;
    let cursorX = -10000;
    let cursorY = -10000;
    let cursorPresence = 0;
    let pointerActive = false;
    let pointerX = -10000;
    let pointerY = -10000;
    let pointerDownX = 0;
    let pointerDownY = 0;
    let pointerDownOnFlower = false;
    let lastTips: { x: number; y: number }[] = [];
    let staticRendered = false;
    const startTime = performance.now();

    const prefersReduced = () => reduced || (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);

    const triggerFlowerBloom = (localX: number, localY: number) => {
      if (!botany || !active || prefersReduced()) return;
      const hitResults = botany.stems.map((stem, idx) => {
        const tip = lastTips[idx] || stem.p3;
        const dx = tip.x - localX;
        const dy = tip.y - localY;
        const dist = Math.hypot(dx, dy);
        const reach = Math.max(66, stem.blossom.size * 72);
        return { stem, idx, tip, dx, dy, dist, hit: dist <= reach };
      });
      const anyDirectHit = hitResults.some(item => item.hit);
      if (!anyDirectHit) return;

      for (const item of hitResults) {
        const sp = springs[item.idx];
        if (!sp) continue;
        if (item.hit) {
          const proximity = 1 - item.dist / Math.max(66, item.stem.blossom.size * 72);
          const dirX = item.dx / (item.dist || 1);
          sp.pulseVel += 5.4 + proximity * 2.4;
          sp.spreadVel += 2.8 + proximity * 1.4;
          sp.swayVel += (dirX !== 0 ? dirX : item.stem.side === 'left' ? -1 : 1) * (2.6 + proximity * 1.4);
          sp.vy -= 26 + proximity * 14;
          sp.vx += dirX * 18;
          sp.hoverGlow = Math.max(sp.hoverGlow, 0.95);
        } else if (hitResults.some(h => h.hit && h.stem.side === item.stem.side)) {
          // Gentle sympathetic breeze across companion blossoms on the same side
          const sideSign = item.stem.side === 'left' ? -1 : 1;
          sp.pulseVel += 2.1;
          sp.swayVel += sideSign * 1.15;
          sp.hoverGlow = Math.max(sp.hoverGlow, 0.45);
        }
      }
    };

    const trackWindowPointer = interactive ?? (!compact && !reduced);
    const updateLocalPointer = (clientX: number, clientY: number) => {
      const rect = host.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const inside = x >= 0 && x <= rect.width && y >= 0 && y <= rect.height;
      if (inside) {
        pointerX = x;
        pointerY = y;
      }
      pointerActive = inside;
      return { x, y, inside };
    };
    const onWindowPointerMove = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      updateLocalPointer(e.clientX, e.clientY);
    };
    const onWindowPointerDown = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      if (e.target instanceof Element && e.target.closest('button, a, input, textarea, label, select')) return;
      const loc = updateLocalPointer(e.clientX, e.clientY);
      pointerDownX = e.clientX;
      pointerDownY = e.clientY;
      pointerDownOnFlower = loc.inside;
      if (loc.inside && e.pointerType === 'mouse') {
        triggerFlowerBloom(loc.x, loc.y);
      }
    };
    const onWindowPointerUp = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      if (pointerDownOnFlower && e.pointerType !== 'mouse') {
        const moved = Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY);
        if (moved < 14) {
          const loc = updateLocalPointer(e.clientX, e.clientY);
          triggerFlowerBloom(loc.x, loc.y);
        }
        pointerActive = false;
      }
      pointerDownOnFlower = false;
    };
    const onWindowPointerCancel = () => {
      pointerActive = false;
      pointerDownOnFlower = false;
    };
    const onWindowPointerLeave = () => {
      pointerActive = false;
      pointerDownOnFlower = false;
    };
    if (trackWindowPointer) {
      window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
      window.addEventListener('pointerdown', onWindowPointerDown, { passive: true });
      window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
      window.addEventListener('pointercancel', onWindowPointerCancel, { passive: true });
      window.addEventListener('pointerleave', onWindowPointerLeave);
    }

    const resize = () => {
      const rect = host.getBoundingClientRect();
      const nextW = Math.max(1, rect.width);
      const nextH = Math.max(1, rect.height);
      if (botany && Math.abs(nextW - width) < 2 && Math.abs(nextH - height) < 2) {
        return;
      }
      width = nextW;
      height = nextH;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;

      botany = precomputeBotany(width, height, compact, staggerOffset);
      springs = botany.stems.map(() => ({
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        spread: 0,
        spreadVel: 0,
        tilt: 0,
        tiltVel: 0,
        pulse: 0,
        pulseVel: 0,
        sway: 0,
        swayVel: 0,
        hoverGlow: 0,
      }));
      lastTips = botany.stems.map(s => ({ ...s.p3 }));

      const count = compact ? 10 : 18;
      particles = Array.from({ length: count }, (_, idx) => ({
        x: ((idx * 97.3) % 100) / 100 * width,
        y: ((idx * 53.7) % 100) / 100 * height,
        radius: 0.9 + (idx % 3) * 0.45,
        speedY: 3.4 + (idx % 5) * 1.7,
        driftX: (idx % 2 === 0 ? 1 : -1) * (2.6 + (idx % 4) * 1.4),
        phase: idx * 0.83,
        alpha: 0.2 + (idx % 4) * 0.1,
      }));
      staticRendered = false;
    };

    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const drawSprite = (spriteSheet: HTMLCanvasElement, glyphIdx: number, x: number, y: number, size: number, alpha: number) => {
      if (alpha <= 0.01) return;
      const col = glyphIdx % atlasBase.cols;
      const row = Math.floor(glyphIdx / atlasBase.cols);
      const half = size * 0.5;
      ctx.globalAlpha = clamp(alpha);
      ctx.drawImage(
        spriteSheet,
        col * atlasBase.cellSize,
        row * atlasBase.cellSize,
        atlasBase.cellSize,
        atlasBase.cellSize,
        x - half,
        y - half,
        size,
        size,
      );
    };

    const unsubscribe = subscribeFrame((now, dt) => {
      if (!botany) return;
      const motionOff = prefersReduced();
      if (motionOff && staticRendered) return;

      const targetScroll = motionOff ? 0 : clamp(scrollRef?.current ?? 0, 0, 1);
      smoothScroll += (targetScroll - smoothScroll) * (1 - Math.exp(-dt * 8.5));

      const targetPresence = !motionOff && pointerActive ? 1 : 0;
      cursorPresence += (targetPresence - cursorPresence) * (1 - Math.exp(-dt * (pointerActive ? 10 : 2.8)));
      if (pointerActive && !motionOff) {
        const cursorLerp = 1 - Math.exp(-dt * 16);
        if (cursorX < -5000) {
          cursorX = pointerX;
          cursorY = pointerY;
        } else {
          cursorX += (pointerX - cursorX) * cursorLerp;
          cursorY += (pointerY - cursorY) * cursorLerp;
        }
      }

      const elapsed = !active ? 0 : motionOff ? 10 : (now - startTime) / 1000;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Subtle golden ambient lighting flanking both arrangements
      if (active) {
        const flicker = motionOff ? 1 : 0.93 + 0.07 * Math.sin(elapsed * 1.35);
        const bloomGlow = clamp((elapsed - (staggerOffset + 0.5)) / 2.6) * (compact ? 0.075 : 0.1) * flicker;
        const mobile = width < 640;
        const leftHalo = ctx.createRadialGradient(
          width * (mobile ? 0.11 : 0.15),
          height * 0.53,
          8,
          width * (mobile ? 0.11 : 0.15),
          height * 0.53,
          Math.min(width, height) * 0.26,
        );
        leftHalo.addColorStop(0, `rgba(246, 196, 83, ${bloomGlow})`);
        leftHalo.addColorStop(1, 'rgba(246, 196, 83, 0)');
        ctx.fillStyle = leftHalo;
        ctx.fillRect(0, 0, width * 0.45, height);

        const rightHalo = ctx.createRadialGradient(
          width * (mobile ? 0.89 : 0.85),
          height * 0.51,
          8,
          width * (mobile ? 0.89 : 0.85),
          height * 0.51,
          Math.min(width, height) * 0.26,
        );
        rightHalo.addColorStop(0, `rgba(246, 196, 83, ${bloomGlow})`);
        rightHalo.addColorStop(1, 'rgba(246, 196, 83, 0)');
        ctx.fillStyle = rightHalo;
        ctx.fillRect(width * 0.55, 0, width * 0.45, height);
      }

      // Sparse ambient golden motes (using pre-rendered sprite — zero gradient allocation per frame)
      const ambientFade = active ? clamp(elapsed / 1.5) : 0.35;
      for (const p of particles) {
        const y = motionOff ? p.y : ((p.y - elapsed * p.speedY - smoothScroll * 28) % height + height) % height;
        const x = motionOff ? p.x : p.x + Math.sin(elapsed * 0.45 + p.phase) * p.driftX * 3.0;
        const twinkle = motionOff ? 0.6 : 0.42 + 0.58 * Math.sin(elapsed * 1.45 + p.phase);
        const r = p.radius * 4.5;
        ctx.globalAlpha = clamp(p.alpha * twinkle * ambientFade);
        ctx.drawImage(moteSprite, x - r, y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1;

      if (!active) return;

      const { stems, stemCells, leafCells, budCells, petalCells, centerCells, cellH } = botany;
      const spriteSize = Math.max(3, cellH * 1.42);

      // Update per-flower damped spring physics and live Bezier curves
      const stemFrames = stems.map((stem, idx) => {
        const sp = springs[idx];
        const stemRaw = clamp((elapsed - stem.delay) / stem.duration);
        const grow = easeInOutSine(stemRaw);

        // Independent organic ambient wind sway per flower
        const swayAmp = motionOff ? 0 : clamp((elapsed - (stem.delay + stem.duration * 0.65)) / 2.0) * stem.swayAmp;
        const sway = motionOff ? 0 : Math.sin(elapsed * stem.swayFreq + stem.swayPhase) * swayAmp;
        const swayY = motionOff ? 0 : Math.cos(elapsed * (stem.swayFreq * 0.78) + stem.swayPhase) * 2.1 * swayAmp;
        const scrollArch = (stem.side === 'left' ? -1 : 1) * smoothScroll * 14;

        // Cursor approach force on this specific flower head
        let targetPushX = 0;
        let targetPushY = 0;
        let targetSpread = smoothScroll * 0.36;
        let targetTilt = 0;
        let targetGlow = 0;

        if (!motionOff && cursorPresence > 0.01) {
          const restTipX = stem.p3.x + sway * 10 + scrollArch;
          const restTipY = stem.p3.y + swayY - smoothScroll * 8;
          const dx = restTipX - cursorX;
          const dy = restTipY - cursorY;
          const dist = Math.hypot(dx, dy);
          const reach = Math.max(175, width * 0.27);
          if (dist < reach) {
            const prox = 1 - smooth(12, reach, dist);
            const easedProx = prox * prox * cursorPresence;
            const nx = dx / (dist || 1);
            const ny = dy / (dist || 1);
            targetPushX = nx * easedProx * 14;
            targetPushY = ny * easedProx * 8.5;
            targetSpread += easedProx * 0.34;
            targetTilt = clamp(nx * easedProx * 0.19, -0.21, 0.21);
            targetGlow = easedProx;
          }
        }

        // Critically/lightly damped spring integration (smooth bend, click bloom pulse, & gentle return)
        const k = 72;
        const d = 11.5;
        sp.vx += ((targetPushX - sp.x) * k - sp.vx * d) * dt;
        sp.vy += ((targetPushY - sp.y) * k - sp.vy * d) * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;

        sp.spreadVel += ((targetSpread - sp.spread) * 62 - sp.spreadVel * 11) * dt;
        sp.spread += sp.spreadVel * dt;

        sp.tiltVel += ((targetTilt - sp.tilt) * 68 - sp.tiltVel * 11.5) * dt;
        sp.tilt += sp.tiltVel * dt;

        sp.pulseVel += (-sp.pulse * 34 - sp.pulseVel * 5.8) * dt;
        sp.pulse = clamp(sp.pulse + sp.pulseVel * dt, -0.35, 1.35);

        sp.swayVel += (-sp.sway * 28 - sp.swayVel * 4.6) * dt;
        sp.sway = clamp(sp.sway + sp.swayVel * dt, -1.2, 1.2);

        sp.hoverGlow += (targetGlow - sp.hoverGlow) * (1 - Math.exp(-dt * (targetGlow > sp.hoverGlow ? 10 : 3.2)));

        const liveSway = sway + sp.sway * 0.85;
        const p0 = stem.p0;
        const p1 = { x: stem.p1.x + liveSway * 3.4 + scrollArch * 0.28 + sp.x * 0.25, y: stem.p1.y };
        const p2 = { x: stem.p2.x + liveSway * 7.2 + scrollArch * 0.65 + sp.x * 0.62, y: stem.p2.y + sp.y * 0.38 };
        const p3 = { x: stem.p3.x + liveSway * 10.5 + scrollArch + sp.x, y: stem.p3.y + swayY - smoothScroll * 9 + sp.y * 0.72 };

        const tip = grow > 0.01 ? cubicBezier(p0, p1, p2, p3, grow) : p0;
        const tangent = grow > 0.01 ? cubicTangent(p0, p1, p2, p3, grow) : { x: 0, y: -1 };
        const tipAngle = Math.atan2(tangent.y, tangent.x) + Math.PI * 0.5;
        lastTips[idx] = tip;

        const coronaGlow = clamp(sp.hoverGlow * 0.32 + Math.max(0, sp.pulse) * 0.38, 0, 0.55);
        if (coronaGlow > 0.01 && grow > 0.25) {
          const haloRadius = Math.max(36, stem.blossom.size * 68);
          ctx.globalAlpha = coronaGlow * grow;
          ctx.drawImage(moteSprite, tip.x - haloRadius, tip.y - haloRadius, haloRadius * 2, haloRadius * 2);
          ctx.globalAlpha = 1;
        }

        return { stem, grow, sway: liveSway, sp, p0, p1, p2, p3, tip, tipAngle };
      });

      const applyCursorCellRepel = (x: number, y: number, strength = 6.5): [number, number] => {
        if (motionOff || cursorPresence <= 0.01) return [x, y];
        const dx = x - cursorX;
        const dy = y - cursorY;
        const dist2 = dx * dx + dy * dy;
        const sigma = 54;
        if (dist2 > sigma * sigma * 4.5) return [x, y];
        const g = Math.exp(-dist2 / (2 * sigma * sigma)) * cursorPresence;
        return [x + (dx / sigma) * g * strength, y + (dy / sigma) * g * strength];
      };

      // 1. Render precomputed stem ASCII cells along each live curve
      for (const c of stemCells) {
        const sf = stemFrames[c.stemIdx];
        if (sf.grow <= 0.005 || c.t > sf.grow) continue;
        const revealAt = sf.stem.delay + c.t * sf.stem.duration;
        const age = elapsed - revealAt;
        const settle = motionOff ? 1 : smooth(0, 0.42, age);
        if (settle <= 0.01) continue;
        const flight = 1 - settle;

        const pt = cubicBezier(sf.p0, sf.p1, sf.p2, sf.p3, c.t);
        const tan = cubicTangent(sf.p0, sf.p1, sf.p2, sf.p3, c.t);
        const len = Math.hypot(tan.x, tan.y) || 1;
        const nx = -tan.y / len;
        const ny = tan.x / len;

        let x = pt.x + nx * c.perp + c.startDx * flight;
        let y = pt.y + ny * c.perp + c.startDy * flight;
        [x, y] = applyCursorCellRepel(x, y, 4.5);

        const shimmer = motionOff ? 1 : 0.92 + 0.08 * Math.sin(elapsed * 1.5 + c.seed * 24);
        drawSprite(sageAtlas, c.glyph, x, y, spriteSize, c.alpha * shimmer * settle);
      }

      // 2. Render precomputed leaf ASCII cells rotated smoothly at stem joints
      for (const c of leafCells) {
        const sf = stemFrames[c.stemIdx];
        if (sf.grow < c.stemT) continue;
        const leafGrow = clamp((elapsed - c.delay) / 0.95);
        if (leafGrow <= 0.02) continue;
        const g = easeOutCubic(leafGrow);

        const pos = cubicBezier(sf.p0, sf.p1, sf.p2, sf.p3, c.stemT);
        const tan = cubicTangent(sf.p0, sf.p1, sf.p2, sf.p3, c.stemT);
        const leafAngle = Math.atan2(tan.y, tan.x) + c.baseAngle + sf.sway * 0.055 * c.side + smoothScroll * 0.14 * c.side + sf.sp.tilt * 0.4;
        const cosA = Math.cos(leafAngle);
        const sinA = Math.sin(leafAngle);

        const sx = c.lx * g;
        const sy = c.ly * g * (0.42 + 0.58 * g);
        const flight = 1 - g;
        let x = pos.x + sx * cosA - sy * sinA + c.startDx * flight;
        let y = pos.y + sx * sinA + sy * cosA + c.startDy * flight;
        [x, y] = applyCursorCellRepel(x, y, 5.5);

        const shimmer = motionOff ? 1 : 0.92 + 0.08 * Math.sin(elapsed * 1.55 + c.seed * 24);
        drawSprite(sageAtlas, c.glyph, x, y, spriteSize, c.alpha * shimmer * g);
      }

      // 3. Render closed buds & calyx sepals on rising stem tips
      for (const c of budCells) {
        const sf = stemFrames[c.stemIdx];
        if (sf.grow <= 0.14) continue;
        const budProg = clamp((elapsed - c.budDelay) / 1.1);
        if (budProg <= 0.02) continue;
        const firstOpen = clamp((elapsed - c.bloomDelay) / 1.35);
        const budScale = 0.44 + 0.56 * easeOutCubic(budProg);
        const budFade = c.isSepal ? 1 : 1 - clamp((firstOpen - 0.1) / 0.5);
        if (budFade <= 0.02) continue;

        const baseRot = sf.tipAngle + sf.stem.blossom.baseTilt + sf.sway * 0.1 + sf.sp.tilt;
        const sepalRot = c.isSepal ? c.sepalSide * (0.2 + easeOutCubic(firstOpen) * 0.85) : 0;
        const totalRot = baseRot + sepalRot;
        const cosA = Math.cos(totalRot);
        const sinA = Math.sin(totalRot);
        const sx = c.lx * budScale;
        const sy = c.ly * budScale;

        let x = sf.tip.x + sx * cosA - sy * sinA;
        let y = sf.tip.y + sx * sinA + sy * cosA;
        [x, y] = applyCursorCellRepel(x, y, 5.5);

        drawSprite(c.isSepal ? sageAtlas : creamAtlas, c.glyph, x, y, spriteSize, c.alpha * budFade);
      }

      // 4. Render precomputed petal ASCII cells (smooth rotation + spring spread + cursor flow)
      for (const c of petalCells) {
        const sf = stemFrames[c.stemIdx];
        if (sf.grow <= 0.14) continue;
        const petalRaw = clamp((elapsed - c.revealDelay) / 1.2);
        if (petalRaw <= 0.02) continue;
        const open = easeOutCubic(petalRaw);

        const blossomRot = sf.tipAngle + sf.stem.blossom.baseTilt + sf.sway * 0.1 + sf.sp.tilt;
        const activeSpread = sf.sp.spread + Math.max(0, sf.sp.pulse) * 0.42;
        const spreadBoost = c.isBudCup ? (c.petalIdx === 1 ? 0 : Math.sign(c.targetAngle) * activeSpread * 0.45) : Math.sin(c.targetAngle) * activeSpread * 0.14;
        const unfoldAngle = c.targetAngle * (c.isBudCup ? open : 0.22 + 0.78 * open) + spreadBoost;
        const microSway = motionOff ? 0 : Math.sin(elapsed * 0.88 + c.petalIdx * 1.5 + sf.sway) * (0.032 + Math.max(0, sf.sp.pulse) * 0.045) * open;
        const totalRot = blossomRot + unfoldAngle + microSway;
        const cosA = Math.cos(totalRot);
        const sinA = Math.sin(totalRot);

        const sizeScale = 1 + activeSpread * 0.14 + sf.sp.pulse * 0.09;
        const scaleX = (0.36 + 0.64 * open) * sizeScale;
        const scaleY = (0.42 + 0.58 * open) * sizeScale;
        const gapShift = (c.gap + activeSpread * 7 * sf.stem.blossom.size) * open;

        const px = c.lx * scaleX;
        const py = c.ly * scaleY - gapShift;
        const flight = 1 - open;

        let x = sf.tip.x + px * cosA - py * sinA + c.startDx * flight;
        let y = sf.tip.y + px * sinA + py * cosA + c.startDy * flight;
        [x, y] = applyCursorCellRepel(x, y, 7.2);

        const shimmer = motionOff ? 1 : 0.91 + 0.09 * Math.sin(elapsed * 1.65 + c.seed * 24);
        const glowLift = 1 + sf.sp.hoverGlow * 0.14 + Math.max(0, sf.sp.pulse) * 0.18;
        drawSprite(creamAtlas, c.glyph, x, y, spriteSize, clamp(c.alpha * glowLift) * shimmer * open * (0.32 + 0.68 * open));
      }

      // 5. Render dense warm-golden center ASCII cells
      for (const c of centerCells) {
        const sf = stemFrames[c.stemIdx];
        if (sf.grow <= 0.14) continue;
        const centerOpen = easeOutCubic(clamp((elapsed - c.revealDelay) / 0.95));
        if (centerOpen <= 0.02) continue;

        const blossomRot = sf.tipAngle + sf.stem.blossom.baseTilt + sf.sway * 0.1 + sf.sp.tilt;
        const cosA = Math.cos(blossomRot);
        const sinA = Math.sin(blossomRot);
        const sx = c.lx * centerOpen;
        const sy = c.ly * centerOpen;

        let x = sf.tip.x + sx * cosA - sy * sinA;
        let y = sf.tip.y + sx * sinA + sy * cosA;
        [x, y] = applyCursorCellRepel(x, y, 4.8);

        const shimmer = motionOff ? 1 : 0.92 + 0.08 * Math.sin(elapsed * 1.85 + c.seed * 26);
        drawSprite(goldAtlas, c.glyph, x, y, spriteSize, c.alpha * shimmer * centerOpen);
      }

      ctx.globalAlpha = 1;
      if (motionOff) staticRendered = true;
    });

    return () => {
      unsubscribe();
      observer.disconnect();
      if (trackWindowPointer) {
        window.removeEventListener('pointermove', onWindowPointerMove);
        window.removeEventListener('pointerdown', onWindowPointerDown);
        window.removeEventListener('pointerup', onWindowPointerUp);
        window.removeEventListener('pointercancel', onWindowPointerCancel);
        window.removeEventListener('pointerleave', onWindowPointerLeave);
      }
    };
  }, [active, replayKey, compact, interactive, reduced, staggerOffset, scrollRef]);

  return (
    <div ref={hostRef} className={`blooming-flowers ${className}`} aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
