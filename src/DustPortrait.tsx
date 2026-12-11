import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { subscribeFrame } from './animationLoop';
import { readPortraitPixels, type FaceMotionData } from './portraitSegmentation';

type PortraitPixels = { image: ImageData; face?: FaceMotionData };

type PixelSystem = {
  count: number;
  pixelSize: number;
  cellStep: number;
  // Static rest & metadata arrays
  tx: Float32Array;
  ty: Float32Array;
  startX: Float32Array;
  startY: Float32Array;
  tone: Float32Array;
  alpha: Float32Array;
  arrival: Float32Array;
  seed: Float32Array;
  face: Float32Array;
  hair: Float32Array;
  body: Float32Array;
  iris: Float32Array;
  // Live physics SoA buffers
  px: Float32Array;
  py: Float32Array;
  vx: Float32Array;
  vy: Float32Array;
  excite: Float32Array;
  livePos: Float32Array;
};

type PointerState = {
  x: number;
  y: number;
  prevX: number;
  prevY: number;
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

const FLIGHT_SECONDS = 3.8;
const SETTLE_SPAN = 0.75;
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

function buildPixelSystem(
  source: ImageData,
  face: FaceMotionData | undefined,
  draw: { x: number; y: number; width: number; height: number },
  mobile: boolean,
): PixelSystem {
  const baseStep = mobile ? 3.5 : 3.2;
  let columns = Math.max(8, Math.floor(draw.width / baseStep));
  let rows = Math.max(8, Math.floor(draw.height / baseStep));
  const maxCells = mobile ? 5600 : 11800;
  if (columns * rows > maxCells) {
    const scale = Math.sqrt((columns * rows) / maxCells);
    columns = Math.max(8, Math.floor(columns / scale));
    rows = Math.max(8, Math.floor(rows / scale));
  }

  const cellStep = Math.min(draw.width / columns, draw.height / rows);
  // Crisp individual square pixels with a subtle micro-gap so pixels read distinctly
  const pixelSize = Math.max(2.0, cellStep * 0.84);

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

  const bounds = face?.bounds;
  const faceH = bounds ? Math.max(0.08, bounds.bottom - bounds.top) : 0.3;
  const faceW = bounds ? Math.max(0.08, bounds.right - bounds.left) : 0.26;
  const fx = bounds ? (bounds.left + bounds.right) / 2 : 0.5;
  const fy = bounds ? (bounds.top + bounds.bottom) / 2 : 0.24;
  const eyes = face?.irises || [];

  const maxTotal = rows * columns;
  const txArr = new Float32Array(maxTotal);
  const tyArr = new Float32Array(maxTotal);
  const startXArr = new Float32Array(maxTotal);
  const startYArr = new Float32Array(maxTotal);
  const toneArr = new Float32Array(maxTotal);
  const alphaArr = new Float32Array(maxTotal);
  const arrivalArr = new Float32Array(maxTotal);
  const seedArr = new Float32Array(maxTotal);
  const faceArr = new Float32Array(maxTotal);
  const hairArr = new Float32Array(maxTotal);
  const bodyArr = new Float32Array(maxTotal);
  const irisArr = new Float32Array(maxTotal);

  let count = 0;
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
      const left = readLuma(data, (sy * width + Math.max(0, sx - 2)) * 4);
      const right = readLuma(data, (sy * width + Math.min(width - 1, sx + 2)) * 4);
      const up = readLuma(data, (Math.max(0, sy - 2) * width + sx) * 4);
      const down = readLuma(data, (Math.min(height - 1, sy + 2) * width + sx) * 4);
      const edge = clamp((Math.abs(right - left) + Math.abs(down - up)) * 1.65);
      const normalized = clamp((raw - low) / (high - low));
      const tone = clamp(Math.pow(normalized, 0.76) + edge * 0.13);

      const faceDx = (nx - fx) / (faceW * 0.62);
      const faceDy = (ny - fy) / (faceH * 0.64);
      const faceWeight = Math.exp(-(faceDx * faceDx + faceDy * faceDy) * 0.85);

      const chinY = fy + faceH * 0.42;
      const headMask = 1 - smooth(chinY - faceH * 0.12, chinY + faceH * 0.48, ny);
      const hairWeight = clamp(headMask * (1 - faceWeight * 0.92));
      const bodyWeight = smooth(fy + faceH * 0.08, fy + faceH * 0.68, ny) * (1 - faceWeight * 0.85);

      let order: number;
      if (faceWeight > 0.45) {
        order = 0.02 + clamp((ny - (fy - faceH * 0.5)) / faceH) * 0.09 + hash(row * columns + col) * 0.06;
      } else if (headMask > 0.45) {
        order = 0.12 + hash(row * columns + col + 93) * 0.14;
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

      const targetX = draw.x + ((col + 0.5) * draw.width) / columns;
      const targetY = draw.y + ((row + 0.5) * draw.height) / rows;
      const angle = hash(row * columns + col + 331) * Math.PI * 2;
      const radius = (0.3 + hash(row * columns + col + 599) * 0.85) * Math.min(draw.width, draw.height) * 0.46;

      txArr[count] = targetX;
      tyArr[count] = targetY;
      startXArr[count] = targetX + Math.cos(angle) * radius;
      startYArr[count] = targetY + Math.sin(angle) * radius;
      toneArr[count] = tone;
      alphaArr[count] = clamp(alpha * (0.36 + 0.64 * Math.pow(tone, 0.58)) + faceWeight * 0.08 + iris * 0.08);
      arrivalArr[count] = order;
      seedArr[count] = hash(row * columns + col + 11);
      faceArr[count] = clamp(faceWeight);
      hairArr[count] = clamp(hairWeight);
      bodyArr[count] = clamp(bodyWeight);
      irisArr[count] = clamp(iris);
      count++;
    }
  }

  const tx = txArr.slice(0, count);
  const ty = tyArr.slice(0, count);
  const startX = startXArr.slice(0, count);
  const startY = startYArr.slice(0, count);
  const px = new Float32Array(startX);
  const py = new Float32Array(startY);
  const vx = new Float32Array(count);
  const vy = new Float32Array(count);
  const excite = new Float32Array(count);
  const livePos = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    livePos[i * 2] = px[i];
    livePos[i * 2 + 1] = py[i];
  }

  return {
    count,
    pixelSize,
    cellStep,
    tx,
    ty,
    startX,
    startY,
    tone: toneArr.slice(0, count),
    alpha: alphaArr.slice(0, count),
    arrival: arrivalArr.slice(0, count),
    seed: seedArr.slice(0, count),
    face: faceArr.slice(0, count),
    hair: hairArr.slice(0, count),
    body: bodyArr.slice(0, count),
    iris: irisArr.slice(0, count),
    px,
    py,
    vx,
    vy,
    excite,
    livePos,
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
  float core = 1.0 - smoothstep(0.0, 1.0, coreDist);
  core = core * core * u_openingGlow;

  float cursorDist = length(pos - u_cursor) / 145.0;
  float cursorHalo = 1.0 - smoothstep(0.0, 1.0, cursorDist);
  cursorHalo = cursorHalo * cursorHalo * 0.14 * u_presence;

  vec3 gold = vec3(0.965, 0.769, 0.325);
  gl_FragColor = vec4(gold * (core + cursorHalo), 1.0);
}
`;

const PIXEL_VERT = `
precision highp float;
attribute vec2 a_pos;
attribute vec4 a_style;   // tone, alpha, face, excite

uniform vec2 u_resolution;
uniform float u_pointSize;

varying float v_tone;
varying float v_alpha;
varying float v_face;
varying float v_excite;

void main() {
  v_tone = a_style.x;
  v_alpha = a_style.y;
  v_face = a_style.z;
  v_excite = a_style.w;

  vec2 clip = (a_pos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = u_pointSize * (1.0 + v_excite * 0.16);
}
`;

const PIXEL_FRAG = `
precision mediump float;
varying float v_tone;
varying float v_alpha;
varying float v_face;
varying float v_excite;

void main() {
  if (v_alpha <= 0.004) discard;
  vec2 d = abs(gl_PointCoord - 0.5);
  float box = max(d.x, d.y);
  float edge = 1.0 - smoothstep(0.45, 0.5, box);
  float outAlpha = v_alpha * edge;
  if (outAlpha <= 0.004) discard;

  float luma = clamp(0.48 + 0.52 * pow(v_tone, 0.68) + v_face * 0.07 + v_excite * 0.14, 0.0, 1.0);
  vec3 ivory = vec3(1.0, 0.968, 0.91);
  vec3 gold = vec3(0.965, 0.769, 0.325);
  vec3 color = mix(ivory, gold, clamp(v_excite * 0.72, 0.0, 0.72)) * luma;
  gl_FragColor = vec4(color, outAlpha);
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
    prevX: -10000,
    prevY: -10000,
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

    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, powerPreference: 'high-performance' });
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
    let styleBuf: WebGLBuffer | null = null;

    if (gl) {
      bgProg = linkProgram(gl, BG_VERT, BG_FRAG);
      pProg = linkProgram(gl, PIXEL_VERT, PIXEL_FRAG);
      if (bgProg && pProg) {
        quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        posBuf = gl.createBuffer();
        styleBuf = gl.createBuffer();
      }
    }

    const useWebGL = Boolean(gl && bgProg && pProg && quadBuf && posBuf && styleBuf);

    const start = performance.now();
    let startCalled = false;
    let completeCalled = false;
    let system: PixelSystem | undefined;
    let styleArray = new Float32Array(0);

    let gazeX = 0;
    let gazeY = 0;
    let smoothScroll = 0;
    let cursorX = 0;
    let cursorY = 0;
    let cursorPresence = 0;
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
      bursts.push({ x, y, strength: 1.0 * scale, radius });
      if (bursts.length > 4) bursts.shift();
    };

    const trackWindowPointer = interactive ?? (!compact && !reduced);
    const updatePointerFromClient = (clientX: number, clientY: number, snapCursor = false) => {
      const rect = canvas.getBoundingClientRect();
      const inside =
        clientX >= rect.left - 32 &&
        clientX <= rect.right + 32 &&
        clientY >= rect.top - 32 &&
        clientY <= rect.bottom + 32;
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const p = pointer.current;
      if (snapCursor || !p.active) {
        p.prevX = localX;
        p.prevY = localY;
        p.vx = 0;
        p.vy = 0;
        cursorX = localX;
        cursorY = localY;
      } else {
        p.prevX = p.x;
        p.prevY = p.y;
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
      centerY = cssHeight * 0.5;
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
      const maxWidthRatio = compact ? 0.62 : mobile ? 0.66 : 0.52;
      const maxHeightRatio = compact ? 0.74 : 0.84;
      const targetH = Math.min(cssHeight * maxHeightRatio, (cssWidth * maxWidthRatio) / aspect);
      const targetW = targetH * aspect;
      const draw = { x: (cssWidth - targetW) / 2, y: (cssHeight - targetH) / 2, width: targetW, height: targetH };

      system = buildPixelSystem(portrait.image, portrait.face, draw, mobile);
      styleArray = new Float32Array(system.count * 4);

      if (useWebGL && gl) {
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, system.livePos, gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
        gl.bufferData(gl.ARRAY_BUFFER, styleArray, gl.DYNAMIC_DRAW);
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
        tone,
        alpha,
        arrival,
        seed,
        face,
        hair,
        body,
        iris,
        px,
        py,
        vx,
        vy,
        excite,
        livePos,
      } = system;

      const targetScroll = motionOff ? 0 : clamp(scrollRef?.current ?? 0, 0, 1);
      smoothScroll += (targetScroll - smoothScroll) * (1 - Math.exp(-stepDt * 9));

      const p = pointer.current;
      const targetPresence = !motionOff && p.active ? 1 : 0;
      cursorPresence += (targetPresence - cursorPresence) * (1 - Math.exp(-stepDt * (p.active ? 18 : 4)));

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

      const targetGazeX = !motionOff && p.active ? clamp((cursorX - centerX) / Math.max(1, cssWidth * 0.5), -1, 1) : 0;
      const targetGazeY = !motionOff && p.active ? clamp((cursorY - centerY) / Math.max(1, cssHeight * 0.5), -1, 1) : 0;
      const gazeLerp = 1 - Math.exp(-stepDt * 7.5);
      gazeX += (targetGazeX - gazeX) * gazeLerp;
      gazeY += (targetGazeY - gazeY) * gazeLerp;

      const activeBursts = !motionOff ? bursts.splice(0, bursts.length) : [];

      const mobile = cssWidth < 600;
      const cursorRadius = Math.max(72, Math.min(130, Math.min(cssWidth, cssHeight) * (mobile ? 0.22 : 0.19)));
      const cursorRadiusSq = cursorRadius * cursorRadius;
      const maxOffset = mobile ? 92 : 128;
      const settled = elapsed >= ASSEMBLY_TOTAL_SECONDS;

      // Single pass updating per-pixel position, velocity, target reconstruction, cursor scatter, and click bursts
      for (let i = 0; i < count; i++) {
        const tX = tx[i];
        const tY = ty[i];
        const f = face[i];
        const h = hair[i];
        const b = body[i];
        const ir = iris[i];
        const s = seed[i];

        // Target rest coordinates (subtle organic life + scroll depth)
        let restX = tX;
        let restY = tY;
        if (!motionOff) {
          const breathe = b * Math.sin(elapsed * 0.9) * 0.55;
          const hairWave =
            h * (Math.sin(elapsed * 0.8 + tY * 0.025 + tX * 0.012) * 1.1 + Math.sin(elapsed * 0.36 + tX * 0.015) * 0.45);
          restX += breathe + hairWave + gazeX * 1.5 * ir;
          restY += b * Math.cos(elapsed * 0.68) * 0.28 + gazeY * 0.9 * ir;

          if (smoothScroll > 0.0005) {
            const dxC = tX - centerX;
            const dyC = tY - centerY;
            const depth = (1.2 - f * 0.86) * (0.9 + b * 0.32);
            const driftA = s * 6.28318 + smoothScroll * 2.4;
            const shield = 1 - f * 0.84;
            restX += dxC * smoothScroll * 0.22 * depth + Math.cos(driftA) * shield * smoothScroll * 5.0;
            restY += dyC * smoothScroll * 0.16 * depth - smoothScroll * 12 * (depth - 0.5) + Math.sin(driftA * 1.15) * shield * smoothScroll * 4.0;
          }
        }

        const revealAt = arrival[i] * FLIGHT_SECONDS;
        const travel = motionOff ? 1 : clamp((elapsed - revealAt) / SETTLE_SPAN);
        const reveal = settled || motionOff ? 1 : smooth(0, 1, travel);

        if (motionOff) {
          px[i] = restX;
          py[i] = restY;
          vx[i] = 0;
          vy[i] = 0;
          excite[i] = 0;
        } else if (travel <= 0) {
          px[i] = startX[i];
          py[i] = startY[i];
          vx[i] = 0;
          vy[i] = 0;
          excite[i] = 0;
        } else if (!settled && travel < 0.92) {
          const flight = 1 - reveal;
          const arcX = 0.75 + 0.18 * Math.sin(elapsed * 1.8 + s * 9);
          px[i] = restX + (startX[i] - tX) * flight * arcX;
          py[i] = restY + (startY[i] - tY) * flight + Math.sin(elapsed * 2.2 + s * 15) * flight * 2.5;
          vx[i] = 0;
          vy[i] = 0;
          excite[i] = flight * 0.55;
        } else {
          let x = px[i];
          let y = py[i];
          let curVx = vx[i];
          let curVy = vy[i];

          // 1. Damped spring pulling this pixel smoothly back to reconstruct the portrait
          const stiffness = 20 + f * 12;
          const damping = 5.4 + f * 1.4;
          let ax = (restX - x) * stiffness - curVx * damping;
          let ay = (restY - y) * stiffness - curVy * damping;

          // 2. Continuous cursor / finger physical repulsion + cursor wake momentum
          if (cursorPresence > 0.01) {
            const dx = x - cursorX;
            const dy = y - cursorY;
            const distSq = dx * dx + dy * dy;
            if (distSq < cursorRadiusSq) {
              const dist = Math.sqrt(distSq);
              const prox = 1 - dist / cursorRadius;
              const falloff = prox * prox * cursorPresence;
              const dirAngle = (dist > 0.5 ? Math.atan2(dy, dx) : s * Math.PI * 2) + (s - 0.5) * 0.55;
              const scatterSpeed = (0.72 + s * 0.58) * (f > 0.4 ? 1 - f * 0.28 : 1.0);
              const pressBoost = p.isDown ? 1.45 : 1.0;
              const pushForce = 1850 * falloff * scatterSpeed * pressBoost;
              ax += Math.cos(dirAngle) * pushForce + p.vx * falloff * 1.35 * scatterSpeed;
              ay += Math.sin(dirAngle) * pushForce + p.vy * falloff * 1.35 * scatterSpeed;
            }
          }

          // 3. Click / tap explosion impulse
          for (let bi = 0; bi < activeBursts.length; bi++) {
            const burst = activeBursts[bi];
            const dx = x - burst.x;
            const dy = y - burst.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < burst.radius * burst.radius) {
              const dist = Math.sqrt(distSq);
              const prox = 1 - dist / burst.radius;
              const wave = (0.4 + 0.6 * prox * prox) * burst.strength;
              const scatterAngle = (dist > 0.5 ? Math.atan2(dy, dx) : s * Math.PI * 2) + (s - 0.5) * 0.72;
              const impulse = (340 + s * 280) * wave * (f > 0.45 ? 0.78 : 1.08);
              curVx += Math.cos(scatterAngle) * impulse;
              curVy += Math.sin(scatterAngle) * impulse;
            }
          }

          curVx += ax * stepDt;
          curVy += ay * stepDt;
          x += curVx * stepDt;
          y += curVy * stepDt;

          // Soft outer leash keeps displaced pixels clearly visible around the silhouette without losing form
          const offX = x - restX;
          const offY = y - restY;
          const offDist = Math.hypot(offX, offY);
          const localCap = maxOffset * (1 - f * 0.36);
          if (offDist > localCap) {
            const scale = localCap / offDist;
            x = restX + offX * scale;
            y = restY + offY * scale;
            curVx *= 0.65;
            curVy *= 0.65;
          }

          px[i] = x;
          py[i] = y;
          vx[i] = curVx;
          vy[i] = curVy;
          const speed = Math.hypot(curVx, curVy);
          excite[i] = clamp(offDist / 36 + speed / 260);
        }

        livePos[i * 2] = px[i];
        livePos[i * 2 + 1] = py[i];

        const shimmer = motionOff ? 1 : 0.94 + 0.06 * Math.sin(elapsed * 1.6 + s * 26);
        const scrollFade = 1 - smoothScroll * 0.06 * b;
        const idx4 = i * 4;
        styleArray[idx4] = tone[i];
        styleArray[idx4 + 1] = travel <= 0 ? 0 : clamp(alpha[i] * reveal * shimmer * scrollFade);
        styleArray[idx4 + 2] = f;
        styleArray[idx4 + 3] = excite[i];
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

      const locStyle = gl.getAttribLocation(pProg, 'a_style');
      if (locStyle >= 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, styleArray);
        gl.enableVertexAttribArray(locStyle);
        gl.vertexAttribPointer(locStyle, 4, gl.FLOAT, false, 0, 0);
      }

      gl.uniform2f(gl.getUniformLocation(pProg, 'u_resolution'), cssWidth, cssHeight);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_pointSize'), Math.max(2, system.pixelSize * dpr));

      gl.drawArrays(gl.POINTS, 0, system.count);

      if (locPos >= 0) gl.disableVertexAttribArray(locPos);
      if (locStyle >= 0) gl.disableVertexAttribArray(locStyle);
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
        const cursorGrad = ctx2d.createRadialGradient(cursorX, cursorY, 2, cursorX, cursorY, 145);
        cursorGrad.addColorStop(0, `rgba(246, 196, 83, ${0.14 * cursorPresence})`);
        cursorGrad.addColorStop(1, 'rgba(246, 196, 83, 0)');
        ctx2d.fillStyle = cursorGrad;
        ctx2d.fillRect(0, 0, cssWidth, cssHeight);
      }

      const { count, px, py, pixelSize } = system;
      for (let i = 0; i < count; i++) {
        const idx4 = i * 4;
        const a = styleArray[idx4 + 1];
        if (a <= 0.01) continue;
        const t = styleArray[idx4];
        const f = styleArray[idx4 + 2];
        const ex = styleArray[idx4 + 3];
        const luma = clamp(0.48 + 0.52 * Math.pow(t, 0.68) + f * 0.07 + ex * 0.14);
        const r = Math.round((255 * (1 - ex * 0.035) + 246 * ex * 0.035) * luma);
        const g = Math.round((247 * (1 - ex * 0.3) + 196 * ex * 0.3) * luma);
        const b = Math.round((232 * (1 - ex * 0.65) + 83 * ex * 0.65) * luma);
        const sz = pixelSize * (1 + ex * 0.16);
        const half = sz * 0.5;
        ctx2d.globalAlpha = a;
        ctx2d.fillStyle = `rgb(${r},${g},${b})`;
        ctx2d.fillRect(px[i] - half, py[i] - half, sz, sz);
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
        if (styleBuf) gl.deleteBuffer(styleBuf);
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
