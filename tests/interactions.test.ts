import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRel(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('DustPortrait preserves original ASCII glyph rendering while driving per-character scatter and spring physics', () => {
  const src = readRel('src/DustPortrait.tsx');

  // Exact original ASCII glyph density, resolution, and atlas mapping preserved
  assert.equal(
    src.includes(`const PIXEL_GLYPHS = " .,:;!'\\\`^~-=+*/\\\\|()[]{}<>ilItfrxvcz0123456789CLJQOUabdeghknopqsuyXZ#%&@$MW";`) ||
      src.includes("const PIXEL_GLYPHS = \" .,:;!'`^~-=+*/\\\\|()[]{}<>ilItfrxvcz0123456789CLJQOUabdeghknopqsuyXZ#%&@$MW\";"),
    true,
  );
  assert.match(src, /getGlyphAtlas\(PIXEL_GLYPHS, 48\)/);
  assert.match(src, /const maxCells = mobile \? 14000 : 34000;/);
  assert.match(src, /const cellWidth = \(mobile \? 2\.25 : 1\.85\) \/ fidelityScale;/);
  assert.match(src, /float luma = 0\.45 \+ 0\.55 \* pow\(v_tone, 0\.72\);/);
  assert.match(src, /texture2D\(u_atlas, uv\)\.a/);
  assert.match(src, /ctx2d\.drawImage\(\s*atlas\.canvas/);

  // Real per-character physics (displacement relative to rest target, velocity, click bursts, spring return)
  assert.match(src, /dispX:\s*Float32Array;/);
  assert.match(src, /dispY:\s*Float32Array;/);
  assert.match(src, /vx:\s*Float32Array;/);
  assert.match(src, /vy:\s*Float32Array;/);
  assert.match(src, /const queueBurst =/);
  assert.match(src, /const ax = -dx \* stiffness - curVx \* damping;/);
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
