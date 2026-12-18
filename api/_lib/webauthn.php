<?php
/**
 * WebAuthn-Prüfung (Relying Party) nach WebAuthn Level 3 ohne Composer:
 * ext-openssl (ES256, RS256) und ext-sodium (Ed25519).
 *
 * Enthält: CBOR-Dekoder (nur definite Längen), Authenticator-Daten,
 * COSE-Schlüssel (ES256 / RS256 / EdDSA-Ed25519), clientDataJSON,
 * Registrierung (Attestation-Richtlinie "none": attStmt wird nie geprüft)
 * und Assertion (Anmeldung). Reine Funktionen ohne DB-Zugriff und ohne
 * Ausgabe; Speicherung und Challenges liegen in passkeys.php.
 *
 * Getestet mit den W3C-Testvektoren (WebAuthn L3 §16) in
 * tests/api/webauthn-unit.php.
 */

declare(strict_types=1);

const WA_ALG_ES256 = -7;
const WA_ALG_EDDSA = -8;
const WA_ALG_RS256 = -257;
const WA_ALGS = [WA_ALG_EDDSA, WA_ALG_ES256, WA_ALG_RS256]; // order = WebAuthn L3 §5.4 recommendation

const WA_FLAG_UP = 0x01;
const WA_FLAG_UV = 0x04;
const WA_FLAG_BE = 0x08;
const WA_FLAG_BS = 0x10;
const WA_FLAG_AT = 0x40;
const WA_FLAG_ED = 0x80;

const WA_CREDENTIAL_ID_MAX = 1023;
const WA_CLIENT_DATA_MAX = 8192;

/** Prüfung fehlgeschlagen. $reason ist ein fester Code für Logs und Tests. */
final class WebAuthnError extends RuntimeException
{
    public function __construct(public readonly string $reason, string $message = '')
    {
        parent::__construct($message !== '' ? $message : $reason);
    }
}

/** CBOR byte string (major type 2) – kept apart from text strings (major type 3). */
final class CborBytes
{
    public function __construct(public readonly string $bytes)
    {
    }
}

/** CBOR map with typed keys (int|string); PHP arrays would turn "1" into 1. */
final class CborMap
{
    /** @param list<array{0:int|string,1:mixed}> $entries */
    public function __construct(public readonly array $entries)
    {
    }

    public function has(int|string $key): bool
    {
        foreach ($this->entries as [$k]) {
            if ($k === $key) {
                return true;
            }
        }
        return false;
    }

    public function get(int|string $key): mixed
    {
        foreach ($this->entries as [$k, $v]) {
            if ($k === $key) {
                return $v;
            }
        }
        return null;
    }
}

// ── CBOR (RFC 8949), the subset WebAuthn needs ───────────────────────────────

/**
 * Decodes one CBOR item starting at $offset.
 * Rejects indefinite lengths, tags, unknown simple values, non int/text map
 * keys, duplicate keys, nesting deeper than $maxDepth and lengths that exceed
 * the remaining input (no huge allocations from a forged header).
 *
 * @return array{0: mixed, 1: int} [value, offset after the item]
 */
function cbor_decode_item(string $data, int $offset = 0, int $maxDepth = 16): array
{
    $pos = $offset;
    $value = cbor_read($data, $pos, $maxDepth);
    return [$value, $pos];
}

/** Decodes exactly one item that must span the whole input. */
function cbor_decode_all(string $data, int $maxDepth = 16): mixed
{
    [$value, $end] = cbor_decode_item($data, 0, $maxDepth);
    if ($end !== strlen($data)) {
        throw new WebAuthnError('cbor_trailing_bytes');
    }
    return $value;
}

function cbor_take(string $data, int &$pos, int $length): string
{
    if ($length < 0 || $length > strlen($data) - $pos) {
        throw new WebAuthnError('cbor_truncated');
    }
    $chunk = substr($data, $pos, $length);
    $pos += $length;
    return $chunk;
}

function cbor_read(string $data, int &$pos, int $depthLeft): mixed
{
    if ($depthLeft < 0) {
        throw new WebAuthnError('cbor_too_deep');
    }
    $initial = ord(cbor_take($data, $pos, 1));
    $major = $initial >> 5;
    $info = $initial & 0x1f;

    if ($major === 7) {
        return match ($info) {
            20 => false,
            21 => true,
            22, 23 => null,
            25 => cbor_half_float(cbor_take($data, $pos, 2)),
            26 => unpack('G', cbor_take($data, $pos, 4))[1],
            27 => unpack('E', cbor_take($data, $pos, 8))[1],
            default => throw new WebAuthnError('cbor_unsupported_simple'),
        };
    }

    if ($info < 24) {
        $arg = $info;
    } elseif ($info === 24) {
        $arg = ord(cbor_take($data, $pos, 1));
    } elseif ($info === 25) {
        $arg = unpack('n', cbor_take($data, $pos, 2))[1];
    } elseif ($info === 26) {
        $arg = unpack('N', cbor_take($data, $pos, 4))[1];
    } elseif ($info === 27) {
        $raw = cbor_take($data, $pos, 8);
        if (ord($raw[0]) & 0x80) {
            throw new WebAuthnError('cbor_int_overflow'); // > PHP_INT_MAX
        }
        $arg = unpack('J', $raw)[1];
    } else {
        throw new WebAuthnError($info === 31 ? 'cbor_indefinite_length' : 'cbor_reserved_info');
    }

    switch ($major) {
        case 0:
            return $arg;
        case 1:
            return -1 - $arg;
        case 2:
            return new CborBytes(cbor_take($data, $pos, $arg));
        case 3:
            $text = cbor_take($data, $pos, $arg);
            if (!mb_check_encoding($text, 'UTF-8')) {
                throw new WebAuthnError('cbor_invalid_utf8');
            }
            return $text;
        case 4:
            if ($arg > strlen($data) - $pos) { // every item needs >= 1 byte
                throw new WebAuthnError('cbor_truncated');
            }
            $items = [];
            for ($i = 0; $i < $arg; $i++) {
                $items[] = cbor_read($data, $pos, $depthLeft - 1);
            }
            return $items;
        case 5:
            if ($arg > intdiv(strlen($data) - $pos, 2)) {
                throw new WebAuthnError('cbor_truncated');
            }
            $entries = [];
            $seen = [];
            for ($i = 0; $i < $arg; $i++) {
                $key = cbor_read($data, $pos, $depthLeft - 1);
                if (!is_int($key) && !is_string($key)) {
                    throw new WebAuthnError('cbor_bad_map_key');
                }
                $typed = (is_int($key) ? 'i:' : 's:') . $key;
                if (isset($seen[$typed])) {
                    throw new WebAuthnError('cbor_duplicate_key');
                }
                $seen[$typed] = true;
                $entries[] = [$key, cbor_read($data, $pos, $depthLeft - 1)];
            }
            return new CborMap($entries);
        default: // 6 = tags: not used by WebAuthn
            throw new WebAuthnError('cbor_tag_unsupported');
    }
}

function cbor_half_float(string $bytes): float
{
    $half = unpack('n', $bytes)[1];
    $exp = ($half >> 10) & 0x1f;
    $mant = $half & 0x3ff;
    $val = match (true) {
        $exp === 0 => $mant * 2 ** -24,
        $exp === 31 => $mant === 0 ? INF : NAN,
        default => ($mant + 1024) * 2 ** ($exp - 25),
    };
    return ($half & 0x8000) ? -$val : $val;
}

// ── base64url ────────────────────────────────────────────────────────────────

function wa_b64url_encode(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

/** Strict base64url (no padding, no whitespace); null if invalid. */
function wa_b64url_decode(mixed $value, int $maxBytes = 65536): ?string
{
    if (!is_string($value) || strlen($value) > intdiv($maxBytes * 4 + 2, 3)
        || !preg_match('/^[A-Za-z0-9_-]*$/', $value) || strlen($value) % 4 === 1) {
        return null;
    }
    $bin = base64_decode(strtr($value, '-_', '+/'), true);
    return $bin === false ? null : $bin;
}

// ── Authenticator data (WebAuthn L3 §6.1, §6.5.1) ────────────────────────────

/**
 * @return array{rpIdHash:string, flags:int, signCount:int,
 *   aaguid:?string, credentialId:?string, publicKeyCose:?string, publicKey:?CborMap, extensions:?CborMap}
 */
function wa_parse_authenticator_data(string $authData): array
{
    if (strlen($authData) < 37) {
        throw new WebAuthnError('authdata_too_short');
    }
    $flags = ord($authData[32]);
    $result = [
        'rpIdHash' => substr($authData, 0, 32),
        'flags' => $flags,
        'signCount' => unpack('N', substr($authData, 33, 4))[1],
        'aaguid' => null, 'credentialId' => null, 'publicKeyCose' => null, 'publicKey' => null, 'extensions' => null,
    ];
    $pos = 37;
    if ($flags & WA_FLAG_AT) {
        $result['aaguid'] = cbor_take($authData, $pos, 16);
        $idLength = unpack('n', cbor_take($authData, $pos, 2))[1];
        if ($idLength < 1 || $idLength > WA_CREDENTIAL_ID_MAX) {
            throw new WebAuthnError('credential_id_length');
        }
        $result['credentialId'] = cbor_take($authData, $pos, $idLength);
        $keyStart = $pos;
        [$key, $pos] = cbor_decode_item($authData, $pos, 4);
        if (!$key instanceof CborMap) {
            throw new WebAuthnError('cose_not_a_map');
        }
        $result['publicKey'] = $key;
        $result['publicKeyCose'] = substr($authData, $keyStart, $pos - $keyStart);
    }
    if ($flags & WA_FLAG_ED) {
        [$ext, $pos] = cbor_decode_item($authData, $pos, 8);
        if (!$ext instanceof CborMap) {
            throw new WebAuthnError('extensions_not_a_map');
        }
        $result['extensions'] = $ext;
    }
    if ($pos !== strlen($authData)) {
        throw new WebAuthnError('authdata_trailing_bytes');
    }
    return $result;
}

// ── COSE keys → verifiable keys (WebAuthn L3 §5.8.5, RFC 9052/9053, RFC 8230) ─

function wa_der_length(int $length): string
{
    if ($length < 0x80) {
        return chr($length);
    }
    $bytes = ltrim(pack('N', $length), "\0");
    return chr(0x80 | strlen($bytes)) . $bytes;
}

function wa_der(int $tag, string $content): string
{
    return chr($tag) . wa_der_length(strlen($content)) . $content;
}

function wa_der_uint(string $bigEndian): string
{
    $bigEndian = ltrim($bigEndian, "\0");
    if ($bigEndian === '' || (ord($bigEndian[0]) & 0x80)) {
        $bigEndian = "\0" . $bigEndian; // keep INTEGER positive
    }
    return wa_der(0x02, $bigEndian);
}

function wa_pem(string $spkiDer): string
{
    return "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($spkiDer), 64, "\n") . "-----END PUBLIC KEY-----\n";
}

/** Drains OpenSSL's error queue so later calls do not see stale errors. */
function wa_openssl_clear_errors(): void
{
    while (openssl_error_string() !== false) {
    }
}

function wa_cose_bytes(CborMap $key, int $label, ?int $exactLength = null): string
{
    $value = $key->get($label);
    if (!$value instanceof CborBytes || ($exactLength !== null && strlen($value->bytes) !== $exactLength)) {
        throw new WebAuthnError('cose_bad_parameter');
    }
    return $value->bytes;
}

/**
 * Validates a COSE public key and returns its algorithm plus the material the
 * verifier needs: a PEM SPKI (ES256/RS256) or the raw 32-byte key (EdDSA).
 * The OpenSSL import doubles as the "point is on the curve" check that §5.8.5
 * asks for.
 *
 * @return array{alg:int, pem:?string, ed25519:?string}
 */
function wa_cose_key(CborMap $key): array
{
    $kty = $key->get(1);
    $alg = $key->get(3);
    if (!is_int($alg) || !in_array($alg, WA_ALGS, true)) {
        throw new WebAuthnError('cose_unsupported_alg');
    }
    if ($alg === WA_ALG_ES256) {
        if ($kty !== 2 || $key->get(-1) !== 1) {
            throw new WebAuthnError('cose_bad_ec2_key');
        }
        $x = wa_cose_bytes($key, -2, 32);
        $y = wa_cose_bytes($key, -3, 32);
        // SubjectPublicKeyInfo { id-ecPublicKey, prime256v1 } + uncompressed point.
        $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . "\x04" . $x . $y;
        $pem = wa_pem($der);
    } elseif ($alg === WA_ALG_RS256) {
        if ($kty !== 3) {
            throw new WebAuthnError('cose_bad_rsa_key');
        }
        $n = ltrim(wa_cose_bytes($key, -1), "\0");
        $e = ltrim(wa_cose_bytes($key, -2), "\0");
        $bits = strlen($n) * 8;
        if ($bits < 2048 || $bits > 8192 || $e === '' || strlen($e) > 8 || !(ord($e[strlen($e) - 1]) & 1)) {
            throw new WebAuthnError('cose_bad_rsa_key');
        }
        $rsaKey = wa_der(0x30, wa_der_uint($n) . wa_der_uint($e));
        $algId = hex2bin('300d06092a864886f70d0101010500'); // rsaEncryption, NULL
        $der = wa_der(0x30, $algId . wa_der(0x03, "\0" . $rsaKey));
        $pem = wa_pem($der);
    } else { // EdDSA: WebAuthn restricts -8 to Ed25519 (crv 6)
        if ($kty !== 1 || $key->get(-1) !== 6) {
            throw new WebAuthnError('cose_bad_okp_key');
        }
        return ['alg' => $alg, 'pem' => null, 'ed25519' => wa_cose_bytes($key, -2, 32)];
    }

    wa_openssl_clear_errors();
    $handle = openssl_pkey_get_public($pem);
    wa_openssl_clear_errors();
    if ($handle === false) {
        throw new WebAuthnError('cose_key_rejected_by_openssl'); // e.g. EC point not on P-256
    }
    return ['alg' => $alg, 'pem' => $pem, 'ed25519' => null];
}

/** Signature over $data with a validated COSE key (WebAuthn L3 §6.5.5). */
function wa_verify_signature(CborMap $coseKey, string $data, string $signature): bool
{
    $key = wa_cose_key($coseKey);
    if ($key['alg'] === WA_ALG_EDDSA) {
        return strlen($signature) === SODIUM_CRYPTO_SIGN_BYTES
            && sodium_crypto_sign_verify_detached($signature, $data, $key['ed25519']);
    }
    // ES256: ASN.1 DER Ecdsa-Sig-Value (RFC 3279); RS256: PKCS#1 v1.5, not wrapped.
    if ($signature === '' || strlen($signature) > 1024) {
        return false;
    }
    wa_openssl_clear_errors();
    $result = openssl_verify($data, $signature, $key['pem'], OPENSSL_ALGO_SHA256);
    wa_openssl_clear_errors();
    return $result === 1; // 0 = wrong, -1/false = error
}

// ── clientDataJSON (WebAuthn L3 §5.8.1, §7.1 steps 5–12, §7.2 steps 10–16) ──

/** Raw challenge bytes from clientDataJSON (to look the ceremony up), or null. */
function wa_client_data_challenge(string $clientDataJSON): ?string
{
    try {
        $c = wa_decode_client_data($clientDataJSON);
    } catch (WebAuthnError) {
        return null;
    }
    return wa_b64url_decode($c['challenge'] ?? null, 1024);
}

/** @return array<string,mixed> */
function wa_decode_client_data(string $clientDataJSON): array
{
    if (strlen($clientDataJSON) > WA_CLIENT_DATA_MAX) {
        throw new WebAuthnError('client_data_too_large');
    }
    if (str_starts_with($clientDataJSON, "\xEF\xBB\xBF")) {
        $clientDataJSON = substr($clientDataJSON, 3); // UTF-8 decode strips a BOM
    }
    try {
        $c = json_decode($clientDataJSON, true, 8, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        throw new WebAuthnError('client_data_not_json');
    }
    if (!is_array($c) || array_is_list($c)) {
        throw new WebAuthnError('client_data_not_object');
    }
    return $c;
}

/**
 * @param list<string> $allowedOrigins exact strings, e.g. ["https://sessionplan.example.org"]
 */
function wa_check_client_data(string $clientDataJSON, string $type, string $expectedChallenge, array $allowedOrigins): void
{
    $c = wa_decode_client_data($clientDataJSON);
    if (($c['type'] ?? null) !== $type) {
        throw new WebAuthnError('client_data_type');
    }
    $challenge = wa_b64url_decode($c['challenge'] ?? null, 1024);
    if ($challenge === null || !hash_equals($expectedChallenge, $challenge)) {
        throw new WebAuthnError('challenge_mismatch');
    }
    if (!is_string($c['origin'] ?? null) || !in_array($c['origin'], $allowedOrigins, true)) {
        throw new WebAuthnError('origin_mismatch');
    }
    // We never expect to run inside a cross-origin iframe.
    if (array_key_exists('crossOrigin', $c) && $c['crossOrigin'] !== false) {
        throw new WebAuthnError('cross_origin');
    }
    if (array_key_exists('topOrigin', $c)) {
        throw new WebAuthnError('top_origin');
    }
}

// ── Registration (WebAuthn L3 §7.1) ──────────────────────────────────────────

/**
 * @param array{rpId:string, origins:list<string>, challenge:string, requireUV:bool, conditional?:bool} $expect
 * @return array{credentialId:string, publicKeyCose:string, alg:int, signCount:int, uvInitialized:bool,
 *   backupEligible:bool, backupState:bool, aaguid:string, fmt:string}
 */
function wa_verify_registration(string $clientDataJSON, string $attestationObject, array $expect): array
{
    wa_check_client_data($clientDataJSON, 'webauthn.create', $expect['challenge'], $expect['origins']);

    $att = cbor_decode_all($attestationObject, 8);
    if (!$att instanceof CborMap) {
        throw new WebAuthnError('attestation_not_a_map');
    }
    $fmt = $att->get('fmt');
    $authDataBytes = $att->get('authData');
    if (!is_string($fmt) || $fmt === '' || strlen($fmt) > 32 || !$att->get('attStmt') instanceof CborMap
        || !$authDataBytes instanceof CborBytes) {
        throw new WebAuthnError('attestation_malformed');
    }
    // Policy "none": attStmt is not verified for any fmt (§7.1 step 24 note,
    // the credential is treated like one without attestation).
    $a = wa_parse_authenticator_data($authDataBytes->bytes);
    if (!hash_equals(hash('sha256', $expect['rpId'], true), $a['rpIdHash'])) {
        throw new WebAuthnError('rp_id_mismatch');
    }
    if (!($expect['conditional'] ?? false) && !($a['flags'] & WA_FLAG_UP)) {
        throw new WebAuthnError('user_not_present');
    }
    if ($expect['requireUV'] && !($a['flags'] & WA_FLAG_UV)) {
        throw new WebAuthnError('user_not_verified');
    }
    if (($a['flags'] & WA_FLAG_BS) && !($a['flags'] & WA_FLAG_BE)) {
        throw new WebAuthnError('backup_state_without_eligibility');
    }
    if (!($a['flags'] & WA_FLAG_AT) || $a['publicKey'] === null) {
        throw new WebAuthnError('no_attested_credential');
    }
    $key = wa_cose_key($a['publicKey']); // alg in pubKeyCredParams + key sanity
    return [
        'credentialId' => $a['credentialId'],
        'publicKeyCose' => $a['publicKeyCose'],
        'alg' => $key['alg'],
        'signCount' => $a['signCount'],
        'uvInitialized' => (bool) ($a['flags'] & WA_FLAG_UV),
        'backupEligible' => (bool) ($a['flags'] & WA_FLAG_BE),
        'backupState' => (bool) ($a['flags'] & WA_FLAG_BS),
        'aaguid' => bin2hex($a['aaguid']),
        'fmt' => $fmt,
    ];
}

// ── Authentication (WebAuthn L3 §7.2) ────────────────────────────────────────

/**
 * $record = stored credential (publicKeyCose, signCount, backupEligible).
 * Returns the state to store; throws on failure. Counter policy: a
 * non-increasing counter (when either side is non-zero) fails the ceremony.
 *
 * @param array{rpId:string, origins:list<string>, challenge:string, requireUV:bool} $expect
 * @param array{publicKeyCose:string, signCount:int} $record
 * @return array{signCount:int, backupEligible:bool, backupState:bool, userVerified:bool}
 */
function wa_verify_assertion(string $clientDataJSON, string $authenticatorData, string $signature, array $expect, array $record): array
{
    wa_check_client_data($clientDataJSON, 'webauthn.get', $expect['challenge'], $expect['origins']);
    $a = wa_parse_authenticator_data($authenticatorData);
    if ($a['flags'] & WA_FLAG_AT) {
        throw new WebAuthnError('unexpected_attested_data');
    }
    if (!hash_equals(hash('sha256', $expect['rpId'], true), $a['rpIdHash'])) {
        throw new WebAuthnError('rp_id_mismatch');
    }
    if (!($a['flags'] & WA_FLAG_UP)) {
        throw new WebAuthnError('user_not_present');
    }
    if ($expect['requireUV'] && !($a['flags'] & WA_FLAG_UV)) {
        throw new WebAuthnError('user_not_verified');
    }
    if (($a['flags'] & WA_FLAG_BS) && !($a['flags'] & WA_FLAG_BE)) {
        throw new WebAuthnError('backup_state_without_eligibility');
    }
    $coseKey = cbor_decode_all($record['publicKeyCose'], 4);
    if (!$coseKey instanceof CborMap) {
        throw new WebAuthnError('stored_key_invalid');
    }
    if (!wa_verify_signature($coseKey, $authenticatorData . hash('sha256', $clientDataJSON, true), $signature)) {
        throw new WebAuthnError('bad_signature');
    }
    $stored = $record['signCount'];
    if (($a['signCount'] !== 0 || $stored !== 0) && $a['signCount'] <= $stored) {
        throw new WebAuthnError('sign_count_regression');
    }
    return [
        'signCount' => $a['signCount'],
        'backupEligible' => (bool) ($a['flags'] & WA_FLAG_BE),
        'backupState' => (bool) ($a['flags'] & WA_FLAG_BS),
        'userVerified' => (bool) ($a['flags'] & WA_FLAG_UV),
    ];
}
