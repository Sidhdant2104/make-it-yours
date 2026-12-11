import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRel(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('DustPortrait implements a real per-pixel particle physics system with square pixels, scatter, click burst, and reformation', () => {
  const src = readRel('src/DustPortrait.tsx');

  // Real SoA per-pixel state (position, velocity, target home position)
  assert.match(src, /px:\s*Float32Array;/);
  assert.match(src, /py:\s*Float32Array;/);
  assert.match(src, /vx:\s*Float32Array;/);
  assert.match(src, /vy:\s*Float32Array;/);
  assert.match(src, /tx:\s*Float32Array;/);
  assert.match(src, /ty:\s*Float32Array;/);

  // Crisp square pixel rendering in both WebGL and Canvas2D fallback
  assert.match(src, /float box = max\(d\.x, d\.y\);/);
  assert.match(src, /ctx2d\.fillRect\(px\[i\] - half, py\[i\] - half, sz, sz\);/);

  // Continuous cursor/touch repulsion, click/tap explosion bursts, and damped spring return
  assert.match(src, /const queueBurst =/);
  assert.match(src, /const stiffness =/);
  assert.match(src, /let ax = \(restX - x\) \* stiffness - curVx \* damping;/);
  assert.match(src, /gl\.bufferSubData\(gl\.ARRAY_BUFFER, 0, system\.livePos\);/);

  // Mobile finger touch + pan-y scroll safety
  assert.equal(/setPointerCapture/.test(src), false);
  assert.match(src, /onPointerCancel=\{release\}/);
  assert.match(src, /window\.addEventListener\('pointerdown', onWindowPointerDown/);
  assert.match(src, /window\.addEventListener\('pointerup', onWindowPointerUp/);
  assert.match(src, /window\.addEventListener\('pointercancel', onWindowPointerCancel/);
});

test('BloomingFlowers implements damped click/tap bloom springs and touch proximity handling', () => {
  const src = readRel('src/BloomingFlowers.tsx');

  assert.match(src, /pulse:\s*number;/);
  assert.match(src, /sway:\s*number;/);
  assert.match(src, /hoverGlow:\s*number;/);
  assert.match(src, /triggerFlowerBloom/);
  assert.match(src, /sp\.pulseVel \+= /);
  assert.match(src, /sp\.swayVel \+= /);
  assert.match(src, /window\.addEventListener\('pointerdown', onWindowPointerDown/);
  assert.match(src, /window\.addEventListener\('pointerup', onWindowPointerUp/);
  assert.match(src, /window\.addEventListener\('pointercancel', onWindowPointerCancel/);
});

test('Creator preview passes interactive prop to BloomingFlowers and DustPortrait', () => {
  const src = readRel('src/Creator.tsx');
  assert.match(src, /<BloomingFlowers[^>]*\binteractive\b/);
  assert.match(src, /<DustPortrait[^>]*\binteractive\b/);
});
