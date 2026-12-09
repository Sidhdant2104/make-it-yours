import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { readPortraitPixels, type FaceMotionData } from './portraitSegmentation';

type PortraitData = { pixels: ImageData; width: number; height: number; bodySource: ImageData; bodyWidth: number; bodyHeight: number; bodyPixels: ImageData; faceMotion?: FaceMotionData; faceStats: RegionStats; bodyStats: RegionStats; cutoutUrl?: string; bodyOriginalUrl?: string; bodyContrastUrl?: string };
type PointLayer = 'portrait' | 'ambient';
type BuiltLayer = { geometry: THREE.BufferGeometry; sampleMapUrl?: string; pointCount: number };
type RegionStats = { opaquePixels: number; maskCoverage: number; mean: number; p50: number; p90: number };
export type PortraitSettings = { intensity:number; size:number; speed:number; brightness:number; sensitivity:number };
const defaultSettings:PortraitSettings={intensity:1,size:1,speed:1,brightness:1,sensitivity:1};
const ASSEMBLY_SECONDS = 10.2;
const REVEAL_SECONDS = 11.15;
const ASCII_CHARS = ' .:-=+*#%@';
let asciiAtlas: THREE.CanvasTexture | undefined;

function getAsciiAtlas() {
  if (asciiAtlas) return asciiAtlas;
  const cellW = 32, cellH = 48;
  const canvas = document.createElement('canvas');
  canvas.width = cellW * ASCII_CHARS.length; canvas.height = cellH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create the ASCII character atlas.');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff'; ctx.font = '44px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let i = 1; i < ASCII_CHARS.length; i++) ctx.fillText(ASCII_CHARS[i], i * cellW + cellW / 2, cellH / 2 + 1);
  asciiAtlas = new THREE.CanvasTexture(canvas);
  asciiAtlas.minFilter = THREE.LinearFilter; asciiAtlas.magFilter = THREE.LinearFilter;
  asciiAtlas.generateMipmaps = false; asciiAtlas.needsUpdate = true;
  return asciiAtlas;
}

const vertexShader = `
 uniform float uTime; uniform float uProgress; uniform float uPixelRatio; uniform float uBrightness; uniform float uSensitivity; uniform vec2 uPointer; uniform vec2 uViewport; uniform float uPointerActive; uniform float uPointerMode; uniform float uPointerRadius; uniform float uRippleAge; uniform float uRippleStrength; uniform float uMotionEnabled;
 attribute vec3 aTarget; attribute vec4 aColor; attribute vec3 aArc; attribute float aSeed; attribute float aSize; attribute vec2 aRegion; attribute float aOpacity; attribute float aOrder; attribute vec2 aTiming; attribute float aAmbient; attribute vec2 aMotionMask;
 varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vFace; varying float vBody; varying float vOpacity; varying float vAssembleGlow; varying float vRipple; varying float vTrail; varying vec2 vTrailDirection; varying float vGlyphIndex;
 void main(){
   const float PI=3.14159265359;
   float delay=mix(.012,.62,aOrder)+aTiming.x*.075;
   float phase=clamp((uProgress*(.96+aTiming.x*.08)-delay)/max(.12,1.0-delay),0.0,1.0);
   float eased=phase*phase*(3.0-2.0*phase);
   vec3 travel=aTarget-position;
   vec3 p=mix(position,aTarget,eased);
   float curve=sin(PI*phase)*(1.0-phase);
   p+=aArc*curve;
   float flow=sin(PI*phase)*(1.0-phase);
   float swirlSign=step(.5,aSeed)*2.0-1.0;
   p.xy+=vec2(-travel.y,travel.x)*flow*(.035+.055*aTiming.x)*swirlSign;
   float eddyAngle=uTime*.42+aSeed*6.28318;
   vec2 eddy=vec2(cos(eddyAngle),sin(eddyAngle))*flow*3.2*(1.0-aAmbient);
   p.xy+=eddy;
   float overshoot=exp(-pow((phase-.855)/.078,2.0))*(.6+aTiming.y*3.5)*(1.0-phase);
   p+=normalize(travel+vec3(.0001))*overshoot;
   float settled=smoothstep(.72,1.0,phase)*uMotionEnabled;
   p.xy+=vec2(sin(uTime*.34+aSeed*42.0),cos(uTime*.31+aSeed*37.0))*(.42*settled*aAmbient);
   float aFace=aRegion.x; float aBody=aRegion.y;
   p.y+=sin(uTime*.58)*.24*aBody*settled;
   p.xy+=vec2(sin(uTime*.22+aSeed*4.0),cos(uTime*.19+aSeed*5.0))*.08*aFace*settled;
   // Source-normalized eye and hair masks provide subtle, independent motion.
   vec2 gaze=vec2(clamp(uPointer.x/max(1.0,uViewport.x*.5),-1.0,1.0),clamp(uPointer.y/max(1.0,uViewport.y*.5),-1.0,1.0));
   p.xy+=gaze*vec2(2.2,1.25)*aMotionMask.x*uPointerActive*settled;
   float hairWave=sin(uTime*.38+aTarget.y*.035+aSeed*2.4)*.58*aMotionMask.y*settled;
   p.x+=hairWave;
   p.y+=cos(uTime*.29+aTarget.x*.018+aSeed*1.7)*.24*aMotionMask.y*settled;
   // Interaction is an additive, local offset from the immutable image target.
   // It never changes target geometry or the portrait's global scale.
   vec2 delta=aTarget.xy-uPointer; float dist=max(length(delta),.001); vec2 direction=delta/dist;
   float field=(1.0-smoothstep(uPointerRadius*.18,uPointerRadius,dist))*uPointerActive*uSensitivity*uMotionEnabled*(1.0-aMotionMask.x*.88);
   float repel=(1.0-uPointerMode)*4.2*field;
   float attract=uPointerMode*dist*.018*field;
   float swirl=sin(uTime*1.8+aSeed*4.0)*.38*field;
   p.xy+=direction*(repel-attract)+vec2(-direction.y,direction.x)*swirl;
   float waveRadius=max(0.0,uRippleAge)*118.0;
   float wave=exp(-pow((dist-waveRadius)/6.5,2.0))*exp(-max(0.0,uRippleAge)*1.9)*uRippleStrength*uMotionEnabled;
   p.xy+=direction*wave*.85;
   vec4 mv=modelViewMatrix*vec4(p,1.0); gl_Position=projectionMatrix*mv;
   float sparkle=.82+.18*sin(uTime*2.1+aSeed*91.0);
   float trail=smoothstep(.08,.48,flow)*(.22+.78*(1.0-phase))*(1.0-aAmbient);
   vec2 trailDirection=normalize(mix(aArc.xy,travel.xy,.65)+vec2(.001));
   gl_PointSize=clamp(aSize*sparkle*(1.0+trail*.08+field*.08+wave*.06)*uPixelRatio,1.2,12.0);
   vColor=aColor.rgb; vSeed=aSeed; vFace=aFace; vBody=aBody; vOpacity=aOpacity;
   vGlyphIndex=aColor.a;
   float scanFront=smoothstep(aOrder-.13,aOrder+.08,uProgress);
   vAssembleGlow=exp(-pow((uProgress-(.018+aOrder*.66))/.07,2.0))*uMotionEnabled;
   vRipple=wave;
   vTrail=trail;
   vTrailDirection=trailDirection;
   float arrival=smoothstep(.06,.55,eased);
   float scanTrail=exp(-pow((uProgress-(.018+aOrder*.66))/.105,2.0));
   float travelTrail=vTrail*.16*scanTrail*(1.0-arrival)*step(.985,aSeed);
   float subjectAlpha=max(.004+.996*arrival,travelTrail)*(.88+.12*sin(uTime*1.1+aSeed*73.0));
   float ambientAlpha=(.18+.07*sin(uTime*1.1+aSeed*73.0));
   vAlpha=mix(subjectAlpha*scanFront,ambientAlpha,aAmbient)*(.82+.18*sin(uTime*1.35+aSeed*73.0));
 }
`;
const fragmentShader = `
 uniform float uBrightness; uniform sampler2D uGlyphAtlas; uniform float uGlyphCount;
 varying vec3 vColor; varying float vAlpha; varying float vSeed; varying float vFace; varying float vBody; varying float vOpacity; varying float vAssembleGlow; varying float vRipple; varying float vTrail; varying vec2 vTrailDirection; varying float vGlyphIndex;
 void main(){
   float index=floor(vGlyphIndex+.5);
   vec2 atlasUv=vec2((index+gl_PointCoord.x)/uGlyphCount,gl_PointCoord.y);
   float glyph=texture2D(uGlyphAtlas,atlasUv).a;
   if(glyph<.08) discard;
   float shimmer=.94+.06*sin(vSeed*61.0);
   float alpha=glyph*vAlpha*vOpacity*shimmer;
   if(alpha<.035) discard;
   vec3 glyphColor=clamp(vColor*uBrightness+vec3(.035,.027,.015)+vec3(1.0,.71,.34)*(vAssembleGlow*.10+vRipple*.08),0.0,1.0);
   gl_FragColor=vec4(glyphColor,alpha);
   #include <tonemapping_fragment>
   #include <colorspace_fragment>
 }
`;

function random(seed: number) { const n = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return n - Math.floor(n); }
function clamp(value:number, min=0, max=1) { return Math.max(min,Math.min(max,value)); }
function smoothstep01(value: number, start: number, end: number) { const t = Math.max(0, Math.min(1, (value - start) / (end - start))); return t * t * (3 - 2 * t); }
// A soft oval around the head replaces the old horizontal face/body row split.
// The face core remains untouched; only the overlap at hairline, neck and shoulders blends.
function measureRegion(image: ImageData, width: number, height: number, region: (x: number, y: number) => boolean): RegionStats {
  const hist = new Uint32Array(256); let opaquePixels = 0, alphaSum = 0, luminanceSum = 0, regionPixels = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!region(x, y)) continue;
    regionPixels++;
    const i = (y * width + x) * 4, alpha = image.data[i + 3] / 255;
    alphaSum += alpha;
    if (alpha < .27) continue;
    const lum = (image.data[i] * .2126 + image.data[i + 1] * .7152 + image.data[i + 2] * .0722) / 255;
    hist[Math.round(lum * 255)]++; opaquePixels++; luminanceSum += lum;
  }
  const q = (percentile: number) => { const target = opaquePixels * percentile; let sum = 0; for (let i = 0; i < 256; i++) { sum += hist[i]; if (sum >= target) return i / 255; } return 0; };
  return { opaquePixels, maskCoverage: alphaSum / Math.max(1, regionPixels), mean: luminanceSum / Math.max(1, opaquePixels), p50: q(.5), p90: q(.9) };
}

/** Applies the same restrained local-contrast map to every part of the subject. */
function enhancePortraitContrast(source: ImageData, width: number, height: number, includePreview: boolean) {
  const output = new ImageData(new Uint8ClampedArray(source.data), width, height);
  const stride = width + 1, integral = new Float64Array(stride * (height + 1)), integralSq = new Float64Array(stride * (height + 1)), integralAlpha = new Float64Array(stride * (height + 1));
  const luminance = new Float32Array(width * height), histogram = new Uint32Array(256);
  for (let y = 0; y < height; y++) {
    let rowSum = 0, rowSq = 0, rowAlpha = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, l = (source.data[i] * .2126 + source.data[i + 1] * .7152 + source.data[i + 2] * .0722) / 255;
      luminance[y * width + x] = l;
      const alpha = source.data[i + 3] / 255;
      if (alpha > .18) histogram[Math.min(255, Math.round(l * 255))]++;
      rowSum += l * alpha; rowSq += l * l * alpha; rowAlpha += alpha;
      const k = (y + 1) * stride + x + 1, above = y * stride + x + 1;
      integral[k] = integral[above] + rowSum; integralSq[k] = integralSq[above] + rowSq; integralAlpha[k] = integralAlpha[above] + rowAlpha;
    }
  }
  let population = 0; for (const count of histogram) population += count;
  const percentile = (q: number) => { const target = population * q; let total = 0; for (let i = 0; i < 256; i++) { total += histogram[i]; if (total >= target) return i / 255; } return 1; };
  const low = percentile(.04), high = Math.max(low + .12, percentile(.96));
  const tileSize = 48, tileCols = Math.ceil(width / tileSize), tileRows = Math.ceil(height / tileSize);
  const claheMaps = new Uint8Array(tileCols * tileRows * 256);
  for (let ty = 0; ty < tileRows; ty++) for (let tx = 0; tx < tileCols; tx++) {
    const hist = new Uint32Array(256), xStart = tx * tileSize, yStart = ty * tileSize;
    const xEnd = Math.min(width, (tx + 1) * tileSize), yEnd = Math.min(height, (ty + 1) * tileSize);
    let count = 0;
    for (let y = yStart; y < yEnd; y++) for (let x = xStart; x < xEnd; x++) {
      const i = (y * width + x) * 4; if (source.data[i + 3] < 70) continue;
      hist[Math.min(255, Math.round(luminance[y * width + x] * 255))]++; count++;
    }
    if (!count) continue;
    const clipLimit = Math.max(3, Math.round(count / 256 * 1.8)); let excess = 0;
    for (let i = 0; i < 256; i++) if (hist[i] > clipLimit) { excess += hist[i] - clipLimit; hist[i] = clipLimit; }
    const share = Math.floor(excess / 256); let remainder = excess - share * 256;
    for (let i = 0; i < 256; i++) hist[i] += share + (remainder-- > 0 ? 1 : 0);
    const mapOffset = (ty * tileCols + tx) * 256; let cdf = 0, cdfMin = 0;
    for (let i = 0; i < 256; i++) { cdf += hist[i]; if (!cdfMin && cdf) cdfMin = cdf; claheMaps[mapOffset + i] = Math.round(Math.max(0, (cdf - cdfMin) / Math.max(1, count - cdfMin) * 255)); }
  }
  const claheAt = (x: number, y: number, level: number) => {
    const gx = Math.max(0, Math.min(tileCols - 1, x / tileSize - .5)), gy = Math.max(0, Math.min(tileRows - 1, y / tileSize - .5));
    const x0 = Math.floor(gx), y0 = Math.floor(gy), x1 = Math.min(tileCols - 1, x0 + 1), y1 = Math.min(tileRows - 1, y0 + 1);
    const fx = gx - x0, fy = gy - y0;
    const value = (tx: number, ty: number) => claheMaps[(ty * tileCols + tx) * 256 + level] / 255;
    return (value(x0, y0) * (1 - fx) + value(x1, y0) * fx) * (1 - fy) + (value(x0, y1) * (1 - fx) + value(x1, y1) * fx) * fy;
  };
  const fineRadius = Math.max(2, Math.round(Math.min(width, height) * .0035));
  const radius = Math.max(6, Math.round(Math.min(width, height) * .014));
  const sumBox = (table: Float64Array, l: number, t: number, r: number, b: number) => table[b * stride + r] - table[t * stride + r] - table[b * stride + l] + table[t * stride + l];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = y * width + x, i = p * 4;
    if (source.data[i + 3] < 25) continue;
    const l = luminance[p];
    const box = (r: number) => {
      const left = Math.max(0, x - r), right = Math.min(width, x + r + 1), top = Math.max(0, y - r), bottom = Math.min(height, y + r + 1);
      const area = Math.max(1, sumBox(integralAlpha, left, top, right, bottom));
      const mean = sumBox(integral, left, top, right, bottom) / area;
      const variance = Math.max(.0008, sumBox(integralSq, left, top, right, bottom) / area - mean * mean);
      return { mean, deviation: Math.sqrt(variance) };
    };
    const fine = box(fineRadius), coarse = box(radius);
    const normalized = Math.max(0, Math.min(1, (l - low) / (high - low)));
    const highPass = Math.max(-1, Math.min(1, (l - fine.mean) / (fine.deviation + .04)));
    const midPass = Math.max(-.8, Math.min(.8, (fine.mean - coarse.mean) / (coarse.deviation + .06)));
    const localEqualized = claheAt(x, y, Math.round(l * 255));
    const detailBase = normalized * .75 + localEqualized * .25;
    const enhanced = Math.max(.08, Math.min(.92, .12 + detailBase * .62 + highPass * .14 + midPass * .10));
    // A luminance offset reveals dark cloth while preserving local folds and color separation.
    const delta = (enhanced - l) * 255;
    output.data[i] = Math.max(0, Math.min(255, source.data[i] + delta));
    output.data[i + 1] = Math.max(0, Math.min(255, source.data[i + 1] + delta));
    output.data[i + 2] = Math.max(0, Math.min(255, source.data[i + 2] + delta));
  }
  let bodyContrastUrl: string | undefined, bodyOriginalUrl: string | undefined;
  if (includePreview) {
    const cropTop = Math.round(height * .32), cropHeight = height - cropTop;
    const sourceCanvas = document.createElement('canvas'); sourceCanvas.width = width; sourceCanvas.height = height;
    const sourceContext = sourceCanvas.getContext('2d'); sourceContext?.putImageData(source, 0, 0);
    const enhancedCanvas = document.createElement('canvas'); enhancedCanvas.width = width; enhancedCanvas.height = height;
    const enhancedContext = enhancedCanvas.getContext('2d'); enhancedContext?.putImageData(output, 0, 0);
    const originalCrop = document.createElement('canvas'); originalCrop.width = width; originalCrop.height = cropHeight;
    const originalCropContext = originalCrop.getContext('2d'); originalCropContext?.drawImage(sourceCanvas, 0, cropTop, width, cropHeight, 0, 0, width, cropHeight);
    const detailCrop = document.createElement('canvas'); detailCrop.width = width; detailCrop.height = cropHeight;
    const detailCropContext = detailCrop.getContext('2d'); detailCropContext?.drawImage(enhancedCanvas, 0, cropTop, width, cropHeight, 0, 0, width, cropHeight);
    bodyOriginalUrl = originalCrop.toDataURL('image/png'); bodyContrastUrl = detailCrop.toDataURL('image/png');
  }
  return { bodyPixels: output, bodyOriginalUrl, bodyContrastUrl, stats: measureRegion(source, width, height, () => true) };
}

function buildLayer(portrait: PortraitData, viewW: number, viewH: number, compact: boolean, layer: PointLayer, seed: number, settings:PortraitSettings, includeSampleMap = false): BuiltLayer {
  const ambient = layer === 'ambient';
  // The portrait uses one source at one resolution: original RGB with the segmentation
  // alpha applied. No face/body crops or separately enhanced image are composited.
  const pixels = portrait.bodyPixels;
  const width = portrait.bodyWidth;
  const height = portrait.bodyHeight;
  const mobile = viewW < 600;
  const aspect = width / height;
  const drawH = Math.min(viewH * (compact ? .62 : .72), viewW * .82 / aspect);
  const drawW = drawH * aspect;
  const maxPoints = ambient ? Math.round((mobile ? 650 : 1250)*settings.intensity) : Math.min(mobile ? 18000 : 42000, Math.max(7000, Math.round(drawW * drawH * .18 * settings.intensity)));
  let cellW = (mobile ? 3.25 : 2.85) / Math.sqrt(Math.max(.5, settings.intensity));
  let columns = Math.max(2, Math.floor(drawW / cellW)), rows = Math.max(2, Math.floor(drawH / (cellW * 1.34)));
  if (!ambient && columns * rows > maxPoints) {
    cellW *= Math.sqrt(columns * rows / maxPoints);
    columns = Math.max(2, Math.floor(drawW / cellW)); rows = Math.max(2, Math.floor(drawH / (cellW * 1.34)));
  }
  const samples: { x: number; y: number; r: number; g: number; b: number; alpha: number; tone: number; weight: number; rank:number; glyph:number }[] = [];
  if (ambient) {
      for (let i = 0; i < maxPoints; i++) samples.push({ x: random(i * 4.1 + seed) * width, y: random(i * 8.3 + seed) * height, r: 235, g: 216, b: 170, alpha: 1, tone: 1, weight: 1, rank: 1, glyph: 1 + Math.floor(random(i * 13.3 + seed) * 3) });
  } else {
    // One stable glyph cell per source region replaces the old random point cloud.
    for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
      const x = (col + .5) * width / columns, y = (row + .5) * height / rows;
      const px = Math.min(width - 1, Math.floor(x)), py = Math.min(height - 1, Math.floor(y));
      const i = (py * width + px) * 4, a = pixels.data[i + 3] / 255;
      if (a < .08) continue;
      const lum = (pixels.data[i] * .2126 + pixels.data[i + 1] * .7152 + pixels.data[i + 2] * .0722) / 255;
      const left = Math.max(0, px - 2), right = Math.min(width - 1, px + 2), top = Math.max(0, py - 2), bottom = Math.min(height - 1, py + 2);
      const lumaAt = (sx:number, sy:number) => { const j=(sy*width+sx)*4; return (pixels.data[j]*.2126+pixels.data[j+1]*.7152+pixels.data[j+2]*.0722)/255; };
      const edge = Math.min(1, Math.abs(lumaAt(right,py)-lumaAt(left,py))*1.4 + Math.abs(lumaAt(px,bottom)-lumaAt(px,top))*1.4);
      const detailWeight = .8 + edge * .7;
      const mappedLuma = .12 + .82 * Math.sqrt(lum);
      const red = Math.max(0, Math.min(255, (mappedLuma + (pixels.data[i] / 255 - lum) * .32 + .025) * 255));
      const green = Math.max(0, Math.min(255, (mappedLuma + (pixels.data[i + 1] / 255 - lum) * .32 + .012) * 255));
      const blue = Math.max(0, Math.min(255, (mappedLuma + (pixels.data[i + 2] / 255 - lum) * .32) * 255));
      const tone = clamp((lum - .015) / .88 + edge * .08);
      const glyph = Math.max(1, Math.min(ASCII_CHARS.length - 1, Math.round(Math.pow(tone, .78) * (ASCII_CHARS.length - 1))));
      samples.push({ x, y, r: red, g: green, b: blue, alpha: a, tone, weight: detailWeight, rank: random(row * columns + col + seed), glyph });
    }
  }
  const positions = new Float32Array(samples.length * 3), targets = new Float32Array(samples.length * 3), colors = new Float32Array(samples.length * 4), arcs = new Float32Array(samples.length * 3);
  const seeds = new Float32Array(samples.length), sizes = new Float32Array(samples.length), regions = new Float32Array(samples.length * 2), opacities = new Float32Array(samples.length), orders = new Float32Array(samples.length), timings = new Float32Array(samples.length * 2), ambientFlags = new Float32Array(samples.length), motionMasks = new Float32Array(samples.length * 2);
  const left = -drawW / 2, top = drawH / 2;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i], k = i * 3;
    const tx = ambient ? (random(i * 3.73 + seed) - .5) * viewW : left + s.x / width * drawW;
    const ty = ambient ? (random(i * 7.19 + seed) - .5) * viewH : top - s.y / height * drawH;
    const tz = ambient ? (random(i * 9.11 + seed) - .5) * 2.5 : (random(i * 2.31 + seed) - .5) * .14;
    targets[k] = tx; targets[k + 1] = ty; targets[k + 2] = tz;
    if (ambient) {
      positions[k] = (random(i * 4.17 + seed) - .5) * viewW * 1.35;
      positions[k + 1] = (random(i * 5.31 + seed) - .5) * viewH * 1.3;
    } else {
      const startAngle = random(i * 4.17 + seed) * Math.PI * 2 + s.y / height * Math.PI * 1.4;
      const startRadius = Math.sqrt(random(i * 5.31 + seed)) * drawH * .29;
      positions[k] = tx + Math.cos(startAngle) * startRadius;
      positions[k + 1] = ty + Math.sin(startAngle) * startRadius;
    }
    positions[k + 2] = random(i * 6.73 + seed) * 2.5 - 1.25;
    const vertical = s.y / height, lateral = s.x / width;
    const shoulderZone = ambient ? 0 : smoothstep01(vertical, .40, .49) * (1 - smoothstep01(vertical, .59, .68));
    const shoulderSweep = shoulderZone * ((lateral - .5) * .13 + .065);
    const formationWave = Math.sin(vertical * Math.PI * 4 + lateral * Math.PI * 1.7) * .075;
    const layerJitter = (random(i * 33.7 + seed) - .5) * .055;
    orders[i] = ambient ? random(i * 13.9 + seed) : Math.max(0, Math.min(1, vertical * .72 + formationWave + layerJitter + shoulderSweep));
    timings[i*2] = random(i * 17.3 + seed);
    timings[i*2+1] = random(i * 21.1 + seed);
    arcs[k] = (random(i * 25.9 + seed) - .5) * (ambient ? 4 : 42);
    arcs[k + 1] = (random(i * 29.3 + seed) - .5) * (ambient ? 4 : 48);
    arcs[k + 2] = (random(i * 31.7 + seed) - .5) * (ambient ? 1.5 : 2.2);
    const tint = .97 + random(i * 8.07 + seed) * .06;
    colors[i*4] = s.r / 255 * tint; colors[i*4 + 1] = s.g / 255 * tint; colors[i*4 + 2] = s.b / 255 * tint; colors[i*4 + 3] = s.glyph;
    seeds[i] = random(i * 9.73 + seed); sizes[i] = (ambient ? .9 + random(i * 7.3 + seed) * .45 : cellW * 1.84)*settings.size;
    regions[i*2] = 0;
    regions[i*2+1] = layer === 'portrait' ? smoothstep01(s.y / height, .30, .50) : 0;
    ambientFlags[i] = ambient ? 1 : 0;
    const nx = s.x / width, ny = s.y / height;
    const gaussian = (dx: number, dy: number, rx: number, ry: number) => Math.exp(-((dx/rx)**2 + (dy/ry)**2) * 1.7);
    const faceBounds = portrait.faceMotion?.bounds;
    const landmarks = portrait.faceMotion?.irises;
    const irisMask = landmarks?.length
      ? Math.max(...landmarks.map(iris => gaussian(nx-iris.x,ny-iris.y,iris.radius*1.7,iris.radius*1.7)))
      : Math.max(gaussian(nx-.445, ny-.19, .018, .014), gaussian(nx-.555, ny-.19, .018, .014));
    motionMasks[i*2] = irisMask;
    const hairLeft = faceBounds?.left ?? .22, hairRight = faceBounds?.right ?? .78;
    const hairTop = faceBounds?.top ?? .04, hairBottom = faceBounds?.bottom ?? .42;
    const faceHeight = Math.max(.12,hairBottom-hairTop), faceWidth = Math.max(.12,hairRight-hairLeft);
    const capHair = gaussian(nx-(hairLeft+hairRight)*.5,ny-(hairTop-faceHeight*.16),faceWidth*.48,faceHeight*.22);
    const sideY = hairTop + faceHeight*.26;
    const sideHair = Math.max(gaussian(nx-(hairLeft-faceWidth*.045),ny-sideY,faceWidth*.16,faceHeight*.34),gaussian(nx-(hairRight+faceWidth*.045),ny-sideY,faceWidth*.16,faceHeight*.34));
    const headCore = faceBounds ? gaussian(nx-(hairLeft+hairRight)*.5,ny-(hairTop+hairBottom)*.5,faceWidth*.62,faceHeight*.62) : gaussian(nx-.5,ny-.23,.2,.21);
    regions[i*2] = ambient ? 0 : headCore;
    const hairDarkness = 1 - smoothstep01(s.tone,.34,.78);
    motionMasks[i*2+1] = Math.max(capHair*.82,sideHair) * (.55 + hairDarkness*.45);
    opacities[i] = ambient ? .22 : Math.min(1, (.42 + .58 * Math.sqrt(Math.max(.04, s.tone))) * (.82 + s.alpha * .18));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aTarget', new THREE.BufferAttribute(targets, 3));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 4));
  geometry.setAttribute('aArc', new THREE.BufferAttribute(arcs, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute('aRegion', new THREE.BufferAttribute(regions, 2));
  geometry.setAttribute('aOpacity', new THREE.BufferAttribute(opacities, 1));
  geometry.setAttribute('aOrder', new THREE.BufferAttribute(orders, 1));
  geometry.setAttribute('aTiming', new THREE.BufferAttribute(timings, 2));
  geometry.setAttribute('aAmbient', new THREE.BufferAttribute(ambientFlags, 1));
  geometry.setAttribute('aMotionMask', new THREE.BufferAttribute(motionMasks, 2));
  let sampleMapUrl: string | undefined;
  if (includeSampleMap && layer === 'portrait') {
    const map = document.createElement('canvas'); map.width = width; map.height = height;
    const context = map.getContext('2d');
    if (context) {
      context.fillStyle = '#000'; context.fillRect(0, 0, width, height);
      for (const sample of samples) {
        context.fillStyle = `rgba(${Math.round(sample.r)},${Math.round(sample.g)},${Math.round(sample.b)},${(Math.max(.25, sample.alpha) * sample.weight).toFixed(2)})`;
        context.fillRect(sample.x - 1, sample.y - 1, 2, 2);
      }
      sampleMapUrl = map.toDataURL('image/png');
    }
  }
  return { geometry, sampleMapUrl, pointCount: samples.length };
}

type PointerState = { x: number; y: number; active: boolean; mode: number; rippleAt: number; rippleStrength: number };
function PortraitLayer({ portrait, layer, compact, pointer, startedAt, settings, reduced = false, debugSampleMap = false, onSampleMap }: { portrait: PortraitData; layer: PointLayer; compact: boolean; pointer: React.MutableRefObject<PointerState>; startedAt: React.MutableRefObject<number>; settings:PortraitSettings; reduced?: boolean; debugSampleMap?: boolean; onSampleMap?: (url: string, count: number) => void }) {
  const material = useRef<THREE.ShaderMaterial>(null);
  const { size, gl } = useThree();
  const atlas = useMemo(() => getAsciiAtlas(), []);
  const built = useMemo(() => buildLayer(portrait, size.width, size.height, compact, layer, layer === 'ambient' ? 881 : 519, settings, debugSampleMap), [portrait, size.width, size.height, compact, layer, settings.intensity, settings.size, debugSampleMap]);
  const geometry = built.geometry;
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => { if (built.sampleMapUrl) onSampleMap?.(built.sampleMapUrl, built.pointCount); }, [built, onSampleMap]);
  const motionClock=useRef({time:0,elapsed:0});
  useFrame((_, delta) => {
    if (!material.current) return;
    if (document.visibilityState === 'hidden') return;
    const motionReduced=reduced || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dt=Math.min(delta,.05);
    if(!motionReduced){motionClock.current.time+=dt*settings.speed;motionClock.current.elapsed+=dt*settings.speed;}
    const u = material.current.uniforms;
    u.uTime.value = motionClock.current.time;
    u.uProgress.value = motionReduced ? 1 : Math.min(1, motionClock.current.elapsed / ASSEMBLY_SECONDS);
    u.uPixelRatio.value = gl.getPixelRatio();
    u.uBrightness.value=settings.brightness;
    u.uSensitivity.value=settings.sensitivity;
    u.uPointer.value.set(pointer.current.x, pointer.current.y);
    u.uViewport.value.set(size.width,size.height);
    u.uPointerActive.value += ((pointer.current.active && !motionReduced ? 1 : 0) - u.uPointerActive.value) * Math.min(1,dt*7);
    u.uPointerMode.value += (pointer.current.mode - u.uPointerMode.value) * Math.min(1,dt*8);
    u.uPointerRadius.value = size.width < 600 ? 54 : 72;
    u.uRippleAge.value = pointer.current.rippleAt ? Math.max(0,performance.now()/1000-pointer.current.rippleAt) : 20;
    u.uRippleStrength.value = motionReduced ? 0 : pointer.current.rippleStrength;
    u.uMotionEnabled.value = motionReduced ? 0 : 1;
  });
  const uniforms = useMemo(() => ({ uTime: { value: 0 }, uProgress: { value: 0 }, uPixelRatio: { value: 1 }, uBrightness:{value:1}, uSensitivity:{value:1}, uPointer: { value: new THREE.Vector2() }, uViewport:{value:new THREE.Vector2(1,1)}, uPointerActive: { value: 0 }, uPointerMode:{value:0}, uPointerRadius:{value:72}, uRippleAge:{value:20}, uRippleStrength:{value:0}, uMotionEnabled:{value:1}, uGlyphAtlas:{value:atlas}, uGlyphCount:{value:ASCII_CHARS.length} }), [atlas]);
  return <points geometry={geometry} frustumCulled={false} renderOrder={layer === 'portrait' ? 1 : 0}>
    <shaderMaterial ref={material} vertexShader={vertexShader} fragmentShader={fragmentShader} uniforms={uniforms} transparent depthWrite={false} toneMapped={false} blending={THREE.NormalBlending} />
  </points>;
}

function DustScene({ portrait, compact, pointer, startedAt, settings, reduced = false, bodyOnly = false, debugSampleMap = false, onSampleMap }: { portrait: PortraitData; compact: boolean; pointer: React.MutableRefObject<PointerState>; startedAt: React.MutableRefObject<number>; settings:PortraitSettings; reduced?: boolean; bodyOnly?: boolean; debugSampleMap?: boolean; onSampleMap?: (url: string, count: number) => void }) {
  const { size, set } = useThree();
  useEffect(() => { const camera = new THREE.OrthographicCamera(-size.width / 2, size.width / 2, size.height / 2, -size.height / 2, .1, 30); camera.position.set(0, 0, 8); camera.updateProjectionMatrix(); set({ camera }); }, [size.width, size.height, set]);
  return <>
    {!bodyOnly && <PortraitLayer portrait={portrait} layer="ambient" compact={compact} pointer={pointer} startedAt={startedAt} settings={settings} reduced={reduced}/>}
    <PortraitLayer portrait={portrait} layer="portrait" compact={compact} pointer={pointer} startedAt={startedAt} settings={settings} reduced={reduced} debugSampleMap={debugSampleMap} onSampleMap={onSampleMap}/>
  </>;
}

export default function DustPortrait({ imageUrl, className = '', reduced = false, compact = false, settings:settingsOverride, replayKey = 0, onComplete, onError }: { imageUrl: string; className?: string; reduced?: boolean; compact?: boolean; settings?:Partial<PortraitSettings>; replayKey?:number; onComplete?: () => void; onError?: () => void }) {
  const settings=useMemo(()=>({...defaultSettings,...settingsOverride}),[settingsOverride]);
  const debugValue = new URLSearchParams(location.search).get('debug');
  const debugBody = debugValue === 'body';
  const debugMode = debugValue === 'portrait' || debugBody;
  const [portrait, setPortrait] = useState<PortraitData | null>(null);
  const [sampleMapUrl, setSampleMapUrl] = useState<string>();
  const [bodyParticleCount, setBodyParticleCount] = useState(0);
  const [processingError, setProcessingError] = useState(false);
  const pointer = useRef<PointerState>({ x: 0, y: 0, active: false, mode: 0, rippleAt: 0, rippleStrength: 0 });
  const startedAt = useRef(0);
  const completed = useRef(false);
  useEffect(()=>{startedAt.current=0;completed.current=false;},[replayKey]);
  useEffect(() => {
    let cancelled = false;
    const image = new Image(); image.crossOrigin = 'anonymous';
    image.onload = () => { void readPortraitPixels(image, 1200, debugMode, 1600).then(({ pixels, canvas, bodyPixels: bodySource, bodyCanvas, faceMotion, cutoutUrl }) => {
      // Build one source-derived local-contrast map across the complete subject. Face and body
      // share this exact image processing and are rendered by the same particle layer.
      const enhanced = enhancePortraitContrast(bodySource, bodyCanvas.width, bodyCanvas.height, debugBody);
      const bodyStats = enhanced.stats;
      const faceStats = measureRegion(pixels, canvas.width, canvas.height, (x, y) => x >= canvas.width * .2 && x <= canvas.width * .8 && y >= canvas.height * .025 && y <= canvas.height * .44);
      if (!cancelled) setPortrait({ pixels, width: canvas.width, height: canvas.height, bodySource, bodyWidth: bodyCanvas.width, bodyHeight: bodyCanvas.height, bodyPixels: enhanced.bodyPixels, faceMotion, faceStats, bodyStats, cutoutUrl, bodyOriginalUrl: enhanced.bodyOriginalUrl, bodyContrastUrl: enhanced.bodyContrastUrl });
    }).catch(() => { if (!cancelled) { setProcessingError(true); onError?.(); } }); };
    image.onerror = () => { if (!cancelled) { setProcessingError(true); onError?.(); } };
    image.src = imageUrl; setPortrait(null); setProcessingError(false); startedAt.current = 0; completed.current = false;
    return () => { cancelled = true; };
  }, [imageUrl, debugMode, debugBody]);
  useEffect(() => {
    if (!portrait) return;
    const systemReduced=reduced || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const delay=systemReduced?50:(REVEAL_SECONDS + .2) / settings.speed * 1000;
    const timer = window.setTimeout(() => { if (!completed.current) { completed.current = true; onComplete?.(); } }, delay);
    return () => window.clearTimeout(timer);
  }, [portrait, reduced, onComplete, replayKey, settings.speed]);
  const move = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current.x = event.clientX - rect.left - rect.width / 2;
    pointer.current.y = rect.height / 2 - (event.clientY - rect.top);
    pointer.current.active = true;
    pointer.current.mode = event.pointerType === 'mouse' && (event.shiftKey || event.buttons > 0) ? 1 : 0;
  };
  const press = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    pointer.current.x = event.clientX - rect.left - rect.width / 2;
    pointer.current.y = rect.height / 2 - (event.clientY - rect.top);
    pointer.current.active = true;
    pointer.current.mode = event.pointerType === 'mouse' ? 1 : 0;
    pointer.current.rippleAt = performance.now()/1000;
    pointer.current.rippleStrength = 1;
  };
  const release = (event: React.PointerEvent<HTMLDivElement>) => {
    pointer.current.mode = 0;
    if (event.pointerType !== 'mouse') pointer.current.active = false;
  };
  const leave = () => { pointer.current.active = false; pointer.current.mode = 0; };
  const onSampleMap = useCallback((url: string, count: number) => { setSampleMapUrl(url); setBodyParticleCount(count); }, []);
  const canvas = <Canvas camera={{ position: [0, 0, 8], near: .1, far: 30 }} dpr={[1, 1.5]} gl={{ alpha: false, antialias: false, powerPreference: 'high-performance' }} onCreated={({ gl }) => { gl.setClearColor('#000000', 1); }}>
    <color attach="background" args={['#000000']}/>{portrait && <Suspense fallback={null}><DustScene key={replayKey} portrait={portrait} compact={compact} pointer={pointer} startedAt={startedAt} settings={settings} reduced={reduced} bodyOnly={debugBody} debugSampleMap={debugBody} onSampleMap={onSampleMap}/></Suspense>}
  </Canvas>;
  return <div className={`dust-portrait ${className}`} onPointerMove={move} onPointerDown={press} onPointerUp={release} onPointerLeave={leave}>
    {!portrait && !debugMode && <div className={processingError ? 'portrait-error' : 'portrait-loading'}>{processingError ? 'Could not isolate the subject. Check your connection and try a clear portrait photo.' : 'isolating subject · gathering light'}</div>}
    {debugBody ? <><div className="portrait-body-stats">FACE · {portrait ? `p50 ${portrait.faceStats.p50.toFixed(2)} · p90 ${portrait.faceStats.p90.toFixed(2)} · mask ${(portrait.faceStats.maskCoverage * 100).toFixed(0)}%` : 'sampling…'} &nbsp; BODY · {portrait ? `1600px source · p50 ${portrait.bodyStats.p50.toFixed(2)} · p90 ${portrait.bodyStats.p90.toFixed(2)} · mask ${(portrait.bodyStats.maskCoverage * 100).toFixed(0)}% · ${bodyParticleCount.toLocaleString()} samples` : 'sampling…'}</div><div className="portrait-debug-grid portrait-body-debug-grid">
      <figure className="portrait-debug-cutout">{portrait?.bodyOriginalUrl ? <img src={portrait.bodyOriginalUrl} alt="Original high-resolution body crop from the upload"/> : <span>Reading original body pixels…</span>}<figcaption>A · Original body crop</figcaption></figure>
      <figure className="portrait-debug-cutout">{portrait?.bodyContrastUrl ? <img src={portrait.bodyContrastUrl} alt="CLAHE and multiscale enhanced body crop"/> : <span>Building body detail map…</span>}<figcaption>B · CLAHE body detail map</figcaption></figure>
      <figure className="portrait-debug-cutout">{sampleMapUrl ? <img src={sampleMapUrl} alt="Source-image weighted body particle sample map"/> : <span>Mapping selected source pixels…</span>}<figcaption>C · Source-weighted samples</figcaption></figure>
      <figure><div className="portrait-debug-output">{canvas}</div><figcaption>D · Final body particles</figcaption></figure>
    </div></> : debugMode ? <div className="portrait-debug-grid"><figure><img src={imageUrl} alt="Original uploaded photograph"/><figcaption>Original upload</figcaption></figure><figure className="portrait-debug-cutout">{portrait?.cutoutUrl ? <img src={portrait.cutoutUrl} alt="Background-removed transparent subject"/> : <span>{processingError ? 'Segmentation failed' : 'Removing background…'}</span>}<figcaption>Transparent subject cutout</figcaption></figure><figure><div className="portrait-debug-output">{canvas}</div><figcaption>Final luminous dust portrait</figcaption></figure></div> : canvas}
  </div>;
}
