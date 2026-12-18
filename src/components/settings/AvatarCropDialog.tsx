/**
 * AvatarCropDialog — choose the square part of a picture that becomes the
 * profile picture. The picture can be moved by dragging (mouse, touch, pen)
 * or with the arrow keys, and zoomed with the slider or +/−; the circle
 * shows what others will see. Geometry: `src/lib/imageResize.ts`.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Loader2 } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import {
  MAX_ZOOM,
  cropRect,
  initialCropView,
  panCropView,
  zoomCropView,
  type CropView,
} from '@/lib/imageResize';

/** Screen pixels per arrow key press (Shift: four times as far). */
const KEY_STEP_PX = 10;
const ZOOM_STEP = 0.25;
/** Fallback when the stage has no layout (tests). */
const DEFAULT_STAGE_PX = 288;

export interface AvatarCropDialogProps {
  open: boolean;
  /** Object URL of the chosen picture (for the preview). */
  previewUrl: string | null;
  /** Oriented size of the decoded picture. */
  width: number;
  height: number;
  busy: boolean;
  /** Problem while preparing or saving, shown in the dialog. */
  error: string | null;
  onApply(view: CropView): void;
  onCancel(): void;
}

export function AvatarCropDialog({ open, previewUrl, width, height, busy, error, onApply, onCancel }: AvatarCropDialogProps) {
  const { t } = useTranslation('account');
  const [view, setView] = useState<CropView>(() => initialCropView(width, height));
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const hintId = useId();
  const zoomId = useId();

  // A new picture starts centred at zoom 1.
  useEffect(() => {
    setView(initialCropView(width, height));
  }, [previewUrl, width, height]);

  const stagePx = () => stageRef.current?.getBoundingClientRect().width || DEFAULT_STAGE_PX;
  const pan = (dx: number, dy: number) => setView((current) => panCropView(current, dx, dy, stagePx(), width, height));
  const zoomTo = (zoom: number) => setView((current) => zoomCropView(current, zoom, width, height));

  const rect = cropRect(view, width, height);
  // The <img> covers the whole picture; the stage shows the square `rect`.
  const imageStyle = rect.size > 0 ? {
    width: `${(width / rect.size) * 100}%`,
    height: `${(height / rect.size) * 100}%`,
    left: `${(-rect.sx / rect.size) * 100}%`,
    top: `${(-rect.sy / rect.size) * 100}%`,
  } : undefined;

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (busy) return;
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    pan(event.clientX - drag.x, event.clientY - drag.y);
    dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    const step = event.shiftKey ? KEY_STEP_PX * 4 : KEY_STEP_PX;
    // Arrow keys move the picture, like dragging it.
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0],
      ArrowRight: [-step, 0],
      ArrowUp: [0, step],
      ArrowDown: [0, -step],
    };
    if (moves[event.key]) {
      event.preventDefault();
      pan(...moves[event.key]);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      zoomTo(view.zoom + ZOOM_STEP);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      zoomTo(view.zoom - ZOOM_STEP);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent className="max-w-md" onInteractOutside={(event) => busy && event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t('avatar.crop.title')}</DialogTitle>
          <DialogDescription>{t('avatar.crop.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div
            ref={stageRef}
            role="group"
            tabIndex={0}
            aria-label={t('avatar.crop.stage')}
            aria-describedby={hintId}
            aria-busy={busy || undefined}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={handleKeyDown}
            className="ui-focus relative mx-auto aspect-square w-full max-w-72 cursor-grab touch-none select-none overflow-hidden rounded-md bg-muted active:cursor-grabbing"
          >
            {previewUrl && (
              <img
                src={previewUrl}
                alt=""
                draggable={false}
                className="pointer-events-none absolute max-w-none"
                style={imageStyle}
              />
            )}
            {/* Darkens everything outside the circle that others will see. */}
            <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_9999px_rgba(0,0,0,0.5)] ring-2 ring-white/80" />
          </div>
          <p id={hintId} className="text-center text-xs text-muted-foreground">{t('avatar.crop.keyboardHint')}</p>

          <div className="space-y-1.5">
            <label htmlFor={zoomId} className="text-sm font-medium">{t('avatar.crop.zoom')}</label>
            <input
              id={zoomId}
              type="range"
              min={1}
              max={MAX_ZOOM}
              step={0.05}
              value={view.zoom}
              disabled={busy}
              onChange={(event) => zoomTo(Number(event.target.value))}
              aria-valuetext={`${Math.round(view.zoom * 100)} %`}
              className="ui-focus w-full accent-[hsl(var(--primary))]"
            />
          </div>

          {error && (
            <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive-text">
              {error}
            </p>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            {t('avatar.crop.cancel')}
          </Button>
          <Button type="button" disabled={busy || !previewUrl} aria-busy={busy} onClick={() => onApply(view)}>
            {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Check aria-hidden="true" />}
            {busy ? t('avatar.crop.applying') : t('avatar.crop.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
