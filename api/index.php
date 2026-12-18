<?php
/**
 * Front-Controller der Sessionplan-API. Alle Anfragen unter /api/ landen hier
 * (Apache: api/.htaccess, Entwicklung: api/dev-router.php).
 * Vertrag: docs/API.md.
 */

declare(strict_types=1);

require __DIR__ . '/_lib/bootstrap.php';

sp_handle_request();
