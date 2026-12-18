/**
 * Touch targets of the planner tools (coarse pointers): the dock grabber,
 * „Zurück zu …“ and „Vorlagen verwalten“ get an invisible hit area of at
 * least 44 px (the layout stays), menu items (row „…“, header „…“) get the
 * height itself. Checked on the stylesheet (jsdom has no layout).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');

describe('touch targets in the tools UI', () => {
  const block = (() => {
    const start = css.indexOf('/* Touch: at least 44 px to hit');
    expect(start).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf('\n  }\n', start));
  })();

  it('enlarges the hit area of the grabber, the back link and „Vorlagen verwalten“ without moving anything', () => {
    expect(block).toContain('@media (pointer: coarse)');
    // 20 px + 2 × 12 px = 44 px; 16 px + 2 × 14 px = 44 px.
    expect(block).toMatch(/\.tools-dock-grabber::before \{ content: ''; position: absolute; inset: -12px 0; \}/);
    expect(block).toMatch(/\.tools-back-link::before,\s*\[data-manage-templates\]::before \{ content: ''; position: absolute; inset: -14px -4px; \}/);
  });

  it('gives every menu item at least 44 px of height', () => {
    expect(block).toMatch(/\[role="menuitem"\],\s*\[role="menuitemcheckbox"\],\s*\[role="menuitemradio"\] \{ min-height: 2\.75rem; \}/);
  });
});
