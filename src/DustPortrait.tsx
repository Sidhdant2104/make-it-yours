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
type Pointer = { x: number; y: number; active: boolean; mode: number };
type WakeNode = { x: number; y: number; vx: number; vy: number; strength: number };

const PIXEL_GLYPHS = " .,:;!'`^~-=+*/\\|()[]{}<>ilItfrxvcz0123456789CLJQOUabdeghknopqsuyXZ#%&@$MW";
const FLIGHT_SECONDS = 5.4;
const ASSEMBLY_TOTAL_SECONDS = FLIGHT_SECONDS + 0.78;
const WAKE_COUNT = 8;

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
attribute vec2 a_target;
attribute vec2 a_start;
attribute vec4 a_meta;   // arrival, seed, alpha, tone
attribute vec4 a_flags;  // face, hair, body, iris
attribute float a_glyph;

uniform vec2 u_resolution;
uniform vec2 u_center;
uniform float u_time;
uniform float u_flightSeconds;
uniform float u_totalSeconds;
uniform float u_pointSize;
uniform float u_motionOff;
uniform float u_scroll;
uniform vec2 u_gaze;
uniform vec2 u_cursor;
uniform float u_presence;
uniform float u_pressMode;
uniform vec2 u_lean;
uniform vec4 u_tap;      // x, y, radius, strength
uniform vec4 u_wake[${WAKE_COUNT}];

varying float v_alpha;
varying float v_tone;
varying float v_glyph;
varying float v_faceLift;
varying float v_glow;

float smooth01(float a, float b, float x) {
  float n = clamp((x - a) / (b - a), 0.0, 1.0);
  return n * n * (3.0 - 2.0 * n);
}

void main() {
  float arrival = a_meta.x;
  float seed = a_meta.y;
  float baseAlpha = a_meta.z;
  float tone = a_meta.w;

  float progress = clamp(u_time / u_totalSeconds, 0.0, 1.0);
  float settled = step(u_totalSeconds, u_time);

  float revealAt = arrival * u_flightSeconds;
  float travel = u_motionOff > 0.5 ? 1.0 : clamp((u_time - revealAt) / 0.78, 0.0, 1.0);
  float settle = smooth01(0.0, 1.0, travel);
  float flight = (1.0 - settle) * (1.0 - settled);

  vec2 pos = a_target;
  if (flight > 0.0001) {
    float arcX = 0.72 + 0.18 * sin(u_time * 1.8 + seed * 9.0);
    pos.x += (a_start.x - a_target.x) * flight * arcX;
    pos.y += (a_start.y - a_target.y) * flight + sin(u_time * 2.2 + seed * 15.0) * flight * 3.0;
  }

  float liveFactor = (1.0 - u_motionOff) * max(settled, smooth01(0.72, 0.92, progress));
  if (liveFactor > 0.001) {
    // Spatially coherent organic breathing & hair wave (no per-pixel random noise tearing)
    float breathing = a_flags.z * sin(u_time * 0.85) * 0.52;
    float hairWave = a_flags.y * (
      sin(u_time * 0.78 + a_target.y * 0.024 + a_target.x * 0.012) * 0.95 +
      sin(u_time * 0.34 + a_target.x * 0.016) * 0.4
    );
    pos.x += (breathing + hairWave + u_gaze.x * 1.45 * a_flags.w) * liveFactor;
    pos.y += (a_flags.z * cos(u_time * 0.65) * 0.24 + u_gaze.y * 0.85 * a_flags.w) * liveFactor;

    // Subtle unified posture sway connecting head, neck, and shoulders as one silhouette
    float heightFactor = clamp(1.15 - (a_target.y / max(1.0, u_resolution.y)) * 0.7, 0.35, 1.15);
    pos += u_lean * heightFactor * liveFactor;

    // Smooth coherent scroll expansion with layered depth & preserved facial clarity
    if (u_scroll > 0.0005) {
      vec2 deltaC = a_target - u_center;
      float layerDepth = mix(1.18, 0.34, a_flags.x) * mix(0.88, 1.24, a_flags.z);
      float driftAngle = seed * 6.28318 + u_scroll * 2.4;
      float outerFloat = (1.0 - a_flags.x * 0.85) * smooth01(0.02, 1.0, u_scroll);
      pos.x += deltaC.x * u_scroll * 0.22 * layerDepth + cos(driftAngle) * outerFloat * 5.2;
      pos.y += deltaC.y * u_scroll * 0.16 * layerDepth - u_scroll * 14.0 * (layerDepth - 0.52) + sin(driftAngle * 1.15) * outerFloat * 4.2;
    }

    // Continuous, singularity-free Gaussian force field + coherent wake flow.
    // Smooth transitions across face/hair/body weights keep adjacent pixels locked together.
    float regionDamp = mix(1.0, 0.48, a_flags.x);
    vec2 totalDisp = vec2(0.0);
    float fieldGlow = 0.0;

    if (u_presence > 0.001) {
      vec2 d = pos - u_cursor;
      float dist2 = dot(d, d);
      float sigma = 88.0;
      float g = exp(-dist2 / (2.0 * sigma * sigma));
      float signDir = u_pressMode > 0.5 ? -1.0 : 1.0;

      // Singularity-free gentle ripple: vanishes smoothly to 0 at cursor center so no hole opens
      vec2 ripple = (d / sigma) * g * 8.6 * signDir;
      // Coherent wave crest perpendicular + subtle upward lift
      vec2 swirl = vec2(-d.y, d.x) / sigma * g * 2.4;
      totalDisp += (ripple + swirl) * u_presence;
      fieldGlow = max(fieldGlow, g * u_presence * 0.65);
    }

    if (u_tap.w > 0.002) {
      vec2 td = pos - u_tap.xy;
      float tdist = length(td) + 0.001;
      float ringDelta = tdist - u_tap.z;
      float ringBand = 46.0;
      float ringEnv = exp(-(ringDelta * ringDelta) / (2.0 * ringBand * ringBand)) * u_tap.w;
      vec2 radialDir = td / tdist;
      vec2 tangentDir = vec2(-radialDir.y, radialDir.x);
      totalDisp += (radialDir * 7.5 + tangentDir * 1.6) * ringEnv;
      fieldGlow = max(fieldGlow, ringEnv * 0.9);
    }

    for (int i = 0; i < ${WAKE_COUNT}; i++) {
      vec4 wk = u_wake[i];
      if (wk.w > 0.002) {
        vec2 wd = pos - wk.xy;
        float wdist2 = dot(wd, wd);
        float wsigma = 84.0;
        float wg = exp(-wdist2 / (2.0 * wsigma * wsigma)) * wk.w;
        // Coherent directional silk drag along cursor velocity + gentle ripple
        vec2 flow = wk.zw * 0.013;
        vec2 wakeRipple = (wd / wsigma) * 3.8;
        totalDisp += (flow + wakeRipple) * wg;
      }
    }

    // Smooth displacement threshold prevents stretching or detaching any silhouette region
    float maxDisp = mix(11.0, 5.4, a_flags.x);
    vec2 dampedDisp = totalDisp * regionDamp;
    float dispLen = length(dampedDisp);
    if (dispLen > maxDisp) {
      dampedDisp *= maxDisp / dispLen;
    }
    pos += dampedDisp * liveFactor;
    v_glow = fieldGlow * liveFactor;
  } else {
    v_glow = 0.0;
  }

  float shimmer = u_motionOff > 0.5 ? 1.0 : (0.94 + 0.06 * sin(u_time * 1.65 + seed * 28.0));
  float scrollFade = mix(1.0, 1.0 - u_scroll * 0.08, a_flags.z) * (1.0 + u_scroll * 0.06 * a_flags.x);
  float reveal = mix(settle, 1.0, settled);
  float faceAlphaLift = a_flags.x * 0.09 + a_flags.w * 0.08;

  v_alpha = travel > 0.0 ? clamp((baseAlpha + faceAlphaLift) * shimmer * reveal * scrollFade, 0.0, 1.0) : 0.0;
  v_tone = tone;
  v_glyph = a_glyph;
  v_faceLift = clamp(a_flags.x * 0.7 + a_flags.w * 0.5, 0.0, 1.0);

  vec2 clip = (pos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  gl_PointSize = u_pointSize * (1.0 + u_scroll * 0.09);
}
`;

const PARTICLE_FRAG = `
precision mediump float;
uniform sampler2D u_atlas;
uniform vec2 u_atlasGrid;
varying float v_alpha;
varying float v_tone;
varying float v_glyph;
varying float v_faceLift;
varying float v_glow;

void main() {
  if (v_alpha <= 0.004) discard;
  float col = mod(v_glyph, u_atlasGrid.x);
  float row = floor(v_glyph / u_atlasGrid.x);
  vec2 uv = vec2((col + gl_PointCoord.x) / u_atlasGrid.x, (row + gl_PointCoord.y) / u_atlasGrid.y);
  float glyphAlpha = texture2D(u_atlas, uv).a;
  float outAlpha = glyphAlpha * v_alpha;
  if (outAlpha <= 0.004) discard;
  float luma = clamp(0.50 + 0.50 * pow(v_tone, 0.68) + v_faceLift * 0.07 + v_glow * 0.08, 0.0, 1.0);
  vec3 warmTint = mix(vec3(1.0), vec3(1.0, 0.96, 0.87), clamp(v_glow * 0.75 + v_tone * 0.14, 0.0, 0.45));
  gl_FragColor = vec4(warmTint * luma, outAlpha);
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
  const pointer = useRef<Pointer>({ x: -10000, y: -10000, active: false, mode: 0 });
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

    // Prefer GPU-accelerated WebGL shader rendering; fall back cleanly to Canvas2D glyph sprites if unavailable.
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
    let targetBuf: WebGLBuffer | null = null;
    let startBuf: WebGLBuffer | null = null;
    let metaBuf: WebGLBuffer | null = null;
    let flagsBuf: WebGLBuffer | null = null;
    let glyphBuf: WebGLBuffer | null = null;
    let atlasTex: WebGLTexture | null = null;

    if (gl) {
      bgProg = linkProgram(gl, BG_VERT, BG_FRAG);
      pProg = linkProgram(gl, PARTICLE_VERT, PARTICLE_FRAG);
      if (bgProg && pProg) {
        quadBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

        targetBuf = gl.createBuffer();
        startBuf = gl.createBuffer();
        metaBuf = gl.createBuffer();
        flagsBuf = gl.createBuffer();
        glyphBuf = gl.createBuffer();

        atlasTex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, atlasTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas.canvas);
      }
    }

    const useWebGL = Boolean(gl && bgProg && pProg && quadBuf && targetBuf && atlasTex);

    const start = performance.now();
    let startCalled = false;
    let completeCalled = false;
    let frameData: ReturnType<typeof buildCells> | undefined;
    let cellCount = 0;

    // Damped spring & wake physics state (frame-rate independent via dt)
    let gazeX = 0;
    let gazeY = 0;
    let smoothScroll = 0;
    let cursorX = 0;
    let cursorY = 0;
    let cursorVx = 0;
    let cursorVy = 0;
    let cursorPresence = 0;
    let leanX = 0;
    let leanY = 0;
    let leanVx = 0;
    let leanVy = 0;
    let tapX = 0;
    let tapY = 0;
    let tapRadius = 0;
    let tapStrength = 0;
    let downX = 0;
    let downY = 0;
    let downInside = false;
    let lastWakeX = -9999;
    let lastWakeY = -9999;
    let wakeCursor = 0;
    let wakeTimer = 0;
    const wakeNodes: WakeNode[] = Array.from({ length: WAKE_COUNT }, () => ({ x: 0, y: 0, vx: 0, vy: 0, strength: 0 }));
    const wakeUniform = new Float32Array(WAKE_COUNT * 4);

    let centerX = 0;
    let centerY = 0;
    let cssWidth = 0;
    let cssHeight = 0;
    let dpr = 1;
    let staticRendered = false;

    const triggerTap = (x: number, y: number) => {
      tapX = x;
      tapY = y;
      tapRadius = 6;
      tapStrength = 1;
    };

    const trackWindowPointer = interactive ?? (!compact && !reduced);
    const updateFromClient = (clientX: number, clientY: number) => {
      const rect = canvas.getBoundingClientRect();
      const inside =
        clientX >= rect.left - 48 &&
        clientX <= rect.right + 48 &&
        clientY >= rect.top - 48 &&
        clientY <= rect.bottom + 48;
      pointer.current.x = clientX - rect.left;
      pointer.current.y = clientY - rect.top;
      pointer.current.active = inside;
      return { x: pointer.current.x, y: pointer.current.y, inside };
    };
    const onWindowPointerMove = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      updateFromClient(e.clientX, e.clientY);
    };
    const onWindowPointerDown = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      if (e.target instanceof Element && e.target.closest('button, a, input, textarea, label, select')) return;
      const hit = updateFromClient(e.clientX, e.clientY);
      downX = e.clientX;
      downY = e.clientY;
      downInside = hit.inside;
      if (hit.inside && e.pointerType === 'mouse') {
        pointer.current.mode = 1;
        triggerTap(hit.x, hit.y);
      }
    };
    const onWindowPointerUp = (e: PointerEvent) => {
      if (!trackWindowPointer) return;
      pointer.current.mode = 0;
      if (downInside && e.pointerType !== 'mouse') {
        const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (moved < 14) {
          const hit = updateFromClient(e.clientX, e.clientY);
          triggerTap(hit.x, hit.y);
        }
        pointer.current.active = false;
      }
      downInside = false;
    };
    const onWindowPointerCancel = () => {
      pointer.current.mode = 0;
      pointer.current.active = false;
      downInside = false;
    };
    const onWindowPointerLeave = () => {
      pointer.current.active = false;
      pointer.current.mode = 0;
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
      if (frameData && Math.abs(nextWidth - cssWidth) < 2 && Math.abs(nextHeight - cssHeight) < 2) {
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
      const maxWidthRatio = compact ? 0.6 : mobile ? 0.6 : 0.52;
      const maxHeightRatio = compact ? 0.72 : 0.84;
      const targetH = Math.min(cssHeight * maxHeightRatio, (cssWidth * maxWidthRatio) / aspect);
      const targetW = targetH * aspect;
      const draw = { x: (cssWidth - targetW) / 2, y: (cssHeight - targetH) / 2, width: targetW, height: targetH };
      const fidelityScale = 1.5;
      const cellWidth = (mobile ? 2.25 : 1.85) / fidelityScale;
      frameData = buildCells(portrait.image, portrait.face, draw, cellWidth, mobile);
      cellCount = frameData.cells.length;

      for (const cell of frameData.cells) {
        const densityIndex = Math.round(Math.pow(cell.tone, 0.72) * (glyphs.length - 1));
        const variation = Math.round((hash(cell.seed * 811 + cell.y * 7 + cell.x * 3) - 0.5) * 3);
        cell.glyph = Math.max(0, Math.min(glyphs.length - 1, densityIndex + variation));
      }

      if (useWebGL && gl) {
        const targets = new Float32Array(cellCount * 2);
        const starts = new Float32Array(cellCount * 2);
        const metas = new Float32Array(cellCount * 4);
        const flags = new Float32Array(cellCount * 4);
        const glyphIdx = new Float32Array(cellCount);

        for (let i = 0; i < cellCount; i++) {
          const c = frameData.cells[i];
          targets[i * 2] = c.x;
          targets[i * 2 + 1] = c.y;
          starts[i * 2] = c.startX;
          starts[i * 2 + 1] = c.startY;
          metas[i * 4] = c.arrival;
          metas[i * 4 + 1] = c.seed;
          metas[i * 4 + 2] = c.alpha;
          metas[i * 4 + 3] = c.tone;
          flags[i * 4] = c.face;
          flags[i * 4 + 1] = c.hair;
          flags[i * 4 + 2] = c.body;
          flags[i * 4 + 3] = c.iris;
          glyphIdx[i] = c.glyph;
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, targetBuf);
        gl.bufferData(gl.ARRAY_BUFFER, targets, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, startBuf);
        gl.bufferData(gl.ARRAY_BUFFER, starts, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
        gl.bufferData(gl.ARRAY_BUFFER, metas, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, flagsBuf);
        gl.bufferData(gl.ARRAY_BUFFER, flags, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, glyphBuf);
        gl.bufferData(gl.ARRAY_BUFFER, glyphIdx, gl.STATIC_DRAW);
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

    const stepPhysics = (dt: number, motionOff: boolean) => {
      const targetScroll = motionOff ? 0 : clamp(scrollRef?.current ?? 0, 0, 1);
      const scrollLerp = 1 - Math.exp(-dt * 8.5);
      smoothScroll += (targetScroll - smoothScroll) * scrollLerp;

      const p = pointer.current;
      const targetPresence = !motionOff && p.active ? 1 : 0;
      const presenceRate = p.active ? 10.5 : 2.8; // Quick subtle entrance, gradual natural fade-out
      cursorPresence += (targetPresence - cursorPresence) * (1 - Math.exp(-dt * presenceRate));

      if (!motionOff && p.active) {
        // Critically damped spring tracking cursor position
        const stiffness = 155;
        const damping = 23;
        const ax = (p.x - cursorX) * stiffness - cursorVx * damping;
        const ay = (p.y - cursorY) * stiffness - cursorVy * damping;
        cursorVx += ax * dt;
        cursorVy += ay * dt;
        cursorX += cursorVx * dt;
        cursorY += cursorVy * dt;

        wakeTimer += dt;
        const moved = Math.hypot(cursorX - lastWakeX, cursorY - lastWakeY);
        if (moved > 8 || wakeTimer > 0.036) {
          const w = wakeNodes[wakeCursor];
          w.x = cursorX;
          w.y = cursorY;
          w.vx = clamp(cursorVx, -900, 900);
          w.vy = clamp(cursorVy, -900, 900);
          w.strength = clamp(0.38 + Math.hypot(cursorVx, cursorVy) / 1400, 0.35, 1);
          wakeCursor = (wakeCursor + 1) % WAKE_COUNT;
          lastWakeX = cursorX;
          lastWakeY = cursorY;
          wakeTimer = 0;
        }
      } else {
        cursorVx *= Math.exp(-dt * 8);
        cursorVy *= Math.exp(-dt * 8);
      }

      for (let i = 0; i < WAKE_COUNT; i++) {
        const w = wakeNodes[i];
        w.strength *= Math.exp(-dt * 2.5);
        w.x += w.vx * dt * 0.06;
        w.y += w.vy * dt * 0.06;
        w.vx *= Math.exp(-dt * 4);
        w.vy *= Math.exp(-dt * 4);
        wakeUniform[i * 4] = w.x;
        wakeUniform[i * 4 + 1] = w.y;
        wakeUniform[i * 4 + 2] = w.vx;
        wakeUniform[i * 4 + 3] = w.strength;
      }

      const targetGazeX = !motionOff && p.active ? clamp((cursorX - cssWidth * 0.5) / (cssWidth * 0.5), -1, 1) : 0;
      const targetGazeY = !motionOff && p.active ? clamp((cursorY - cssHeight * 0.5) / (cssHeight * 0.5), -1, 1) : 0;
      const gazeLerp = 1 - Math.exp(-dt * 7.5);
      gazeX += (targetGazeX - gazeX) * gazeLerp;
      gazeY += (targetGazeY - gazeY) * gazeLerp;

      // Smooth unified silhouette lean spring (connects face, head, neck, and shoulders)
      const targetLeanX = !motionOff ? targetGazeX * 3.2 * cursorPresence : 0;
      const targetLeanY = !motionOff ? targetGazeY * 1.8 * cursorPresence : 0;
      const leanStiff = 68;
      const leanDamp = 14;
      leanVx += ((targetLeanX - leanX) * leanStiff - leanVx * leanDamp) * dt;
      leanVy += ((targetLeanY - leanY) * leanStiff - leanVy * leanDamp) * dt;
      leanX += leanVx * dt;
      leanY += leanVy * dt;

      if (tapStrength > 0.001) {
        tapRadius += dt * 210;
        tapStrength *= Math.exp(-dt * 2.5);
        if (tapStrength < 0.002) tapStrength = 0;
      }
    };

    const renderWebGL = (elapsed: number, motionOff: boolean) => {
      if (!gl || !bgProg || !pProg || !frameData) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const progress = clamp(elapsed / ASSEMBLY_TOTAL_SECONDS);
      const openingGlow = motionOff ? 0.025 : (1 - smooth(0.45, 0.95, progress)) * 0.13 + 0.03;

      // Pass 1: Background ambient golden core + soft cursor light field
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

      // Pass 2: Precomputed ASCII glyph particles on GPU
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(pProg);

      const bindAttr = (buf: WebGLBuffer | null, name: string, size: number) => {
        const loc = gl.getAttribLocation(pProg!, name);
        if (loc < 0 || !buf) return -1;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
        return loc;
      };

      const locTarget = bindAttr(targetBuf, 'a_target', 2);
      const locStart = bindAttr(startBuf, 'a_start', 2);
      const locMeta = bindAttr(metaBuf, 'a_meta', 4);
      const locFlags = bindAttr(flagsBuf, 'a_flags', 4);
      const locGlyph = bindAttr(glyphBuf, 'a_glyph', 1);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, atlasTex);
      gl.uniform1i(gl.getUniformLocation(pProg, 'u_atlas'), 0);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_atlasGrid'), atlas.cols, atlas.rows);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_resolution'), cssWidth, cssHeight);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_center'), centerX, centerY);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_time'), elapsed);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_flightSeconds'), FLIGHT_SECONDS);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_totalSeconds'), ASSEMBLY_TOTAL_SECONDS);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_pointSize'), Math.max(3, frameData.rowHeight * 1.42 * dpr));
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_motionOff'), motionOff ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_scroll'), smoothScroll);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_gaze'), gazeX, gazeY);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_cursor'), cursorX, cursorY);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_presence'), cursorPresence);
      gl.uniform1f(gl.getUniformLocation(pProg, 'u_pressMode'), pointer.current.mode === 1 ? 1 : 0);
      gl.uniform2f(gl.getUniformLocation(pProg, 'u_lean'), leanX, leanY);
      gl.uniform4f(gl.getUniformLocation(pProg, 'u_tap'), tapX, tapY, tapRadius, tapStrength);
      gl.uniform4fv(gl.getUniformLocation(pProg, 'u_wake[0]'), wakeUniform);

      gl.drawArrays(gl.POINTS, 0, cellCount);

      if (locTarget >= 0) gl.disableVertexAttribArray(locTarget);
      if (locStart >= 0) gl.disableVertexAttribArray(locStart);
      if (locMeta >= 0) gl.disableVertexAttribArray(locMeta);
      if (locFlags >= 0) gl.disableVertexAttribArray(locFlags);
      if (locGlyph >= 0) gl.disableVertexAttribArray(locGlyph);
    };

    const renderFallback2D = (elapsed: number, motionOff: boolean) => {
      if (!ctx2d || !frameData) return;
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

      const { cells, rowHeight: cellH } = frameData;
      const settled = elapsed >= ASSEMBLY_TOTAL_SECONDS;
      const liveFactor = motionOff ? 0 : Math.max(settled ? 1 : 0, smooth(0.72, 0.92, progress));
      const spriteSize = Math.max(3, cellH * 1.42 * (1 + smoothScroll * 0.09));
      const half = spriteSize * 0.5;
      const outerFloat = !motionOff && smoothScroll > 0.02 ? smooth(0.02, 1, smoothScroll) : 0;

      for (const cell of cells) {
        let reveal = 1;
        let x = cell.x;
        let y = cell.y;
        if (!settled && !motionOff) {
          const travel = clamp((elapsed - cell.arrival * FLIGHT_SECONDS) / 0.78);
          if (travel <= 0) continue;
          const settle = smooth(0, 1, travel);
          const flight = 1 - settle;
          x += (cell.startX - cell.x) * flight * (0.72 + 0.18 * Math.sin(elapsed * 1.8 + cell.seed * 9));
          y += (cell.startY - cell.y) * flight;
          reveal = settle;
        }

        if (liveFactor > 0.001) {
          const breathing = cell.body * Math.sin(elapsed * 0.85) * 0.52;
          const hairWave =
            cell.hair *
            (Math.sin(elapsed * 0.78 + cell.y * 0.024 + cell.x * 0.012) * 0.95 +
              Math.sin(elapsed * 0.34 + cell.x * 0.016) * 0.4);
          const heightFactor = clamp(1.15 - (cell.y / Math.max(1, cssHeight)) * 0.7, 0.35, 1.15);
          x += (breathing + hairWave + gazeX * 1.45 * cell.iris + leanX * heightFactor) * liveFactor;
          y += (cell.body * Math.cos(elapsed * 0.65) * 0.24 + gazeY * 0.85 * cell.iris + leanY * heightFactor) * liveFactor;

          if (smoothScroll > 0.0005) {
            const dxC = cell.x - centerX;
            const dyC = cell.y - centerY;
            const layerDepth = (1.18 + (0.34 - 1.18) * cell.face) * (0.88 + (1.24 - 0.88) * cell.body);
            const driftAngle = cell.seed * 6.28318 + smoothScroll * 2.4;
            const faceShield = 1 - cell.face * 0.85;
            x += dxC * smoothScroll * 0.22 * layerDepth + Math.cos(driftAngle) * outerFloat * faceShield * 5.2;
            y += dyC * smoothScroll * 0.16 * layerDepth - smoothScroll * 14 * (layerDepth - 0.52) + Math.sin(driftAngle * 1.15) * outerFloat * faceShield * 4.2;
          }

          let dispX = 0;
          let dispY = 0;
          if (cursorPresence > 0.001) {
            const dx = x - cursorX;
            const dy = y - cursorY;
            const dist2 = dx * dx + dy * dy;
            const sigma = 88;
            if (dist2 < sigma * sigma * 6) {
              const g = Math.exp(-dist2 / (2 * sigma * sigma)) * cursorPresence;
              const signDir = pointer.current.mode === 1 ? -1 : 1;
              dispX += (dx / sigma) * g * 8.6 * signDir + (-dy / sigma) * g * 2.4;
              dispY += (dy / sigma) * g * 8.6 * signDir + (dx / sigma) * g * 2.4;
            }
          }
          if (tapStrength > 0.002) {
            const tx = x - tapX;
            const ty = y - tapY;
            const td = Math.hypot(tx, ty) + 0.001;
            const ringDelta = td - tapRadius;
            if (Math.abs(ringDelta) < 120) {
              const ringEnv = Math.exp(-(ringDelta * ringDelta) / (2 * 46 * 46)) * tapStrength;
              dispX += (tx / td) * 7.5 * ringEnv;
              dispY += (ty / td) * 7.5 * ringEnv;
            }
          }
          const regionDamp = 1 - cell.face * 0.52;
          const maxDisp = 11 - cell.face * 5.6;
          dispX *= regionDamp;
          dispY *= regionDamp;
          const dLen = Math.hypot(dispX, dispY);
          if (dLen > maxDisp) {
            dispX *= maxDisp / dLen;
            dispY *= maxDisp / dLen;
          }
          x += dispX * liveFactor;
          y += dispY * liveFactor;
        }

        const shimmer = motionOff ? 1 : 0.94 + 0.06 * Math.sin(elapsed * 1.65 + cell.seed * 28);
        const scrollFade = (1 - smoothScroll * 0.08 * cell.body) * (1 + smoothScroll * 0.06 * cell.face);
        const faceAlphaLift = cell.face * 0.09 + cell.iris * 0.08;
        const col = cell.glyph % atlas.cols;
        const row = Math.floor(cell.glyph / atlas.cols);
        ctx2d.globalAlpha = clamp((cell.alpha + faceAlphaLift) * shimmer * reveal * scrollFade * (0.5 + 0.5 * Math.pow(cell.tone, 0.68)));
        ctx2d.drawImage(
          atlas.canvas,
          col * atlas.cellSize,
          row * atlas.cellSize,
          atlas.cellSize,
          atlas.cellSize,
          x - half,
          y - half,
          spriteSize,
          spriteSize,
        );
      }
      ctx2d.globalAlpha = 1;
    };

    const unsubscribe = subscribeFrame((now, dt) => {
      if (!frameData) return;
      const motionOff = reduced || reducedMotion();
      if (motionOff && staticRendered) return;

      const elapsed = motionOff ? ASSEMBLY_TOTAL_SECONDS : (now - start) / 1000;
      stepPhysics(dt, motionOff);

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
        if (targetBuf) gl.deleteBuffer(targetBuf);
        if (startBuf) gl.deleteBuffer(startBuf);
        if (metaBuf) gl.deleteBuffer(metaBuf);
        if (flagsBuf) gl.deleteBuffer(flagsBuf);
        if (glyphBuf) gl.deleteBuffer(glyphBuf);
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
      if (event.pointerType === 'mouse') {
        pointer.current.mode = 1;
      }
    },
    [updatePointer],
  );
  const release = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    pointer.current.mode = 0;
    if (event.pointerType !== 'mouse') pointer.current.active = false;
  }, []);
  const leave = useCallback(() => {
    if (interactive ?? (!compact && !reduced)) return;
    pointer.current.active = false;
    pointer.current.mode = 0;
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
