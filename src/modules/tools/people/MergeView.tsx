/**
 * MergeView — „Mit Konto zusammenlegen“ as a view of „Mitwirkende“
 * (SIDEBAR_SPEC §3.7, PEOPLE-FE's MergePersonForm hosted unchanged with the
 * person fixed): which account with access the person stands for. The form
 * brings its own „Abbrechen“ / „Zusammenlegen“ and shows the server's
 * refusal inline; the view stays open then.
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { MergePersonForm } from '@/components/share/MergePersonForm';
import type { PersonMergeEnv } from '@/lib/personMerge';
import { useToolsPanelEnv } from '../panelEnv';
import { PanelBody, PanelHeader } from '../PanelParts';

interface MergeViewProps {
  personId: string;
  env: PersonMergeEnv;
  onDone: () => void;
  onCancel: () => void;
}

export const MergeView = ({ personId, env, onDone, onCancel }: MergeViewProps) => {
  const { t } = useTranslation('common');
  const panel = useToolsPanelEnv();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      data-panel-view="merge"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        // Escape anywhere in the view goes back to the list (the form handles its own first).
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <PanelHeader
        tool="people"
        title={t('tools.view.merge')}
        titleId={titleId}
        back={{ label: t('tools.back', { panel: t('tools.people.label') }), onClick: onCancel }}
        closeLabel={t('tools.people.close')}
        onClose={panel.close}
        focusTitle
      />
      <PanelBody className="px-3 py-3">
        <MergePersonForm
          env={env}
          fixed={{ kind: 'person', personId }}
          showTitle={false}
          onDone={onDone}
          onCancel={onCancel}
          className="border-0 bg-transparent p-0"
        />
      </PanelBody>
    </section>
  );
};
