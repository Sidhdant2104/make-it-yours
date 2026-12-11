import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_UPLOAD_BYTES,
  detectImageFormat,
  parseImageDimensions,
  validateImageBinary,
} from '../src/uploadSecurity.ts';

function makePng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(32);
  // PNG signature
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  // IHDR chunk length (13) + 'IHDR'
  buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  // Width BE
  buf[16] = (width >>> 24) & 0xff;
  buf[17] = (width >>> 16) & 0xff;
  buf[18] = (width >>> 8) & 0xff;
  buf[19] = width & 0xff;
  // Height BE
  buf[20] = (height >>> 24) & 0xff;
  buf[21] = (height >>> 16) & 0xff;
  buf[22] = (height >>> 8) & 0xff;
  buf[23] = height & 0xff;
  return buf;
}

function makeJpeg(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(24);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xe0;
  buf[4] = 0x00;
  buf[5] = 0x04;
  // SOF0 marker
  buf[8] = 0xff;
  buf[9] = 0xc0;
  buf[10] = 0x00;
  buf[11] = 0x0b;
  buf[12] = 0x08;
  buf[13] = (height >>> 8) & 0xff;
  buf[14] = height & 0xff;
  buf[15] = (width >>> 8) & 0xff;
  buf[16] = width & 0xff;
  return buf;
}

function makeWebpVp8x(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(32);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  return buf;
}

test('accepts valid JPEG, PNG, and WebP binaries with matching MIME and dimensions', () => {
  const png = makePng(960, 1280);
  const jpg = makeJpeg(800, 1000);
  const webp = makeWebpVp8x(720, 960);

  assert.equal(detectImageFormat(png), 'image/png');
  assert.equal(detectImageFormat(jpg), 'image/jpeg');
  assert.equal(detectImageFormat(webp), 'image/webp');

  assert.deepEqual(parseImageDimensions(png, 'image/png'), { width: 960, height: 1280 });
  assert.deepEqual(parseImageDimensions(jpg, 'image/jpeg'), { width: 800, height: 1000 });
  assert.deepEqual(parseImageDimensions(webp, 'image/webp'), { width: 720, height: 960 });

  assert.equal(validateImageBinary(png, { declaredMime: 'image/png', requireDimensions: true }).ok, true);
  assert.equal(validateImageBinary(jpg, { declaredMime: 'image/jpeg', requireDimensions: true }).ok, true);
  assert.equal(validateImageBinary(webp, { declaredMime: 'image/webp', requireDimensions: true }).ok, true);
});

test('rejects SVG and HTML payloads even when disguised as image/png', () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const xmlSvg = new TextEncoder().encode('<?xml version="1.0"?><svg></svg>');
  const html = new TextEncoder().encode('<!doctype html><html><script>alert(1)</script></html>');

  assert.equal(validateImageBinary(svg, { declaredMime: 'image/png' }).ok, false);
  assert.equal(validateImageBinary(xmlSvg, { declaredMime: 'image/svg+xml' }).ok, false);
  assert.equal(validateImageBinary(html, { declaredMime: 'image/jpeg' }).ok, false);
});

test('rejects executable binaries and random invalid signatures', () => {
  const elf = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const pe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00]);
  const garbage = new Uint8Array(64).fill(0x41);

  assert.equal(validateImageBinary(elf).ok, false);
  assert.equal(validateImageBinary(pe).ok, false);
  assert.equal(validateImageBinary(garbage).ok, false);
});

test('rejects MIME spoofing when binary signature disagrees with declared Content-Type', () => {
  const png = makePng(600, 800);
  const res = validateImageBinary(png, { declaredMime: 'image/jpeg' });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.reason, /signature does not match/i);
});

test('rejects files larger than 5 MB', () => {
  const oversized = new Uint8Array(MAX_UPLOAD_BYTES + 1);
  oversized.set(makePng(800, 800), 0);
  const res = validateImageBinary(oversized, { declaredMime: 'image/png' });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.reason, /maximum allowed size/i);
});

test('rejects images exceeding maximum allowed dimensions or pixel count', () => {
  const tooWide = makePng(5000, 1000);
  const tooManyPixels = makePng(3800, 3800); // 14.44 MP > 12 MP

  assert.equal(validateImageBinary(tooWide, { declaredMime: 'image/png', requireDimensions: true }).ok, false);
  assert.equal(validateImageBinary(tooManyPixels, { declaredMime: 'image/png', requireDimensions: true }).ok, false);
});
