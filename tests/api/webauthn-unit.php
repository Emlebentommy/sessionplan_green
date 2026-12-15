<?php
/**
 * Unit-Tests für api/_lib/webauthn.php (ohne Server), ausgeführt von
 * tests/api/webauthn.test.ts:
 *
 *   php tests/api/webauthn-unit.php
 *
 *  A) simulierter Authenticator (ES256/RS256 über OpenSSL, EdDSA über sodium)
 *  B) Negativfälle (Manipulation, Richtlinien, CBOR-Robustheit)
 *  C) W3C-Testvektoren aus WebAuthn L3 §16 (tests/api/fixtures/webauthn-vectors.json)
 *  D) sp_public_url()/sp_webauthn_rp_id() aus api/_lib/env.php
 *
 * Exit-Code 0 = alles bestanden.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

require __DIR__ . '/../../api/_lib/webauthn.php';
require __DIR__ . '/../../api/_lib/env.php';
require __DIR__ . '/../../api/_lib/util.php';

// Like api/_lib/router.php: every PHP warning becomes an exception.
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    throw new ErrorException($message, 0, $severity, $file, $line);
});

$pass = 0;
$fail = 0;
function check(string $name, callable $fn, ?string $expectError = null): void
{
    global $pass, $fail;
    try {
        $fn();
        if ($expectError === null) {
            $pass++;
            echo "  ok   $name\n";
        } else {
            $fail++;
            echo "  FAIL $name: expected error $expectError, got success\n";
        }
    } catch (WebAuthnError $e) {
        if ($expectError !== null && ($expectError === '*' || $e->reason === $expectError)) {
            $pass++;
            echo "  ok   $name (rejected: {$e->reason})\n";
        } else {
            $fail++;
            echo "  FAIL $name: unexpected WebAuthnError {$e->reason}\n";
        }
    } catch (Throwable $e) {
        $fail++;
        echo "  FAIL $name: " . get_class($e) . ': ' . $e->getMessage() . "\n";
    }
}

// ── Minimal CBOR encoder (test side only: plays the authenticator) ──────────

function cbor_head(int $major, int $arg): string
{
    if ($arg < 24) return chr(($major << 5) | $arg);
    if ($arg < 0x100) return chr(($major << 5) | 24) . chr($arg);
    if ($arg < 0x10000) return chr(($major << 5) | 25) . pack('n', $arg);
    if ($arg < 0x100000000) return chr(($major << 5) | 26) . pack('N', $arg);
    return chr(($major << 5) | 27) . pack('J', $arg);
}

function cbor_enc(mixed $v): string
{
    if (is_int($v)) return $v >= 0 ? cbor_head(0, $v) : cbor_head(1, -1 - $v);
    if ($v instanceof CborBytes) return cbor_head(2, strlen($v->bytes)) . $v->bytes;
    if (is_string($v)) return cbor_head(3, strlen($v)) . $v;
    if ($v instanceof CborMap) {
        $out = cbor_head(5, count($v->entries));
        foreach ($v->entries as [$k, $val]) $out .= cbor_enc($k) . cbor_enc($val);
        return $out;
    }
    if (is_array($v)) {
        $out = cbor_head(4, count($v));
        foreach ($v as $item) $out .= cbor_enc($item);
        return $out;
    }
    if ($v === true) return "\xF5";
    if ($v === false) return "\xF4";
    if ($v === null) return "\xF6";
    throw new LogicException('cannot encode');
}

function m(array $pairs): CborMap
{
    return new CborMap($pairs);
}

// ── Simulated authenticator ─────────────────────────────────────────────────

final class SimAuthenticator
{
    public string $credentialId;
    public int $counter = 0;
    private mixed $private;
    public CborMap $cose;

    public function __construct(public readonly int $alg, public bool $counterEnabled = false)
    {
        $this->credentialId = random_bytes(32);
        if ($alg === WA_ALG_ES256) {
            $this->private = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
            $d = openssl_pkey_get_details($this->private)['ec'];
            $x = str_pad($d['x'], 32, "\0", STR_PAD_LEFT);
            $y = str_pad($d['y'], 32, "\0", STR_PAD_LEFT);
            $this->cose = m([[1, 2], [3, -7], [-1, 1], [-2, new CborBytes($x)], [-3, new CborBytes($y)]]);
        } elseif ($alg === WA_ALG_RS256) {
            $this->private = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_RSA, 'private_key_bits' => 2048]);
            $d = openssl_pkey_get_details($this->private)['rsa'];
            $this->cose = m([[1, 3], [3, -257], [-1, new CborBytes($d['n'])], [-2, new CborBytes($d['e'])]]);
        } else {
            $kp = sodium_crypto_sign_keypair();
            $this->private = sodium_crypto_sign_secretkey($kp);
            $this->cose = m([[1, 1], [3, -8], [-1, 6], [-2, new CborBytes(sodium_crypto_sign_publickey($kp))]]);
        }
    }

    public function authData(string $rpId, int $flags, bool $attested): string
    {
        if ($this->counterEnabled) $this->counter++;
        $out = hash('sha256', $rpId, true) . chr($flags) . pack('N', $this->counterEnabled ? $this->counter : 0);
        if ($attested) {
            $out .= str_repeat("\0", 16) . pack('n', strlen($this->credentialId)) . $this->credentialId . cbor_enc($this->cose);
        }
        return $out;
    }

    public function sign(string $data): string
    {
        if ($this->alg === WA_ALG_EDDSA) return sodium_crypto_sign_detached($data, $this->private);
        openssl_sign($data, $sig, $this->private, OPENSSL_ALGO_SHA256);
        return $sig;
    }

    public function makeCredential(string $rpId, string $clientDataJSON, int $flags): string
    {
        $authData = $this->authData($rpId, $flags | WA_FLAG_AT, true);
        return cbor_enc(m([['fmt', 'none'], ['attStmt', m([])], ['authData', new CborBytes($authData)]]));
    }

    /** @return array{0:string,1:string} [authenticatorData, signature] */
    public function getAssertion(string $rpId, string $clientDataJSON, int $flags): array
    {
        $authData = $this->authData($rpId, $flags, false);
        return [$authData, $this->sign($authData . hash('sha256', $clientDataJSON, true))];
    }
}

function client_data(string $type, string $challenge, string $origin, array $extra = []): string
{
    // Same key order as browsers (§5.8.1.1); extra keys appended.
    return json_encode(array_replace(['type' => $type, 'challenge' => wa_b64url_encode($challenge), 'origin' => $origin, 'crossOrigin' => false], $extra), JSON_UNESCAPED_SLASHES);
}

const RP = 'sessionplan.example.org';
const ORIGIN = 'https://sessionplan.example.org';

function expect_for(string $challenge, bool $uv = true): array
{
    return ['rpId' => RP, 'origins' => [ORIGIN], 'challenge' => $challenge, 'requireUV' => $uv];
}

// ── A) Happy paths ──────────────────────────────────────────────────────────

echo "A) simulated authenticator, registration + assertion\n";
foreach ([['ES256', WA_ALG_ES256, false], ['RS256', WA_ALG_RS256, true], ['EdDSA', WA_ALG_EDDSA, true]] as [$label, $alg, $counter]) {
    check("$label register + login (counter " . ($counter ? 'on' : 'off/synced') . ')', static function () use ($alg, $counter): void {
        $auth = new SimAuthenticator($alg, $counter);
        $regChallenge = random_bytes(32);
        $cdj = client_data('webauthn.create', $regChallenge, ORIGIN);
        $flags = WA_FLAG_UP | WA_FLAG_UV | ($counter ? 0 : WA_FLAG_BE | WA_FLAG_BS);
        $record = wa_verify_registration($cdj, $auth->makeCredential(RP, $cdj, $flags), expect_for($regChallenge));
        assert($record['credentialId'] === $auth->credentialId) || throw new LogicException('credId');
        assert($record['alg'] === $alg) || throw new LogicException('alg');
        for ($i = 0; $i < 2; $i++) { // two logins: counter must keep increasing (or stay 0)
            $challenge = random_bytes(32);
            $cdj = client_data('webauthn.get', $challenge, ORIGIN, ['other_keys_can_be_added_here' => 'x']);
            [$ad, $sig] = $auth->getAssertion(RP, $cdj, $flags);
            $state = wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), $record);
            $record['signCount'] = $state['signCount'];
        }
        if ($counter && $record['signCount'] !== 3) throw new LogicException('counter not stored: ' . $record['signCount']);
        if (!$counter && ($record['signCount'] !== 0 || !$state['backupState'])) throw new LogicException('synced state');
    });
}

// ── B) Negative cases ───────────────────────────────────────────────────────

echo "B) negative cases\n";
$auth = new SimAuthenticator(WA_ALG_ES256);
$regChallenge = random_bytes(32);
$cdjReg = client_data('webauthn.create', $regChallenge, ORIGIN);
$attObj = $auth->makeCredential(RP, $cdjReg, WA_FLAG_UP | WA_FLAG_UV | WA_FLAG_BE);
$record = wa_verify_registration($cdjReg, $attObj, expect_for($regChallenge));
$challenge = random_bytes(32);
$cdj = client_data('webauthn.get', $challenge, ORIGIN);
[$ad, $sig] = $auth->getAssertion(RP, $cdj, WA_FLAG_UP | WA_FLAG_UV | WA_FLAG_BE);
$ok = static fn () => wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), $record);
check('baseline assertion verifies', $ok);

check('wrong challenge', fn () => wa_verify_assertion($cdj, $ad, $sig, expect_for(random_bytes(32)), $record), 'challenge_mismatch');
check('wrong origin (phishing site)', fn () => wa_verify_assertion($cdj, $ad, $sig, ['origins' => ['https://other.example']] + expect_for($challenge), $record), 'origin_mismatch');
check('http origin of same host', fn () => wa_verify_assertion(client_data('webauthn.get', $challenge, 'http://sessionplan.example.org'), $ad, $sig, expect_for($challenge), $record), 'origin_mismatch');
check('type create used for login', fn () => wa_verify_assertion($cdjReg, $ad, $sig, expect_for($regChallenge), $record), 'client_data_type');
check('crossOrigin true', fn () => wa_verify_assertion(client_data('webauthn.get', $challenge, ORIGIN, ['crossOrigin' => true]), $ad, $sig, expect_for($challenge), $record), 'cross_origin');
check('topOrigin present', fn () => wa_verify_assertion(client_data('webauthn.get', $challenge, ORIGIN, ['topOrigin' => 'https://evil.example']), $ad, $sig, expect_for($challenge), $record), 'top_origin');
check('rpId mismatch', fn () => wa_verify_assertion($cdj, $ad, $sig, ['rpId' => 'example.org'] + expect_for($challenge), $record), 'rp_id_mismatch');
check('clientDataJSON tampered (sig covers its hash)', function () use ($cdj, $ad, $sig, $challenge, $record) {
    $t = str_replace('"crossOrigin":false', '"crossOrigin":false ', $cdj);
    wa_verify_assertion($t, $ad, $sig, expect_for($challenge), $record);
}, 'bad_signature');
check('authenticatorData flag tampered (UV forged)', function () use ($auth, $challenge, $record) {
    $cdj = client_data('webauthn.get', $challenge, ORIGIN);
    [$ad, $sig] = $auth->getAssertion(RP, $cdj, WA_FLAG_UP | WA_FLAG_BE);
    $ad[32] = chr(ord($ad[32]) | WA_FLAG_UV);
    wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), $record);
}, 'bad_signature');
check('UV required but missing', function () use ($auth, $challenge, $record) {
    $cdj = client_data('webauthn.get', $challenge, ORIGIN);
    [$ad, $sig] = $auth->getAssertion(RP, $cdj, WA_FLAG_UP | WA_FLAG_BE);
    wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), $record);
}, 'user_not_verified');
check('UP missing', function () use ($auth, $challenge, $record) {
    $cdj = client_data('webauthn.get', $challenge, ORIGIN);
    [$ad, $sig] = $auth->getAssertion(RP, $cdj, WA_FLAG_UV | WA_FLAG_BE);
    wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), $record);
}, 'user_not_present');
check('BS without BE', function () use ($auth, $challenge, $record) {
    $cdj = client_data('webauthn.get', $challenge, ORIGIN);
    [$ad, $sig] = $auth->getAssertion(RP, $cdj, WA_FLAG_UP | WA_FLAG_UV | WA_FLAG_BS);
    wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), $record);
}, 'backup_state_without_eligibility');
check('signature of a different key', function () use ($cdj, $ad, $challenge, $record) {
    $other = new SimAuthenticator(WA_ALG_ES256);
    wa_verify_assertion($cdj, $ad, $other->sign($ad . hash('sha256', $cdj, true)), expect_for($challenge), $record);
}, 'bad_signature');
check('garbage signature bytes (no PHP warning)', fn () => wa_verify_assertion($cdj, $ad, "\x30\x02\x01", expect_for($challenge), $record), 'bad_signature');
check('raw r||s instead of DER', function () use ($cdj, $ad, $sig, $challenge, $record) {
    wa_verify_assertion($cdj, $ad, str_repeat("\x11", 64), expect_for($challenge), $record);
}, 'bad_signature');
check('sign counter regression (stored 5, got 0)', fn () => wa_verify_assertion($cdj, $ad, $sig, expect_for($challenge), ['signCount' => 5] + $record), 'sign_count_regression');
check('AT flag in an assertion', function () use ($auth, $challenge, $record) {
    $cdj = client_data('webauthn.get', $challenge, ORIGIN);
    $ad = $auth->authData(RP, WA_FLAG_UP | WA_FLAG_UV | WA_FLAG_BE | WA_FLAG_AT, true);
    wa_verify_assertion($cdj, $ad, $auth->sign($ad . hash('sha256', $cdj, true)), expect_for($challenge), $record);
}, 'unexpected_attested_data');
check('authData truncated', fn () => wa_verify_assertion($cdj, substr($ad, 0, 36), $sig, expect_for($challenge), $record), 'authdata_too_short');
check('authData trailing byte', fn () => wa_verify_assertion($cdj, $ad . "\0", $sig, expect_for($challenge), $record), 'authdata_trailing_bytes');

// Registration-side negatives
$regWith = static function (CborMap $cose, int $flags = WA_FLAG_UP | WA_FLAG_UV, ?string $att = null): array {
    $c = random_bytes(32);
    $cdj = client_data('webauthn.create', $c, ORIGIN);
    $authData = hash('sha256', RP, true) . chr($flags | WA_FLAG_AT) . pack('N', 0) . str_repeat("\0", 16) . pack('n', 16) . random_bytes(16) . cbor_enc($cose);
    $att ??= cbor_enc(m([['fmt', 'none'], ['attStmt', m([])], ['authData', new CborBytes($authData)]]));
    return wa_verify_registration($cdj, $att, expect_for($c));
};
$x = $auth->cose->get(-2)->bytes;
$y = $auth->cose->get(-3)->bytes;
check('EC point not on P-256', fn () => $regWith(m([[1, 2], [3, -7], [-1, 1], [-2, new CborBytes($x)], [-3, new CborBytes(strrev($y))]])), 'cose_key_rejected_by_openssl');
check('ES384 (-35) not offered', fn () => $regWith(m([[1, 2], [3, -35], [-1, 2], [-2, new CborBytes($x)], [-3, new CborBytes($y)]])), 'cose_unsupported_alg');
check('ES256 with crv P-384', fn () => $regWith(m([[1, 2], [3, -7], [-1, 2], [-2, new CborBytes($x)], [-3, new CborBytes($y)]])), 'cose_bad_ec2_key');
check('COSE alg under text key "3" (PHP key confusion)', fn () => $regWith(m([[1, 2], ['3', -7], [-1, 1], [-2, new CborBytes($x)], [-3, new CborBytes($y)]])), 'cose_unsupported_alg');
check('COSE x as text instead of bytes', fn () => $regWith(m([[1, 2], [3, -7], [-1, 1], [-2, str_repeat('a', 32)], [-3, new CborBytes($y)]])), 'cose_bad_parameter');
check('RSA 1024 bit rejected', function () use ($regWith) {
    $k = openssl_pkey_get_details(openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_RSA, 'private_key_bits' => 1024]))['rsa'];
    $regWith(m([[1, 3], [3, -257], [-1, new CborBytes($k['n'])], [-2, new CborBytes($k['e'])]]));
}, 'cose_bad_rsa_key');
check('UV missing at registration', fn () => $regWith($auth->cose, WA_FLAG_UP), 'user_not_verified');
check('fmt "packed" accepted, attStmt ignored (policy none)', function () use ($auth) {
    $c = random_bytes(32);
    $cdj = client_data('webauthn.create', $c, ORIGIN);
    $authData = $auth->authData(RP, WA_FLAG_UP | WA_FLAG_UV | WA_FLAG_AT, true);
    $att = cbor_enc(m([['fmt', 'packed'], ['attStmt', m([['alg', -7], ['sig', new CborBytes('x')]])], ['authData', new CborBytes($authData)]]));
    wa_verify_registration($cdj, $att, expect_for($c));
});

echo "B2) CBOR robustness\n";
check('indefinite-length map', fn () => cbor_decode_all("\xBF\x01\x02\xFF"), 'cbor_indefinite_length');
check('duplicate map key', fn () => cbor_decode_all("\xA2\x01\x02\x01\x03"), 'cbor_duplicate_key');
check('int key 1 and text key "1" are distinct', function () {
    $mp = cbor_decode_all("\xA2\x01\x02\x61" . '1' . "\x03");
    if ($mp->get(1) !== 2 || $mp->get('1') !== 3) throw new LogicException('typed keys');
});
check('array header claims 2^32-1 items', fn () => cbor_decode_all("\x9A\xFF\xFF\xFF\xFF\x00"), 'cbor_truncated');
check('byte string longer than input', fn () => cbor_decode_all("\x5A\x7F\xFF\xFF\xFF\x00"), 'cbor_truncated');
check('64-bit length > PHP_INT_MAX', fn () => cbor_decode_all("\x5B\xFF\xFF\xFF\xFF\xFF\xFF\xFF\xFF"), 'cbor_int_overflow');
check('nesting too deep', fn () => cbor_decode_all(str_repeat("\x81", 40) . "\x00"), 'cbor_too_deep');
check('tag rejected', fn () => cbor_decode_all("\xC0\x00"), 'cbor_tag_unsupported');
check('invalid UTF-8 text', fn () => cbor_decode_all("\x62\xC3\x28"), 'cbor_invalid_utf8');
check('trailing bytes in attestationObject', fn () => wa_verify_registration($cdjReg, $attObj . "\x00", expect_for($regChallenge)), 'cbor_trailing_bytes');
check('half/single/double floats decode', function () {
    if (cbor_decode_all("\xF9\x3C\x00") !== 1.0 || cbor_decode_all("\xFA\x3F\xC0\x00\x00") !== 1.5 || cbor_decode_all("\xFB\x40\x09\x21\xFB\x54\x44\x2D\x18") !== M_PI) {
        throw new LogicException('floats');
    }
});
check('fuzz: 3000 random mutations never crash (only WebAuthnError)', function () use ($attObj) {
    for ($i = 0; $i < 3000; $i++) {
        $mut = $attObj;
        for ($j = random_int(1, 4); $j > 0; $j--) {
            $mut[random_int(0, strlen($mut) - 1)] = chr(random_int(0, 255));
        }
        if (random_int(0, 4) === 0) $mut = substr($mut, 0, random_int(0, strlen($mut)));
        try {
            $v = cbor_decode_all($mut, 8);
            if ($v instanceof CborMap && $v->get('authData') instanceof CborBytes) {
                wa_parse_authenticator_data($v->get('authData')->bytes);
            }
        } catch (WebAuthnError) {
        }
    }
});

// ── C) W3C WebAuthn Level 3 test vectors (§16) ──────────────────────────────

echo "C) W3C WebAuthn L3 §16 test vectors (rpId example.org, origin https://example.org)\n";
$fixture = json_decode((string) file_get_contents(__DIR__ . '/fixtures/webauthn-vectors.json'), true, 16, JSON_THROW_ON_ERROR);
$b = static fn (string $s): string => wa_b64url_decode($s, 1 << 20) ?? throw new LogicException('bad fixture');
$expectSpec = static fn (string $c): array => ['rpId' => $fixture['rpId'], 'origins' => [$fixture['origin']], 'challenge' => $c, 'requireUV' => false];
$cases = [
    ['none.ES256', null],
    ['long-credential-id.ES256', null],
    ['packed.ES256', null],
    ['packed.RS256', null],
    ['packed.Ed25519', null],
    ['crossOrigin.ES256', 'cross_origin'],
    ['topOrigin.ES256', 'cross_origin'], // vector has crossOrigin:true + topOrigin
    ['packed.ES384', 'cose_unsupported_alg'],
];
foreach ($cases as [$key, $expectErr]) {
    check($key, static function () use ($fixture, $key, $b, $expectSpec): void {
        $v = $fixture['vectors'][$key];
        $reg = $v['registration'];
        $auth = $v['authentication'];
        $record = wa_verify_registration($b($reg['clientDataJSON']), $b($reg['attestationObject']), $expectSpec($b($reg['challenge'])));
        $state = wa_verify_assertion($b($auth['clientDataJSON']), $b($auth['authenticatorData']), $b($auth['signature']), $expectSpec($b($auth['challenge'])), $record);
        // Same vector with one flipped signature byte must fail.
        $badSig = $b($auth['signature']);
        $badSig[10] = chr(ord($badSig[10]) ^ 1);
        try {
            wa_verify_assertion($b($auth['clientDataJSON']), $b($auth['authenticatorData']), $badSig, $expectSpec($b($auth['challenge'])), $record);
            throw new LogicException('tampered vector signature accepted');
        } catch (WebAuthnError $e) {
            if ($e->reason !== 'bad_signature') {
                throw $e;
            }
        }
        // Wrong rpId / origin must fail for the real vector too.
        foreach ([['rpId' => 'example.com'], ['origins' => ['https://example.com']]] as $override) {
            try {
                wa_verify_assertion($b($auth['clientDataJSON']), $b($auth['authenticatorData']), $b($auth['signature']), $override + $expectSpec($b($auth['challenge'])), $record);
                throw new LogicException('vector accepted with ' . json_encode($override));
            } catch (WebAuthnError $e) {
                if (!in_array($e->reason, ['rp_id_mismatch', 'origin_mismatch'], true)) {
                    throw $e;
                }
            }
        }
        printf("       alg=%d fmt=%s credIdLen=%d BE=%d BS=%d signCount=%d\n", $record['alg'], $record['fmt'], strlen($record['credentialId']), $record['backupEligible'], $state['backupState'], $state['signCount']);
    }, $expectErr);
}

// ── D) Configuration helpers (env.php) ──────────────────────────────────────

echo "D) sp_public_url / sp_webauthn_rp_id\n";
$urlCases = [
    'https://Sessionplan.Example.org/' => 'https://sessionplan.example.org',
    'https://a.example:443' => 'https://a.example',
    'https://a.example:8443' => 'https://a.example:8443',
    'http://localhost:8080' => 'http://localhost:8080',
    'http://127.0.0.1:80' => 'http://127.0.0.1',
    'http://[::1]:5173' => 'http://[::1]:5173',
    'http://example.org' => null,
    'https://x.org/path' => null,
    'https://x.org/?q' => null,
    'https://x.org#f' => null,
    'https://user@x.org' => null,
    'https://1.2.3' => null,
    'https://[zz]' => null,
    'https://x.org:0' => null,
    'https://x.org:99999' => null,
    'ftp://x.org' => null,
    'https://-x.org' => null,
    'https://x..org' => null,
    'https://x.org//' => null,
];
foreach ($urlCases as $input => $expected) {
    check('normalize ' . $input, static function () use ($input, $expected): void {
        $got = sp_normalize_public_url($input);
        if ($got !== $expected) {
            throw new LogicException('got ' . var_export($got, true));
        }
    });
}
$withEnv = static function (array $env, ?string $host, callable $fn): void {
    $keys = ['SP_PUBLIC_URL', 'SP_WEBAUTHN_RP_ID', 'SP_PASSKEYS', 'SP_ENV'];
    foreach ($keys as $k) {
        putenv($k);
        unset($_ENV[$k]);
    }
    foreach ($env as $k => $v) {
        putenv("$k=$v");
    }
    if ($host === null) {
        unset($_SERVER['HTTP_HOST']);
    } else {
        $_SERVER['HTTP_HOST'] = $host;
    }
    try {
        $fn();
    } finally {
        foreach ($keys as $k) {
            putenv($k);
        }
    }
};
$expectEq = static function (mixed $got, mixed $want): void {
    if ($got !== $want) {
        throw new LogicException('got ' . var_export($got, true) . ', want ' . var_export($want, true));
    }
};
// error_log() of the helpers would clutter the output.
ini_set('error_log', '/dev/null');
check('production without SP_PUBLIC_URL ignores Host', fn () => $withEnv([], 'evil.example', function () use ($expectEq) {
    $expectEq(sp_public_url(), null);
    $expectEq(sp_webauthn_rp_id(), null);
    $expectEq(sp_passkeys_enabled(), false);
}));
check('development derives from Host', fn () => $withEnv(['SP_ENV' => 'development'], 'localhost:8080', function () use ($expectEq) {
    $expectEq(sp_public_url(), 'http://localhost:8080');
    $expectEq(sp_webauthn_rp_id(), 'localhost');
    $expectEq(sp_passkeys_enabled(), true);
}));
check('development with non-local http host stays off', fn () => $withEnv(['SP_ENV' => 'development'], 'myhost.lan:8080', function () use ($expectEq) {
    $expectEq(sp_public_url(), null);
}));
check('IP host: URL ok, passkeys off', fn () => $withEnv(['SP_PUBLIC_URL' => 'http://127.0.0.1:8080'], null, function () use ($expectEq) {
    $expectEq(sp_public_url(), 'http://127.0.0.1:8080');
    $expectEq(sp_webauthn_rp_id(), null);
    $expectEq(sp_passkeys_enabled(), false);
}));
check('SP_PUBLIC_URL wins over Host', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://plan.example.org', 'SP_ENV' => 'development'], 'evil.example', function () use ($expectEq) {
    $expectEq(sp_public_url(), 'https://plan.example.org');
    $expectEq(sp_webauthn_rp_id(), 'plan.example.org');
    $expectEq(sp_webauthn_origins(), ['https://plan.example.org']);
}));
check('invalid SP_PUBLIC_URL disables', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://plan.example.org/app', 'SP_ENV' => 'development'], 'localhost', function () use ($expectEq) {
    $expectEq(sp_public_url(), null);
    $expectEq(sp_passkeys_enabled(), false);
}));
check('SP_WEBAUTHN_RP_ID parent domain', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://plan.example.org', 'SP_WEBAUTHN_RP_ID' => 'Example.org'], null, function () use ($expectEq) {
    $expectEq(sp_webauthn_rp_id(), 'example.org');
}));
check('SP_WEBAUTHN_RP_ID foreign domain disables', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://plan.example.org', 'SP_WEBAUTHN_RP_ID' => 'other.org'], null, function () use ($expectEq) {
    $expectEq(sp_webauthn_rp_id(), null);
    $expectEq(sp_passkeys_enabled(), false);
}));
check('SP_WEBAUTHN_RP_ID suffix without dot boundary rejected', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://badexample.org', 'SP_WEBAUTHN_RP_ID' => 'example.org'], null, function () use ($expectEq) {
    $expectEq(sp_webauthn_rp_id(), null);
}));
check('SP_WEBAUTHN_RP_ID single label (TLD) rejected', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://plan.example.org', 'SP_WEBAUTHN_RP_ID' => 'org'], null, function () use ($expectEq) {
    $expectEq(sp_webauthn_rp_id(), null);
}));
check('SP_PASSKEYS=0 disables', fn () => $withEnv(['SP_PUBLIC_URL' => 'https://plan.example.org', 'SP_PASSKEYS' => '0'], null, function () use ($expectEq) {
    $expectEq(sp_public_url(), 'https://plan.example.org');
    $expectEq(sp_passkeys_enabled(), false);
}));

echo "\n$pass passed, $fail failed\n";
exit($fail === 0 ? 0 : 1);
