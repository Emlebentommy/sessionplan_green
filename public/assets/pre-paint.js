/*
 * Pre-paint: index.html loads this classic (blocking) script in <head>, so the
 * first frame already has the theme, the personal design and the branding
 * favicon of the last visit, long before React starts. An external file
 * rather than an inline script, because the Content-Security-Policy
 * (public/.htaccess) only allows scripts from this origin. Plain ES5.
 */
(function () {
  try {
    var stored = localStorage.getItem('sp:theme');
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = stored === 'dark' || ((stored === null || stored === 'system') && prefersDark);
    if (isDark) document.documentElement.classList.add('dark');
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  } catch (e) {}
  // Personal design (accent, font size, density, radius, font) and the
  // branding logo, cached by src/lib/theme/design.ts and branding.ts.
  var design = null;
  try {
    design = JSON.parse(localStorage.getItem('sp:design') || 'null');
    if (design && design.v === 1) {
      var style = document.documentElement.style;
      var vars = design.vars || {};
      for (var name in vars) {
        if (/^--[a-z0-9-]+$/.test(name) && typeof vars[name] === 'string') style.setProperty(name, vars[name]);
      }
      if (typeof design.fontSize === 'string') style.fontSize = design.fontSize;
      if (design.density === 'compact') document.documentElement.setAttribute('data-density', 'compact');
    }
  } catch (e) {}
  // Preload only the files of the active font (latin subset, used on every
  // page), so the download starts before the stylesheet is parsed. Fonts are
  // CORS requests: the preload needs crossorigin, or the browser fetches
  // twice. Keep the paths in sync with the @font-face rules in ui-theme.css
  // and DesignSnapshot.font in src/lib/theme/design.ts (absent = Archivo).
  try {
    var fontFiles = {
      archivo: ['/assets/archivo-latin-wght-normal.woff2'],
      ptsans: ['/assets/pt-sans-latin-400-normal.woff2', '/assets/pt-sans-latin-700-normal.woff2'],
      system: []
    };
    var font = design && design.v === 1 && typeof design.font === 'string' ? design.font : 'archivo';
    if (!Object.prototype.hasOwnProperty.call(fontFiles, font)) font = 'archivo';
    var files = fontFiles[font];
    for (var f = 0; f < files.length; f++) {
      var preload = document.createElement('link');
      preload.setAttribute('rel', 'preload');
      preload.setAttribute('as', 'font');
      preload.setAttribute('type', 'font/woff2');
      preload.setAttribute('crossorigin', 'anonymous');
      preload.setAttribute('href', files[f]);
      preload.setAttribute('data-sp-font', font);
      document.head.appendChild(preload);
    }
  } catch (e) {}
  try {
    var branding = JSON.parse(localStorage.getItem('sp:branding') || 'null');
    var logo = branding && branding.logoDataUrl;
    if (typeof logo === 'string' && /^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(logo)) {
      var icons = document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]');
      for (var i = 0; i < icons.length; i++) {
        icons[i].setAttribute('data-sp-original-href', icons[i].getAttribute('href') || '');
        icons[i].setAttribute('data-sp-original-type', icons[i].getAttribute('type') || '');
        icons[i].setAttribute('href', logo);
        if (icons[i].hasAttribute('type')) icons[i].setAttribute('type', logo.slice(5, logo.indexOf(';')));
      }
    }
  } catch (e) {}
  // Keep the browser/PWA status bar in step with the app theme. next-themes
  // toggles the `dark` class on <html>; the colors match --background in
  // public/assets/ui-theme.css (light 0 0% 98%, dark 220 20% 10%).
  try {
    var root = document.documentElement;
    var meta = document.querySelector('meta[name="theme-color"]');
    var sync = function () {
      meta.setAttribute('content', root.classList.contains('dark') ? '#14181f' : '#fafafa');
    };
    sync();
    new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['class'] });
  } catch (e) {}
})();
