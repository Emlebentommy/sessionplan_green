import { useState, useEffect, useId, useRef } from 'react';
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
import type { Team } from '@/types/workshop';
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
   * "Ohne Team"; without `teamSelect` it is undefined.
   */
  onSave: (name: string, color: string, teamId?: string | null) => void;
  onCancel: () => void;
  onDelete?: () => void;
  /** Persons: a team selection ("Ohne Team" or one of `teams`), shown only when there are teams. */
  teamSelect?: { teams: Team[]; initialTeamId: string | null };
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
}: InlineEntityFormProps) => {
  const { t } = useTranslation('common');
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState(initialColor);
  const initialTeamId = teamSelect?.initialTeamId ?? null;
  const [teamId, setTeamId] = useState<string | null>(initialTeamId);
  const inputRef = useRef<HTMLInputElement>(null);
  const teamLabelId = useId();
  const nameInputId = useId();
  const showTeamSelect = !!teamSelect && teamSelect.teams.length > 0;

  useEffect(() => {
    setName(initialName);
    setColor(initialColor);
  }, [initialName, initialColor]);

  useEffect(() => {
    setTeamId(initialTeamId);
  }, [initialTeamId]);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const isValid = name.trim().length > 0;
  const trimmedName = name.trim();
  const isDirty =
    trimmedName !== initialName ||
    color.toLowerCase() !== initialColor.toLowerCase() ||
    (showTeamSelect && teamId !== initialTeamId);

  const handleSubmit = () => {
    if (!isValid) return;
    if (showTeamSelect) onSave(trimmedName, color, teamId);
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
            if (isValid && (isDirty || onDelete === undefined)) {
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
      {showTeamSelect && (
        <div className="flex items-center gap-2 px-2">
          <span id={teamLabelId} className="text-xs text-muted-foreground shrink-0">{t('sidebar.team')}</span>
          <Select value={teamId ?? NO_TEAM} onValueChange={(value) => setTeamId(value === NO_TEAM ? null : value)}>
            <SelectTrigger aria-labelledby={teamLabelId} className="h-7 text-sm">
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
          disabled={!isValid || (onDelete !== undefined && !isDirty)}
          className="h-7 px-2 ml-auto"
        >
          {submitLabel ?? t('dialog.save')}
        </Button>
      </div>
    </div>
  );
};
