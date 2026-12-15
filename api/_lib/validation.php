<?php
/**
 * Validierungshelfer. Jede Funktion schreibt bei Fehlern eine deutsche
 * Meldung nach $errors[$field] und liefert dann null.
 */

declare(strict_types=1);

const SP_NAME_MAX = 100;
const SP_EMAIL_MAX = 191;
const SP_PASSWORD_MIN = 10;
const SP_PASSWORD_MAX = 200;
const SP_ROLES = ['admin', 'user'];

function has_control_chars(string $value, bool $allowNewlines = false): bool
{
    $pattern = $allowNewlines ? '/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u' : '/[\x00-\x1F\x7F]/u';
    return preg_match($pattern, $value) === 1;
}

/** @param array<string,string> $errors */
function v_name(mixed $value, string $field, array &$errors): ?string
{
    if (!is_string($value)) {
        $errors[$field] = 'Bitte gib einen Namen an.';
        return null;
    }
    $value = trim($value);
    if ($value === '') {
        $errors[$field] = 'Bitte gib einen Namen an.';
        return null;
    }
    if (mb_strlen($value) > SP_NAME_MAX) {
        $errors[$field] = 'Der Name darf höchstens ' . SP_NAME_MAX . ' Zeichen lang sein.';
        return null;
    }
    if (has_control_chars($value)) {
        $errors[$field] = 'Der Name enthält ungültige Zeichen.';
        return null;
    }
    return $value;
}

function normalize_email(mixed $value): string
{
    return is_string($value) ? mb_strtolower(trim($value)) : '';
}

/** @param array<string,string> $errors */
function v_email(mixed $value, string $field, array &$errors): ?string
{
    $email = normalize_email($value);
    if ($email === '') {
        $errors[$field] = 'Bitte gib eine E-Mail-Adresse an.';
        return null;
    }
    if (mb_strlen($email) > SP_EMAIL_MAX
        || filter_var($email, FILTER_VALIDATE_EMAIL, FILTER_FLAG_EMAIL_UNICODE) === false) {
        $errors[$field] = 'Bitte gib eine gültige E-Mail-Adresse an.';
        return null;
    }
    return $email;
}

/** @param array<string,string> $errors */
function v_password(mixed $value, string $field, array &$errors): ?string
{
    if (!is_string($value) || $value === '') {
        $errors[$field] = 'Bitte gib ein Passwort an.';
        return null;
    }
    $length = mb_strlen($value);
    if ($length < SP_PASSWORD_MIN || $length > SP_PASSWORD_MAX) {
        $errors[$field] = 'Das Passwort muss ' . SP_PASSWORD_MIN . ' bis ' . SP_PASSWORD_MAX . ' Zeichen lang sein.';
        return null;
    }
    if (str_contains($value, "\0")) {
        $errors[$field] = 'Das Passwort enthält ungültige Zeichen.';
        return null;
    }
    return $value;
}

/** @param array<string,string> $errors */
function v_role(mixed $value, string $field, array &$errors): ?string
{
    if (!is_string($value) || !in_array($value, SP_ROLES, true)) {
        $errors[$field] = 'Rolle muss "admin" oder "user" sein.';
        return null;
    }
    return $value;
}

/** Ganze Zahl (auch 3.0) im Bereich, sonst null. */
function as_int_in_range(mixed $value, int $min, int $max): ?int
{
    if (is_float($value) && floor($value) === $value && is_finite($value)) {
        $value = (int) $value;
    }
    if (!is_int($value) || $value < $min || $value > $max) {
        return null;
    }
    return $value;
}

/** @param array<string,string> $errors */
function throw_if_errors(array $errors): void
{
    if ($errors !== []) {
        fail_validation($errors);
    }
}

/** Normalisiert eine Domain (klein, ohne führendes @); null wenn ungültig. */
function normalize_domain(mixed $value): ?string
{
    if (!is_string($value)) {
        return null;
    }
    $domain = mb_strtolower(trim($value));
    $domain = ltrim($domain, '@');
    if ($domain === '' || strlen($domain) > 253) {
        return null;
    }
    $label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
    return preg_match('/^' . $label . '(?:\.' . $label . ')+$/', $domain) === 1 ? $domain : null;
}

function email_domain(string $email): string
{
    $at = strrpos($email, '@');
    return $at === false ? '' : substr($email, $at + 1);
}

const SP_PASSKEY_NAME_MAX = 100;

/**
 * Name eines Passkeys: getrimmt, 1–100 Zeichen, keine Steuerzeichen.
 *
 * @param array<string,string> $errors
 */
function v_passkey_name(mixed $value, string $field, array &$errors): ?string
{
    if (!is_string($value) || trim($value) === '') {
        $errors[$field] = 'Bitte gib einen Namen für den Passkey an.';
        return null;
    }
    $value = trim($value);
    if (!mb_check_encoding($value, 'UTF-8') || has_control_chars($value)) {
        $errors[$field] = 'Der Name enthält ungültige Zeichen.';
        return null;
    }
    if (mb_strlen($value) > SP_PASSKEY_NAME_MAX) {
        $errors[$field] = 'Der Name darf höchstens ' . SP_PASSKEY_NAME_MAX . ' Zeichen lang sein.';
        return null;
    }
    return $value;
}
