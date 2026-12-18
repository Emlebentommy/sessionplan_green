<?php
/**
 * Datenbankzugriff (PDO): SQLite (Standard) oder MySQL/MariaDB.
 *
 * Alle Statements laufen als Prepared Statements mit Platzhaltern `?`
 * (keine benannten Platzhalter, damit Parameter auch bei nativen MySQL-
 * Prepares mehrfach verwendet werden können).
 */

declare(strict_types=1);

function db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $dsn = sp_env('SP_DB_DSN');
    if ($dsn === '') {
        $dir = sp_data_dir();
        ensure_private_dir($dir);
        $dsn = 'sqlite:' . $dir . '/sessionplan.sqlite';
    }

    $driver = db_driver_from_dsn($dsn);
    $options = [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_STRINGIFY_FETCHES => false,
    ];

    if ($driver === 'sqlite') {
        $file = substr($dsn, strlen('sqlite:'));
        if ($file !== '' && $file !== ':memory:' && !str_starts_with($file, 'file:')) {
            ensure_private_dir(dirname($file));
        }
        // PHP ≥ 8.4: PDO::connect() liefert Pdo\Sqlite (createFunction ohne Deprecation).
        $pdo = method_exists(PDO::class, 'connect') ? PDO::connect($dsn, null, null, $options) : new PDO($dsn, null, null, $options);
        sqlite_register_functions($pdo);
        $pdo->exec('PRAGMA busy_timeout = 5000');
        $pdo->exec('PRAGMA foreign_keys = ON');
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec('PRAGMA synchronous = NORMAL');
    } elseif ($driver === 'mysql') {
        if (!preg_match('/(^|;)\s*charset=/i', substr($dsn, 6))) {
            $dsn .= ';charset=utf8mb4';
        }
        $options[PDO::ATTR_EMULATE_PREPARES] = false;
        $pdo = new PDO($dsn, sp_env('SP_DB_USER') ?: null, sp_env('SP_DB_PASSWORD') ?: null, $options);
        $pdo->exec("SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci");
        $pdo->exec("SET SESSION sql_mode = 'STRICT_ALL_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
        $pdo->exec("SET SESSION time_zone = '+00:00'");
    } else {
        throw new RuntimeException('Nicht unterstützter Datenbanktreiber in SP_DB_DSN (erlaubt: sqlite, mysql).');
    }

    return $pdo;
}

/**
 * SQLites LOWER() kennt nur ASCII („Ä“ bleibt „Ä“). sp_lower() nutzt
 * mb_strtolower(), damit die Suche ohne Groß-/Kleinschreibung auch für
 * Umlaute funktioniert (MySQL: LOWER() ist bereits Unicode-fähig).
 */
function sqlite_register_functions(PDO $pdo): void
{
    $lower = static fn (mixed $value): mixed => is_string($value) ? mb_strtolower($value, 'UTF-8') : $value;
    if (method_exists($pdo, 'createFunction')) {
        $pdo->createFunction('sp_lower', $lower, 1, constant('Pdo\Sqlite::DETERMINISTIC'));
    } else {
        $pdo->sqliteCreateFunction('sp_lower', $lower, 1, PDO::SQLITE_DETERMINISTIC);
    }
}

/** SQL-Ausdruck für Unicode-Kleinschreibung von $expr (Spalte aus dem Code). */
function sql_lower(string $expr): string
{
    return (db_driver() === 'sqlite' ? 'sp_lower(' : 'LOWER(') . $expr . ')';
}

function db_driver_from_dsn(string $dsn): string
{
    $pos = strpos($dsn, ':');
    return strtolower($pos === false ? $dsn : substr($dsn, 0, $pos));
}

/** 'sqlite' oder 'mysql'. */
function db_driver(): string
{
    static $driver = null;
    return $driver ??= (string) db()->getAttribute(PDO::ATTR_DRIVER_NAME);
}

function ensure_private_dir(string $dir): void
{
    if (is_dir($dir)) {
        return;
    }
    if (!@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException('Datenverzeichnis konnte nicht angelegt werden: ' . $dir);
    }
    @chmod($dir, 0700);
}

/**
 * @param list<mixed> $params
 */
function q(string $sql, array $params = []): PDOStatement
{
    $stmt = db()->prepare($sql);
    $stmt->execute(array_values($params));
    return $stmt;
}

/** Binärwert für q_lob(): wird als echter BLOB gebunden (PDO::PARAM_LOB). */
final class DbLob
{
    public function __construct(public readonly string $bytes)
    {
    }
}

/**
 * Wie q(), bindet aber DbLob-Werte als BLOB. q() bindet alles als Text –
 * SQLite speicherte Binärdaten dann als TEXT (falsche length(), .dump
 * unsicher). Für Spalten mit Binärdaten (session_versions.data_blob).
 *
 * @param list<mixed> $params
 */
function q_lob(string $sql, array $params): PDOStatement
{
    $stmt = db()->prepare($sql);
    foreach (array_values($params) as $index => $value) {
        if ($value instanceof DbLob) {
            $stmt->bindValue($index + 1, $value->bytes, PDO::PARAM_LOB);
        } elseif ($value === null) {
            $stmt->bindValue($index + 1, null, PDO::PARAM_NULL);
        } else {
            $stmt->bindValue($index + 1, (string) $value, PDO::PARAM_STR);
        }
    }
    $stmt->execute();
    return $stmt;
}

/** Inhalt einer gelesenen BLOB-Spalte (manche Treiber liefern einen Stream). */
function db_blob_value(mixed $value): string
{
    if (is_resource($value)) {
        $bytes = stream_get_contents($value);
        return $bytes === false ? '' : $bytes;
    }
    return (string) $value;
}

/** @return array<string,mixed>|null */
function q_one(string $sql, array $params = []): ?array
{
    $row = q($sql, $params)->fetch();
    return is_array($row) ? $row : null;
}

/** @return list<array<string,mixed>> */
function q_all(string $sql, array $params = []): array
{
    return q($sql, $params)->fetchAll();
}

function q_val(string $sql, array $params = []): mixed
{
    $value = q($sql, $params)->fetchColumn();
    return $value === false ? null : $value;
}

/**
 * Führt $fn in einer Transaktion aus. SQLite: BEGIN IMMEDIATE (Schreibsperre
 * sofort, verhindert Deadlocks beim Lock-Upgrade). Verschachtelte Aufrufe
 * laufen in der äußeren Transaktion.
 *
 * @template T
 * @param callable():T $fn
 * @return T
 */
function db_tx(callable $fn): mixed
{
    static $depth = 0;
    if ($depth > 0) {
        return $fn();
    }
    $pdo = db();
    $sqlite = db_driver() === 'sqlite';
    if ($sqlite) {
        $pdo->exec('BEGIN IMMEDIATE');
    } else {
        $pdo->beginTransaction();
    }
    $depth++;
    try {
        $result = $fn();
        $depth--;
        if ($sqlite) {
            $pdo->exec('COMMIT');
        } else {
            $pdo->commit();
        }
        return $result;
    } catch (Throwable $e) {
        $depth--;
        try {
            if ($sqlite) {
                $pdo->exec('ROLLBACK');
            } elseif ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
        } catch (Throwable) {
            // Ursprünglichen Fehler weiterreichen.
        }
        throw $e;
    }
}

/**
 * Wiederholt $fn bei MySQL-Deadlocks/Lock-Timeouts (bis zu 3 Versuche). $fn
 * muss eine vollständige Transaktion sein (wird komplett zurückgerollt).
 *
 * @template T
 * @param callable():T $fn
 * @return T
 */
function db_retry_on_deadlock(callable $fn): mixed
{
    for ($attempt = 1; ; $attempt++) {
        try {
            return $fn();
        } catch (PDOException $e) {
            $code = (int) ($e->errorInfo[1] ?? 0);
            if ($attempt >= 3 || !in_array($code, [1213, 1205], true)) {
                throw $e;
            }
            usleep(random_int(5_000, 30_000));
        }
    }
}

/**
 * Serialisiert kritische Abschnitte (Setup, Admin-Schutzregeln, Einladungen).
 * SQLite: BEGIN IMMEDIATE serialisiert bereits alle Schreiber. MySQL: GET_LOCK
 * um die Transaktion, weil Zählabfragen sonst nicht vor Phantomen schützen.
 *
 * @template T
 * @param callable():T $fn
 * @return T
 */
function db_locked(string $name, callable $fn): mixed
{
    if (db_driver() !== 'mysql') {
        return db_tx($fn);
    }
    $lock = mysql_lock_name($name);
    if ((int) q_val('SELECT GET_LOCK(?, 15)', [$lock]) !== 1) {
        throw new RuntimeException('Datenbank-Lock ' . $name . ' nicht erhalten.');
    }
    try {
        return db_tx($fn);
    } finally {
        q('SELECT RELEASE_LOCK(?)', [$lock]);
    }
}

function mysql_lock_name(string $name): string
{
    $database = (string) (q_val('SELECT DATABASE()') ?? '');
    return 'sp:' . substr(hash('sha256', $database), 0, 16) . ':' . $name;
}

/**
 * INSERT oder UPDATE einer Zeile anhand ihres Primär-/Unique-Schlüssels.
 * Tabellen- und Spaltennamen stammen ausschließlich aus dem Code.
 *
 * @param list<string>        $keyColumns
 * @param array<string,mixed> $row
 * @param list<string>        $updateColumns
 */
function db_upsert(string $table, array $keyColumns, array $row, array $updateColumns): void
{
    $columns = array_keys($row);
    $quoted = array_map(static fn (string $c): string => '`' . $c . '`', $columns);
    $sql = 'INSERT INTO `' . $table . '` (' . implode(', ', $quoted) . ') VALUES ('
        . implode(', ', array_fill(0, count($columns), '?')) . ')';
    $params = array_values($row);
    $sets = [];
    foreach ($updateColumns as $column) {
        $sets[] = '`' . $column . '` = ?';
        $params[] = $row[$column];
    }
    if (db_driver() === 'mysql') {
        $sql .= ' ON DUPLICATE KEY UPDATE ' . implode(', ', $sets);
    } else {
        $sql .= ' ON CONFLICT (' . implode(', ', array_map(static fn (string $c): string => '`' . $c . '`', $keyColumns))
            . ') DO UPDATE SET ' . implode(', ', $sets);
    }
    q($sql, $params);
}

function is_unique_violation(Throwable $e): bool
{
    if (!$e instanceof PDOException) {
        return false;
    }
    $info = $e->errorInfo ?? [];
    if (($info[1] ?? null) === 1062) {
        return true; // MySQL ER_DUP_ENTRY
    }
    return str_contains($e->getMessage(), 'UNIQUE constraint failed');
}
