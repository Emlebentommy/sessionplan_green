import { useState, useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2, X } from 'lucide-react';
import { Input } from '@/components/primitives/input';
import { Button } from '@/components/primitives/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/primitives/select';
import { NumberInput } from '@/components/atoms/NumberInput';
import type { Team } from '@/types/workshop';
import { DEFAULT_BLOCK_DURATION, MAX_DEFAULT_DURATION, MIN_DEFAULT_DURATION } from '@/lib/workshopDefaults';
import { ColorPicker } from './atoms/ColorPicker';

/** Value of the "Ohne Team" option (a Radix Select item cannot have an empty value). */
const NO_TEAM = '__none__';

interface InlineEntityFormProps {
  initialName: string;
  initialColor: string;
  namePlaceholder: string;
  /** Visible label of the name field; without it the placeholder names the field. */
  nameLabel?: string;
  /** Text of the submit button; default "Speichern" (forms that create something say "Hinzufügen"). */
  submitLabel?: string;
  /** Accessible name of the form, e.g. "Edit person". */
  label: string;
  /**
   * `teamId` is only passed with `teamSelect`: the chosen team, or null for
   * "Ohne Team"; without `teamSelect` it is undefined. `defaultDuration` is
   * only passed with `durationInput`: minutes, or null for none (15).
   */
  onSave: (name: string, color: string, teamId?: string | null, defaultDuration?: number | null) => void;
  onCancel: () => void;
  onDelete?: () => void;
  /**
   * Persons: a team selection ("Ohne Team" or one of `teams`), shown only when
   * there are teams. `warning` names why a chosen team cannot be saved (e.g.
   * field visibility); the form then shows it and cannot be saved.
   */
  teamSelect?: { teams: Team[]; initialTeamId: string | null; warning?: (teamId: string | null) => string | null };
  /** Categories: a "Standarddauer" field (minutes; null = none, shown as 15). */
  durationInput?: { initial: number | null };
  /** Extra content below the fields (e.g. the account a person is linked to). */
  footer?: ReactNode;
}

export const InlineEntityForm = ({
  initialName,
  initialColor,
  namePlaceholder,
  nameLabel,
  submitLabel,
  label,
  onSave,
  onCancel,
  onDelete,
  teamSelect,
  durationInput,
  footer,
}: InlineEntityFormProps) => {
  const { t } = useTranslation('common');
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState(initialColor);
  const initialTeamId = teamSelect?.initialTeamId ?? null;
  const [teamId, setTeamId] = useState<string | null>(initialTeamId);
  const inputRef = useRef<HTMLInputElement>(null);
  const teamLabelId = useId();
  const nameInputId = useId();
  const durationId = useId();
  const showTeamSelect = !!teamSelect && teamSelect.teams.length > 0;
  const initialDuration = durationInput?.initial ?? null;
  const [duration, setDurationState] = useState<number | null>(initialDuration);
  // The settled minutes, also right after the field applied them on Enter (before a re-render).
  const durationRef = useRef<number | null>(initialDuration);
  const setDuration = (value: number | null) => {
    durationRef.current = value;
    setDurationState(value);
  };
  const submitAfterDurationBlurRef = useRef(false);

  useEffect(() => {
    setName(initialName);
    setColor(initialColor);
  }, [initialName, initialColor]);

  useEffect(() => {
    setTeamId(initialTeamId);
  }, [initialTeamId]);

  useEffect(() => {
    durationRef.current = initialDuration;
    setDurationState(initialDuration);
  }, [initialDuration]);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const isValid = name.trim().length > 0;
  const trimmedName = name.trim();
  const isDirtyExceptDuration =
    trimmedName !== initialName ||
    color.toLowerCase() !== initialColor.toLowerCase() ||
    (showTeamSelect && teamId !== initialTeamId);
  const isDirty = isDirtyExceptDuration || (!!durationInput && duration !== initialDuration);
  // Only a changed team can be refused; the team the person already has always stays possible.
  const teamWarning = showTeamSelect && teamId !== initialTeamId ? teamSelect.warning?.(teamId) ?? null : null;
  const canSave = isValid && !teamWarning;

  const handleSubmit = () => {
    if (!canSave) return;
    if (durationInput) onSave(trimmedName, color, showTeamSelect ? teamId : undefined, durationRef.current);
    else if (showTeamSelect) onSave(trimmedName, color, teamId);
    else onSave(trimmedName, color);
  };

  return (
    <div
      className="p-2.5 bg-muted/60 border border-border/60 rounded-lg space-y-2 mx-1 my-0.5"
      role="group"
      aria-label={label}
      onKeyDown={(e) => {
        // Escape in the open team list only closes the list.
        if (e.key === 'Escape' && !(e.target instanceof Element && e.target.closest('[role="listbox"]'))) {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      {nameLabel && (
        <label htmlFor={nameInputId} className="block px-0.5 text-xs font-medium text-muted-foreground">
          {nameLabel}
        </label>
      )}
      <div className="flex bg-muted items-center gap-2">
        <Input
          ref={inputRef}
          id={nameInputId}
          aria-label={nameLabel ? undefined : namePlaceholder}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            if (canSave && (isDirty || onDelete === undefined)) {
              e.preventDefault();
              handleSubmit();
            } else if (!isDirty) {
              // Nothing changed: Enter closes the form like a save would.
              e.preventDefault();
              onCancel();
            }
          }}
          placeholder={namePlaceholder}
          className="h-7 text-sm pr-7"
        />
        <Button variant="plain" size="none"
          type="button"
          onClick={onCancel}
          title={t('dialog.cancel')}
          aria-label={t('dialog.cancel')}
          className="rounded text-muted-foreground hover:text-foreground hover:bg-muted-foreground/10 transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </Button>
      </div>
      <ColorPicker value={color} onChange={setColor} />
      {durationInput && (
        <div className="space-y-1 px-2">
          <div className="flex items-center gap-2">
            <label htmlFor={durationId} className="shrink-0 text-xs text-muted-foreground">{t('sidebar.defaultDuration')}</label>
            <NumberInput
              id={durationId}
              value={duration ?? DEFAULT_BLOCK_DURATION}
              onValueChange={setDuration}
              onEmpty={() => setDuration(null)}
              min={MIN_DEFAULT_DURATION}
              max={MAX_DEFAULT_DURATION}
              aria-describedby={`${durationId}-hint`}
              onKeyDown={(e) => {
                // Enter submits like in the name field, with the minutes the field settles on when it blurs.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitAfterDurationBlurRef.current = true;
              }}
              onBlur={() => {
                if (!submitAfterDurationBlurRef.current) return;
                submitAfterDurationBlurRef.current = false;
                // Like Enter in the name field: an unchanged edit form just closes.
                const unchanged = onDelete !== undefined && !isDirtyExceptDuration && durationRef.current === initialDuration;
                if (unchanged) onCancel();
                else handleSubmit();
              }}
              className="h-7 w-16 text-sm"
            />
            <span className="text-xs text-muted-foreground">{t('units.min')}</span>
          </div>
          <p id={`${durationId}-hint`} className="text-xs text-muted-foreground">{t('sidebar.defaultDurationHint')}</p>
        </div>
      )}
      {showTeamSelect && (
        <div className="flex items-center gap-2 px-2">
          <span id={teamLabelId} className="text-xs text-muted-foreground shrink-0">{t('sidebar.team')}</span>
          <Select value={teamId ?? NO_TEAM} onValueChange={(value) => setTeamId(value === NO_TEAM ? null : value)}>
            <SelectTrigger
              aria-labelledby={teamLabelId}
              aria-describedby={teamWarning ? `${teamLabelId}-warning` : undefined}
              className="h-7 text-sm"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TEAM}>{t('sidebar.noTeam')}</SelectItem>
              {teamSelect.teams.map((team) => (
                <SelectItem key={team.id} value={team.id}>{team.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {teamWarning && (
        <p id={`${teamLabelId}-warning`} role="status" className="px-2 text-xs text-destructive-text" data-team-warning="">
          {teamWarning}
        </p>
      )}
      {footer}
      <div className="flex items-center gap-1">
        {onDelete ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onDelete}
            className="h-7 px-2 text-destructive-text hover:text-destructive-text hover:bg-destructive/10 gap-1"
            title={t('actions.delete')}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <span />
        )}
        <Button
          type="button"
          size="sm"
          onClick={handleSubmit}
          disabled={!canSave || (onDelete !== undefined && !isDirty)}
          className="h-7 px-2 ml-auto"
        >
          {submitLabel ?? t('dialog.save')}
        </Button>
      </div>
    </div>
  );
};
