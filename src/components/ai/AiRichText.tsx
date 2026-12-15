/**
 * AiRichText — a text of the `ai` namespace with inline markup: `<code>…</code>`
 * for commands, flags and file names (monospace, wraps anywhere) and
 * `<url>…</url>` for one external address (opens in a new tab; not `<link>`,
 * which the Trans parser treats as a void HTML element). Everything else stays
 * plain text (react-i18next `Trans`, no HTML from the translations).
 */
import { Trans, useTranslation } from 'react-i18next';

interface AiRichTextProps {
  i18nKey: string;
  values?: Record<string, unknown>;
  /** Target of `<url>…</url>` in the text (https only). */
  href?: string;
}

export function AiRichText({ i18nKey, values, href }: AiRichTextProps) {
  const { t } = useTranslation('ai');
  return (
    <Trans
      t={t}
      i18nKey={i18nKey}
      values={values}
      components={{
        code: <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground [overflow-wrap:anywhere]" />,
        url: href ? (
          // Trans puts the link text in.
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="ui-focus rounded-sm font-medium text-primary-text underline underline-offset-4 [overflow-wrap:anywhere]"
          />
        ) : (
          <span />
        ),
      }}
    />
  );
}
