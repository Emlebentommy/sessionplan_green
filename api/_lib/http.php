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
     * @param array<string,mixed>|stdClass|null $body null = ohne Body (z. B. 202); stdClass für "{}"
     * @param array<string,string>              $headers
     */
    public function __construct(
        public readonly int $status,
        public readonly array|stdClass|null $body,
        public readonly array $headers = [],
    ) {
    }
}

/**
 * Antwort mit einer Datei statt JSON (Anhänge). Alle Prüfungen laufen vorher
 * im Handler; send_file() setzt die Header und streamt die Datei.
 */
final class FileResponse
{
    /**
     * @param string $disposition 'attachment' (Download) oder 'inline'
     * @param ?string $cacheControl eigener Cache-Control-Wert (z. B. für
     *   versionierte Profilbilder); null = 'private, no-cache'
     */
    public function __construct(
        public readonly string $path,
        public readonly int $size,
        public readonly string $mime,
        public readonly string $filename,
        public readonly string $etag,
        public readonly string $disposition = 'attachment',
        public readonly ?string $cacheControl = null,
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

    /**
     * Authorization-Header. Apache mit mod_php reicht ihn nicht immer in
     * $_SERVER durch (nur mit CGIPassAuth On bzw. der Rewrite-Regel
     * E=HTTP_AUTHORIZATION in .htaccess), daher die Kette:
     * HTTP_AUTHORIZATION → REDIRECT_HTTP_AUTHORIZATION (nach internem
     * Rewrite) → getallheaders()/apache_request_headers() (Groß-/
     * Kleinschreibung egal). Leere Werte zählen als nicht vorhanden (die
     * Rewrite-Regel setzt die Variable auch ohne Header).
     */
    public function authorization(): ?string
    {
        foreach (['HTTP_AUTHORIZATION', 'REDIRECT_HTTP_AUTHORIZATION', 'REDIRECT_REDIRECT_HTTP_AUTHORIZATION'] as $key) {
            $value = $_SERVER[$key] ?? null;
            if (is_string($value) && trim($value) !== '') {
                return trim($value);
            }
        }
        $headers = [];
        if (function_exists('getallheaders')) {
            $headers = getallheaders();
        } elseif (function_exists('apache_request_headers')) {
            $headers = apache_request_headers();
        }
        foreach (is_array($headers) ? $headers : [] as $name => $value) {
            if (is_string($name) && strcasecmp($name, 'Authorization') === 0 && is_string($value) && trim($value) !== '') {
                return trim($value);
            }
        }
        return null;
    }

    /** Token aus "Authorization: Bearer <token>" (Schema ohne Beachtung der Groß-/Kleinschreibung), sonst null. */
    public function bearerToken(): ?string
    {
        $header = $this->authorization();
        if ($header === null || !preg_match('/^Bearer +([A-Za-z0-9._~+\/-]+=*) *$/i', $header, $m)) {
            return null;
        }
        return $m[1];
    }

    /** Medientyp aus Content-Type, kleingeschrieben und ohne Parameter (z. B. "application/json"). */
    public function contentType(): string
    {
        $value = $_SERVER['CONTENT_TYPE'] ?? ($_SERVER['HTTP_CONTENT_TYPE'] ?? '');
        if (!is_string($value)) {
            return '';
        }
        return strtolower(trim(explode(';', $value, 2)[0]));
    }

    /** Roher Request-Body, höchstens $maxBytes (sonst 413). Wird nur einmal gelesen. */
    public function rawBody(int $maxBytes = SP_BODY_LIMIT_DEFAULT): string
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
        return $this->raw;
    }

    /**
     * Body als application/x-www-form-urlencoded (OAuth). Eigener Parser statt
     * $_POST: doppelte Parameter (RFC 6749 §3.1) werden erkannt statt
     * stillschweigend überschrieben. null bei doppelten oder fehlerhaften
     * Parametern; $error nennt dann den Grund ("duplicate:<name>" oder
     * "malformed").
     *
     * @return array<string,string>|null
     */
    public function form(int $maxBytes, ?string &$error = null): ?array
    {
        return parse_urlencoded($this->rawBody($maxBytes), $error);
    }

    /**
     * Query-String mit demselben Parser wie form() (doppelte Parameter → null).
     *
     * @return array<string,string>|null
     */
    public function queryParams(?string &$error = null): ?array
    {
        $query = $_SERVER['QUERY_STRING'] ?? '';
        return parse_urlencoded(is_string($query) ? $query : '', $error);
    }

    /**
     * Eine hochgeladene Datei aus einem multipart/form-data-Feld. Prüft
     * PHP-Fehlercodes, die Herkunft (is_uploaded_file) und $maxBytes.
     *
     * @return array{tmp_name: string, name: string, size: int}
     */
    public function uploadedFile(string $field, int $maxBytes): array
    {
        // Überschreitet der Body post_max_size, verwirft PHP ihn stillschweigend
        // ($_FILES bleibt leer) – das ist dann kein "keine Datei", sondern 413.
        $declared = $_SERVER['CONTENT_LENGTH'] ?? ($_SERVER['HTTP_CONTENT_LENGTH'] ?? null);
        $postMax = sp_parse_bytes(ini_get('post_max_size')) ?? 0;
        if (is_string($declared) && ctype_digit($declared) && $postMax > 0 && (int) $declared > $postMax) {
            throw file_too_large($field, $maxBytes);
        }
        $file = $_FILES[$field] ?? null;
        if (!is_array($file) || !array_key_exists('error', $file)) {
            fail_validation([$field => 'Bitte wähle eine Datei aus.'], 'Bitte wähle eine Datei aus.');
        }
        if (is_array($file['error']) || !is_string($file['tmp_name'] ?? null)) {
            fail_validation([$field => 'Bitte lade genau eine Datei hoch.'], 'Bitte lade genau eine Datei hoch.');
        }
        switch ((int) $file['error']) {
            case UPLOAD_ERR_OK:
                break;
            case UPLOAD_ERR_INI_SIZE:
            case UPLOAD_ERR_FORM_SIZE:
                throw file_too_large($field, $maxBytes);
            case UPLOAD_ERR_PARTIAL:
                throw new ApiError(400, 'bad_request', 'Die Datei wurde nicht vollständig übertragen. Bitte versuche es erneut.');
            case UPLOAD_ERR_NO_FILE:
                fail_validation([$field => 'Bitte wähle eine Datei aus.'], 'Bitte wähle eine Datei aus.');
            default:
                throw new RuntimeException('Upload fehlgeschlagen (PHP-Fehlercode ' . (int) $file['error'] . ').');
        }
        $tmp = $file['tmp_name'];
        if (!is_uploaded_file($tmp)) {
            throw new ApiError(400, 'bad_request', 'Die Datei wurde nicht korrekt hochgeladen.');
        }
        $size = filesize($tmp);
        if ($size === false) {
            throw new RuntimeException('Hochgeladene Datei nicht lesbar.');
        }
        if ($size > $maxBytes) {
            throw file_too_large($field, $maxBytes);
        }
        return ['tmp_name' => $tmp, 'name' => is_string($file['name'] ?? null) ? $file['name'] : '', 'size' => $size];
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
        $this->rawBody($maxBytes);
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

/**
 * Parst application/x-www-form-urlencoded ("a=1&b=x+y"): "+" wird zum
 * Leerzeichen, %XX dekodiert, leere Segmente werden übersprungen, ein
 * Parameter ohne "=" hat den Wert "". Schlüssel bleiben wörtlich ("a[]" ist
 * ein normaler Name). null, wenn ein Name doppelt vorkommt
 * ($error = "duplicate:<name>") oder ein Name/Wert kein gültiges UTF-8 ist
 * ($error = "malformed").
 *
 * @return array<string,string>|null
 */
function parse_urlencoded(string $raw, ?string &$error = null): ?array
{
    $error = null;
    $params = [];
    if ($raw === '') {
        return $params;
    }
    foreach (explode('&', $raw) as $segment) {
        if ($segment === '') {
            continue;
        }
        $eq = strpos($segment, '=');
        $name = urldecode($eq === false ? $segment : substr($segment, 0, $eq));
        $value = $eq === false ? '' : urldecode(substr($segment, $eq + 1));
        if (!mb_check_encoding($name, 'UTF-8') || !mb_check_encoding($value, 'UTF-8')) {
            $error = 'malformed';
            return null;
        }
        if (array_key_exists($name, $params)) {
            $error = 'duplicate:' . (preg_match('/^[\x21-\x7E]{1,64}$/', $name) ? $name : '?');
            return null;
        }
        $params[$name] = $value;
    }
    return $params;
}

function payload_too_large(int $maxBytes): ApiError
{
    return new ApiError(413, 'payload_too_large', 'Die Daten sind zu groß (maximal ' . format_bytes($maxBytes) . ').');
}

function file_too_large(string $field, int $maxBytes): ApiError
{
    $message = 'Die Datei ist zu groß (maximal ' . format_bytes($maxBytes) . ').';
    return new ApiError(413, 'payload_too_large', $message, [$field => $message]);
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

/**
 * Tiefe für Antworten: Request-Bodys sind beim Dekodieren auf 512 Ebenen
 * begrenzt, Antworten betten gespeicherte Daten aber einige Ebenen tiefer
 * ein (z. B. session.data, session.live.state). Mit Reserve, damit
 * gespeicherte Daten das Kodieren einer Antwort nie scheitern lassen.
 */
const SP_JSON_OUT_DEPTH = 1024;

function json_out(mixed $value): string
{
    return json_encode($value, SP_JSON_FLAGS | JSON_HEX_TAG | JSON_HEX_AMP, SP_JSON_OUT_DEPTH);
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
    foreach ($response->headers as $name => $value) {
        header($name . ': ' . $value);
    }
    // Erst nach den Headern: PHP setzt bei "WWW-Authenticate" selbst 401
    // (403 insufficient_scope muss 403 bleiben).
    http_response_code($response->status);
    if ($response->body !== null) {
        echo json_out($response->body);
    }
}

/**
 * Liefert eine Datei aus: ersetzt die JSON-Basis-Header, antwortet auf
 * If-None-Match mit 304 und streamt den Inhalt (nicht bei HEAD).
 *
 * Header: Download erzwingen (Content-Disposition), kein MIME-Sniffing,
 * CSP-Sandbox (falls die Datei doch direkt geöffnet wird), nur same-origin
 * einbettbar, privat zwischenspeicherbar mit Revalidierung per ETag.
 */
function send_file(FileResponse $file, Request $request): void
{
    $mime = str_starts_with($file->mime, 'text/') ? $file->mime . '; charset=utf-8' : $file->mime;
    $etag = '"' . $file->etag . '"';
    header('Content-Type: ' . $mime);
    header('Content-Disposition: ' . content_disposition($file->disposition, $file->filename));
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'; sandbox; frame-ancestors 'none'");
    header('Cross-Origin-Resource-Policy: same-origin');
    header('Cache-Control: ' . ($file->cacheControl ?? 'private, no-cache'));
    // Verhindert, dass z. B. mod_expires (ExpiresByType image/png …) eine
    // lange Gültigkeit ergänzt.
    header('Expires: Thu, 01 Jan 1970 00:00:00 GMT');
    header('ETag: ' . $etag);

    if (etag_matches($request->header('If-None-Match'), $file->etag)) {
        http_response_code(304);
        return;
    }
    http_response_code(200);
    header('Content-Length: ' . $file->size);
    if ($request->method === 'HEAD') {
        return;
    }
    // Ausgabepuffer (z. B. zlib.output_compression) verwerfen, damit große
    // Dateien nicht im Speicher landen. Header sind gesetzt: Warnungen hier
    // dürfen keine Exception mehr auslösen (daher @).
    while (ob_get_level() > 0 && @ob_end_clean()) {
        // weiter, bis alle entfernbaren Puffer weg sind
    }
    if (@readfile($file->path) === false) {
        error_log('[sessionplan] Datei konnte nicht gelesen werden: ' . $file->path);
    }
}

/** true, wenn If-None-Match das ETag (oder *) enthält. Schwache ETags und das "-gzip"-Suffix von mod_deflate zählen mit. */
function etag_matches(?string $header, string $etag): bool
{
    if ($header === null || trim($header) === '') {
        return false;
    }
    foreach (explode(',', $header) as $candidate) {
        $candidate = trim($candidate);
        if ($candidate === '*') {
            return true;
        }
        if (str_starts_with($candidate, 'W/')) {
            $candidate = substr($candidate, 2);
        }
        $candidate = trim($candidate, '"');
        if (str_ends_with($candidate, '-gzip')) {
            $candidate = substr($candidate, 0, -5);
        }
        if (hash_equals($etag, $candidate)) {
            return true;
        }
    }
    return false;
}

/**
 * Content-Disposition mit ASCII-Ersatznamen (ohne " und \) und dem
 * vollständigen Namen als filename* (RFC 6266/5987).
 */
function content_disposition(string $type, string $filename): string
{
    $ascii = preg_replace('/[^\x20-\x7E]/u', '_', $filename) ?? '';
    $ascii = str_replace(['"', '\\'], '_', $ascii);
    if (trim($ascii, '_ .') === '') {
        $extension = pathinfo($filename, PATHINFO_EXTENSION);
        $ascii = 'download' . (preg_match('/^[A-Za-z0-9]{1,10}$/', $extension) ? '.' . $extension : '');
    }
    return ($type === 'inline' ? 'inline' : 'attachment') . '; filename="' . $ascii . "\"; filename*=UTF-8''" . rawurlencode($filename);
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
