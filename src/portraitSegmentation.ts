import { FaceLandmarker, FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision';

const VISION_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm';
const SELFIE_MODEL = 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite';
let segmenterPromise: Promise<ImageSegmenter> | undefined;
let faceLandmarkerPromise: Promise<FaceLandmarker> | undefined;

export type FaceMotionData = {
  irises: Array<{ x: number; y: number; radius: number }>;
  bounds: { left: number; right: number; top: number; bottom: number };
};

function getSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = FilesetResolver.forVisionTasks(VISION_WASM).then(fileset =>
      ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: SELFIE_MODEL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      }),
    ).catch(error => {
      segmenterPromise = undefined;
      throw error;
    });
  }
  return segmenterPromise;
}

async function getFaceLandmarker() {
  if (!faceLandmarkerPromise) {
    faceLandmarkerPromise = FilesetResolver.forVisionTasks(VISION_WASM).then(fileset =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
          delegate: 'CPU',
        },
        runningMode: 'IMAGE',
        numFaces: 1,
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
      }),
    ).catch(error => {
      faceLandmarkerPromise = undefined;
      throw error;
    });
  }
  return faceLandmarkerPromise;
}

async function detectFaceMotion(source: HTMLCanvasElement): Promise<FaceMotionData | undefined> {
  try {
    let timeout: number | undefined;
    const landmarker = await Promise.race([
      getFaceLandmarker(),
      new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error('Face landmark model timed out')), 2800); }),
    ]).finally(() => { if (timeout !== undefined) window.clearTimeout(timeout); });
    const landmarks = landmarker.detect(source).faceLandmarks[0];
    if (!landmarks || landmarks.length < 478) return undefined;
    const bounds = landmarks.reduce((box, point) => ({
      left: Math.min(box.left, point.x), right: Math.max(box.right, point.x),
      top: Math.min(box.top, point.y), bottom: Math.max(box.bottom, point.y),
    }), { left: 1, right: 0, top: 1, bottom: 0 });
    const irises = [468, 473].map((centerIndex, eyeIndex) => {
      const center = landmarks[centerIndex];
      const ringStart = eyeIndex === 0 ? 469 : 474;
      let radius = 0;
      for (let index = ringStart; index < ringStart + 4; index++) {
        const point = landmarks[index];
        radius = Math.max(radius, Math.hypot(point.x - center.x, point.y - center.y));
      }
      return { x: center.x, y: center.y, radius: Math.max(radius, .003) };
    });
    return { irises, bounds };
  } catch {
    // The portrait still renders if the optional landmark model cannot load.
    return undefined;
  }
}

function smoothstep(edge0: number, edge1: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function maskCenterScore(mask: Float32Array, width: number, height: number) {
  let center = 0, centerCount = 0, border = 0, borderCount = 0;
  for (let y = 0; y < height; y += 3) for (let x = 0; x < width; x += 3) {
    const value = mask[y * width + x];
    const isCenter = x > width * .16 && x < width * .84 && y > height * .08 && y < height * .92;
    if (isCenter) { center += value; centerCount++; }
    else { border += value; borderCount++; }
  }
  return center / Math.max(1, centerCount) - border / Math.max(1, borderCount);
}

/** Runs on-device person segmentation and returns a real transparent PNG cutout. */
export async function createForegroundPng(source: HTMLCanvasElement): Promise<Blob> {
  const segmenter = await getSegmenter();
  const result = segmenter.segment(source);
  try {
    const masks = result.confidenceMasks;
    if (!masks?.length) throw new Error('The portrait segmenter did not return a foreground mask.');

    const labelIndex = segmenter.getLabels().findIndex(label => /person|foreground|human/i.test(label));
    let maskIndex = labelIndex >= 0 && labelIndex < masks.length ? labelIndex : 0;
    let mask = masks[maskIndex];
    if (labelIndex < 0 && masks.length > 1) {
      let best = -Infinity;
      masks.forEach((candidate, index) => {
        const score = maskCenterScore(candidate.getAsFloat32Array(), candidate.width, candidate.height);
        if (score > best) { best = score; maskIndex = index; mask = candidate; }
      });
    }
    let values = mask.getAsFloat32Array();
    if (maskCenterScore(values, mask.width, mask.height) < 0) {
      values = Float32Array.from(values, value => 1 - value);
    }

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = mask.width;
    maskCanvas.height = mask.height;
    const maskContext = maskCanvas.getContext('2d', { willReadFrequently: true });
    if (!maskContext) throw new Error('Could not create the foreground mask canvas.');
    const maskPixels = maskContext.createImageData(mask.width, mask.height);
    for (let i = 0; i < values.length; i++) {
      const alpha = Math.round(smoothstep(.2, .68, values[i]) * 255);
      const p = i * 4;
      maskPixels.data[p] = 255;
      maskPixels.data[p + 1] = 255;
      maskPixels.data[p + 2] = 255;
      maskPixels.data[p + 3] = alpha;
    }
    maskContext.putImageData(maskPixels, 0, 0);

    const output = document.createElement('canvas');
    output.width = source.width;
    output.height = source.height;
    const outputContext = output.getContext('2d', { willReadFrequently: true });
    if (!outputContext) throw new Error('Could not create the transparent portrait image.');
    outputContext.drawImage(source, 0, 0);
    const subjectAlpha = document.createElement('canvas');
    subjectAlpha.width = source.width;
    subjectAlpha.height = source.height;
    const alphaContext = subjectAlpha.getContext('2d', { willReadFrequently: true });
    if (!alphaContext) throw new Error('Could not apply the foreground mask.');
    alphaContext.imageSmoothingEnabled = true;
    alphaContext.imageSmoothingQuality = 'high';
    alphaContext.drawImage(maskCanvas, 0, 0, source.width, source.height);
    const subject = outputContext.getImageData(0, 0, source.width, source.height);
    const alpha = alphaContext.getImageData(0, 0, source.width, source.height).data;
    for (let i = 0; i < subject.data.length; i += 4) {
      subject.data[i + 3] = Math.round(subject.data[i + 3] * alpha[i + 3] / 255);
    }
    outputContext.putImageData(subject, 0, 0);

    const encodeCanvas = (target: HTMLCanvasElement, type: string, quality?: number) =>
      new Promise<Blob>((resolve, reject) =>
        target.toBlob(blob => (blob ? resolve(blob) : reject(new Error('Could not encode the transparent portrait.'))), type, quality),
      );

    // Prefer compact transparent WebP so uploads stay well below the 5 MB storage limit.
    let cutout = await encodeCanvas(output, 'image/webp', 0.92).catch(() => encodeCanvas(output, 'image/png'));
    if (cutout.size > 4_500_000) {
      const scaled = document.createElement('canvas');
      const factor = Math.sqrt(4_000_000 / cutout.size);
      scaled.width = Math.max(256, Math.round(output.width * factor));
      scaled.height = Math.max(256, Math.round(output.height * factor));
      const scaledCtx = scaled.getContext('2d');
      if (scaledCtx) {
        scaledCtx.drawImage(output, 0, 0, scaled.width, scaled.height);
        cutout = await encodeCanvas(scaled, 'image/webp', 0.88).catch(() => encodeCanvas(scaled, 'image/png'));
      }
    }
    return cutout;
  } finally {
    result.close();
  }
}

/** Decodes a generated transparent cutout to pixels for particle sampling. */
export async function readPortraitPixels(image: HTMLImageElement, maxDimension = 900, includeDebug = false, bodyMaxDimension = 1600) {
  const ratio = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas is unavailable');
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  let pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  let alreadyCutOut = false;
  let transparent = 0;
  for (let i = 3; i < pixels.data.length; i += 4) if (pixels.data[i] < 245) transparent++;
  alreadyCutOut = transparent / (pixels.data.length / 4) > .03;
  if (!alreadyCutOut) {
    const cutout = await createForegroundPng(canvas);
    const bitmap = await createImageBitmap(cutout);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  }
  let left = canvas.width, top = canvas.height, right = -1, bottom = -1;
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    if (pixels.data[(y * canvas.width + x) * 4 + 3] > 20) {
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }
  if (right < left || bottom < top) throw new Error('No foreground subject was found in the photograph.');
  const padding = Math.round(Math.max(right - left + 1, bottom - top + 1) * .045);
  left = Math.max(0, left - padding); top = Math.max(0, top - padding);
  right = Math.min(canvas.width - 1, right + padding); bottom = Math.min(canvas.height - 1, bottom + padding);
  const cropped = document.createElement('canvas');
  cropped.width = right - left + 1; cropped.height = bottom - top + 1;
  const croppedContext = cropped.getContext('2d', { willReadFrequently: true });
  if (!croppedContext) throw new Error('Could not crop the transparent portrait.');
  croppedContext.drawImage(canvas, left, top, cropped.width, cropped.height, 0, 0, cropped.width, cropped.height);
  const croppedPixels = croppedContext.getImageData(0, 0, cropped.width, cropped.height);
  const faceMotion = await detectFaceMotion(cropped);
  // Keep the established face sampling canvas intact. The body layer also receives original RGB
  // at a higher resolution, with the segmentation alpha upscaled from the same cutout bounds.
  const bodyRatio = Math.min(1, bodyMaxDimension / Math.max(image.naturalWidth, image.naturalHeight));
  const bodyFull = document.createElement('canvas');
  bodyFull.width = Math.max(1, Math.round(image.naturalWidth * bodyRatio));
  bodyFull.height = Math.max(1, Math.round(image.naturalHeight * bodyRatio));
  const bodyFullContext = bodyFull.getContext('2d', { willReadFrequently: true });
  if (!bodyFullContext) throw new Error('Could not create the high-resolution body source.');
  bodyFullContext.drawImage(image, 0, 0, bodyFull.width, bodyFull.height);
  const cropScale = bodyRatio / ratio;
  const bodyLeft = Math.max(0, Math.round(left * cropScale)), bodyTop = Math.max(0, Math.round(top * cropScale));
  const bodyRight = Math.min(bodyFull.width - 1, Math.round((right + 1) * cropScale) - 1);
  const bodyBottom = Math.min(bodyFull.height - 1, Math.round((bottom + 1) * cropScale) - 1);
  const bodyCanvas = document.createElement('canvas');
  bodyCanvas.width = Math.max(1, bodyRight - bodyLeft + 1); bodyCanvas.height = Math.max(1, bodyBottom - bodyTop + 1);
  const bodyContext = bodyCanvas.getContext('2d', { willReadFrequently: true });
  if (!bodyContext) throw new Error('Could not create the high-resolution body crop.');
  bodyContext.drawImage(bodyFull, bodyLeft, bodyTop, bodyCanvas.width, bodyCanvas.height, 0, 0, bodyCanvas.width, bodyCanvas.height);
  const maskCanvas = document.createElement('canvas'); maskCanvas.width = bodyCanvas.width; maskCanvas.height = bodyCanvas.height;
  const maskContext = maskCanvas.getContext('2d', { willReadFrequently: true });
  if (!maskContext) throw new Error('Could not resize the foreground mask for body sampling.');
  maskContext.imageSmoothingEnabled = true; maskContext.imageSmoothingQuality = 'high';
  maskContext.drawImage(cropped, 0, 0, maskCanvas.width, maskCanvas.height);
  const bodyPixels = bodyContext.getImageData(0, 0, bodyCanvas.width, bodyCanvas.height);
  const maskPixels = maskContext.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
  for (let i = 0; i < bodyPixels.data.length; i += 4) bodyPixels.data[i + 3] = Math.round(bodyPixels.data[i + 3] * maskPixels[i + 3] / 255);
  bodyContext.putImageData(bodyPixels, 0, 0);
  return { canvas: cropped, pixels: croppedPixels, bodyCanvas, bodyPixels, faceMotion, cutoutUrl: includeDebug ? cropped.toDataURL('image/png') : undefined };
}
