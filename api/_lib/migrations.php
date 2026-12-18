<?php
/**
 * Versionierte Schema-Migrationen für SQLite und MySQL/MariaDB.
 *
 * - Jede Version hat eigene Statements je Treiber (Typen unterscheiden sich).
 * - migrate_if_needed() läuft einmal pro Request: eine günstige Abfrage auf
 *   schema_migrations; nur wenn sie eine ältere Version meldet, wird unter
 *   Lock (SQLite: flock auf eine Lock-Datei, MySQL: GET_LOCK) migriert.
 * - IDs/Tokens liegen in MySQL als ascii_bin (case-sensitive), Freitext in
 *   utf8mb4. Indizierte VARCHAR-Spalten in utf8mb4 haben höchstens 191 Zeichen.
 * - Zeitstempel sind VARCHAR(20) im Format YYYY-MM-DDTHH:MM:SSZ.
 */

declare(strict_types=1);

/**
 * Eine Version kann zusätzlich einen Datenschritt haben: 'php' = Name einer
 * Funktion, die nach den SQL-Statements außerhalb der umschließenden
 * Transaktion läuft (eigene Transaktionen in Stapeln, wiederholbar und
 * fortsetzbar); die Zeile in schema_migrations entsteht erst danach.
 * 'php_needed' = Funktion, die sagt, ob der Schritt etwas umschreiben würde:
 * Nur dann wird unter SQLite vorher gesichert (sp_migration_backup()).
 * SQL-Statements einer Version mit Datenschritt müssen wiederholbar sein
 * (CREATE … IF NOT EXISTS), denn ein abgebrochener Lauf beginnt von vorn.
 *
 * @return array<int, array{sqlite: list<string>, mysql: list<string>, php?: string, php_needed?: string}>
 */
function sp_migrations(): array
{
    $mysqlTable = ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';
    $ascii = 'CHARACTER SET ascii COLLATE ascii_bin';

    return [
        1 => [
            'sqlite' => [
                "CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    email VARCHAR(191) NOT NULL UNIQUE,
                    name VARCHAR(100) NOT NULL,
                    password_hash VARCHAR(255) NOT NULL,
                    role VARCHAR(10) NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
                    is_active INTEGER NOT NULL DEFAULT 1,
                    prefs_json TEXT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    updated_at VARCHAR(20) NOT NULL,
                    last_login_at VARCHAR(20) NULL
                )",
                "CREATE TABLE IF NOT EXISTS logins (
                    token_hash CHAR(64) NOT NULL PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    csrf_token VARCHAR(64) NOT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    last_seen_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NOT NULL,
                    user_agent VARCHAR(255) NULL,
                    ip VARCHAR(45) NULL
                )",
                "CREATE INDEX IF NOT EXISTS idx_logins_user ON logins (user_id)",
                "CREATE INDEX IF NOT EXISTS idx_logins_expires ON logins (expires_at)",
                "CREATE TABLE IF NOT EXISTS sessions (
                    id VARCHAR(12) NOT NULL PRIMARY KEY,
                    owner_id INTEGER NOT NULL REFERENCES users(id),
                    title VARCHAR(500) NOT NULL,
                    data_json TEXT NOT NULL,
                    version INTEGER NOT NULL DEFAULT 1,
                    item_count INTEGER NOT NULL DEFAULT 0,
                    total_duration INTEGER NOT NULL DEFAULT 0,
                    day_count INTEGER NULL,
                    plan_date VARCHAR(10) NULL,
                    created_at VARCHAR(20) NOT NULL,
                    updated_at VARCHAR(20) NOT NULL,
                    updated_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    public_token VARCHAR(64) NULL UNIQUE,
                    edit_token VARCHAR(64) NULL UNIQUE
                )",
                "CREATE INDEX IF NOT EXISTS idx_sessions_owner ON sessions (owner_id)",
                "CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions (updated_at)",
                "CREATE TABLE IF NOT EXISTS session_shares (
                    session_id VARCHAR(12) NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    permission VARCHAR(10) NOT NULL CHECK (permission IN ('view', 'edit')),
                    created_at VARCHAR(20) NOT NULL,
                    created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    PRIMARY KEY (session_id, user_id)
                )",
                "CREATE INDEX IF NOT EXISTS idx_shares_user ON session_shares (user_id)",
                "CREATE TABLE IF NOT EXISTS user_library (
                    user_id INTEGER NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                    data_json TEXT NOT NULL,
                    updated_at VARCHAR(20) NOT NULL
                )",
                "CREATE TABLE IF NOT EXISTS invites (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    token_hash CHAR(64) NOT NULL UNIQUE,
                    email VARCHAR(191) NULL,
                    role VARCHAR(10) NOT NULL CHECK (role IN ('admin', 'user')),
                    created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    created_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NOT NULL,
                    used_at VARCHAR(20) NULL,
                    used_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL
                )",
                "CREATE TABLE IF NOT EXISTS password_resets (
                    token_hash CHAR(64) NOT NULL PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    created_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NOT NULL,
                    used_at VARCHAR(20) NULL
                )",
                "CREATE INDEX IF NOT EXISTS idx_resets_user ON password_resets (user_id)",
                "CREATE TABLE IF NOT EXISTS app_settings (
                    `key` VARCHAR(64) NOT NULL PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at VARCHAR(20) NOT NULL
                )",
                "CREATE TABLE IF NOT EXISTS rate_limits (
                    bucket VARCHAR(100) NOT NULL PRIMARY KEY,
                    hits INTEGER NOT NULL,
                    window_start VARCHAR(20) NOT NULL
                )",
                "CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits (window_start)",
            ],
            'mysql' => [
                "CREATE TABLE IF NOT EXISTS users (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    email VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
                    name VARCHAR(100) NOT NULL,
                    password_hash VARCHAR(255) $ascii NOT NULL,
                    role VARCHAR(10) $ascii NOT NULL DEFAULT 'user',
                    is_active TINYINT(1) NOT NULL DEFAULT 1,
                    prefs_json MEDIUMTEXT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    last_login_at VARCHAR(20) $ascii NULL,
                    PRIMARY KEY (id),
                    UNIQUE KEY uq_users_email (email),
                    CONSTRAINT chk_users_role CHECK (role IN ('admin', 'user'))
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS logins (
                    token_hash CHAR(64) $ascii NOT NULL,
                    user_id INT UNSIGNED NOT NULL,
                    csrf_token VARCHAR(64) $ascii NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    last_seen_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NOT NULL,
                    user_agent VARCHAR(255) NULL,
                    ip VARCHAR(45) $ascii NULL,
                    PRIMARY KEY (token_hash),
                    KEY idx_logins_user (user_id),
                    KEY idx_logins_expires (expires_at),
                    CONSTRAINT fk_logins_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS sessions (
                    id VARCHAR(12) $ascii NOT NULL,
                    owner_id INT UNSIGNED NOT NULL,
                    title VARCHAR(500) NOT NULL,
                    data_json MEDIUMTEXT NOT NULL,
                    version INT UNSIGNED NOT NULL DEFAULT 1,
                    item_count INT UNSIGNED NOT NULL DEFAULT 0,
                    total_duration INT UNSIGNED NOT NULL DEFAULT 0,
                    day_count INT UNSIGNED NULL,
                    plan_date VARCHAR(10) $ascii NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    updated_by INT UNSIGNED NULL,
                    public_token VARCHAR(64) $ascii NULL,
                    edit_token VARCHAR(64) $ascii NULL,
                    PRIMARY KEY (id),
                    UNIQUE KEY uq_sessions_public_token (public_token),
                    UNIQUE KEY uq_sessions_edit_token (edit_token),
                    KEY idx_sessions_owner (owner_id),
                    KEY idx_sessions_updated (updated_at),
                    CONSTRAINT fk_sessions_owner FOREIGN KEY (owner_id) REFERENCES users (id),
                    CONSTRAINT fk_sessions_updated_by FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS session_shares (
                    session_id VARCHAR(12) $ascii NOT NULL,
                    user_id INT UNSIGNED NOT NULL,
                    permission VARCHAR(10) $ascii NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    created_by INT UNSIGNED NULL,
                    PRIMARY KEY (session_id, user_id),
                    KEY idx_shares_user (user_id),
                    CONSTRAINT chk_shares_permission CHECK (permission IN ('view', 'edit')),
                    CONSTRAINT fk_shares_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
                    CONSTRAINT fk_shares_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                    CONSTRAINT fk_shares_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS user_library (
                    user_id INT UNSIGNED NOT NULL,
                    data_json MEDIUMTEXT NOT NULL,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (user_id),
                    CONSTRAINT fk_library_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS invites (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    token_hash CHAR(64) $ascii NOT NULL,
                    email VARCHAR(191) COLLATE utf8mb4_bin NULL,
                    role VARCHAR(10) $ascii NOT NULL,
                    created_by INT UNSIGNED NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NOT NULL,
                    used_at VARCHAR(20) $ascii NULL,
                    used_by INT UNSIGNED NULL,
                    PRIMARY KEY (id),
                    UNIQUE KEY uq_invites_token (token_hash),
                    CONSTRAINT chk_invites_role CHECK (role IN ('admin', 'user')),
                    CONSTRAINT fk_invites_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
                    CONSTRAINT fk_invites_used_by FOREIGN KEY (used_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS password_resets (
                    token_hash CHAR(64) $ascii NOT NULL,
                    user_id INT UNSIGNED NOT NULL,
                    created_by INT UNSIGNED NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NOT NULL,
                    used_at VARCHAR(20) $ascii NULL,
                    PRIMARY KEY (token_hash),
                    KEY idx_resets_user (user_id),
                    CONSTRAINT fk_resets_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                    CONSTRAINT fk_resets_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS app_settings (
                    `key` VARCHAR(64) $ascii NOT NULL,
                    value_json MEDIUMTEXT NOT NULL,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (`key`)
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS rate_limits (
                    bucket VARCHAR(100) $ascii NOT NULL,
                    hits INT UNSIGNED NOT NULL,
                    window_start VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (bucket),
                    KEY idx_rate_limits_window (window_start)
                )$mysqlTable",
            ],
        ],
        // 2: commit_id – Kennung des Schreibvorgangs (PUT), der den aktuellen
        //    Stand erzeugt hat. Clients erkennen daran eigene Speicherungen,
        //    deren Antwort verloren ging.
        2 => [
            'sqlite' => [
                'ALTER TABLE sessions ADD COLUMN commit_id VARCHAR(64) NULL',
            ],
            'mysql' => [
                "ALTER TABLE sessions ADD COLUMN commit_id VARCHAR(64) $ascii NULL",
            ],
        ],
        // 3: attachments – Anhänge (Feldtyp "Datei") je Session. Die Dateien
        //    liegen inhaltsadressiert in SP_DATA_DIR/blobs (siehe blobs.php).
        //    PK (session_id, id): Kopien einer Session behalten die IDs.
        3 => [
            'sqlite' => [
                "CREATE TABLE IF NOT EXISTS attachments (
                    session_id VARCHAR(12) NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    id VARCHAR(16) NOT NULL,
                    blob_sha256 CHAR(64) NOT NULL,
                    name VARCHAR(255) NOT NULL,
                    mime VARCHAR(100) NOT NULL,
                    size INTEGER NOT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    unreferenced_since VARCHAR(20) NULL,
                    PRIMARY KEY (session_id, id)
                )",
                "CREATE INDEX IF NOT EXISTS idx_attachments_blob ON attachments (blob_sha256)",
                "CREATE INDEX IF NOT EXISTS idx_attachments_unref ON attachments (unreferenced_since)",
            ],
            'mysql' => [
                "CREATE TABLE IF NOT EXISTS attachments (
                    session_id VARCHAR(12) $ascii NOT NULL,
                    id VARCHAR(16) $ascii NOT NULL,
                    blob_sha256 CHAR(64) $ascii NOT NULL,
                    name VARCHAR(255) NOT NULL,
                    mime VARCHAR(100) $ascii NOT NULL,
                    size INT UNSIGNED NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    created_by INT UNSIGNED NULL,
                    unreferenced_since VARCHAR(20) $ascii NULL,
                    PRIMARY KEY (session_id, id),
                    KEY idx_attachments_blob (blob_sha256),
                    KEY idx_attachments_unref (unreferenced_since),
                    CONSTRAINT fk_attachments_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
                    CONSTRAINT fk_attachments_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
            ],
        ],
        // 4: session_live – geteilter Live-Zustand je Session mit eigener
        //    Version (ändert weder version noch updated_at der Session).
        4 => [
            'sqlite' => [
                "CREATE TABLE IF NOT EXISTS session_live (
                    session_id VARCHAR(12) NOT NULL PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
                    state_json TEXT NULL,
                    version INTEGER NOT NULL DEFAULT 0,
                    updated_at VARCHAR(20) NOT NULL,
                    updated_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL
                )",
            ],
            'mysql' => [
                "CREATE TABLE IF NOT EXISTS session_live (
                    session_id VARCHAR(12) $ascii NOT NULL,
                    state_json MEDIUMTEXT NULL,
                    version INT UNSIGNED NOT NULL DEFAULT 0,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    updated_by INT UNSIGNED NULL,
                    PRIMARY KEY (session_id),
                    CONSTRAINT fk_live_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
                    CONSTRAINT fk_live_updated_by FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
            ],
        ],
        // 5: attachments.ever_referenced – 1, sobald `data` den Anhang einmal
        //    erwähnt hat. Nie verwendete Uploads haben eine eigene, kürzere
        //    Karenzzeit. Bestehende Zeilen gelten vorsichtshalber als verwendet
        //    (längere Karenzzeit).
        5 => [
            'sqlite' => [
                'ALTER TABLE attachments ADD COLUMN ever_referenced INTEGER NOT NULL DEFAULT 0',
                'UPDATE attachments SET ever_referenced = 1',
            ],
            'mysql' => [
                'ALTER TABLE attachments ADD COLUMN ever_referenced TINYINT UNSIGNED NOT NULL DEFAULT 0',
                'UPDATE attachments SET ever_referenced = 1',
            ],
        ],
        // 6: Passkeys (WebAuthn). users.webauthn_user_id ist das zufällige
        //    user.id/userHandle (64 Byte, base64url), wird beim ersten Passkey
        //    angelegt. passkeys.credential_hash = sha256(Credential-ID) dient
        //    als eindeutiger Schlüssel (die ID selbst ist bis 1366 Zeichen
        //    lang). webauthn_challenges speichert nur den Hash der Challenge;
        //    Registrierungen sind an Person und Login gebunden. MySQL: Spalte
        //    und Unique-Key in einem ALTER, damit ein erneuter Lauf mit 1060
        //    endet (wird toleriert).
        6 => [
            'sqlite' => [
                'ALTER TABLE users ADD COLUMN webauthn_user_id VARCHAR(86) NULL',
                'CREATE UNIQUE INDEX IF NOT EXISTS uq_users_webauthn_user_id ON users (webauthn_user_id)',
                "CREATE TABLE IF NOT EXISTS passkeys (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    credential_id VARCHAR(1366) NOT NULL,
                    credential_hash CHAR(64) NOT NULL UNIQUE,
                    rp_id VARCHAR(253) NOT NULL,
                    public_key TEXT NOT NULL,
                    alg INTEGER NOT NULL,
                    sign_count INTEGER NOT NULL DEFAULT 0,
                    uv_initialized INTEGER NOT NULL DEFAULT 0,
                    backup_eligible INTEGER NOT NULL DEFAULT 0,
                    backup_state INTEGER NOT NULL DEFAULT 0,
                    transports VARCHAR(200) NULL,
                    aaguid CHAR(32) NULL,
                    name VARCHAR(100) NOT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    last_used_at VARCHAR(20) NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_passkeys_user ON passkeys (user_id)',
                "CREATE TABLE IF NOT EXISTS webauthn_challenges (
                    challenge_hash CHAR(64) NOT NULL PRIMARY KEY,
                    purpose VARCHAR(10) NOT NULL CHECK (purpose IN ('register', 'login')),
                    user_id INTEGER NULL REFERENCES users(id) ON DELETE CASCADE,
                    login_hash CHAR(64) NULL REFERENCES logins(token_hash) ON DELETE CASCADE,
                    created_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NOT NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires ON webauthn_challenges (expires_at)',
                'CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_user ON webauthn_challenges (user_id)',
            ],
            'mysql' => [
                "ALTER TABLE users ADD COLUMN webauthn_user_id VARCHAR(86) $ascii NULL,
                    ADD UNIQUE KEY uq_users_webauthn_user_id (webauthn_user_id)",
                "CREATE TABLE IF NOT EXISTS passkeys (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    user_id INT UNSIGNED NOT NULL,
                    credential_id VARCHAR(1366) $ascii NOT NULL,
                    credential_hash CHAR(64) $ascii NOT NULL,
                    rp_id VARCHAR(253) $ascii NOT NULL,
                    public_key TEXT $ascii NOT NULL,
                    alg SMALLINT NOT NULL,
                    sign_count INT UNSIGNED NOT NULL DEFAULT 0,
                    uv_initialized TINYINT(1) NOT NULL DEFAULT 0,
                    backup_eligible TINYINT(1) NOT NULL DEFAULT 0,
                    backup_state TINYINT(1) NOT NULL DEFAULT 0,
                    transports VARCHAR(200) $ascii NULL,
                    aaguid CHAR(32) $ascii NULL,
                    name VARCHAR(100) NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    last_used_at VARCHAR(20) $ascii NULL,
                    PRIMARY KEY (id),
                    UNIQUE KEY uq_passkeys_credential (credential_hash),
                    KEY idx_passkeys_user (user_id),
                    CONSTRAINT fk_passkeys_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS webauthn_challenges (
                    challenge_hash CHAR(64) $ascii NOT NULL,
                    purpose VARCHAR(10) $ascii NOT NULL,
                    user_id INT UNSIGNED NULL,
                    login_hash CHAR(64) $ascii NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (challenge_hash),
                    KEY idx_webauthn_challenges_expires (expires_at),
                    KEY idx_webauthn_challenges_user (user_id),
                    CONSTRAINT chk_webauthn_challenges_purpose CHECK (purpose IN ('register', 'login')),
                    CONSTRAINT fk_webauthn_challenges_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                    CONSTRAINT fk_webauthn_challenges_login FOREIGN KEY (login_hash) REFERENCES logins (token_hash) ON DELETE CASCADE
                )$mysqlTable",
            ],
        ],
        // 7: MCP-Verbindungen (OAuth 2.1 und persönliche Zugriffstoken).
        //    oauth_clients: registrierte (DCR) und per Metadatendokument (CIMD)
        //    bekannte Apps; client_id_hash = sha256(client_id) ist der
        //    eindeutige Schlüssel (CIMD-IDs sind URLs bis 2048 Zeichen).
        //    mcp_grants: eine Verbindung (kind 'oauth') oder ein PAT (kind
        //    'pat') einer Person; mcp_tokens speichert nur SHA-256-Hashes der
        //    Zugriffs-, Refresh- und PAT-Tokens. oauth_codes: einmalige
        //    Autorisierungscodes (Hash, 120 s). mcp_audit: Werkzeugaufrufe
        //    ohne Argumente (90 Tage).
        7 => [
            'sqlite' => [
                "CREATE TABLE IF NOT EXISTS oauth_clients (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    client_id VARCHAR(2048) NOT NULL,
                    client_id_hash CHAR(64) NOT NULL UNIQUE,
                    kind VARCHAR(10) NOT NULL CHECK (kind IN ('dcr', 'cimd')),
                    name VARCHAR(100) NOT NULL,
                    client_uri VARCHAR(500) NULL,
                    redirect_uris_json TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    last_used_at VARCHAR(20) NULL,
                    fetched_at VARCHAR(20) NULL,
                    refresh_after VARCHAR(20) NULL
                )",
                "CREATE TABLE IF NOT EXISTS mcp_grants (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    kind VARCHAR(10) NOT NULL CHECK (kind IN ('oauth', 'pat')),
                    client_ref INTEGER NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
                    name VARCHAR(100) NOT NULL,
                    scope VARCHAR(200) NOT NULL,
                    resource VARCHAR(500) NOT NULL,
                    redirect_host VARCHAR(255) NULL,
                    token_hint VARCHAR(16) NULL,
                    created_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NULL,
                    last_used_at VARCHAR(20) NULL,
                    last_used_ip VARCHAR(45) NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_mcp_grants_user ON mcp_grants (user_id)',
                'CREATE INDEX IF NOT EXISTS idx_mcp_grants_client ON mcp_grants (client_ref)',
                "CREATE TABLE IF NOT EXISTS mcp_tokens (
                    token_hash CHAR(64) NOT NULL PRIMARY KEY,
                    grant_id INTEGER NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
                    kind VARCHAR(10) NOT NULL CHECK (kind IN ('access', 'refresh', 'pat')),
                    created_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NULL,
                    used_at VARCHAR(20) NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_mcp_tokens_grant ON mcp_tokens (grant_id)',
                'CREATE INDEX IF NOT EXISTS idx_mcp_tokens_expires ON mcp_tokens (expires_at)',
                "CREATE TABLE IF NOT EXISTS oauth_codes (
                    code_hash CHAR(64) NOT NULL PRIMARY KEY,
                    client_ref INTEGER NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    redirect_uri VARCHAR(2048) NOT NULL,
                    scope VARCHAR(200) NOT NULL,
                    resource VARCHAR(500) NOT NULL,
                    code_challenge VARCHAR(128) NOT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    expires_at VARCHAR(20) NOT NULL,
                    used_at VARCHAR(20) NULL,
                    grant_id INTEGER NULL REFERENCES mcp_grants(id) ON DELETE SET NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON oauth_codes (expires_at)',
                "CREATE TABLE IF NOT EXISTS mcp_audit (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    grant_id INTEGER NULL REFERENCES mcp_grants(id) ON DELETE SET NULL,
                    client_name VARCHAR(100) NOT NULL,
                    tool VARCHAR(64) NOT NULL,
                    session_id VARCHAR(12) NULL,
                    outcome VARCHAR(20) NOT NULL,
                    created_at VARCHAR(20) NOT NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_mcp_audit_user ON mcp_audit (user_id, created_at)',
                'CREATE INDEX IF NOT EXISTS idx_mcp_audit_created ON mcp_audit (created_at)',
            ],
            'mysql' => [
                "CREATE TABLE IF NOT EXISTS oauth_clients (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    client_id VARCHAR(2048) $ascii NOT NULL,
                    client_id_hash CHAR(64) $ascii NOT NULL,
                    kind VARCHAR(10) $ascii NOT NULL,
                    name VARCHAR(100) NOT NULL,
                    client_uri VARCHAR(500) $ascii NULL,
                    redirect_uris_json TEXT NOT NULL,
                    metadata_json MEDIUMTEXT NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    last_used_at VARCHAR(20) $ascii NULL,
                    fetched_at VARCHAR(20) $ascii NULL,
                    refresh_after VARCHAR(20) $ascii NULL,
                    PRIMARY KEY (id),
                    UNIQUE KEY uq_oauth_clients_hash (client_id_hash),
                    CONSTRAINT chk_oauth_clients_kind CHECK (kind IN ('dcr', 'cimd'))
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS mcp_grants (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    user_id INT UNSIGNED NOT NULL,
                    kind VARCHAR(10) $ascii NOT NULL,
                    client_ref INT UNSIGNED NULL,
                    name VARCHAR(100) NOT NULL,
                    scope VARCHAR(200) $ascii NOT NULL,
                    resource VARCHAR(500) $ascii NOT NULL,
                    redirect_host VARCHAR(255) $ascii NULL,
                    token_hint VARCHAR(16) $ascii NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NULL,
                    last_used_at VARCHAR(20) $ascii NULL,
                    last_used_ip VARCHAR(45) $ascii NULL,
                    PRIMARY KEY (id),
                    KEY idx_mcp_grants_user (user_id),
                    KEY idx_mcp_grants_client (client_ref),
                    CONSTRAINT chk_mcp_grants_kind CHECK (kind IN ('oauth', 'pat')),
                    CONSTRAINT fk_mcp_grants_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                    CONSTRAINT fk_mcp_grants_client FOREIGN KEY (client_ref) REFERENCES oauth_clients (id) ON DELETE CASCADE
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS mcp_tokens (
                    token_hash CHAR(64) $ascii NOT NULL,
                    grant_id INT UNSIGNED NOT NULL,
                    kind VARCHAR(10) $ascii NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NULL,
                    used_at VARCHAR(20) $ascii NULL,
                    PRIMARY KEY (token_hash),
                    KEY idx_mcp_tokens_grant (grant_id),
                    KEY idx_mcp_tokens_expires (expires_at),
                    CONSTRAINT chk_mcp_tokens_kind CHECK (kind IN ('access', 'refresh', 'pat')),
                    CONSTRAINT fk_mcp_tokens_grant FOREIGN KEY (grant_id) REFERENCES mcp_grants (id) ON DELETE CASCADE
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS oauth_codes (
                    code_hash CHAR(64) $ascii NOT NULL,
                    client_ref INT UNSIGNED NOT NULL,
                    user_id INT UNSIGNED NOT NULL,
                    redirect_uri VARCHAR(2048) $ascii NOT NULL,
                    scope VARCHAR(200) $ascii NOT NULL,
                    resource VARCHAR(500) $ascii NOT NULL,
                    code_challenge VARCHAR(128) $ascii NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    expires_at VARCHAR(20) $ascii NOT NULL,
                    used_at VARCHAR(20) $ascii NULL,
                    grant_id INT UNSIGNED NULL,
                    PRIMARY KEY (code_hash),
                    KEY idx_oauth_codes_expires (expires_at),
                    CONSTRAINT fk_oauth_codes_client FOREIGN KEY (client_ref) REFERENCES oauth_clients (id) ON DELETE CASCADE,
                    CONSTRAINT fk_oauth_codes_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                    CONSTRAINT fk_oauth_codes_grant FOREIGN KEY (grant_id) REFERENCES mcp_grants (id) ON DELETE SET NULL
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS mcp_audit (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    user_id INT UNSIGNED NOT NULL,
                    grant_id INT UNSIGNED NULL,
                    client_name VARCHAR(100) NOT NULL,
                    tool VARCHAR(64) $ascii NOT NULL,
                    session_id VARCHAR(12) $ascii NULL,
                    outcome VARCHAR(20) $ascii NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (id),
                    KEY idx_mcp_audit_user (user_id, created_at),
                    KEY idx_mcp_audit_created (created_at),
                    CONSTRAINT fk_mcp_audit_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
                    CONSTRAINT fk_mcp_audit_grant FOREIGN KEY (grant_id) REFERENCES mcp_grants (id) ON DELETE SET NULL
                )$mysqlTable",
            ],
        ],
        // 8: Profilbilder. Die Datei liegt inhaltsadressiert in
        //    SP_DATA_DIR/blobs (blobs.php, Registry SP_BLOB_REFERENCES);
        //    users.avatar_sha256 verweist darauf, avatar_mime ist der vom
        //    Server erkannte Typ (image/png|jpeg|webp). NULL = kein Bild.
        //    MySQL: beide Spalten und der Index in einem ALTER, damit ein
        //    erneuter Lauf mit 1060 endet (wird toleriert).
        8 => [
            'sqlite' => [
                'ALTER TABLE users ADD COLUMN avatar_sha256 CHAR(64) NULL',
                'ALTER TABLE users ADD COLUMN avatar_mime VARCHAR(20) NULL',
                'CREATE INDEX IF NOT EXISTS idx_users_avatar ON users (avatar_sha256)',
            ],
            'mysql' => [
                "ALTER TABLE users ADD COLUMN avatar_sha256 CHAR(64) $ascii NULL,
                    ADD COLUMN avatar_mime VARCHAR(20) $ascii NULL,
                    ADD KEY idx_users_avatar (avatar_sha256)",
            ],
        ],
        // 9: Ablauf-Link. sessions.agenda_token ist ein eigener Lese-Link, der
        //    nur den Ablauf zeigt (agenda.php: Blöcke, Uhrzeiten, Dauer,
        //    Kategorie). Wie public_token im Klartext, damit die Owner-Person
        //    ihn erneut abrufen kann. SQLite kann per ADD COLUMN keine
        //    UNIQUE-Bedingung anlegen, daher ein eigener Index. MySQL: Spalte
        //    und Unique-Key in einem ALTER, damit ein erneuter Lauf mit 1060
        //    endet (wird toleriert). Mehrere NULL sind in beiden erlaubt.
        9 => [
            'sqlite' => [
                'ALTER TABLE sessions ADD COLUMN agenda_token VARCHAR(64) NULL',
                'CREATE UNIQUE INDEX IF NOT EXISTS uq_sessions_agenda_token ON sessions (agenda_token)',
            ],
            'mysql' => [
                "ALTER TABLE sessions ADD COLUMN agenda_token VARCHAR(64) $ascii NULL,
                    ADD UNIQUE KEY uq_sessions_agenda_token (agenda_token)",
            ],
        ],
        // 10: Favoriten und Archiv der Übersicht, pro Person und Session.
        //     Eine Zeile gibt es nur, solange mindestens eine Markierung
        //     gesetzt ist (sonst wird sie gelöscht). Ändert nichts an der
        //     Session selbst (keine neue Version). Verschwindet mit der
        //     Session, der Person oder beim Verlust des Zugriffs (shares.php).
        10 => [
            'sqlite' => [
                "CREATE TABLE IF NOT EXISTS session_user_prefs (
                    session_id VARCHAR(12) NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    favorite_at VARCHAR(20) NULL,
                    archived_at VARCHAR(20) NULL,
                    updated_at VARCHAR(20) NOT NULL,
                    PRIMARY KEY (session_id, user_id)
                )",
                'CREATE INDEX IF NOT EXISTS idx_session_user_prefs_user ON session_user_prefs (user_id)',
            ],
            'mysql' => [
                "CREATE TABLE IF NOT EXISTS session_user_prefs (
                    session_id VARCHAR(12) $ascii NOT NULL,
                    user_id INT UNSIGNED NOT NULL,
                    favorite_at VARCHAR(20) $ascii NULL,
                    archived_at VARCHAR(20) $ascii NULL,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (session_id, user_id),
                    KEY idx_session_user_prefs_user (user_id),
                    CONSTRAINT fk_sup_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
                    CONSTRAINT fk_sup_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
                )$mysqlTable",
            ],
        ],
        // 11: Protokoll des E-Mail-Versands (Einladungen, Passwort-Links,
        //     Testmails), 90 Tage aufbewahrt (mail.php). Enthält Empfänger,
        //     Ergebnis und Fehler, nie Zugangsdaten. Die SMTP-Einstellungen
        //     liegen in app_settings (Schlüssel "smtp", Passwort verschlüsselt).
        11 => [
            'sqlite' => [
                "CREATE TABLE IF NOT EXISTS mail_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    kind VARCHAR(10) NOT NULL CHECK (kind IN ('invite', 'reset', 'test')),
                    recipient VARCHAR(254) NOT NULL,
                    invite_id INTEGER NULL REFERENCES invites(id) ON DELETE SET NULL,
                    user_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    status VARCHAR(10) NOT NULL CHECK (status IN ('sent', 'failed')),
                    error_code VARCHAR(40) NULL,
                    error_stage VARCHAR(20) NULL,
                    error_message VARCHAR(500) NULL,
                    smtp_reply VARCHAR(300) NULL,
                    message_id VARCHAR(200) NULL,
                    created_at VARCHAR(20) NOT NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_mail_log_created ON mail_log (created_at)',
                'CREATE INDEX IF NOT EXISTS idx_mail_log_invite ON mail_log (invite_id, id)',
            ],
            'mysql' => [
                "CREATE TABLE IF NOT EXISTS mail_log (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    kind VARCHAR(10) $ascii NOT NULL,
                    recipient VARCHAR(254) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
                    invite_id INT UNSIGNED NULL,
                    user_id INT UNSIGNED NULL,
                    created_by INT UNSIGNED NULL,
                    status VARCHAR(10) $ascii NOT NULL,
                    error_code VARCHAR(40) $ascii NULL,
                    error_stage VARCHAR(20) $ascii NULL,
                    error_message VARCHAR(500) NULL,
                    smtp_reply VARCHAR(300) NULL,
                    message_id VARCHAR(200) $ascii NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (id),
                    KEY idx_mail_log_created (created_at),
                    KEY idx_mail_log_invite (invite_id, id),
                    CONSTRAINT chk_mail_log_kind CHECK (kind IN ('invite', 'reset', 'test')),
                    CONSTRAINT chk_mail_log_status CHECK (status IN ('sent', 'failed')),
                    CONSTRAINT fk_mail_log_invite FOREIGN KEY (invite_id) REFERENCES invites (id) ON DELETE SET NULL,
                    CONSTRAINT fk_mail_log_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
                    CONSTRAINT fk_mail_log_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
            ],
        ],
        // 12: sessions.removed_hidden_values – Werte eingeschränkter Felder
        //     (und Werte ohne Feld) von Einträgen, die ein Speichern entfernt
        //     hat, je Eintrags-ID mit Zeitpunkt (JSON, NULL = keine). Wer ein
        //     Feld nicht sehen kann, hat dessen Werte auch nicht im eigenen
        //     Rückgängig-Stand; stellt so jemand einen gelöschten Eintrag
        //     wieder her, setzt field_visibility.php die Werte von hier wieder
        //     ein. Nie ausgeliefert; nach SP_ATTACHMENT_GRACE_HOURS verworfen.
        12 => [
            'sqlite' => [
                'ALTER TABLE sessions ADD COLUMN removed_hidden_values TEXT NULL',
            ],
            'mysql' => [
                'ALTER TABLE sessions ADD COLUMN removed_hidden_values MEDIUMTEXT NULL',
            ],
        ],
        // 13: Verlauf je Session (history.php): gespeicherte Versionen (volle
        //     Stände, gzdeflate in einem BLOB), die Anhänge, die eine Version
        //     festhält (GC lässt sie liegen, solange es die Version gibt), und
        //     das Aktivitätsprotokoll (strukturierte Einträge, nie Feldwerte).
        //     sessions.auto_version_day = Kalendertag (SP_TIMEZONE), an dem die
        //     tägliche automatische Version entschieden wurde; sessions.last_restore
        //     = letzte Wiederherstellung (JSON, für SessionDetail.lastRestore).
        //     Alles hängt per ON DELETE CASCADE an der Session; Personen-Verweise
        //     werden beim Löschen der Person NULL.
        13 => [
            'sqlite' => [
                'ALTER TABLE sessions ADD COLUMN auto_version_day VARCHAR(10) NULL',
                'ALTER TABLE sessions ADD COLUMN last_restore TEXT NULL',
                "CREATE TABLE IF NOT EXISTS session_versions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id VARCHAR(12) NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    kind VARCHAR(16) NOT NULL CHECK (kind IN ('manual', 'auto', 'before_restore', 'before_ai')),
                    name VARCHAR(100) NULL,
                    session_version INTEGER NOT NULL,
                    title VARCHAR(500) NOT NULL,
                    item_count INTEGER NOT NULL DEFAULT 0,
                    total_duration INTEGER NOT NULL DEFAULT 0,
                    day_count INTEGER NULL,
                    plan_date VARCHAR(10) NULL,
                    data_encoding VARCHAR(10) NOT NULL DEFAULT 'deflate' CHECK (data_encoding IN ('deflate', 'json')),
                    data_blob BLOB NOT NULL,
                    data_hash CHAR(64) NOT NULL,
                    data_bytes INTEGER NOT NULL,
                    stored_bytes INTEGER NOT NULL,
                    has_restrictions INTEGER NOT NULL DEFAULT 0,
                    content_at VARCHAR(20) NOT NULL,
                    created_at VARCHAR(20) NOT NULL,
                    created_by INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    via VARCHAR(10) NOT NULL DEFAULT 'web' CHECK (via IN ('web', 'mcp', 'system')),
                    app_kind VARCHAR(10) NULL,
                    app_name VARCHAR(100) NULL,
                    restored_from INTEGER NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_session_versions_session ON session_versions (session_id, created_at)',
                "CREATE TABLE IF NOT EXISTS session_version_attachments (
                    version_id INTEGER NOT NULL REFERENCES session_versions(id) ON DELETE CASCADE,
                    session_id VARCHAR(12) NOT NULL,
                    attachment_id VARCHAR(16) NOT NULL,
                    PRIMARY KEY (version_id, attachment_id)
                )",
                'CREATE INDEX IF NOT EXISTS idx_session_version_attachments_att ON session_version_attachments (session_id, attachment_id)',
                "CREATE TABLE IF NOT EXISTS session_activity (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    session_id VARCHAR(12) NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                    kind VARCHAR(10) NOT NULL CHECK (kind IN ('edit', 'live', 'share', 'version', 'session')),
                    actor_id INTEGER NULL REFERENCES users(id) ON DELETE SET NULL,
                    actor_key VARCHAR(40) NOT NULL,
                    via VARCHAR(10) NOT NULL CHECK (via IN ('web', 'mcp', 'system')),
                    app_kind VARCHAR(10) NULL,
                    app_name VARCHAR(100) NULL,
                    changes_json TEXT NOT NULL,
                    change_count INTEGER NOT NULL DEFAULT 0,
                    mergeable INTEGER NOT NULL DEFAULT 1,
                    created_at VARCHAR(20) NOT NULL,
                    updated_at VARCHAR(20) NOT NULL
                )",
                'CREATE INDEX IF NOT EXISTS idx_session_activity_session ON session_activity (session_id, id)',
                'CREATE INDEX IF NOT EXISTS idx_session_activity_actor ON session_activity (session_id, actor_key, id)',
                'CREATE INDEX IF NOT EXISTS idx_session_activity_updated ON session_activity (updated_at)',
            ],
            'mysql' => [
                "ALTER TABLE sessions ADD COLUMN auto_version_day VARCHAR(10) $ascii NULL",
                'ALTER TABLE sessions ADD COLUMN last_restore TEXT NULL',
                "CREATE TABLE IF NOT EXISTS session_versions (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    session_id VARCHAR(12) $ascii NOT NULL,
                    kind VARCHAR(16) $ascii NOT NULL,
                    name VARCHAR(100) NULL,
                    session_version INT UNSIGNED NOT NULL,
                    title VARCHAR(500) NOT NULL,
                    item_count INT UNSIGNED NOT NULL DEFAULT 0,
                    total_duration INT UNSIGNED NOT NULL DEFAULT 0,
                    day_count INT UNSIGNED NULL,
                    plan_date VARCHAR(10) $ascii NULL,
                    data_encoding VARCHAR(10) $ascii NOT NULL DEFAULT 'deflate',
                    data_blob MEDIUMBLOB NOT NULL,
                    data_hash CHAR(64) $ascii NOT NULL,
                    data_bytes INT UNSIGNED NOT NULL,
                    stored_bytes INT UNSIGNED NOT NULL,
                    has_restrictions TINYINT(1) NOT NULL DEFAULT 0,
                    content_at VARCHAR(20) $ascii NOT NULL,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    created_by INT UNSIGNED NULL,
                    via VARCHAR(10) $ascii NOT NULL DEFAULT 'web',
                    app_kind VARCHAR(10) $ascii NULL,
                    app_name VARCHAR(100) NULL,
                    restored_from INT UNSIGNED NULL,
                    PRIMARY KEY (id),
                    KEY idx_session_versions_session (session_id, created_at),
                    CONSTRAINT chk_session_versions_kind CHECK (kind IN ('manual', 'auto', 'before_restore', 'before_ai')),
                    CONSTRAINT chk_session_versions_encoding CHECK (data_encoding IN ('deflate', 'json')),
                    CONSTRAINT chk_session_versions_via CHECK (via IN ('web', 'mcp', 'system')),
                    CONSTRAINT fk_session_versions_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
                    CONSTRAINT fk_session_versions_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS session_version_attachments (
                    version_id INT UNSIGNED NOT NULL,
                    session_id VARCHAR(12) $ascii NOT NULL,
                    attachment_id VARCHAR(16) $ascii NOT NULL,
                    PRIMARY KEY (version_id, attachment_id),
                    KEY idx_session_version_attachments_att (session_id, attachment_id),
                    CONSTRAINT fk_sva_version FOREIGN KEY (version_id) REFERENCES session_versions (id) ON DELETE CASCADE
                )$mysqlTable",
                "CREATE TABLE IF NOT EXISTS session_activity (
                    id INT UNSIGNED NOT NULL AUTO_INCREMENT,
                    session_id VARCHAR(12) $ascii NOT NULL,
                    kind VARCHAR(10) $ascii NOT NULL,
                    actor_id INT UNSIGNED NULL,
                    actor_key VARCHAR(40) $ascii NOT NULL,
                    via VARCHAR(10) $ascii NOT NULL,
                    app_kind VARCHAR(10) $ascii NULL,
                    app_name VARCHAR(100) NULL,
                    changes_json MEDIUMTEXT NOT NULL,
                    change_count INT UNSIGNED NOT NULL DEFAULT 0,
                    mergeable TINYINT(1) NOT NULL DEFAULT 1,
                    created_at VARCHAR(20) $ascii NOT NULL,
                    updated_at VARCHAR(20) $ascii NOT NULL,
                    PRIMARY KEY (id),
                    KEY idx_session_activity_session (session_id, id),
                    KEY idx_session_activity_actor (session_id, actor_key, id),
                    KEY idx_session_activity_updated (updated_at),
                    CONSTRAINT chk_session_activity_kind CHECK (kind IN ('edit', 'live', 'share', 'version', 'session')),
                    CONSTRAINT chk_session_activity_via CHECK (via IN ('web', 'mcp', 'system')),
                    CONSTRAINT fk_session_activity_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE,
                    CONSTRAINT fk_session_activity_actor FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE SET NULL
                )$mysqlTable",
            ],
        ],
        // 14: Datenformat-Umstellung (Welle 6, plan_upgrade.php): eingebautes
        //     Material → eigenes Feld „Material“, Feldtyp text → longtext. Nur
        //     Daten (sessions.data_json), keine Spalten; Version und updated_at
        //     bleiben. SQLite: vorher eine Sicherung (VACUUM INTO, siehe
        //     sp_migration_backup()); scheitert sie, wartet die Migration auf
        //     den nächsten Request.
        14 => [
            'sqlite' => [],
            'mysql' => [],
            'php' => 'sp_migration_14_upgrade_sessions',
            'php_needed' => 'sp_migration_14_needed',
        ],
    ];
}

function sp_latest_schema_version(): int
{
    return max(array_keys(sp_migrations()));
}

function sp_current_schema_version(): int
{
    try {
        return (int) (q_val('SELECT MAX(version) FROM schema_migrations') ?? 0);
    } catch (PDOException) {
        return 0; // Tabelle existiert noch nicht.
    }
}

/** Einmal pro Request aufrufen; billig, solange das Schema aktuell ist. */
function migrate_if_needed(): void
{
    static $checked = false;
    if ($checked) {
        return;
    }
    $checked = true;
    if (sp_current_schema_version() >= sp_latest_schema_version()) {
        return;
    }
    sp_run_migrations();
}

/**
 * Führt ausstehende Migrationen unter Lock aus und liefert die neue Version.
 * $upTo begrenzt die Zielversion (nur für Upgrade-Tests, die eine Datenbank
 * auf einem älteren Stand brauchen); null = bis zur neuesten.
 */
function sp_run_migrations(?int $upTo = null): int
{
    return sp_with_migration_lock(static function () use ($upTo): int {
        $driver = db_driver();
        if ($driver === 'mysql') {
            q("CREATE TABLE IF NOT EXISTS schema_migrations (
                version INT UNSIGNED NOT NULL,
                applied_at VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
                PRIMARY KEY (version)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
        } else {
            q('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER NOT NULL PRIMARY KEY, applied_at VARCHAR(20) NOT NULL)');
        }

        $current = sp_current_schema_version();
        foreach (sp_migrations() as $version => $statements) {
            if ($version <= $current) {
                continue;
            }
            if ($upTo !== null && $version > $upTo) {
                break;
            }
            $dataStep = $statements['php'] ?? null;
            $apply = static function () use ($statements, $driver, $version, $dataStep): void {
                foreach ($statements[$driver] as $sql) {
                    try {
                        db()->exec($sql);
                    } catch (PDOException $e) {
                        // MySQL-DDL ist nicht transaktional: Ist eine Spalte nach einem
                        // abgebrochenen Lauf schon da (1060), gilt der Schritt als erledigt.
                        if ($driver !== 'mysql' || (int) ($e->errorInfo[1] ?? 0) !== 1060) {
                            throw $e;
                        }
                    }
                }
                if ($dataStep === null) {
                    q('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [$version, now_iso()]);
                }
            };
            if ($driver === 'sqlite') {
                db_tx($apply); // DDL ist in SQLite transaktional.
            } else {
                $apply(); // MySQL-DDL committet implizit; Statements sind wiederholbar.
            }
            if ($dataStep !== null) {
                $needed = isset($statements['php_needed']) ? (bool) ($statements['php_needed'])() : true;
                // Datenschritt nur mit Sicherung (SQLite); sonst wartet er (und alle späteren
                // Versionen) auf den nächsten Request bzw. `php api/cli.php migrate`.
                if ($needed && $driver === 'sqlite' && !sp_migration_backup($version)) {
                    break;
                }
                $dataStep();
                q('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [$version, now_iso()]);
            }
            $current = $version;
        }
        return $current;
    });
}

/**
 * @template T
 * @param callable():T $fn
 * @return T
 */
function sp_with_migration_lock(callable $fn): mixed
{
    if (db_driver() === 'mysql') {
        $lock = mysql_lock_name('migrate');
        if ((int) q_val('SELECT GET_LOCK(?, 30)', [$lock]) !== 1) {
            throw new RuntimeException('Migrations-Lock nicht erhalten.');
        }
        try {
            return $fn();
        } finally {
            q('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }

    $lockFile = sp_sqlite_lock_file();
    if ($lockFile === null) {
        return $fn();
    }
    $handle = fopen($lockFile, 'c');
    if ($handle === false) {
        throw new RuntimeException('Lock-Datei konnte nicht geöffnet werden: ' . $lockFile);
    }
    try {
        if (!flock($handle, LOCK_EX)) {
            throw new RuntimeException('Migrations-Lock nicht erhalten.');
        }
        return $fn();
    } finally {
        flock($handle, LOCK_UN);
        fclose($handle);
    }
}

/** Höchstzahl aufbewahrter Sicherungen vor Datenmigrationen (sessionplan-before-m*.sqlite). */
const SP_MIGRATION_BACKUPS_KEEP = 3;

/** Die SQLite-Datei der Datenbank, oder null (im Speicher, file:-URI oder kein SQLite). */
function sp_sqlite_db_file(): ?string
{
    $dsn = sp_env('SP_DB_DSN');
    if ($dsn === '') {
        return sp_data_dir() . '/sessionplan.sqlite';
    }
    if (db_driver_from_dsn($dsn) !== 'sqlite') {
        return null;
    }
    $file = substr($dsn, strlen('sqlite:'));
    return $file === '' || $file === ':memory:' || str_starts_with($file, 'file:') ? null : $file;
}

/**
 * Sicherung vor dem Datenschritt einer Migration (nur SQLite): eine
 * konsistente Kopie der Datenbank mit VACUUM INTO in SP_DATA_DIR
 * (außerhalb des Webroots; *.sqlite verweigern die .htaccess-Dateien
 * zusätzlich), Name sessionplan-before-m<Version>-<UTC-Zeit>.sqlite,
 * Dateirechte 0600. Erst unter einem versteckten Namen geschrieben und dann
 * umbenannt, damit nie eine halbe Datei wie eine Sicherung aussieht. Gibt es
 * für diese Version schon eine (ein früherer Lauf wurde abgebrochen), bleibt
 * es bei ihr: Sie zeigt den Stand vor jeder Änderung. Behalten werden die
 * neuesten SP_MIGRATION_BACKUPS_KEEP Sicherungen. true = gesichert (oder
 * nichts zu sichern: Datenbank im Speicher); false = gescheitert (protokolliert).
 */
function sp_migration_backup(int $version): bool
{
    $file = sp_sqlite_db_file();
    if ($file === null) {
        return true;
    }
    $dir = sp_data_dir();
    $prefix = 'sessionplan-before-m' . $version . '-';
    try {
        ensure_private_dir($dir);
        foreach (glob($dir . '/.' . $prefix . '*.tmp.sqlite') ?: [] as $stale) {
            @unlink($stale); // Rest eines abgebrochenen Versuchs
        }
        $existing = glob($dir . '/' . $prefix . '*.sqlite') ?: [];
        if ($existing !== []) {
            error_log('[sessionplan] Migration ' . $version . ': Sicherung von vorher vorhanden: ' . end($existing));
            return true;
        }
        $size = is_file($file) ? (int) @filesize($file) + (int) @filesize($file . '-wal') : 0;
        $free = @disk_free_space($dir);
        if ($free !== false && $free < 2 * $size + 1024 * 1024) {
            throw new RuntimeException('zu wenig freier Speicher in ' . $dir . ' (frei: ' . (int) $free . ' Bytes, Datenbank: ' . $size . ' Bytes)');
        }
        $stamp = gmdate('Ymd\THis\Z');
        $target = $dir . '/' . $prefix . $stamp . '.sqlite';
        $temp = $dir . '/.' . $prefix . $stamp . '.tmp.sqlite';
        $umask = umask(0077);
        try {
            db()->exec('VACUUM INTO ' . db()->quote($temp));
        } finally {
            umask($umask);
        }
        if (!@chmod($temp, 0600) || !@rename($temp, $target)) {
            throw new RuntimeException('Sicherung konnte nicht abgelegt werden: ' . $target);
        }
        error_log('[sessionplan] Migration ' . $version . ': Sicherung der Datenbank angelegt: ' . $target);
        sp_migration_backups_prune($dir);
        return true;
    } catch (Throwable $e) {
        foreach (glob($dir . '/.' . $prefix . '*.tmp.sqlite') ?: [] as $partial) {
            @unlink($partial);
        }
        error_log('[sessionplan] Migration ' . $version . ': Sicherung vor der Datenumstellung gescheitert ('
            . $e->getMessage() . '); die Umstellung wartet, bis eine Sicherung gelingt (SQLite ' . sp_sqlite_version() . ').');
        return false;
    }
}

/** Löscht alle bis auf die neuesten SP_MIGRATION_BACKUPS_KEEP Sicherungen vor Datenmigrationen. */
function sp_migration_backups_prune(string $dir): void
{
    $files = glob($dir . '/sessionplan-before-m*-*.sqlite') ?: [];
    usort($files, static function (string $a, string $b): int {
        $byTime = (int) @filemtime($b) <=> (int) @filemtime($a);
        return $byTime !== 0 ? $byTime : strcmp(basename($b), basename($a));
    });
    foreach (array_slice($files, SP_MIGRATION_BACKUPS_KEEP) as $old) {
        if (@unlink($old)) {
            error_log('[sessionplan] Alte Sicherung gelöscht: ' . $old);
        }
    }
}

function sp_sqlite_version(): string
{
    try {
        return (string) q_val('SELECT sqlite_version()');
    } catch (Throwable) {
        return '?';
    }
}

function sp_sqlite_lock_file(): ?string
{
    $dsn = sp_env('SP_DB_DSN');
    if ($dsn === '') {
        return sp_data_dir() . '/sessionplan.sqlite.migrate-lock';
    }
    $file = substr($dsn, strlen('sqlite:'));
    if ($file === '' || $file === ':memory:' || str_starts_with($file, 'file:')) {
        return null;
    }
    return $file . '.migrate-lock';
}
