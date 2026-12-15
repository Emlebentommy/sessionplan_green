<?php
/**
 * App-Einstellungen (Tabelle app_settings): Registrierung und Branding.
 */

declare(strict_types=1);

const SP_LOGO_MAX_BYTES = 256 * 1024;
const SP_ALLOWED_DOMAINS_MAX = 20;
/** Schriftarten für branding.fontFamily (null = eingebaute Standardschrift Archivo). */
const SP_BRANDING_FONT_FAMILIES = ['archivo', 'ptsans', 'system'];

/** @return array{mode: string, allowedDomains: list<string>} */
function settings_registration_defaults(): array
{
    return ['mode' => 'invite', 'allowedDomains' => []];
}

/** @return array{appName: string, logoDataUrl: ?string, accentColor: ?string, loginMessage: string, fontFamily: ?string} */
function settings_branding_defaults(): array
{
    return ['appName' => 'Sessionplan', 'logoDataUrl' => null, 'accentColor' => null, 'loginMessage' => '', 'fontFamily' => null];
}

/**
 * @return array{registration: array{mode: string, allowedDomains: list<string>}, branding: array{appName: string, logoDataUrl: ?string, accentColor: ?string, loginMessage: string, fontFamily: ?string}}
 */
function settings_get(): array
{
    $registration = settings_registration_defaults();
    $branding = settings_branding_defaults();
    foreach (q_all("SELECT `key`, value_json FROM app_settings WHERE `key` IN ('registration', 'branding')") as $row) {
        $value = json_decode((string) $row['value_json'], true);
        if (!is_array($value)) {
            continue;
        }
        if ($row['key'] === 'registration') {
            if (in_array($value['mode'] ?? null, ['invite', 'open'], true)) {
                $registration['mode'] = $value['mode'];
            }
            if (is_array($value['allowedDomains'] ?? null)) {
                $registration['allowedDomains'] = array_values(array_filter($value['allowedDomains'], 'is_string'));
            }
        } else {
            foreach ($branding as $key => $default) {
                if (array_key_exists($key, $value) && (is_string($value[$key]) || ($value[$key] === null && $default === null))) {
                    $branding[$key] = $value[$key];
                }
            }
            if (!in_array($branding['fontFamily'], SP_BRANDING_FONT_FAMILIES, true)) {
                $branding['fontFamily'] = null; // unbekannte (z. B. künftige) Werte = Standard
            }
        }
    }
    return ['registration' => $registration, 'branding' => $branding];
}

/** @param array<string,mixed> $value */
function settings_put(string $key, array $value): void
{
    db_upsert('app_settings', ['key'], [
        'key' => $key,
        'value_json' => json_encode_stored($value),
        'updated_at' => now_iso(),
    ], ['value_json', 'updated_at']);
}

/**
 * Validiert ein data:-URL-Logo. Erlaubt PNG, JPEG, WebP und SVG (nur nach
 * Allowlist, siehe svg_is_safe()), höchstens 256 KB dekodiert.
 */
function validate_logo_data_url(string $value): ?string
{
    if (!preg_match('#^data:image/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$#', $value, $m)) {
        return 'Logo muss ein PNG-, JPEG-, WebP- oder SVG-Bild als data:-URL (base64) sein.';
    }
    // Vor dem Dekodieren grob begrenzen (base64 ≈ 4/3 der Bytes).
    if (strlen($m[2]) > (int) ceil(SP_LOGO_MAX_BYTES / 3) * 4) {
        return 'Das Logo darf höchstens 256 KB groß sein.';
    }
    $bytes = base64_decode($m[2], true);
    if ($bytes === false || $bytes === '') {
        return 'Das Logo ist nicht korrekt kodiert.';
    }
    if (strlen($bytes) > SP_LOGO_MAX_BYTES) {
        return 'Das Logo darf höchstens 256 KB groß sein.';
    }
    $valid = match ($m[1]) {
        'png' => str_starts_with($bytes, "\x89PNG\r\n\x1A\n"),
        'jpeg' => str_starts_with($bytes, "\xFF\xD8\xFF"),
        'webp' => str_starts_with($bytes, 'RIFF') && substr($bytes, 8, 4) === 'WEBP',
        'svg+xml' => svg_is_safe($bytes),
        default => false,
    };
    return $valid ? null : 'Der Dateiinhalt passt nicht zum Bildtyp oder enthält aktive Inhalte'
        . ($m[1] === 'svg+xml' ? ' (erlaubt sind nur einfache Grafikelemente, Links nur auf #-Verweise).' : '.');
}

const SP_SVG_NS = 'http://www.w3.org/2000/svg';
const SP_XLINK_NS = 'http://www.w3.org/1999/xlink';
const SP_XML_NS = 'http://www.w3.org/XML/1998/namespace';

/** Erlaubte SVG-Elemente: nur Grafik, keine Skripte, Links, Animationen, foreignObject, feImage. */
const SP_SVG_ELEMENTS = [
    'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata', 'style',
    'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image',
    'text', 'tspan', 'textPath',
    'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker',
    'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
    'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA',
    'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology',
    'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
];

/** Namensräume von Editor-Metadaten (Inkscape, Sketch, Illustrator, RDF/Dublin Core). */
const SP_SVG_EDITOR_NS = [
    'http://www.inkscape.org/namespaces/inkscape',
    'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd',
    'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
    'http://creativecommons.org/ns#',
    'http://purl.org/dc/elements/1.1/',
    'http://www.bohemiancoding.com/sketch/ns',
    'http://ns.adobe.com/AdobeIllustrator/10.0/',
    'http://ns.adobe.com/Extensibility/1.0/',
    'http://ns.adobe.com/Graphs/1.0/',
];

/**
 * Allowlist-Prüfung für SVG-Logos (kein Umschreiben: gespeichert wird genau
 * das geprüfte Dokument). Das XML wird geparst, Entities/Zeichenreferenzen
 * sind dabei aufgelöst – „&#106;avascript:“ fällt also genauso auf wie
 * „javascript:“. Abgelehnt werden u. a. DTDs, Processing Instructions,
 * Elemente außerhalb der Allowlist (script, a, foreignObject, animate, set,
 * feImage, HTML-Namensraum …), Event-Handler (on…), href außer „#…“
 * (bei <image> zusätzlich Rasterbilder als data:-URL), url(…) außer „url(#…)“
 * und CSS mit @import, Escapes oder expression().
 */
function svg_is_safe(string $bytes): bool
{
    if (!class_exists(DOMDocument::class) || !mb_check_encoding($bytes, 'UTF-8') || str_contains($bytes, "\0")) {
        return false;
    }
    // Keine DTD (Entities) und keine Processing Instructions außer der XML-Deklaration.
    if (preg_match('/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i', $bytes) === 1) {
        return false;
    }
    $previous = libxml_use_internal_errors(true);
    try {
        $doc = new DOMDocument();
        if (!$doc->loadXML($bytes, LIBXML_NONET) || $doc->doctype !== null) {
            return false;
        }
        $root = $doc->documentElement;
        if ($root === null || $root->namespaceURI !== SP_SVG_NS || $root->localName !== 'svg') {
            return false;
        }
        foreach ($doc->childNodes as $node) {
            if (!in_array($node->nodeType, [XML_ELEMENT_NODE, XML_COMMENT_NODE], true)) {
                return false;
            }
        }
        return svg_node_is_safe($root);
    } finally {
        libxml_clear_errors();
        libxml_use_internal_errors($previous);
    }
}

function svg_node_is_safe(DOMElement $element): bool
{
    $ns = $element->namespaceURI;
    $name = $element->localName;
    if ($ns === SP_SVG_NS) {
        if (!in_array($name, SP_SVG_ELEMENTS, true)) {
            return false;
        }
    } elseif (!in_array($ns, SP_SVG_EDITOR_NS, true)) {
        return false;
    }

    foreach ($element->attributes as $attr) {
        $attrNs = $attr->namespaceURI;
        if ($attrNs !== null && !in_array($attrNs, [SP_XLINK_NS, SP_XML_NS, ...SP_SVG_EDITOR_NS], true)) {
            return false;
        }
        $attrName = strtolower((string) $attr->localName);
        if (str_starts_with($attrName, 'on')) {
            return false;
        }
        $value = (string) $attr->value;
        if ($attrName === 'href' && ($attrNs === null || $attrNs === SP_XLINK_NS)) {
            $isFragment = str_starts_with(trim($value), '#');
            $isRasterData = $ns === SP_SVG_NS && $name === 'image'
                && preg_match('#^\s*data:image/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]*$#', $value) === 1;
            if (!$isFragment && !$isRasterData) {
                return false;
            }
            continue;
        }
        if (!svg_value_is_safe($value)) {
            return false;
        }
    }

    foreach ($element->childNodes as $child) {
        $ok = match ($child->nodeType) {
            XML_ELEMENT_NODE => $child instanceof DOMElement && svg_node_is_safe($child),
            XML_TEXT_NODE, XML_CDATA_SECTION_NODE => !($ns === SP_SVG_NS && $name === 'style')
                || svg_value_is_safe((string) $child->nodeValue),
            XML_COMMENT_NODE => true,
            default => false, // Processing Instructions, Entity-Referenzen …
        };
        if (!$ok) {
            return false;
        }
    }
    return true;
}

/** Attributwert oder CSS: keine Skript-URLs, url() nur auf #-Verweise, kein @import/Escape. */
function svg_value_is_safe(string $value): bool
{
    // Whitespace und Steuerzeichen entfernen: „java\tscript:“ zählt wie „javascript:“.
    $normalized = strtolower((string) preg_replace('/[\x00-\x20\x7F]+/', '', $value));
    foreach (['javascript:', 'vbscript:', 'data:', '@import', 'expression(', '-moz-binding', 'behavior:', '\\'] as $needle) {
        if (str_contains($normalized, $needle)) {
            return false;
        }
    }
    if (preg_match_all('/url\(([^)]*)\)?/', $normalized, $matches) > 0) {
        foreach ($matches[1] as $target) {
            if (!str_starts_with(trim($target, '\'"'), '#')) {
                return false;
            }
        }
    }
    return true;
}
