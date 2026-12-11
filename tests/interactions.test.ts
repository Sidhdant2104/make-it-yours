import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRel(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('DustPortrait implements particle scroll depth, facial clarity preservation, tap ripple, and mobile touch safety', () => {
  const src = readRel('src/DustPortrait.tsx');

  // Matching vertex/fragment shader declarations for tap ripple and facial clarity
  assert.match(src, /uniform vec4 u_tap;/);
  assert.match(src, /varying float v_faceLift;/);
  assert.match(src, /varying float v_glow;/);
  assert.match(src, /gl\.uniform4f\(gl\.getUniformLocation\(pProg, 'u_tap'\), tapX, tapY, tapRadius, tapStrength\)/);

  // Scroll expansion scales by layered depth while preserving facial pixel clarity
  assert.match(src, /float layerDepth = mix\(1\.18, 0\.34, a_flags\.x\)/);
  assert.match(src, /gl_PointSize = u_pointSize \* \(1\.0 \+ u_scroll \* 0\.09\);/);

  // Canvas2D fallback mirrors scroll, cursor, and tap physics rather than rendering statically
  assert.match(src, /const renderFallback2D =[\s\S]*smoothScroll[\s\S]*cursorPresence[\s\S]*tapStrength/);

  // Mobile pan-y scroll compatibility: no setPointerCapture hijack and pointercancel handled
  assert.equal(/setPointerCapture/.test(src), false);
  assert.match(src, /onPointerCancel=\{release\}/);
  assert.match(src, /window\.addEventListener\('pointerdown', onWindowPointerDown/);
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
