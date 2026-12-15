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
 * @return array<int, array{sqlite: list<string>, mysql: list<string>}>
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
        // WAVE3:P
        // WAVE3:M
        // WAVE3:FA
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

/** Führt ausstehende Migrationen unter Lock aus und liefert die neue Version. */
function sp_run_migrations(): int
{
    return sp_with_migration_lock(static function (): int {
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
            $apply = static function () use ($statements, $driver, $version): void {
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
                q('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)', [$version, now_iso()]);
            };
            if ($driver === 'sqlite') {
                db_tx($apply); // DDL ist in SQLite transaktional.
            } else {
                $apply(); // MySQL-DDL committet implizit; Statements sind wiederholbar.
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
