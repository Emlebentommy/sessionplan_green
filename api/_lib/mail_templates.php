<?php
/**
 * Texte der E-Mails (deutsch): Einladung, Link zum Zurücksetzen des
 * Passworts, Testmail. Jede Vorlage liefert subject, text und html. Kein
 * Template-System: Alles, was ins HTML kommt, läuft durch mail_h().
 * Gestaltung: App-Name und Akzentfarbe aus dem Branding, keine Bilder,
 * kein Tracking.
 */

declare(strict_types=1);

const SP_MAIL_DEFAULT_ACCENT = '#2563eb';
const SP_MAIL_WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const SP_MAIL_MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

function mail_h(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_HTML5 | ENT_SUBSTITUTE, 'UTF-8');
}

/**
 * „Mittwoch, 30. Dezember 2026, 14:05 Uhr“ in SP_TIMEZONE (ohne ext-intl).
 */
function mail_format_datetime_de(string $iso, ?string $timezone = null): string
{
    $date = (new DateTimeImmutable('@' . iso_to_ts($iso)))->setTimezone(new DateTimeZone($timezone ?? sp_timezone()));
    return SP_MAIL_WEEKDAYS[(int) $date->format('w')] . ', ' . $date->format('j') . '. '
        . SP_MAIL_MONTHS[(int) $date->format('n') - 1] . ' ' . $date->format('Y') . ', ' . $date->format('H:i') . ' Uhr';
}

/** Relative Leuchtdichte (WCAG) einer Farbe #rrggbb. */
function mail_luminance(string $hex): float
{
    $channels = [];
    foreach ([1, 3, 5] as $offset) {
        $c = hexdec(substr($hex, $offset, 2)) / 255;
        $channels[] = $c <= 0.04045 ? $c / 12.92 : (($c + 0.055) / 1.055) ** 2.4;
    }
    return 0.2126 * $channels[0] + 0.7152 * $channels[1] + 0.0722 * $channels[2];
}

/** Kontrastverhältnis (WCAG) zweier Farben #rrggbb. */
function mail_contrast(string $a, string $b): float
{
    $la = mail_luminance($a);
    $lb = mail_luminance($b);
    return (max($la, $lb) + 0.05) / (min($la, $lb) + 0.05);
}

/**
 * Hintergrund (Akzentfarbe aus dem Branding oder Standardblau) und
 * Schriftfarbe (weiß oder fast schwarz, je nachdem, was mehr Kontrast hat).
 *
 * @return array{bg: string, fg: string}
 */
function mail_accent_colors(?string $accent): array
{
    $bg = is_string($accent) && preg_match('/^#[0-9a-fA-F]{6}$/D', $accent) === 1 ? strtolower($accent) : SP_MAIL_DEFAULT_ACCENT;
    $fg = mail_contrast($bg, '#ffffff') >= mail_contrast($bg, '#111827') ? '#ffffff' : '#111827';
    return ['bg' => $bg, 'fg' => $fg];
}

/**
 * HTML-Gerüst (Tabellen-Layout, Inline-Styles, max. 560 px).
 *
 * @param list<string> $paragraphs Klartext-Absätze (werden escaped)
 * @param array{label: string, url: string}|null $button
 */
function mail_html_layout(string $title, string $appName, ?string $accent, array $paragraphs, ?array $button, string $footer): string
{
    $colors = mail_accent_colors($accent);
    $body = '';
    foreach ($paragraphs as $paragraph) {
        $body .= '<p style="margin:0 0 14px 0;">' . nl2br(mail_h($paragraph), false) . "</p>\n";
    }
    $buttonHtml = '';
    if ($button !== null) {
        $url = mail_h($button['url']);
        $buttonHtml = '<tr><td style="padding:4px 28px 18px 28px;">'
            . '<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:6px;background:' . $colors['bg'] . ';">'
            . '<a href="' . $url . '" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:bold;color:' . $colors['fg']
            . ';text-decoration:none;border-radius:6px;">' . mail_h($button['label']) . '</a>'
            . "</td></tr></table></td></tr>\n"
            . '<tr><td style="padding:0 28px 20px 28px;font-size:13px;line-height:1.5;color:#4b5563;">'
            . 'Falls der Button nicht funktioniert, kopiere diesen Link in deinen Browser:<br>'
            . '<a href="' . $url . '" style="color:#1d4ed8;word-break:break-all;">' . $url . "</a></td></tr>\n";
    }
    return "<!DOCTYPE html>\n<html lang=\"de\">\n<head>\n<meta charset=\"utf-8\">\n"
        . "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>" . mail_h($title) . "</title>\n</head>\n"
        . "<body style=\"margin:0;padding:0;background:#f3f4f6;\">\n"
        . "<table role=\"presentation\" width=\"100%\" cellpadding=\"0\" cellspacing=\"0\" style=\"background:#f3f4f6;\">\n"
        . "<tr><td align=\"center\" style=\"padding:24px 12px;\">\n"
        . '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;'
        . 'border-top:4px solid ' . $colors['bg'] . ';border-radius:6px;font-family:Arial,Helvetica,sans-serif;color:#111827;">' . "\n"
        . '<tr><td style="padding:26px 28px 6px 28px;font-size:20px;font-weight:bold;">' . mail_h($appName) . "</td></tr>\n"
        . '<tr><td style="padding:10px 28px 6px 28px;font-size:15px;line-height:1.6;">' . "\n" . $body . "</td></tr>\n"
        . $buttonHtml
        . '<tr><td style="padding:14px 28px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280;">'
        . nl2br(mail_h($footer), false) . "</td></tr>\n"
        . "</table>\n</td></tr>\n</table>\n</body>\n</html>\n";
}

/** Signatur: „{appName} · {SP_PUBLIC_URL}“. */
function mail_signature(string $appName): string
{
    $url = sp_public_url();
    return $appName . ($url !== null ? ' · ' . $url : '');
}

/**
 * Einladung.
 *
 * @param array{appName: string, accent: ?string, inviterName: string, url: string, expiresAt: string, email: string, role: string} $c
 * @return array{subject: string, text: string, html: string}
 */
function mail_template_invite(array $c): array
{
    $subject = 'Einladung zu ' . $c['appName'];
    $intro = $c['inviterName'] . ' hat dich zu ' . $c['appName'] . ' eingeladen.' . ($c['role'] === 'admin' ? ' Du erhältst Admin-Rechte.' : '');
    $validity = 'Der Link ist bis ' . mail_format_datetime_de($c['expiresAt']) . ' gültig und funktioniert einmal.';
    $address = 'Bitte registriere dich mit dieser E-Mail-Adresse: ' . $c['email'];
    $ignore = 'Falls du mit dieser Einladung nichts anfangen kannst, ignoriere diese E-Mail einfach.';
    $signature = mail_signature($c['appName']);
    $text = "Hallo,\n\n" . $intro . "\n\nÜber diesen Link legst du dein Konto an:\n" . $c['url'] . "\n\n"
        . $validity . "\n" . $address . "\n\n" . $ignore . "\n\n-- \n" . $signature . "\n";
    $html = mail_html_layout($subject, $c['appName'], $c['accent'], ['Hallo,', $intro, 'Über den folgenden Button legst du dein Konto an.'],
        ['label' => 'Konto anlegen', 'url' => $c['url']], $validity . "\n" . $address . "\n" . $ignore . "\n\n" . $signature);
    return ['subject' => $subject, 'text' => $text, 'html' => $html];
}

/**
 * Link zum Festlegen eines neuen Passworts (von einer Admin-Person ausgelöst).
 *
 * @param array{appName: string, accent: ?string, name: string, adminName: string, url: string, expiresAt: string} $c
 * @return array{subject: string, text: string, html: string}
 */
function mail_template_reset(array $c): array
{
    $subject = 'Neues Passwort für ' . $c['appName'];
    $intro = $c['adminName'] . ' hat für dich einen Link zum Festlegen eines neuen Passworts für ' . $c['appName'] . ' erstellt.';
    $validity = 'Der Link ist bis ' . mail_format_datetime_de($c['expiresAt'])
        . ' gültig und funktioniert einmal. Danach wirst du auf allen Geräten abgemeldet.';
    $unexpected = 'Wenn du das nicht erwartet hast, wende dich an ' . $c['adminName'] . '.';
    $signature = mail_signature($c['appName']);
    $text = 'Hallo ' . $c['name'] . ",\n\n" . $intro . "\n" . $c['url'] . "\n\n" . $validity . "\n\n" . $unexpected
        . "\n\n-- \n" . $signature . "\n";
    $html = mail_html_layout($subject, $c['appName'], $c['accent'], ['Hallo ' . $c['name'] . ',', $intro],
        ['label' => 'Neues Passwort festlegen', 'url' => $c['url']], $validity . "\n" . $unexpected . "\n\n" . $signature);
    return ['subject' => $subject, 'text' => $text, 'html' => $html];
}

/**
 * Testmail.
 *
 * @param array{appName: string, accent: ?string, host: string, port: int, encryption: string, adminName: ?string, at: string} $c
 * @return array{subject: string, text: string, html: string}
 */
function mail_template_test(array $c): array
{
    $subject = 'Testmail von ' . $c['appName'];
    $encryption = match ($c['encryption']) {
        'starttls' => 'STARTTLS',
        'tls' => 'SSL/TLS',
        default => 'ohne Verschlüsselung',
    };
    $intro = 'diese Testmail bestätigt, dass ' . $c['appName'] . ' über ' . $c['host'] . ':' . $c['port']
        . ' (' . $encryption . ') E-Mails senden kann.';
    $trigger = ($c['adminName'] !== null ? 'Ausgelöst von ' . $c['adminName'] : 'Ausgelöst über die Kommandozeile')
        . ' am ' . mail_format_datetime_de($c['at']) . '.';
    $signature = mail_signature($c['appName']);
    $text = "Hallo,\n\n" . $intro . "\n\n" . $trigger . "\n\n-- \n" . $signature . "\n";
    $html = mail_html_layout($subject, $c['appName'], $c['accent'], ['Hallo,', $intro, $trigger], null, $signature);
    return ['subject' => $subject, 'text' => $text, 'html' => $html];
}
