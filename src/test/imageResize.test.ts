import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AVATAR_SIZE,
  AvatarImageError,
  MAX_RESULT_BYTES,
  MAX_SOURCE_BYTES,
  MAX_ZOOM,
  WEBP_QUALITY,
  checkSourceFile,
  clampCropView,
  cropRect,
  decodeImage,
  downscaleSteps,
  encodeAvatar,
  initialCropView,
  panCropView,
  renderAvatar,
  zoomCropView,
} from '@/lib/imageResize';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const reason = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof AvatarImageError ? error.reason : `other: ${String(error)}`;
  }
  return 'resolved';
};

describe('crop geometry', () => {
  it('starts with the largest centred square', () => {
    expect(initialCropView(800, 600)).toEqual({ zoom: 1, x: 400, y: 300 });
    expect(cropRect(initialCropView(800, 600), 800, 600)).toEqual({ sx: 100, sy: 0, size: 600 });
    expect(cropRect(initialCropView(300, 900), 300, 900)).toEqual({ sx: 0, sy: 300, size: 300 });
  });

  it('keeps zoom and square inside the picture', () => {
    expect(clampCropView({ zoom: 0.2, x: -50, y: 9999 }, 800, 600)).toEqual({ zoom: 1, x: 300, y: 300 });
    expect(clampCropView({ zoom: 99, x: 0, y: 0 }, 800, 600)).toEqual({ zoom: MAX_ZOOM, x: 75, y: 75 });
    expect(clampCropView({ zoom: Number.NaN, x: Number.NaN, y: Number.NaN }, 800, 600)).toEqual({ zoom: 1, x: 400, y: 300 });
  });

  it('zooms around the centre and pans in screen pixels', () => {
    const zoomed = zoomCropView(initialCropView(800, 600), 2, 800, 600);
    expect(cropRect(zoomed, 800, 600)).toEqual({ sx: 250, sy: 150, size: 300 });
    // Dragging 100 screen px to the right on a 300 px stage shows 100 source px more on the left.
    const panned = panCropView(zoomed, 100, 0, 300, 800, 600);
    expect(panned).toEqual({ zoom: 2, x: 300, y: 300 });
    // Cannot leave the picture.
    expect(panCropView(zoomed, 10_000, -10_000, 300, 800, 600)).toEqual({ zoom: 2, x: 150, y: 450 });
  });

  it('downscales in halving steps for sharp results', () => {
    expect(downscaleSteps(2000)).toEqual([1000, 500, AVATAR_SIZE]);
    expect(downscaleSteps(512)).toEqual([AVATAR_SIZE]);
    expect(downscaleSteps(513)).toEqual([257, AVATAR_SIZE]);
    expect(downscaleSteps(100)).toEqual([AVATAR_SIZE]);
  });
});

describe('source checks', () => {
  it('rejects non-images, empty and huge files before decoding', () => {
    const check = (file: Blob) => {
      try {
        checkSourceFile(file);
        return 'ok';
      } catch (error) {
        return (error as AvatarImageError).reason;
      }
    };
    expect(check(new Blob(['x'], { type: 'text/html' }))).toBe('notImage');
    expect(check(new Blob([], { type: 'image/png' }))).toBe('decodeFailed');
    expect(check({ type: 'image/jpeg', size: MAX_SOURCE_BYTES + 1 } as Blob)).toBe('tooLarge');
    expect(check(new Blob(['x'], { type: 'image/heic' }))).toBe('ok');
    // Some systems report no type at all: try decoding.
    expect(check(new Blob(['x']))).toBe('ok');
  });

  it('reports a picture the browser cannot decode', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(() => Promise.reject(new DOMException('bad', 'InvalidStateError'))));
    // jsdom does not load images: the <img> fallback reports an error.
    // jsdom has no object URLs either.
    const originals = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
    const createObjectURL = vi.fn(() => 'blob:fake');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const imageProto = window.HTMLImageElement.prototype;
    const srcSetter = vi.spyOn(imageProto, 'src', 'set').mockImplementation(function (this: HTMLImageElement) {
      queueMicrotask(() => this.onerror?.(new Event('error')));
    });
    try {
      expect(await reason(decodeImage(new Blob(['not really'], { type: 'image/heic' })))).toBe('decodeFailed');
      expect(srcSetter).toHaveBeenCalledWith('blob:fake');
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake');
    } finally {
      Object.assign(URL, originals);
    }
  });

  it('uses createImageBitmap with the EXIF orientation applied', async () => {
    const bitmap = { width: 600, height: 400, close: vi.fn() };
    const create = vi.fn(() => Promise.resolve(bitmap));
    vi.stubGlobal('createImageBitmap', create);
    const image = await decodeImage(new Blob(['x'], { type: 'image/jpeg' }));
    expect(create).toHaveBeenCalledWith(expect.any(Blob), { imageOrientation: 'from-image' });
    expect(image).toMatchObject({ width: 600, height: 400, source: bitmap });
    image.close();
    expect(bitmap.close).toHaveBeenCalled();
  });
});

describe('rendering and encoding', () => {
  /** Canvas stand-in that records drawImage calls and answers toBlob with the given types. */
  const fakeCanvas = (blobTypes: Array<string | null> = [], blobSize = 1000) => {
    const draws: unknown[][] = [];
    const types = [...blobTypes];
    const requested: Array<[string, number | undefined]> = [];
    const make = (width: number, height: number) => {
      const ctx = { imageSmoothingEnabled: false, imageSmoothingQuality: 'low', drawImage: (...args: unknown[]) => draws.push([width, ...args]) };
      return {
        width,
        height,
        getContext: () => ctx,
        toBlob: (callback: BlobCallback, type: string, quality?: number) => {
          requested.push([type, quality]);
          const answer = types.shift();
          callback(answer === null || answer === undefined ? null : new Blob([new Uint8Array(blobSize)], { type: answer }));
        },
      } as unknown as HTMLCanvasElement;
    };
    return { make, draws, requested };
  };

  it('crops the source square and scales it down in steps to 256 px', () => {
    const { make, draws } = fakeCanvas();
    const source = {} as CanvasImageSource;
    const canvas = renderAvatar(source, { sx: 100, sy: 0, size: 1200 }, AVATAR_SIZE, make);
    expect(canvas.width).toBe(AVATAR_SIZE);
    expect(draws[0]).toEqual([600, source, 100, 0, 1200, 1200, 0, 0, 600, 600]);
    expect(draws.map((draw) => draw[0])).toEqual([600, 300, AVATAR_SIZE]);
  });

  it('encodes WebP when the browser can', async () => {
    const { make, requested } = fakeCanvas(['image/webp']);
    const blob = await encodeAvatar(make(256, 256));
    expect(blob.type).toBe('image/webp');
    expect(requested).toEqual([['image/webp', WEBP_QUALITY]]);
  });

  it('falls back to PNG when the browser returns another type (Safari) or nothing', async () => {
    const safari = fakeCanvas(['image/png', 'image/png']);
    expect((await encodeAvatar(safari.make(256, 256))).type).toBe('image/png');
    expect(safari.requested.map(([type]) => type)).toEqual(['image/webp', 'image/png']);

    const nothing = fakeCanvas([null, 'image/png']);
    expect((await encodeAvatar(nothing.make(256, 256))).type).toBe('image/png');
  });

  it('fails clearly when nothing can be encoded or the result is too large', async () => {
    expect(await reason(encodeAvatar(fakeCanvas([null, null]).make(256, 256)))).toBe('encodeFailed');
    expect(await reason(encodeAvatar(fakeCanvas(['image/bmp', 'image/bmp']).make(256, 256)))).toBe('encodeFailed');
    expect(await reason(encodeAvatar(fakeCanvas(['image/webp'], MAX_RESULT_BYTES + 1).make(256, 256)))).toBe('tooLarge');
  });
});
