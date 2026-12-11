import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { subscribeFrame } from './animationLoop';
import { getGlyphAtlas, getOrderedGlyphs } from './glyphAtlas';
import { readPortraitPixels, type FaceMotionData } from './portraitSegmentation';

type PortraitPixels = { image: ImageData; face?: FaceMotionData };

type Cell = {
  x: number;
  y: number;
  startX: number;
  startY: number;
  glyph: number;
  alpha: number;
  tone: number;
  arrival: number;
  seed: number;
  face: number;
  hair: number;
  body: number;
  iris: number;
};

type AsciiSystem = {
  cells: Cell[];
  count: number;
  rowHeight: number;
  // Static original ASCII geometry & weights
  tx: Float32Array;
  ty: Float32Array;
  startX: Float32Array;
  startY: Float32Array;
  baseAlpha: Float32Array;
  tone: Float32Array;
  arrival: Float32Array;
  seed: Float32Array;
  face: Float32Array;
  hair: Float32Array;
  body: Float32Array;
  iris: Float32Array;
  // Per-character live interaction physics (displacement relative to rest target)
  dispX: Float32Array;
  dispY: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  livePos: Float32Array;
  liveState: Float32Array; // liveAlpha, excite
};

type PointerState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  active: boolean;
  isDown: boolean;
};

type ExplosionBurst = {
  x: number;
  y: number;
  strength: number;
  radius: number;
};

const PIXEL_GLYPHS = " .,:;!'`^~-=+*/\\|()[]{}<>ilItfrxvcz0123456789CLJQOUabdeghknopqsuyXZ#%&@$MW";
const FLIGHT_SECONDS = 5.4;
const SETTLE_SPAN = 0.78;
const ASSEMBLY_TOTAL_SECONDS = FLIGHT_SECONDS + SETTLE_SPAN;

function clamp(n: number, min = 0, max = 1) {
  return Math.max(min, Math.min(max, n));
}
function smooth(a: number, b: number, t: number) {
  const n = clamp((t - a) / (b - a));
  return n * n * (3 - 2 * n);
}
function hash(n: number) {
  const v = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}
function reducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
function readLuma(data: Uint8ClampedArray, i: number) {
  return (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) / 255;
}

function buildCells(
  source: ImageData,
  face: FaceMotionData | undefined,
  draw: { x: number; y: number; width: number; height: number },
  cellWidth: number,
  mobile: boolean,
) {
  const rowHeight = cellWidth * 1.42;
  let columns = Math.max(2, Math.floor(draw.width / cellWidth));
  let rows = Math.max(2, Math.floor(draw.height / rowHeight));
  const maxCells = mobile ? 14000 : 34000;
  if (columns * rows > maxCells) {
    const scale = Math.sqrt((columns * rows) / maxCells);
    columns = Math.max(2, Math.floor(columns / scale));
    rows = Math.max(2, Math.floor(rows / scale));
  }
  const { width, height, data } = source;
  const histogram = new Uint32Array(256);
  let opaque = 0;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 80) continue;
      histogram[Math.round(readLuma(data, i) * 255)]++;
      opaque++;
    }
  }
  const quantile = (q: number) => {
    const goal = opaque * q;
    let count = 0;
    for (let i = 0; i < 256; i++) {
      count += histogram[i];
      if (count >= goal) return i / 255;
    }
    return 1;
  };
  const low = quantile(0.025);
  const high = Math.max(low + 0.18, quantile(0.975));
  const cells: Cell[] = [];
  const bounds = face?.bounds;
  const faceH = bounds ? Math.max(0.08, bounds.bottom - bounds.top) : 0.3;
  const faceW = bounds ? Math.max(0.08, bounds.right - bounds.left) : 0.26;
  const fx = bounds ? (bounds.left + bounds.right) / 2 : 0.5;
  const fy = bounds ? (bounds.top + bounds.bottom) / 2 : 0.22;
  const eyes = face?.irises || [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const nx = (col + 0.5) / columns;
      const ny = (row + 0.5) / rows;
      const sx = Math.min(width - 1, Math.floor(nx * width));
      const sy = Math.min(height - 1, Math.floor(ny * height));
      const i = (sy * width + sx) * 4;
      const alpha = data[i + 3] / 255;
      if (alpha < 0.18) continue;

      const raw = readLuma(data, i);
      const left = readLuma(data, (sy * width + Math.max(0, sx - 3)) * 4);
      const right = readLuma(data, (sy * width + Math.min(width - 1, sx + 3)) * 4);
      const up = readLuma(data, (Math.max(0, sy - 3) * width + sx) * 4);
      const down = readLuma(data, (Math.min(height - 1, sy + 3) * width + sx) * 4);
      const edge = clamp((Math.abs(right - left) + Math.abs(down - up)) * 1.7);
      const normalized = clamp((raw - low) / (high - low));
      const tone = clamp(Math.pow(normalized, 0.78) + edge * 0.12);

      // Smooth continuous silhouette weights prevent sharp displacement seams between face, hair, neck, and shoulders.
      const faceDx = (nx - fx) / (faceW * 0.62);
      const faceDy = (ny - fy) / (faceH * 0.64);
      const faceDistSq = faceDx * faceDx + faceDy * faceDy;
      const faceWeight = Math.exp(-faceDistSq * 0.85);

      const chinY = fy + faceH * 0.42;
      const headMask = 1 - smooth(chinY - faceH * 0.12, chinY + faceH * 0.48, ny);
      const hairWeight = clamp(headMask * (1 - faceWeight * 0.92));
      const bodyWeight = smooth(fy + faceH * 0.08, fy + faceH * 0.68, ny) * (1 - faceWeight * 0.85);

      let order: number;
      if (faceWeight > 0.45) {
        order = 0.025 + clamp((ny - (fy - faceH * 0.5)) / faceH) * 0.08 + hash(row * columns + col) * 0.07;
      } else if (headMask > 0.45) {
        order = 0.11 + hash(row * columns + col + 93) * 0.12;
      } else {
        order =
          0.26 +
          clamp((ny - (fy + faceH * 0.35)) / Math.max(0.18, 1 - (fy + faceH * 0.35))) * 0.65 +
          hash(row * columns + col + 179) * 0.09;
      }

      const iris = eyes.reduce(
        (m, eye) =>
          Math.max(m, Math.exp(-(((nx - eye.x) ** 2 + (ny - eye.y) ** 2) / (2 * Math.max(0.003, eye.radius * 1.7) ** 2)))),
        0,
      );
      const jitterSeed = row * columns + col;
      const tx = draw.x + ((col + 0.5) * draw.width) / columns + ((hash(jitterSeed + 701) - 0.5) * draw.width) / columns * 0.18;
      const ty = draw.y + ((row + 0.5) * draw.height) / rows + ((hash(jitterSeed + 991) - 0.5) * draw.height) / rows * 0.14;
      const angle = hash(row * columns + col + 331) * Math.PI * 2;
      const radius = (0.28 + hash(row * columns + col + 599) * 0.8) * Math.min(draw.width, draw.height) * 0.44;
      cells.push({
        x: tx,
        y: ty,
        startX: tx + Math.cos(angle) * radius,
        startY: ty + Math.sin(angle) * radius,
        glyph: 0,
        alpha: alpha * (0.28 + 0.72 * Math.pow(tone, 0.62)),
        tone,
        arrival: order,
        seed: hash(row * columns + col + 11),
        face: clamp(faceWeight),
        hair: clamp(hairWeight),
        body: clamp(bodyWeight),
        iris: clamp(iris),
      });
    }
  }
  return { cells, columns, rows, cellWidth: draw.width / columns, rowHeight: draw.height / rows };
}

function createAsciiSystem(cells: Cell[], rowHeight: number): AsciiSystem {
  const count = cells.length;
  const tx = new Float32Array(count);
  const ty = new Float32Array(count);
  const startX = new Float32Array(count);
  const startY = new Float32Array(count);
  const baseAlpha = new Float32Array(count);
  const tone = new Float32Array(count);
  const arrival = new Float32Array(count);
  const seed = new Float32Array(count);
  const face = new Float32Array(count);
  const hair = new Float32Array(count);
  const body = new Float32Array(count);
  const iris = new Float32Array(count);
  const dispX = new Float32Array(count);
  const dispY = new Float32Array(count);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const livePos = new Float32Array(count * 2);
  const liveState = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const c = cells[i];
    tx[i] = c.x;
    ty[i] = c.y;
    startX[i] = c.startX;
    startY[i] = c.startY;
    baseAlpha[i] = c.alpha;
    tone[i] = c.tone;
    arrival[i] = c.arrival;
    seed[i] = c.seed;
    face[i] = c.face;
    hair[i] = c.hair;
    body[i] = c.body;
    iris[i] = c.iris;
    livePos[i * 2] = c.startX;
    livePos[i * 2 + 1] = c.startY;
  }

  return {
    cells,
    count,
    rowHeight,
    tx,
    ty,
    startX,
    startY,
    baseAlpha,
    tone,
    arrival,
    seed,
    face,
    hair,
    body,
    iris,
    dispX,
    dispY,
    vx,
    vy,
    livePos,
    liveState,
  };
}

const BG_VERT = `
attribute vec2 a_quad;
varying vec2 v_uv;
void main() {
  v_uv = a_quad * 0.5 + 0.5;
  gl_Position = vec4(a_quad, 0.0, 1.0);
}
`;

const BG_FRAG = `
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_resolution;
uniform vec2 u_center;
uniform vec2 u_cursor;
uniform float u_presence;
uniform float u_openingGlow;
void main() {
  vec2 pos = vec2(v_uv.x * u_resolution.x, (1.0 - v_uv.y) * u_resolution.y);
  float minDim = min(u_resolution.x, u_resolution.y);
  float coreDist = length(pos - u_center) / max(1.0, minDim * 0.48);
  float core = (1.0 - smoothstep(0.0, 1.0, coreDist));
  core = core * core * u_openingGlow;

  float cursorDist = length(pos - u_cursor) / 140.0;
  float cursorHalo = (1.0 - smoothstep(0.0, 1.0, cursorDist));
  cursorHalo = cursorHalo * cursorHalo * 0.16 * u_presence;

  vec3 gold = vec3(0.965, 0.769, 0.325);
  vec3 col = gold * (core + cursorHalo);
  gl_FragColor = vec4(col, 1.0);
}
`;

const PARTICLE_VERT = `
precision highp float;
attribute vec2 a_pos;
attribute vec2 a_state;   // liveAlpha, excite
attribute vec2 a_static;  // tone, glyph

uniform vec2 u_resolution;
uniform float u_pointSize;

varying float v_alpha;
varying float v_tone;
varying float v_glyph;
varying float v_excite;

void main() {
  v_alpha = a_state.x;
  v_excite = a_state.y;
  v_tone = a_static.x;
  v_glyph = a_static.y;

  vec2 clip = (a_pos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = u_pointSize;
}
`;

const PARTICLE_FRAG = `
precision mediump float;
uniform sampler2D u_atlas;
uniform vec2 u_atlasGrid;
varying float v_alpha;
varying float v_tone;
varying float v_glyph;
varying float v_excite;

void main() {
  if (v_alpha <= 0.004) discard;
  float col = mod(v_glyph, u_atlasGrid.x);
  float row = floor(v_glyph / u_atlasGrid.x);
  vec2 uv = vec2((col + gl_PointCoord.x) / u_atlasGrid.x, (row + gl_PointCoord.y) / u_atlasGrid.y);
  float glyphAlpha = texture2D(u_atlas, uv).a;
  float outAlpha = glyphAlpha * v_alpha;
  if (outAlpha <= 0.004) discard;
  float luma = 0.45 + 0.55 * pow(v_tone, 0.72);
  vec3 baseCol = vec3(luma);
  vec3 goldCol = vec3(0.965, 0.769, 0.325) * clamp(luma + 0.14, 0.0, 1.0);
  gl_FragColor = vec4(mix(baseCol, goldCol, clamp(v_excite * 0.55, 0.0, 0.55)), outAlpha);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(gl: WebGLRenderingContext, vertSrc: string, fragSrc: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

export default function DustPortrait({
  imageUrl,
  className = '',
  reduced = false,
  compact = false,
  interactive,
  replayKey = 0,
  scrollRef,
  onStart,
  onComplete,
  onError,
}: {
  imageUrl: string;
  className?: string;
  reduced?: boolean;
  compact?: boolean;
  interactive?: boolean;
  replayKey?: number;
  scrollRef?: RefObject<number>;
  onStart?: () => void;
  onComplete?: () => void;
  onError?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<PointerState>({
    x: -10000,
    y: -10000,
    vx: 0,
    vy: 0,
    active: false,
    isDown: false,
  });
  const callbacks = useRef({ onStart, onComplete, onError });
  callbacks.current = { onStart, onComplete, onError };
  const [portrait, setPortrait] = useState<PortraitPixels>();
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPortrait(undefined);
    setError(false);
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      void readPortraitPixels(image, 1600, false, 1800)
        .then(({ bodyPixels, faceMotion }) => {
          if (!cancelled) setPortrait({ image: bodyPixels, face: faceMotion });
        })
        .catch(() => {
          if (!cancelled) {
            setError(true);
            callbacks.current.onError?.();
          }
        });
    };
    image.onerror = () => {
      if (!cancelled) {
        setError(true);
        callbacks.current.onError?.();
      }
    };
    image.src = imageUrl;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [imageUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const element = host.current;
    if (!canvas || !element || !portrait) return;

    const glyphs = getOrderedGlyphs(PIXEL_GLYPHS);
    const atlas = getGlyphAtlas(PIXEL_GLYPHS, 48);

    const gl = canvas.getContext('webgl', { alpha: false, antialias: true, powerPreference: 'high-performance' });
    const ctx2d = gl ? null : canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!gl && !ctx2d) {
      setError(true);
      callbacks.current.onError?.();
      return;
    }

    let bgProg: WebGLProgram | null = null;
    let pProg: WebGLProgram | null = null;
    let quadBuf: WebGLBuffer | null = null;
    let posBuf: WebGLBuffer | null = null;
    let stateBuf: WebGLBuffer | null = null;
    let staticBuf: WebGLBuffer | null = null;
    let atlasTex: WebGLTexture | null = null;

    if (gl) {
      bgProg = linkProgram(gl, BG_VERT, BG_FRAG);
      pProg = linkProgram(gl, PARTICLE_VERT, PARTICLE_FRAG);
      if (bgProg && pProg) {
        quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

        posBuf = gl.createBuffer();
        stateBuf = gl.createBuffer();
        staticBuf = gl.createBuffer();

        atlasTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.canvas);
      }
    }

    const useWebGL = Boolean(gl && bgProg && pProg && quadBuf && posBuf && stateBuf && staticBuf && atlasTex);

    const start = performance.now();
    let startCalled = false;
    let completeCalled = false;
    let system: AsciiSystem | undefined;

    let gazeX = 0;
    let gazeY = 0;
    let smoothScroll = 0;
    let cursorX = 0;
    let cursorY = 0;
    let cursorPresence = 0;
    let leanX = 0;
    let leanY = 0;
    let leanVx = 0;
    let leanVy = 0;
    let centerX = 0;
    let centerY = 0;
    let cssWidth = 0;
    let cssHeight = 0;
    let dpr = 1;
    let staticRendered = false;

    const bursts: ExplosionBurst[] = [];
    let downClientX = 0;
    let downClientY = 0;
    let downInside = false;

    const queueBurst = (x: number, y: number, scale = 1) => {
      const minDim = Math.min(cssWidth, cssHeight);
      const radius = Math.max(105, Math.min(210, minDim * 0.34)) * scale;
      bursts.push({ x, y, strength: scale, radius });
      if (bursts.length > 4) bursts.shift();
    };

    const trackWindowPointer = interactive ?? (!compact && !reduced);
    const updatePointerFromClient = (clientX: number, clientY: number, snapCursor = false) => {
      const rect = canvas.getBoundingClientRect();
      const inside =
        clientX >= rect.left - 48 &&
        clientX <= rect.right + 48 &&
        clientY >= rect.top - 48 &&
        clientY <= rect.bottom + 48;
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const p = pointer.current;
      if (snapCursor || !p.active) {
        p.vx = 0;
        p.vy = 0;
        cursorX = localX;
        cursorY = localY;
      }
      p.x = localX;
      p.y = localY;
      p.active = inside;
      return { x: localX, y: localY, inside };
    };

    const onWindowPointerMove = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      updatePointerFromClient(e.clientX, e.clientY, false);
    };
    const onWindowPointerDown = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      if (e.target instanceof Element && e.target.closest('button, a, input, textarea, label, select')) return;
      const isTouch = e.pointerType !== 'mouse';
      const hit = updatePointerFromClient(e.clientX, e.clientY, isTouch);
      downClientX = e.clientX;
      downClientY = e.clientY;
      downInside = hit.inside;
      if (hit.inside) {
        pointer.current.isDown = true;
        if (isTouch) {
          cursorPresence = 1;
        } else {
          queueBurst(hit.x, hit.y, 1.0);
        }
      }
    };
    const onWindowPointerUp = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      pointer.current.isDown = false;
      if (downInside && e.pointerType !== 'mouse') {
        const moved = Math.hypot(e.clientX - downClientX, e.clientY - downClientY);
        if (moved < 16) {
          const hit = updatePointerFromClient(e.clientX, e.clientY, true);
          queueBurst(hit.x, hit.y, 0.95);
        }
        pointer.current.active = false;
      }
      downInside = false;
    };
    const onWindowPointerCancel = () => {
      pointer.current.isDown = false;
      pointer.current.active = false;
      downInside = false;
    };
    const onWindowPointerLeave = () => {
      pointer.current.isDown = false;
      pointer.current.active = false;
      downInside = false;
    };

    if (trackWindowPointer) {
      window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
      window.addEventListener('pointerdown', onWindowPointerDown, { passive: true });
      window.addEventListener('pointerup', onWindowPointerUp, { passive: true });
      window.addEventListener('pointercancel', onWindowPointerCancel, { passive: true });
      window.addEventListener('pointerleave', onWindowPointerLeave);
    }

    const refresh = () => {
      const rect = element.getBoundingClientRect();
      const nextWidth = Math.max(1, rect.width);
      const nextHeight = Math.max(1, rect.height);
      if (system && Math.abs(nextWidth - cssWidth) < 2 && Math.abs(nextHeight - cssHeight) < 2) {
        return;
      }
      cssWidth = nextWidth;
      cssHeight = nextHeight;
      centerX = cssWidth * 0.5;
      centerY = cssHeight * 0.46;
      if (!pointer.current.active) {
        cursorX = centerX;
        cursorY = centerY;
      }
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round(cssWidth * dpr));
      canvas.height = Math.max(1, Math.round(cssHeight * dpr));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;

      const mobile = cssWidth < 600;
      const aspect = portrait.image.width / portrait.image.height;
      const maxWidthRatio = compact ? 0.6 : mobile ? 0.6 : 0.52;
      const maxHeightRatio = compact ? 0.72 : 0.84;
      const targetH = Math.min(cssHeight * maxHeightRatio, (cssWidth * maxWidthRatio) / aspect);
      const targetW = targetH * aspect;
      const draw = { x: (cssWidth - targetW) / 2, y: (cssHeight - targetH) / 2, width: targetW, height: targetH };
      const fidelityScale = 1.5;
      const cellWidth = (mobile ? 2.25 : 1.85) / fidelityScale;
      const built = buildCells(portrait.image, portrait.face, draw, cellWidth, mobile);

      for (const cell of built.cells) {
        const densityIndex = Math.round(Math.pow(cell.tone, 0.72) * (glyphs.length - 1));
        const variation = Math.round((hash(cell.seed * 811 + cell.y * 7 + cell.x * 3) - 0.5) * 3);
        cell.glyph = Math.max(0, Math.min(glyphs.length - 1, densityIndex + variation));
      }

      system = createAsciiSystem(built.cells, built.rowHeight);

      if (useWebGL && gl) {
        const staticData = new Float32Array(system.count * 2);
        for (let i = 0; i < system.count; i++) {
          staticData[i * 2] = system.tone[i];
          staticData[i * 2 + 1] = system.cells[i].glyph;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, staticBuf);
        gl.bufferData(gl.ARRAY_BUFFER, staticData, gl.STATIC_DRAW);

        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, system.livePos, gl.DYNAMIC_DRAW);

        gl.bindBuffer(gl.ARRAY_BUFFER, stateBuf);
        gl.bufferData(gl.ARRAY_BUFFER, system.liveState, gl.DYNAMIC_DRAW);
      }

      staticRendered = false;
      if (!startCalled) {
        startCalled = true;
        callbacks.current.onStart?.();
      }
    };

    const observer = new ResizeObserver(refresh);
    observer.observe(element);
    refresh();

    const stepSimulation = (elapsed: number, dt: number, motionOff: boolean) => {
      if (!system) return;
      const stepDt = Math.min(dt, 0.033);
      const {
        count,
        tx,
        ty,
        startX,
        startY,
        baseAlpha,
        arrival,
        seed,
        face,
        hair,
        body,
        iris,
        dispX,
        dispY,
        vx,
        vy,
        livePos,
        liveState,
      } = system;

      const targetScroll = motionOff ? 0 : clamp(scrollRef?.current ?? 0, 0, 1);
      smoothScroll += (targetScroll - smoothScroll) * (1 - Math.exp(-stepDt * 8.5));

      const p = pointer.current;
      const targetPresence = !motionOff && p.active ? 1 : 0;
      cursorPresence += (targetPresence - cursorPresence) * (1 - Math.exp(-stepDt * (p.active ? 18 : 3.5)));

      if (!motionOff && p.active) {
        const instantVx = clamp((p.x - cursorX) / Math.max(0.008, stepDt), -1800, 1800);
        const instantVy = clamp((p.y - cursorY) / Math.max(0.008, stepDt), -1800, 1800);
        p.vx += (instantVx - p.vx) * (1 - Math.exp(-stepDt * 18));
        p.vy += (instantVy - p.vy) * (1 - Math.exp(-stepDt * 18));
        const trackRate = 1 - Math.exp(-stepDt * 28);
        cursorX += (p.x - cursorX) * trackRate;
        cursorY += (p.y - cursorY) * trackRate;
      } else {
        p.vx *= Math.exp(-stepDt * 10);
        p.vy *= Math.exp(-stepDt * 10);
      }

      const targetGazeX = !motionOff && p.active ? clamp((cursorX - cssWidth * 0.5) / Math.max(1, cssWidth * 0.5), -1, 1) : 0;
      const targetGazeY = !motionOff && p.active ? clamp((cursorY - cssHeight * 0.5) / Math.max(1, cssHeight * 0.5), -1, 1) : 0;
      const gazeLerp = 1 - Math.exp(-stepDt * 7.5);
      gazeX += (targetGazeX - gazeX) * gazeLerp;
      gazeY += (targetGazeY - gazeY) * gazeLerp;

      const targetLeanX = !motionOff ? targetGazeX * 3.2 * cursorPresence : 0;
      const targetLeanY = !motionOff ? targetGazeY * 1.8 * cursorPresence : 0;
      leanVx += ((targetLeanX - leanX) * 68 - leanVx * 14) * stepDt;
      leanVy += ((targetLeanY - leanY) * 68 - leanVy * 14) * stepDt;
      leanX += leanVx * stepDt;
      leanY += leanVy * stepDt;

      const activeBursts = !motionOff ? bursts.splice(0, bursts.length) : [];
      const hasBursts = activeBursts.length > 0;
      const cursorActive = !motionOff && cursorPresence > 0.01;

      const progress = clamp(elapsed / ASSEMBLY_TOTAL_SECONDS);
      const settled = elapsed >= ASSEMBLY_TOTAL_SECONDS;
      const liveFactor = motionOff ? 0 : Math.max(settled ? 1 : 0, smooth(0.72, 0.92, progress));

      const mobile = cssWidth < 600;
      const cursorRadius = Math.max(72, Math.min(132, Math.min(cssWidth, cssHeight) * (mobile ? 0.22 : 0.19)));
      const cursorRadiusSq = cursorRadius * cursorRadius;
      const maxOffset = mobile ? 92 : 128;

      const breatheSin = Math.sin(elapsed * 0.85) * 0.52;
      const breatheCos = Math.cos(elapsed * 0.65) * 0.24;
      const invResY = 1 / Math.max(1, cssHeight);

      for (let i = 0; i < count; i++) {
        const aX = tx[i];
        const aY = ty[i];
        const f = face[i];
        const h = hair[i];
        const b = body[i];
        const ir = iris[i];
        const s = seed[i];

        const revealAt = arrival[i] * FLIGHT_SECONDS;
        const travel = motionOff ? 1 : clamp((elapsed - revealAt) / SETTLE_SPAN);
        if (travel <= 0) {
          livePos[i * 2] = startX[i];
          livePos[i * 2 + 1] = startY[i];
          liveState[i * 2] = 0;
          liveState[i * 2 + 1] = 0;
          continue;
        }

        const settle = smooth(0, 1, travel);
        const flight = settled || motionOff ? 0 : (1 - settle) * (1 - (settled ? 1 : 0));

        // 1. Exact original resting/living ASCII coordinate (`restX`, `restY`)
        let restX = aX;
        let restY = aY;
        if (flight > 0.0001) {
          const arcX = 0.72 + 0.18 * Math.sin(elapsed * 1.8 + s * 9);
          restX += (startX[i] - aX) * flight * arcX;
          restY += (startY[i] - aY) * flight + Math.sin(elapsed * 2.2 + s * 15) * flight * 3;
        }

        if (liveFactor > 0.001) {
          const breathing = b * breatheSin;
          const hairWave =
            h *
            (Math.sin(elapsed * 0.78 + aY * 0.024 + aX * 0.012) * 0.95 +
              Math.sin(elapsed * 0.34 + aX * 0.016) * 0.4);
          restX += (breathing + hairWave + gazeX * 1.45 * ir) * liveFactor;
          restY += (b * breatheCos + gazeY * 0.85 * ir) * liveFactor;

          const heightFactor = clamp(1.15 - aY * invResY * 0.7, 0.35, 1.15);
          restX += leanX * heightFactor * liveFactor;
          restY += leanY * heightFactor * liveFactor;

          if (smoothScroll > 0.0005) {
            const deltaX = aX - centerX;
            const deltaY = aY - centerY;
            const layerDepth = (0.65 + (0.92 - 0.65) * b) * (1 - f * 0.45);
            restX += deltaX * smoothScroll * 0.18 * layerDepth;
            restY += deltaY * smoothScroll * 0.14 * layerDepth;
          }
        }

        // 2. Per-character displacement physics relative to `(restX, restY)`
        let dx = dispX[i];
        let dy = dispY[i];
        let curVx = vx[i];
        let curVy = vy[i];
        let excite = 0;

        if (!motionOff && liveFactor > 0.001) {
          const worldX = restX + dx;
          const worldY = restY + dy;

          let hitCursor = false;
          if (cursorActive) {
            const cdx = worldX - cursorX;
            const cdy = worldY - cursorY;
            const distSq = cdx * cdx + cdy * cdy;
            if (distSq < cursorRadiusSq) {
              hitCursor = true;
              const dist = Math.sqrt(distSq);
              const prox = 1 - dist / cursorRadius;
              const falloff = prox * prox * cursorPresence;
              const dirAngle = (dist > 0.5 ? Math.atan2(cdy, cdx) : s * Math.PI * 2) + (s - 0.5) * 0.55;
              const scatterSpeed = (0.72 + s * 0.58) * (f > 0.4 ? 1 - f * 0.28 : 1.0);
              const pressBoost = p.isDown ? 1.45 : 1.0;
              const pushForce = 1850 * falloff * scatterSpeed * pressBoost;
              curVx += (Math.cos(dirAngle) * pushForce + p.vx * falloff * 1.35 * scatterSpeed) * stepDt;
              curVy += (Math.sin(dirAngle) * pushForce + p.vy * falloff * 1.35 * scatterSpeed) * stepDt;
            }
          }

          let hitBurst = false;
          if (hasBursts) {
            for (let bi = 0; bi < activeBursts.length; bi++) {
              const burst = activeBursts[bi];
              const bdx = worldX - burst.x;
              const bdy = worldY - burst.y;
              const distSq = bdx * bdx + bdy * bdy;
              if (distSq < burst.radius * burst.radius) {
                hitBurst = true;
                const dist = Math.sqrt(distSq);
                const prox = 1 - dist / burst.radius;
                const wave = (0.4 + 0.6 * prox * prox) * burst.strength;
                const scatterAngle = (dist > 0.5 ? Math.atan2(bdy, bdx) : s * Math.PI * 2) + (s - 0.5) * 0.72;
                const impulse = (340 + s * 280) * wave * (f > 0.45 ? 0.78 : 1.08);
                curVx += Math.cos(scatterAngle) * impulse;
                curVy += Math.sin(scatterAngle) * impulse;
              }
            }
          }

          if (hitCursor || hitBurst || dx !== 0 || dy !== 0 || curVx !== 0 || curVy !== 0) {
            const stiffness = 20 + f * 12;
            const damping = 5.4 + f * 1.4;
            const ax = -dx * stiffness - curVx * damping;
            const ay = -dy * stiffness - curVy * damping;

            curVx += ax * stepDt;
            curVy += ay * stepDt;
            dx += curVx * stepDt;
            dy += curVy * stepDt;

            const offDist = Math.hypot(dx, dy);
            const localCap = maxOffset * (1 - f * 0.36);
            if (offDist > localCap) {
              const scale = localCap / offDist;
              dx *= scale;
              dy *= scale;
              curVx *= 0.65;
              curVy *= 0.65;
            }

            const speed = Math.hypot(curVx, curVy);
            if (offDist < 0.04 && speed < 0.5 && !hitCursor) {
              dx = 0;
              dy = 0;
              curVx = 0;
              curVy = 0;
            } else {
              excite = clamp(offDist / 38 + speed / 260);
            }

            dispX[i] = dx;
            dispY[i] = dy;
            vx[i] = curVx;
            vy[i] = curVy;
          }
        } else if (dx !== 0 || dy !== 0 || curVx !== 0 || curVy !== 0) {
          dispX[i] = 0;
          dispY[i] = 0;
          vx[i] = 0;
          vy[i] = 0;
        }

        livePos[i * 2] = restX + dx;
        livePos[i * 2 + 1] = restY + dy;

        const shimmer = motionOff ? 1 : 0.93 + 0.07 * Math.sin(elapsed * 1.65 + s * 28);
        const scrollFade = 1 - smoothScroll * 0.14 * b;
        const reveal = settled ? 1 : settle;
        liveState[i * 2] = clamp(baseAlpha[i] * shimmer * reveal * scrollFade);
        liveState[i * 2 + 1] = excite;
      }
    };

    const renderWebGL = (elapsed: number, motionOff: boolean) => {
      if (!gl || !bgProg || !pProg || !system) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const progress = clamp(elapsed / ASSEMBLY_TOTAL_SECONDS);
      const openingGlow = motionOff ? 0.025 : (1 - smooth(0.45, 0.95, progress)) * 0.13 + 0.03;

      gl.disable(gl.BLEND);
      gl.useProgram(bgProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
      const aQuad = gl.getAttribLocation(bgProg, 'a_quad');
      gl.enableVertexAttribArray(aQuad);
      gl.vertexAttribPointer(aQuad, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(gl.getUniformLocation(bgProg, 'u_resolution'), cssWidth, cssHeight);
      gl.uniform2f(gl.getUniformLocation(bgProg, 'u_center'), centerX, centerY);
      gl.uniform2f(gl.getUniformLocation(bgProg, 'u_cursor'), cursorX, cursorY);
      gl.uniform1f(gl.getUniformLocation(bgProg, 'u_presence'), cursorPresence);
      gl.uniform1f(gl.getUniformLocation(bgProg, 'u_openingGlow'), openingGlow);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(aQuad);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(pProg);

      const locPos = gl.getAttribLocation(pProg, 'a_pos');
      if (locPos >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, system.livePos);
        gl.enableVertexAttribArray(locPos);
        gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);
      }

      const locState = gl.getAttribLocation(pProg, 'a_state');
      if (locState >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, stateBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, system.liveState);
        gl.enableVertexAttribArray(locState);
        gl.vertexAttribPointer(locState, 2, gl.FLOAT, false, 0, 0);
      }

      const locStatic = gl.getAttribLocation(pProg, 'a_static');
      if (locStatic >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, staticBuf);
        gl.enableVertexAttribArray(locStatic);
        gl.vertexAttribPointer(locStatic, 2, gl.FLOAT, false, 0, 0);
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(gl.getUniformLocation(pProg, 'u_atlas'), 0);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_atlasGrid'), atlas.cols, atlas.rows);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_resolution'), cssWidth, cssHeight);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_pointSize'), Math.max(3, system.rowHeight * 1.42 * dpr));

      gl.drawArrays(gl.POINTS, 0, system.count);

      if (locPos >= 0) gl.disableVertexAttribArray(locPos);
      if (locState >= 0) gl.disableVertexAttribArray(locState);
      if (locStatic >= 0) gl.disableVertexAttribArray(locStatic);
    };

    const renderFallback2D = (elapsed: number, motionOff: boolean) => {
      if (!ctx2d || !system) return;
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.fillStyle = '#000';
      ctx2d.fillRect(0, 0, cssWidth, cssHeight);

      const progress = clamp(elapsed / ASSEMBLY_TOTAL_SECONDS);
      const openingGlow = motionOff ? 0.025 : (1 - smooth(0.45, 0.95, progress)) * 0.13 + 0.03;
      const minDim = Math.min(cssWidth, cssHeight);
      const coreGrad = ctx2d.createRadialGradient(centerX, centerY, 4, centerX, centerY, Math.max(12, minDim * 0.48));
      coreGrad.addColorStop(0, `rgba(246, 196, 83, ${openingGlow})`);
      coreGrad.addColorStop(1, 'rgba(246, 196, 83, 0)');
      ctx2d.fillStyle = coreGrad;
      ctx2d.fillRect(0, 0, cssWidth, cssHeight);

      if (!motionOff && cursorPresence > 0.01) {
        const cursorGrad = ctx2d.createRadialGradient(cursorX, cursorY, 2, cursorX, cursorY, 140);
        cursorGrad.addColorStop(0, `rgba(246, 196, 83, ${0.15 * cursorPresence})`);
        cursorGrad.addColorStop(1, 'rgba(246, 196, 83, 0)');
        ctx2d.fillStyle = cursorGrad;
        ctx2d.fillRect(0, 0, cssWidth, cssHeight);
      }

      const { cells, count, livePos, liveState, rowHeight } = system;
      const spriteSize = Math.max(3, rowHeight * 1.42);
      const half = spriteSize * 0.5;

      for (let i = 0; i < count; i++) {
        const a = liveState[i * 2];
        if (a <= 0.004) continue;
        const c = cells[i];
        const col = c.glyph % atlas.cols;
        const row = Math.floor(c.glyph / atlas.cols);
        ctx2d.globalAlpha = clamp(a * (0.45 + 0.55 * Math.pow(c.tone, 0.72)));
        ctx2d.drawImage(
          atlas.canvas,
          col * atlas.cellSize,
          row * atlas.cellSize,
          atlas.cellSize,
          atlas.cellSize,
          livePos[i * 2] - half,
          livePos[i * 2 + 1] - half,
          spriteSize,
          spriteSize,
        );
      }
      ctx2d.globalAlpha = 1;
    };

    const unsubscribe = subscribeFrame((now, dt) => {
      if (!system) return;
      const motionOff = reduced || reducedMotion();
      if (motionOff && staticRendered) return;

      const elapsed = motionOff ? ASSEMBLY_TOTAL_SECONDS : (now - start) / 1000;
      stepSimulation(elapsed, dt, motionOff);

      if (useWebGL) {
        renderWebGL(elapsed, motionOff);
      } else {
        renderFallback2D(elapsed, motionOff);
      }

      if (motionOff) staticRendered = true;
      if (elapsed >= ASSEMBLY_TOTAL_SECONDS && !completeCalled) {
        completeCalled = true;
        callbacks.current.onComplete?.();
      }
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
      if (gl) {
        if (bgProg) gl.deleteProgram(bgProg);
        if (pProg) gl.deleteProgram(pProg);
        if (quadBuf) gl.deleteBuffer(quadBuf);
        if (posBuf) gl.deleteBuffer(posBuf);
        if (stateBuf) gl.deleteBuffer(stateBuf);
        if (staticBuf) gl.deleteBuffer(staticBuf);
        if (atlasTex) gl.deleteTexture(atlasTex);
      }
    };
  }, [portrait, compact, interactive, replayKey, reduced, scrollRef]);

  const updatePointer = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current.x = event.clientX - rect.left;
    pointer.current.y = event.clientY - rect.top;
    pointer.current.active = true;
  }, []);
  const press = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      updatePointer(event);
      pointer.current.isDown = true;
    },
    [updatePointer],
  );
  const release = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    pointer.current.isDown = false;
    if (event.pointerType !== 'mouse') pointer.current.active = false;
  }, []);
  const leave = useCallback(() => {
    if (interactive ?? (!compact && !reduced)) return;
    pointer.current.active = false;
    pointer.current.isDown = false;
  }, [interactive, compact, reduced]);

  return (
    <div ref={host} className={`dust-portrait ${className}`} aria-label="Interactive animated portrait">
      {!portrait && !error && <div className="portrait-loading">gathering the portrait</div>}
      {error && <div className="portrait-error">Could not isolate the subject. Try another clear portrait photo.</div>}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        onPointerMove={updatePointer}
        onPointerDown={press}
        onPointerUp={release}
        onPointerCancel={release}
        onPointerLeave={leave}
      />
    </div>
  );
}
