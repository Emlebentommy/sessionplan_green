<?php
/**
 * Test-Helfer: legt die Datenbank aus SP_DB_DSN (MySQL/MariaDB) leer neu an.
 * Nur für Testdatenbanken gedacht – der Name muss mit "_t<n>" enden.
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

$dsn = (string) getenv('SP_DB_DSN');
if (!preg_match('/dbname=([A-Za-z0-9_]+_t\d+)/', $dsn, $m)) {
    fwrite(STDERR, "SP_DB_DSN muss eine Testdatenbank <name>_t<n> enthalten.\n");
    exit(1);
}
$database = $m[1];
$serverDsn = preg_replace('/;?dbname=[^;]*/', '', $dsn);
$pdo = new PDO($serverDsn, getenv('SP_DB_USER') ?: null, getenv('SP_DB_PASSWORD') ?: null, [
    PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
]);
$pdo->exec('DROP DATABASE IF EXISTS `' . $database . '`');
$pdo->exec('CREATE DATABASE `' . $database . '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
echo "ok\n";
