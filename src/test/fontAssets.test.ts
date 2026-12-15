import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { FONT_FAMILY_OPTIONS, FONT_FAMILY_VALUES } from '@/lib/theme/design';

/*
 * The bundled fonts (public/assets): every file the stylesheet and the
 * pre-paint preload name exists, PT Sans is declared as intended (upright
 * 400/700 only, swap, unicode ranges) and ships with its OFL license.
 */

const css = readFileSync('public/assets/ui-theme.css', 'utf8');
const prePaint = readFileSync('public/assets/pre-paint.js', 'utf8');

const fontFaces = (family: string) =>
  [...css.matchAll(/@font-face\s*{([^}]*)}/g)]
    .map((match) => match[1])
    .filter((body) => body.includes(`font-family: '${family}'`));

describe('bundled fonts', () => {
  it('has every woff2 file the stylesheet and the pre-paint script refer to', () => {
    const urls = [
      ...[...css.matchAll(/url\((\/assets\/[^)]+\.woff2)\)/g)].map((match) => match[1]),
      ...[...prePaint.matchAll(/'(\/assets\/[^']+\.woff2)'/g)].map((match) => match[1]),
    ];
    expect(urls.length).toBeGreaterThanOrEqual(7);
    for (const url of urls) {
      const path = `public${url}`;
      expect(existsSync(path), path).toBe(true);
      // Unchanged woff2 files start with the WOFF2 signature.
      expect(readFileSync(path).subarray(0, 4).toString('latin1'), path).toBe('wOF2');
    }
  });

  it('declares PT Sans upright in 400 and 700, latin and latin-ext, with swap and unicode ranges', () => {
    const faces = fontFaces('PT Sans');
    expect(faces).toHaveLength(4);
    for (const face of faces) {
      expect(face).toContain('font-display: swap');
      expect(face).toContain('font-style: normal');
      expect(face).toMatch(/unicode-range: U\+/);
      expect(face).toContain("format('woff2')");
    }
    expect(faces.map((face) => /font-weight: (\d+)/.exec(face)?.[1]).sort()).toEqual(['400', '400', '700', '700']);
    expect(faces.filter((face) => face.includes('latin-ext'))).toHaveLength(2);
  });

  it('declares no italic PT Sans (the formatting backdrop relies on synthesized oblique widths)', () => {
    expect(fontFaces('PT Sans').some((face) => /font-style:\s*italic/.test(face))).toBe(false);
    expect(css).not.toMatch(/pt-sans-[a-z-]+-italic/);
  });

  it('ships the OFL license with the Reserved Font Names', () => {
    const license = readFileSync('public/assets/pt-sans-LICENSE.txt', 'utf8');
    expect(license).toContain('Reserved Font Names "PT Sans" and "ParaType"');
    expect(license).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });

  it('offers PT Sans as a font option with a fallback stack', () => {
    expect(FONT_FAMILY_OPTIONS).toEqual(['archivo', 'ptsans', 'system']);
    expect(FONT_FAMILY_VALUES.ptsans).toBe("'PT Sans', system-ui, sans-serif");
  });
});
