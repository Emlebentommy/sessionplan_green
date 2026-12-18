<?php
/**
 * Test-Helfer: führt ein SQL-Statement mit der Konfiguration der API aus
 * (gleiche Umgebungsvariablen wie der Testserver) und gibt Zeilen als JSON aus.
 *
 *   php tests/api/db-exec.php "SELECT …" [param …]
 */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

require __DIR__ . '/../../api/_lib/bootstrap.php';

$sql = $argv[1] ?? '';
$params = array_slice($argv, 2);
$stmt = q($sql, $params);
$rows = $stmt->columnCount() > 0 ? $stmt->fetchAll() : [];
echo json_encode(['rows' => $rows, 'rowCount' => $stmt->rowCount()]);
