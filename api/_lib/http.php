<?php
/**
 * HTTP-Helfer: Request-Objekt, JSON-Body mit Größenlimit, Antworten und
 * Fehler in der Form { error, message, fields? }.
 */

declare(strict_types=1);

const SP_BODY_LIMIT_DEFAULT = 64 * 1024;
/**
 * Höchstzahl an Objekten/Arrays in einem Request-Body. Schützt das
 * memory_limit: 2 MB aus "[0],[0],…" wären dekodiert über 100 MB. 100 000
 * reichen für jede realistische Session (ein Eintrag hat < 10).
 */
const SP_JSON_MAX_CONTAINERS = 100_000;

/** Fehler, der als JSON-Antwort mit festem Code endet. */
final class ApiError extends RuntimeException
{
    /**
     * @param array<string,string>|null $fields
     * @param array<string,mixed>       $extra   zusätzliche Felder im Body (z. B. session bei 409)
     * @param array<string,string>      $headers zusätzliche Header (z. B. Retry-After)
     */
    public function __construct(
        public readonly int $status,
        public readonly string $errorCode,
        string $message,
        public readonly ?array $fields = null,
        public readonly array $extra = [],
        public readonly array $headers = [],
    ) {
        parent::__construct($message);
    }
}

final class ApiResponse
{
    /**
     * @param array<string,mixed>|null $body
     * @param array<string,string>     $headers
     */
    public function __construct(
        public readonly int $status,
        public readonly ?array $body,
        public readonly array $headers = [],
    ) {
    }
}

final class Request
{
    private ?string $raw = null;

    /** Angemeldete Person (Zeile aus users) – nur bei Routen mit Login gesetzt. */
    public ?array $user = null;
    /** Aktueller Login (token_hash, csrf_token, …). */
    public ?array $login = null;

    /**
     * @param array<string,string> $params Pfad-Parameter
     */
    public function __construct(
        public readonly string $method,
        public readonly string $path,
        public readonly array $params = [],
    ) {
    }

    public function header(string $name): ?string
    {
        $key = 'HTTP_' . strtoupper(str_replace('-', '_', $name));
        $value = $_SERVER[$key] ?? null;
        return is_string($value) ? $value : null;
    }

    public function query(string $name): ?string
    {
        $value = $_GET[$name] ?? null;
        return is_string($value) ? $value : null;
    }

    public function userId(): int
    {
        return (int) ($this->user['id'] ?? 0);
    }

    /**
     * Liest den Body als JSON-Objekt. Objekte bleiben stdClass, damit leere
     * Objekte ({}) beim Speichern nicht zu Arrays ([]) werden.
     */
    public function json(int $maxBytes = SP_BODY_LIMIT_DEFAULT): stdClass
    {
        if ($this->raw === null) {
            $declared = $_SERVER['CONTENT_LENGTH'] ?? ($_SERVER['HTTP_CONTENT_LENGTH'] ?? null);
            if (is_string($declared) && ctype_digit($declared) && (int) $declared > $maxBytes) {
                throw payload_too_large($maxBytes);
            }
            $raw = file_get_contents('php://input', false, null, 0, $maxBytes + 1);
            if ($raw === false) {
                throw new ApiError(400, 'bad_request', 'Der Request-Body konnte nicht gelesen werden.');
            }
            if (strlen($raw) > $maxBytes) {
                throw payload_too_large($maxBytes);
            }
            $this->raw = $raw;
        }
        if (trim($this->raw) === '') {
            return new stdClass();
        }
        // Erst ab 2 Byte je Container kann die Grenze überhaupt erreicht werden.
        if (strlen($this->raw) > 2 * SP_JSON_MAX_CONTAINERS
            && json_container_count($this->raw, SP_JSON_MAX_CONTAINERS + 1) > SP_JSON_MAX_CONTAINERS) {
            throw new ApiError(413, 'payload_too_large', 'Die Daten sind zu verschachtelt (höchstens '
                . number_format(SP_JSON_MAX_CONTAINERS, 0, ',', '.') . ' Objekte und Listen).');
        }
        try {
            $decoded = json_decode($this->raw, false, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new ApiError(400, 'bad_request', 'Der Request-Body ist kein gültiges JSON.');
        }
        if (!$decoded instanceof stdClass) {
            throw new ApiError(400, 'bad_request', 'Der Request-Body muss ein JSON-Objekt sein.');
        }
        return $decoded;
    }
}

function payload_too_large(int $maxBytes): ApiError
{
    return new ApiError(413, 'payload_too_large', 'Die Daten sind zu groß (maximal ' . format_bytes($maxBytes) . ').');
}

function format_bytes(int $bytes): string
{
    if ($bytes >= 1024 * 1024 && $bytes % (1024 * 1024) === 0) {
        return ($bytes / (1024 * 1024)) . ' MB';
    }
    if ($bytes >= 1024) {
        return (int) round($bytes / 1024) . ' KB';
    }
    return $bytes . ' Byte';
}

/** Wert eines Feldes im Body-Objekt, null wenn nicht vorhanden. */
function prop(stdClass $object, string $key): mixed
{
    return property_exists($object, $key) ? $object->{$key} : null;
}

function has_prop(stdClass $object, string $key): bool
{
    return property_exists($object, $key);
}

/**
 * @param array<string,mixed> $body
 */
function ok(array $body, int $status = 200): ApiResponse
{
    return new ApiResponse($status, $body);
}

function fail(int $status, string $code, string $message, ?array $fields = null, array $extra = [], array $headers = []): never
{
    throw new ApiError($status, $code, $message, $fields, $extra, $headers);
}

function fail_validation(array $fields, string $message = 'Bitte prüfe deine Eingaben.'): never
{
    throw new ApiError(422, 'validation', $message, $fields);
}

function fail_not_found(string $message = 'Nicht gefunden.'): never
{
    throw new ApiError(404, 'not_found', $message);
}

function fail_forbidden(string $message = 'Dafür fehlt dir die Berechtigung.'): never
{
    throw new ApiError(403, 'forbidden', $message);
}

function json_out(mixed $value): string
{
    return json_encode($value, SP_JSON_FLAGS | JSON_HEX_TAG | JSON_HEX_AMP);
}

/** Header, die jede API-Antwort trägt. */
function send_base_headers(): void
{
    header_remove('X-Powered-By');
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: same-origin');
    header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'");
}

function send_response(ApiResponse $response): void
{
    http_response_code($response->status);
    foreach ($response->headers as $name => $value) {
        header($name . ': ' . $value);
    }
    if ($response->body !== null) {
        echo json_out($response->body);
    }
}

function send_error(ApiError $error): void
{
    $body = ['error' => $error->errorCode, 'message' => $error->getMessage()];
    if ($error->fields !== null && $error->fields !== []) {
        $body['fields'] = $error->fields;
    }
    foreach ($error->extra as $key => $value) {
        $body[$key] = $value;
    }
    send_response(new ApiResponse($error->status, $body, $error->headers));
}
