<?php
/**
 * Verschlüsselte Ablage von Geheimnissen in der Datenbank (derzeit nur das
 * SMTP-Passwort), AES-256-GCM über ext-openssl.
 *
 * Format: "v1.<kid>.<base64url(nonce ‖ tag ‖ ciphertext)>"; kid = die ersten
 * 8 Hex-Zeichen von sha256("kid" ‖ Schlüssel) – benennt den Schlüssel, ohne
 * ihn zu verraten. Der Kontext (z. B. "sessionplan:smtp.password") ist AAD
 * und bindet den Geheimtext an seinen Zweck.
 *
 * Schlüsselquellen (die erste ist der primäre Schlüssel zum Verschlüsseln):
 *   1. SP_SECRET_KEY (mindestens 32 Zeichen, per HKDF abgeleitet)
 *   2. SP_DATA_DIR/secret.key (32 Zufallsbytes base64, Modus 0600). Wird nur
 *      beim ersten Verschlüsseln angelegt und nur, wenn SP_SECRET_KEY fehlt.
 * Entschlüsselt wird mit dem Schlüssel, dessen kid passt: Nach einem Wechsel
 * auf SP_SECRET_KEY bleibt alter Geheimtext lesbar, solange secret.key da ist.
 *
 * Schützt gegen ein Datenbank-Backup ohne Schlüssel, nicht gegen eine
 * vollständige Kompromittierung des Servers. Klartext wird nie gespeichert.
 */

declare(strict_types=1);

const SP_SECRET_HKDF_INFO = 'sessionplan/secretbox/v1';
const SP_SECRET_KEY_MIN_LENGTH = 32;
const SP_SECRET_CONTEXT_SMTP = 'sessionplan:smtp.password';

/** 32-Byte-Schlüssel aus beliebigem Ausgangsmaterial (HKDF-SHA256). */
function secret_key_derive(string $ikm): string
{
    return hash_hkdf('sha256', $ikm, 32, SP_SECRET_HKDF_INFO);
}

/** Kennung eines Schlüssels (8 Hex-Zeichen). */
function secret_kid(string $key): string
{
    return substr(hash('sha256', 'kid' . $key), 0, 8);
}

/** Verschlüsselung verfügbar (ext-openssl mit AES-256-GCM)? */
function secret_crypto_available(): bool
{
    return function_exists('openssl_encrypt')
        && in_array('aes-256-gcm', array_map('strtolower', openssl_get_cipher_methods()), true);
}

/** Pfad der Schlüsseldatei im Datenverzeichnis. */
function secret_key_file(): string
{
    return sp_data_dir() . '/secret.key';
}

/** Schlüssel aus SP_SECRET_KEY oder null (nicht gesetzt oder zu kurz). */
function secret_env_key(): ?string
{
    $value = sp_env('SP_SECRET_KEY');
    if ($value === '') {
        return null;
    }
    if (strlen($value) < SP_SECRET_KEY_MIN_LENGTH) {
        sp_log_config_once('secret_key_short', 'SP_SECRET_KEY ist kürzer als ' . SP_SECRET_KEY_MIN_LENGTH
            . ' Zeichen und wird ignoriert (z. B. mit "openssl rand -base64 48" erzeugen).');
        return null;
    }
    return secret_key_derive($value);
}

/** Liest secret.key; null, wenn die Datei fehlt oder ungültig ist. */
function secret_key_file_read(string $path): ?string
{
    if (!is_file($path)) {
        return null;
    }
    $raw = @file_get_contents($path);
    $bytes = is_string($raw) ? base64_decode(trim($raw), true) : false;
    if (!is_string($bytes) || strlen($bytes) !== 32) {
        sp_log_config_once('secret_key_file', 'Die Schlüsseldatei ' . $path . ' ist ungültig oder nicht lesbar.');
        return null;
    }
    return secret_key_derive($bytes);
}

/**
 * Legt secret.key an (32 Zufallsbytes, Modus 0600) und liefert den Schlüssel.
 * Atomar ohne Überschreiben: erst eine temporäre Datei, dann link(). Gewinnt
 * ein paralleler Request, wird dessen Datei gelesen. null = nicht möglich
 * (Verzeichnis nicht beschreibbar).
 */
function secret_key_file_create(string $path): ?string
{
    try {
        ensure_private_dir(dirname($path));
    } catch (RuntimeException) {
        return null;
    }
    $content = base64_encode(random_bytes(32)) . "\n";
    $tmp = $path . '.' . bin2hex(random_bytes(6)) . '.tmp';
    if (secret_write_new_file($tmp, $content)) {
        $linked = @link($tmp, $path);
        @unlink($tmp);
        if (!$linked && !is_file($path)) {
            // Dateisystem ohne Hardlinks: direkt exklusiv anlegen (überschreibt nie).
            secret_write_new_file($path, $content);
        }
    }
    return secret_key_file_read($path);
}

/** Legt $path exklusiv mit Modus 0600 an und schreibt $content; false, wenn es sie schon gibt oder nicht geht. */
function secret_write_new_file(string $path, string $content): bool
{
    $handle = @fopen($path, 'x');
    if ($handle === false) {
        return false;
    }
    @chmod($path, 0600); // vor dem Schreiben: der Inhalt ist nie für andere lesbar
    $written = @fwrite($handle, $content);
    @fclose($handle);
    if ($written !== strlen($content)) {
        @unlink($path);
        return false;
    }
    return true;
}

/**
 * Verfügbare Schlüssel, kid => Schlüssel, der primäre zuerst. Mit $create
 * wird secret.key angelegt, falls es keinen anderen Schlüssel gibt.
 *
 * @return array<string,string>
 */
function secret_keys(bool $create = false): array
{
    $keys = [];
    $env = secret_env_key();
    if ($env !== null) {
        $keys[secret_kid($env)] = $env;
    }
    $path = secret_key_file();
    $file = secret_key_file_read($path);
    if ($file === null && $create && $keys === []) {
        $file = secret_key_file_create($path);
    }
    if ($file !== null && !isset($keys[secret_kid($file)])) {
        $keys[secret_kid($file)] = $file;
    }
    return $keys;
}

/**
 * Ob sich ein Geheimnis speichern ließe, ohne etwas anzulegen: Schlüssel
 * vorhanden oder Datenverzeichnis beschreibbar.
 */
function secret_storage_possible(): bool
{
    if (!secret_crypto_available()) {
        return false;
    }
    if (secret_keys() !== []) {
        return true;
    }
    // Nächstes vorhandenes Verzeichnis auf dem Pfad muss beschreibbar sein.
    $dir = sp_data_dir();
    while (!file_exists($dir) && dirname($dir) !== $dir) {
        $dir = dirname($dir);
    }
    return is_dir($dir) && is_writable($dir);
}

/** Verschlüsselt mit einem bestimmten Schlüssel (Tests, secret_encrypt()). */
function secret_encrypt_with(string $plain, string $key, string $context): string
{
    $nonce = random_bytes(12);
    $tag = '';
    $cipher = openssl_encrypt($plain, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag, $context, 16);
    if (!is_string($cipher) || strlen($tag) !== 16) {
        throw new RuntimeException('Verschlüsselung fehlgeschlagen.');
    }
    return 'v1.' . secret_kid($key) . '.' . b64url_encode($nonce . $tag . $cipher);
}

/**
 * Entschlüsselt mit dem passenden Schlüssel aus $keys (kid => Schlüssel).
 * null bei unbekanntem kid, falschem Kontext oder Manipulation.
 *
 * @param array<string,string> $keys
 */
function secret_decrypt_with(string $stored, array $keys, string $context): ?string
{
    if (!preg_match('/^v1\.([0-9a-f]{8})\.([A-Za-z0-9_-]+)$/D', $stored, $m) || !isset($keys[$m[1]])) {
        return null;
    }
    $bin = base64_decode(strtr($m[2], '-_', '+/'), true);
    if (!is_string($bin) || strlen($bin) < 28) {
        return null;
    }
    $plain = @openssl_decrypt(substr($bin, 28), 'aes-256-gcm', $keys[$m[1]], OPENSSL_RAW_DATA,
        substr($bin, 0, 12), substr($bin, 12, 16), $context);
    return is_string($plain) ? $plain : null;
}

/**
 * Verschlüsselt mit dem primären Schlüssel (legt secret.key bei Bedarf an).
 * null = kein Schlüssel verfügbar – dann darf nichts gespeichert werden.
 */
function secret_encrypt(string $plain, string $context): ?string
{
    if (!secret_crypto_available()) {
        return null;
    }
    $keys = secret_keys(true);
    if ($keys === []) {
        return null;
    }
    return secret_encrypt_with($plain, reset($keys), $context);
}

/** Entschlüsselt gespeicherten Geheimtext; null = nicht (mehr) lesbar. */
function secret_decrypt(string $stored, string $context): ?string
{
    if (!secret_crypto_available()) {
        return null;
    }
    return secret_decrypt_with($stored, secret_keys(), $context);
}
