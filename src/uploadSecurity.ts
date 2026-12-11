export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_PRE_CROP_BYTES = 15 * 1024 * 1024; // 15 MB client pre-crop cap
export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_PIXELS = 12_000_000;

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AllowedImageMime = (typeof ALLOWED_IMAGE_MIME_TYPES)[number];

export type ImageValidationResult =
  | { ok: true; mime: AllowedImageMime; ext: 'jpg' | 'png' | 'webp'; width?: number; height?: number }
  | { ok: false; reason: string };

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function hasTextSignature(bytes: Uint8Array): string | null {
  const head = TEXT_DECODER.decode(bytes.subarray(0, Math.min(bytes.length, 512))).trimStart().toLowerCase();
  if (head.startsWith('<svg') || head.includes('<svg')) return 'SVG files are not permitted.';
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.includes('<script')) {
    return 'HTML files are not permitted.';
  }
  if (head.startsWith('<?xml')) return 'XML/SVG documents are not permitted.';
  return null;
}

function isExecutableSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  // ELF, PE/MZ, Mach-O, ZIP/JAR/DOCX, PDF, Shebang
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return true;
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return true;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)) return true;
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return true;
  if (bytes[0] === 0x23 && bytes[1] === 0x21) return true;
  if (
    (bytes[0] === 0xcf && bytes[1] === 0xfa && bytes[2] === 0xed && bytes[3] === 0xfe) ||
    (bytes[0] === 0xfe && bytes[1] === 0xed && bytes[2] === 0xfa && bytes[3] === 0xcf)
  ) {
    return true;
  }
  return false;
}

/**
 * Inspects binary magic bytes to determine the true image format.
 */
export function detectImageFormat(bytes: Uint8Array): AllowedImageMime | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (matchesAscii(bytes, 0, 'RIFF') && matchesAscii(bytes, 8, 'WEBP')) {
    return 'image/webp';
  }
  return null;
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

/**
 * Extracts image width and height directly from binary headers (PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X).
 */
export function parseImageDimensions(bytes: Uint8Array, mime: AllowedImageMime): { width: number; height: number } | null {
  if (mime === 'image/png') {
    if (bytes.length < 24 || !matchesAscii(bytes, 12, 'IHDR')) return null;
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  if (mime === 'image/jpeg') {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;
      const segLen = readUint16BE(bytes, offset);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = readUint16BE(bytes, offset + 3);
        const width = readUint16BE(bytes, offset + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      offset += segLen;
    }
    return null;
  }

  if (mime === 'image/webp') {
    if (bytes.length < 30) return null;
    if (matchesAscii(bytes, 12, 'VP8X')) {
      const width = readUint24LE(bytes, 24) + 1;
      const height = readUint24LE(bytes, 27) + 1;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (matchesAscii(bytes, 12, 'VP8L')) {
      if (bytes[20] !== 0x2f || bytes.length < 25) return null;
      const b0 = bytes[21];
      const b1 = bytes[22];
      const b2 = bytes[23];
      const b3 = bytes[24];
      const width = 1 + (((b1 & 0x3f) << 8) | b0);
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (matchesAscii(bytes, 12, 'VP8 ')) {
      if (bytes.length < 30) return null;
      const width = readUint16LE(bytes, 26) & 0x3fff;
      const height = readUint16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }

  return null;
}

/**
 * Validates binary image bytes, declared MIME type, file size, and pixel dimensions.
 */
export function validateImageBinary(
  bytes: Uint8Array,
  options?: { declaredMime?: string; maxBytes?: number; requireDimensions?: boolean },
): ImageValidationResult {
  const maxBytes = options?.maxBytes ?? MAX_UPLOAD_BYTES;
  if (bytes.byteLength === 0) {
    return { ok: false, reason: 'The selected image is empty.' };
  }
  if (bytes.byteLength > maxBytes) {
    return { ok: false, reason: `Image exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB).` };
  }

  if (isExecutableSignature(bytes)) {
    return { ok: false, reason: 'Executable or unsupported binary files are not allowed.' };
  }
  const textReason = hasTextSignature(bytes);
  if (textReason) {
    return { ok: false, reason: textReason };
  }

  const detected = detectImageFormat(bytes);
  if (!detected) {
    return { ok: false, reason: 'Unsupported or invalid image signature. Use JPEG, PNG, or WebP.' };
  }

  const declared = options?.declaredMime?.trim().toLowerCase();
  if (declared) {
    const normalizedDeclared = declared === 'image/jpg' ? 'image/jpeg' : declared;
    if (!ALLOWED_IMAGE_MIME_TYPES.includes(normalizedDeclared as AllowedImageMime)) {
      return { ok: false, reason: 'Only JPEG, PNG, and WebP photographs are allowed.' };
    }
    if (normalizedDeclared !== detected) {
      return { ok: false, reason: 'File signature does not match the declared image type.' };
    }
  }

  const dims = parseImageDimensions(bytes, detected);
  if (options?.requireDimensions && !dims) {
    return { ok: false, reason: 'Could not verify image dimensions.' };
  }
  if (dims) {
    if (dims.width > MAX_IMAGE_DIMENSION || dims.height > MAX_IMAGE_DIMENSION) {
      return { ok: false, reason: `Image dimensions exceed ${MAX_IMAGE_DIMENSION}px.` };
    }
    if (dims.width * dims.height > MAX_IMAGE_PIXELS) {
      return { ok: false, reason: 'Image resolution exceeds maximum allowed pixel count.' };
    }
  }

  const ext = detected === 'image/png' ? 'png' : detected === 'image/webp' ? 'webp' : 'jpg';
  return { ok: true, mime: detected, ext, width: dims?.width, height: dims?.height };
}
