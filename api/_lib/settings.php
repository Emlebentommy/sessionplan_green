<?php
/**
 * App-Einstellungen (Tabelle app_settings): Registrierung und Branding.
 */

declare(strict_types=1);

const SP_LOGO_MAX_BYTES = 256 * 1024;
const SP_ALLOWED_DOMAINS_MAX = 20;

/** @return array{mode: string, allowedDomains: list<string>} */
function settings_registration_defaults(): array
{
    return ['mode' => 'invite', 'allowedDomains' => []];
}

/** @return array{appName: string, logoDataUrl: ?string, accentColor: ?string, loginMessage: string} */
function settings_branding_defaults(): array
{
    return ['appName' => 'Sessionplan', 'logoDataUrl' => null, 'accentColor' => null, 'loginMessage' => ''];
}

/**
 * @return array{registration: array{mode: string, allowedDomains: list<string>}, branding: array{appName: string, logoDataUrl: ?string, accentColor: ?string, loginMessage: string}}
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
 * Validiert ein data:-URL-Logo. Erlaubt PNG, JPEG, WebP und SVG (ohne
 * Skripte/Event-Handler), höchstens 256 KB dekodiert.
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
        'svg+xml' => preg_match('/<svg[\s>]/i', $bytes) === 1
            && preg_match('/<script|<foreignobject|javascript:|\son[a-z]+\s*=|<!entity/i', $bytes) !== 1,
        default => false,
    };
    return $valid ? null : 'Der Dateiinhalt passt nicht zum Bildtyp oder enthält aktive Inhalte.';
}
