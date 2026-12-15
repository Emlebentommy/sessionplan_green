/**
 * AvatarSettings — the "Profilbild" card of the profile settings: shows the
 * own picture (or the initials), lets the person choose a new one, cut out a
 * square (AvatarCropDialog) and remove it. The picture is scaled to 256 px
 * and re-encoded in the browser (`src/lib/imageResize.ts`), which also drops
 * metadata such as the location, before it is uploaded.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageUp, Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { describeAuthError } from '@/components/auth/authFormUtils';
import { useAuth } from '@/contexts/AuthContext';
import { deleteAvatar, uploadAvatar } from '@/lib/api/avatar';
import { AvatarImageError, createAvatarBlob, decodeImage, MAX_SOURCE_BYTES, type CropView, type DecodedImage } from '@/lib/imageResize';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { AvatarCropDialog } from './AvatarCropDialog';
import { SettingsCard } from './SettingsParts';

interface Selection {
  image: DecodedImage;
  previewUrl: string;
}

export function AvatarSettings() {
  const { t } = useTranslation('account');
  const { t: tAuth } = useTranslation('auth');
  const { user, setUser } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cropError, setCropError] = useState<string | null>(null);

  // Free the decoded picture and its object URL when the dialog closes or the card unmounts.
  useEffect(() => () => {
    if (selection) {
      selection.image.close();
      URL.revokeObjectURL(selection.previewUrl);
    }
  }, [selection]);

  if (!user) return null;
  const hasPicture = Boolean(user.avatarUrl);

  const imageErrorMessage = (reason: AvatarImageError['reason']) =>
    t(`avatar.errors.${reason}`, { max: Math.round(MAX_SOURCE_BYTES / (1024 * 1024)) });

  const handleFile = async (file: File) => {
    setError(null);
    setCropError(null);
    setPreparing(true);
    try {
      const image = await decodeImage(file);
      setSelection({ image, previewUrl: URL.createObjectURL(file) });
    } catch (caught) {
      setError(imageErrorMessage(caught instanceof AvatarImageError ? caught.reason : 'decodeFailed'));
    } finally {
      setPreparing(false);
    }
  };

  const handleApply = async (view: CropView) => {
    if (!selection) return;
    setSaving(true);
    setCropError(null);
    try {
      const blob = await createAvatarBlob(selection.image, view);
      setUser(await uploadAvatar(blob));
      setSelection(null);
      toast.success(t('avatar.saved'));
    } catch (caught) {
      setCropError(caught instanceof AvatarImageError
        ? imageErrorMessage(caught.reason)
        : describeAuthError(caught, tAuth, { shownFields: [] }).message ?? t('avatar.errors.uploadFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setConfirmRemove(false);
    setError(null);
    setRemoving(true);
    try {
      setUser(await deleteAvatar());
      toast.success(t('avatar.removed'));
    } catch (caught) {
      setError(describeAuthError(caught, tAuth).message ?? t('avatar.errors.removeFailed'));
    } finally {
      setRemoving(false);
    }
  };

  const busy = preparing || saving || removing;

  return (
    <SettingsCard title={t('avatar.title')} description={t('avatar.description')}>
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center">
        <UserAvatar
          user={user}
          size="xl"
          decorative={false}
          label={hasPicture ? t('avatar.current') : t('avatar.placeholder')}
        />
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              aria-busy={preparing || undefined}
              aria-describedby="avatar-hint"
              onClick={() => fileInputRef.current?.click()}
            >
              {preparing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ImageUp aria-hidden="true" />}
              {hasPicture ? t('avatar.change') : t('avatar.choose')}
            </Button>
            {hasPicture && (
              <Button type="button" variant="ghost" disabled={busy} aria-busy={removing || undefined} onClick={() => setConfirmRemove(true)}>
                {removing ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
                {t('avatar.remove')}
              </Button>
            )}
          </div>
          <p id="avatar-hint" className="text-xs text-muted-foreground">{t('avatar.hint')}</p>
          {error && <p role="alert" className="text-sm text-destructive-text">{error}</p>}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
          data-testid="avatar-file-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void handleFile(file);
          }}
        />
      </div>

      {selection && (
        <AvatarCropDialog
          open
          previewUrl={selection.previewUrl}
          width={selection.image.width}
          height={selection.image.height}
          busy={saving}
          error={cropError}
          onApply={(view) => void handleApply(view)}
          onCancel={() => {
            setSelection(null);
            setCropError(null);
          }}
        />
      )}

      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t('avatar.removeConfirm.title')}
        description={t('avatar.removeConfirm.description')}
        confirmLabel={t('avatar.remove')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void handleRemove()}
      />
    </SettingsCard>
  );
}
