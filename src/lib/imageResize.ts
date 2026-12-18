/**
 * imageResize — turns a picture the person chose into a profile picture in
 * the browser: decode (EXIF orientation applied), cut out a square, scale it
 * to {@link AVATAR_SIZE} px and encode it again as WebP (PNG where the
 * browser cannot encode WebP, e.g. Safari). Re-encoding drops all metadata
 * (camera, location …); the server checks the result once more.
 *
 * The geometry (crop view, pan, zoom, downscale steps) is pure and tested on
 * its own; decoding and encoding need a real browser.
 */

/** Side length of the stored picture (px). */
export const AVATAR_SIZE = 256;
/** Largest source file we try to decode (bigger photos would use a lot of memory). */
export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
/** Largest result the server accepts (see `src/lib/api/avatar.ts`). */
export const MAX_RESULT_BYTES = 512 * 1024;
/** Strongest zoom of the crop dialog (1 = the largest square that fits). */
export const MAX_ZOOM = 4;
/** WebP quality: small files, no visible artefacts at 256 px. */
export const WEBP_QUALITY = 0.85;

export type AvatarImageErrorReason = 'notImage' | 'tooLarge' | 'decodeFailed' | 'encodeFailed';

/** A picture that cannot become a profile picture; `reason` selects the message. */
export class AvatarImageError extends Error {
  constructor(readonly reason: AvatarImageErrorReason) {
    super(`avatar image: ${reason}`);
    this.name = 'AvatarImageError';
  }
}

// ── Geometry ──────────────────────────────────────────────────────────────────

/** Visible square: zoom ≥ 1 and its centre in source pixels. */
export interface CropView {
  zoom: number;
  x: number;
  y: number;
}

/** Square of the source that becomes the picture (source pixels). */
export interface CropRect {
  sx: number;
  sy: number;
  size: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finiteOr = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback);

/** The largest centred square (zoom 1). */
export const initialCropView = (width: number, height: number): CropView => ({ zoom: 1, x: width / 2, y: height / 2 });

/** Keeps the zoom in 1…{@link MAX_ZOOM} and the square inside the picture. */
export const clampCropView = (view: CropView, width: number, height: number): CropView => {
  const zoom = clamp(finiteOr(view.zoom, 1), 1, MAX_ZOOM);
  const half = Math.min(width, height) / zoom / 2;
  return {
    zoom,
    x: clamp(finiteOr(view.x, width / 2), half, width - half),
    y: clamp(finiteOr(view.y, height / 2), half, height - half),
  };
};

/** The source square of a view. */
export const cropRect = (view: CropView, width: number, height: number): CropRect => {
  const clamped = clampCropView(view, width, height);
  const size = Math.min(width, height) / clamped.zoom;
  return { sx: clamped.x - size / 2, sy: clamped.y - size / 2, size };
};

/**
 * Moves the picture by (dx, dy) screen pixels inside a stage of `stagePx`
 * pixels (dragging right shows more of the left side).
 */
export const panCropView = (view: CropView, dx: number, dy: number, stagePx: number, width: number, height: number): CropView => {
  const { size } = cropRect(view, width, height);
  const scale = size / Math.max(1, stagePx);
  return clampCropView({ ...view, x: view.x - dx * scale, y: view.y - dy * scale }, width, height);
};

/** Changes the zoom around the current centre. */
export const zoomCropView = (view: CropView, zoom: number, width: number, height: number): CropView =>
  clampCropView({ ...view, zoom }, width, height);

/**
 * Sizes of the intermediate steps for a sharp downscale: halve while the
 * picture is more than twice the target, then the target itself
 * (2000 → 256: [1000, 500, 256]). One step when the source is small.
 */
export const downscaleSteps = (from: number, to: number = AVATAR_SIZE): number[] => {
  const steps: number[] = [];
  let current = from;
  while (current / 2 > to * 1.0001 && steps.length < 12) {
    current = Math.round(current / 2);
    steps.push(current);
  }
  steps.push(to);
  return steps;
};

// ── Decoding ──────────────────────────────────────────────────────────────────

/** A decoded picture with its oriented size; call `close()` when done. */
export interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  close(): void;
}

/** Size and type checks before decoding. */
export const checkSourceFile = (file: Blob): void => {
  if (file.type && !file.type.startsWith('image/')) throw new AvatarImageError('notImage');
  if (file.size === 0) throw new AvatarImageError('decodeFailed');
  if (file.size > MAX_SOURCE_BYTES) throw new AvatarImageError('tooLarge');
};

const decodeWithElement = (file: Blob): Promise<DecodedImage> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(url);
        reject(new AvatarImageError('decodeFailed'));
        return;
      }
      resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new AvatarImageError('decodeFailed'));
    };
    img.src = url;
  });

/**
 * Decodes a file the person chose. Uses `createImageBitmap` with the EXIF
 * orientation applied, else an `<img>` (which applies it as well).
 *
 * @throws {AvatarImageError} `notImage`, `tooLarge` or `decodeFailed` (e.g. HEIC outside Safari).
 */
export const decodeImage = async (file: Blob): Promise<DecodedImage> => {
  checkSourceFile(file);
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Unsupported option or format: the <img> path below decides.
    }
  }
  return decodeWithElement(file);
};

// ── Rendering & encoding ─────────────────────────────────────────────────────

export type CanvasFactory = (width: number, height: number) => HTMLCanvasElement;

const createCanvas: CanvasFactory = (width, height) => {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

const context2d = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new AvatarImageError('encodeFailed');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return ctx;
};

/** Draws the square `rect` of `source` into a `size` × `size` canvas (halving steps for large sources). */
export const renderAvatar = (
  source: CanvasImageSource,
  rect: CropRect,
  size: number = AVATAR_SIZE,
  makeCanvas: CanvasFactory = createCanvas,
): HTMLCanvasElement => {
  const steps = downscaleSteps(rect.size, size);
  let canvas = makeCanvas(steps[0], steps[0]);
  context2d(canvas).drawImage(source, rect.sx, rect.sy, rect.size, rect.size, 0, 0, steps[0], steps[0]);
  for (const step of steps.slice(1)) {
    const next = makeCanvas(step, step);
    context2d(next).drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, step, step);
    canvas = next;
  }
  return canvas;
};

const toBlob = (canvas: Pick<HTMLCanvasElement, 'toBlob'>, type: string, quality?: number): Promise<Blob | null> =>
  new Promise((resolve) => {
    try {
      canvas.toBlob(resolve, type, quality);
    } catch {
      resolve(null);
    }
  });

/**
 * Encodes as WebP, or as PNG where the browser silently returns another type
 * (Safari cannot encode WebP).
 *
 * @throws {AvatarImageError} `encodeFailed`, or `tooLarge` above {@link MAX_RESULT_BYTES}.
 */
export const encodeAvatar = async (canvas: Pick<HTMLCanvasElement, 'toBlob'>): Promise<Blob> => {
  let blob = await toBlob(canvas, 'image/webp', WEBP_QUALITY);
  if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/png');
  if (!blob || (blob.type !== 'image/webp' && blob.type !== 'image/png') || blob.size === 0) {
    throw new AvatarImageError('encodeFailed');
  }
  if (blob.size > MAX_RESULT_BYTES) throw new AvatarImageError('tooLarge');
  return blob;
};

/** The finished profile picture for a decoded image and the chosen view. */
export const createAvatarBlob = (image: DecodedImage, view: CropView): Promise<Blob> =>
  encodeAvatar(renderAvatar(image.source, cropRect(view, image.width, image.height)));
