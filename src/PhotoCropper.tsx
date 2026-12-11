import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';

export type CropState = {
  x: number;
  y: number;
  zoom: number;
};

export const defaultCrop: CropState = { x: 0, y: 0, zoom: 1 };

const FRAME_ASPECT = 3 / 4; // Portrait frame ratio (0.75)

function computeLayout(imgWidth: number, imgHeight: number, zoom: number) {
  const imgAspect = imgWidth / Math.max(1, imgHeight);
  const baseW = imgAspect >= FRAME_ASPECT ? imgAspect / FRAME_ASPECT : 1;
  const baseH = imgAspect >= FRAME_ASPECT ? 1 : FRAME_ASPECT / imgAspect;
  const relW = baseW * zoom;
  const relH = baseH * zoom;
  const maxX = Math.max(0, (relW - 1) / 2);
  const maxY = Math.max(0, (relH - 1) / 2);
  return { relW, relH, maxX, maxY };
}

export function clampCrop(crop: CropState, imgWidth: number, imgHeight: number): CropState {
  const zoom = Math.max(1, Math.min(2.5, crop.zoom));
  const { maxX, maxY } = computeLayout(imgWidth, imgHeight, zoom);
  return {
    zoom,
    x: Math.max(-maxX, Math.min(maxX, crop.x)),
    y: Math.max(-maxY, Math.min(maxY, crop.y)),
  };
}

/** Renders the exact cropped portrait region into a 3:4 canvas suitable for segmentation. */
export async function exportCroppedCanvas(imageUrl: string, crop: CropState, maxHeight = 1280): Promise<HTMLCanvasElement> {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Could not open the selected photograph.'));
    image.src = imageUrl;
  });

  const outH = Math.min(maxHeight, Math.max(720, Math.round(image.naturalHeight)));
  const outW = Math.round(outH * FRAME_ASPECT);
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is unavailable.');

  const clamped = clampCrop(crop, image.naturalWidth, image.naturalHeight);
  const { relW, relH } = computeLayout(image.naturalWidth, image.naturalHeight, clamped.zoom);
  const dx = (0.5 - relW / 2 + clamped.x) * outW;
  const dy = (0.5 - relH / 2 + clamped.y) * outH;
  const dw = relW * outW;
  const dh = relH * outH;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, dx, dy, dw, dh);
  return canvas;
}

export default function PhotoCropper({
  imageUrl,
  crop,
  onChange,
  onReplace,
  onError,
}: {
  imageUrl: string;
  crop: CropState;
  onChange: (next: CropState) => void;
  onReplace: () => void;
  onError?: () => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 3, h: 4 });
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) setDims({ w: img.naturalWidth || 3, h: img.naturalHeight || 4 });
    };
    img.onerror = () => {
      if (!cancelled) onError?.();
    };
    img.src = imageUrl;
    return () => {
      cancelled = true;
      img.onload = null;
      img.onerror = null;
    };
  }, [imageUrl, onError]);

  const clamped = clampCrop(crop, dims.w, dims.h);
  const { relW, relH } = computeLayout(dims.w, dims.h, clamped.zoom);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      dragRef.current = { startX: e.clientX, startY: e.clientY, originX: clamped.x, originY: clamped.y };
      setDragging(true);
    },
    [clamped.x, clamped.y],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current || !frameRef.current) return;
      const rect = frameRef.current.getBoundingClientRect();
      const dx = (e.clientX - dragRef.current.startX) / Math.max(1, rect.width);
      const dy = (e.clientY - dragRef.current.startY) / Math.max(1, rect.height);
      onChange(clampCrop({ ...clamped, x: dragRef.current.originX + dx, y: dragRef.current.originY + dy }, dims.w, dims.h));
    },
    [clamped, dims.h, dims.w, onChange],
  );

  const onPointerUp = useCallback(() => {
    dragRef.current = null;
    setDragging(false);
  }, []);

  const setZoom = (zoom: number) => {
    onChange(clampCrop({ ...clamped, zoom }, dims.w, dims.h));
  };

  const isModified = Math.abs(clamped.x) > 0.004 || Math.abs(clamped.y) > 0.004 || Math.abs(clamped.zoom - 1) > 0.01;

  return (
    <div className="cropper-wrap">
      <div
        ref={frameRef}
        className={`cropper-frame ${dragging ? 'dragging' : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="application"
        aria-label="Reposition and zoom photograph"
      >
        <img
          src={imageUrl}
          alt="Uploaded photograph preview"
          draggable={false}
          style={{
            width: `${relW * 100}%`,
            height: `${relH * 100}%`,
            left: `${(0.5 - relW / 2 + clamped.x) * 100}%`,
            top: `${(0.5 - relH / 2 + clamped.y) * 100}%`,
          }}
        />
        <div className="cropper-grid" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
        <div className="cropper-badge">DRAG TO REPOSITION</div>
      </div>

      <div className="cropper-controls">
        <div className="cropper-zoom">
          <button
            type="button"
            className="cropper-icon-btn"
            aria-label="Zoom out"
            onClick={() => setZoom(clamped.zoom - 0.15)}
            disabled={clamped.zoom <= 1.01}
          >
            <ZoomOut size={14} />
          </button>
          <input
            type="range"
            min={1}
            max={2.5}
            step={0.02}
            value={clamped.zoom}
            onChange={e => setZoom(Number(e.target.value))}
            aria-label="Zoom photograph"
          />
          <button
            type="button"
            className="cropper-icon-btn"
            aria-label="Zoom in"
            onClick={() => setZoom(clamped.zoom + 0.15)}
            disabled={clamped.zoom >= 2.49}
          >
            <ZoomIn size={14} />
          </button>
        </div>

        <div className="cropper-actions">
          {isModified && (
            <button type="button" className="cropper-text-btn" onClick={() => onChange(defaultCrop)}>
              <RotateCcw size={12} /> Reset framing
            </button>
          )}
          <button type="button" className="cropper-text-btn" onClick={onReplace}>
            Replace photo
          </button>
        </div>
      </div>
    </div>
  );
}
