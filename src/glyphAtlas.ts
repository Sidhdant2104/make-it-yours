const orderedCache = new Map<string, string>();

/**
 * Sorts unique characters in a glyph palette by rendered ink density.
 */
export function getOrderedGlyphs(palette: string): string {
  const cached = orderedCache.get(palette);
  if (cached) return cached;

  const chars = Array.from(new Set(palette));
  const sample = document.createElement('canvas');
  sample.width = 48;
  sample.height = 48;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    const joined = chars.join('');
    orderedCache.set(palette, joined);
    return joined;
  }

  ctx.font = '38px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const density = (char: string) => {
    ctx.clearRect(0, 0, 48, 48);
    ctx.fillStyle = '#fff';
    ctx.fillText(char, 24, 24, 44);
    const data = ctx.getImageData(0, 0, 48, 48).data;
    let sum = 0;
    for (let i = 3; i < data.length; i += 4) sum += data[i];
    return sum;
  };

  const sorted = chars.sort((a, b) => density(a) - density(b)).join('');
  orderedCache.set(palette, sorted);
  return sorted;
}

export type GlyphAtlas = {
  canvas: HTMLCanvasElement;
  glyphs: string;
  cols: number;
  rows: number;
  cellSize: number;
};

const atlasCache = new Map<string, GlyphAtlas>();

/**
 * Pre-renders white monospace ASCII glyphs into a grid texture atlas once,
 * enabling zero-fillText GPU shaders or drawImage sprite rendering at 60 FPS.
 */
export function getGlyphAtlas(palette: string, cellSize = 48): GlyphAtlas {
  const key = `${palette}:${cellSize}`;
  const cached = atlasCache.get(key);
  if (cached) return cached;

  const glyphs = getOrderedGlyphs(palette);
  const cols = Math.ceil(Math.sqrt(glyphs.length));
  const rows = Math.ceil(glyphs.length / cols);

  const canvas = document.createElement('canvas');
  canvas.width = cols * cellSize;
  canvas.height = rows * cellSize;

  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = `${Math.round(cellSize * 0.72)}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';

    for (let i = 0; i < glyphs.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const cx = (col + 0.5) * cellSize;
      const cy = (row + 0.5) * cellSize;
      ctx.fillText(glyphs[i], cx, cy, cellSize * 0.92);
    }
  }

  const atlas = { canvas, glyphs, cols, rows, cellSize };
  atlasCache.set(key, atlas);
  return atlas;
}
