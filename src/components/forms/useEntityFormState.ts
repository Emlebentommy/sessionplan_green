/**
 * useEntityFormState — the state of a small entity form: a category, a
 * person or a team (name, colour; a person's team with its field-visibility
 * warning; a category's default duration).
 *
 * Shared by the details dialog's inline form (InlineEntityForm) and the
 * detail views of the planner's tool panels (src/modules/tools), so both
 * validate and compare the same way.
 */
import { useEffect, useRef, useState } from 'react';
import type { Team } from '@/types/workshop';

export interface EntityTeamSelect {
  teams: Team[];
  initialTeamId: string | null;
  /** Why the chosen team cannot be saved (field visibility), or null. */
  warning?: (teamId: string | null) => string | null;
}

export interface EntityFormOptions {
  initialName: string;
  initialColor: string;
  /** Persons: a team selection, offered only when there are teams. */
  teamSelect?: EntityTeamSelect;
  /** Categories: a default duration (minutes; null = none). */
  durationInput?: { initial: number | null };
}

export interface EntityFormValues {
  name: string;
  color: string;
  /** Only with a shown team selection: the chosen team or null for none. */
  teamId?: string | null;
  /** Only with `durationInput`: minutes or null for none. */
  defaultDuration?: number | null;
}

export interface EntityFormState {
  name: string;
  setName: (name: string) => void;
  color: string;
  setColor: (color: string) => void;
  teamId: string | null;
  setTeamId: (teamId: string | null) => void;
  /** A team selection is shown (there are teams). */
  showTeamSelect: boolean;
  duration: number | null;
  setDuration: (minutes: number | null) => void;
  /** The settled minutes, also right after the field applied them on Enter (before a re-render). */
  durationRef: { readonly current: number | null };
  initialDuration: number | null;
  trimmedName: string;
  /** Something other than the duration differs from the initial values. */
  isDirtyExceptDuration: boolean;
  isDirty: boolean;
  /** Why the chosen team cannot be saved, or null (only a changed team can be refused). */
  teamWarning: string | null;
  /** A name is given and no warning blocks saving. */
  canSave: boolean;
  /** The values to save (team and duration only where the form has them). */
  values: () => EntityFormValues;
}

export const useEntityFormState = ({ initialName, initialColor, teamSelect, durationInput }: EntityFormOptions): EntityFormState => {
  const [name, setName] = useState(initialName);
  const [color, setColor] = useState(initialColor);
  const initialTeamId = teamSelect?.initialTeamId ?? null;
  const [teamId, setTeamId] = useState<string | null>(initialTeamId);
  const showTeamSelect = !!teamSelect && teamSelect.teams.length > 0;
  const initialDuration = durationInput?.initial ?? null;
  const [duration, setDurationState] = useState<number | null>(initialDuration);
  const durationRef = useRef<number | null>(initialDuration);
  const setDuration = (value: number | null) => {
    durationRef.current = value;
    setDurationState(value);
  };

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

  const trimmedName = name.trim();
  const isDirtyExceptDuration =
    trimmedName !== initialName ||
    color.toLowerCase() !== initialColor.toLowerCase() ||
    (showTeamSelect && teamId !== initialTeamId);
  const isDirty = isDirtyExceptDuration || (!!durationInput && duration !== initialDuration);
  const teamWarning = showTeamSelect && teamId !== initialTeamId ? teamSelect?.warning?.(teamId) ?? null : null;
  const canSave = trimmedName.length > 0 && !teamWarning;

  return {
    name,
    setName,
    color,
    setColor,
    teamId,
    setTeamId,
    showTeamSelect,
    duration,
    setDuration,
    durationRef,
    initialDuration,
    trimmedName,
    isDirtyExceptDuration,
    isDirty,
    teamWarning,
    canSave,
    values: () => ({
      name: trimmedName,
      color,
      ...(showTeamSelect && { teamId }),
      ...(durationInput && { defaultDuration: durationRef.current }),
    }),
  };
};
