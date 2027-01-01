<?php
declare(strict_types=1);

require __DIR__ . '/http.php';
http(['POST']);

$allowed = ['toco','sumergirme','personajes','mundo','lugares'];

// Admite x-www-form-urlencoded/form-data o JSON
$ctype = $_SERVER['CONTENT_TYPE'] ?? '';
if (stripos($ctype, 'application/json') !== false) {
    $input = json_decode(file_get_contents('php://input'), true) ?: [];
    $slug = trim((string)($input['slug'] ?? ''));
    $reaction = trim((string)($input['reaction'] ?? ''));
    $action = (string)($input['action'] ?? 'add');
    $readerToken = (string)($input['reader_token'] ?? '');
} else {
    $slug = trim((string)($_POST['slug'] ?? ''));
    $reaction = trim((string)($_POST['reaction'] ?? ''));
    $action = (string)($_POST['action'] ?? 'add');
    $readerToken = (string)($_POST['reader_token'] ?? '');
}

if ($slug==='' || strlen($slug) > 255 || ($readerToken !== '' && !preg_match('/^[a-f0-9]{32}$/D', $readerToken)) || !in_array($reaction, $allowed, true) || !in_array($action, ['add','remove'], true)) {
    http_response_code(422);
    echo json_encode(['ok'=>false,'error'=>'parámetros inválidos']);
    exit;
}

// IP -> hash (privacidad)
$xff = $_SERVER['HTTP_X_FORWARDED_FOR'] ?? '';
$ip  = $xff ? trim(explode(',', $xff)[0]) : ($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
// Los votos nuevos se distinguen por token aleatorio de cada navegador y página.
 // Sin token se mantiene el hash histórico, para lectores/clientes anteriores.
$ip_hash = hash('sha256', $readerToken !== '' ? 'reader-v1:' . $slug . ':' . $readerToken : $ip);
$identity = $readerToken !== '' ? 'reader-v1' : 'legacy-ip';
$changed = false;
$pdo = null;

// Cargar config
$cfgCandidates = [
    dirname(__DIR__, 2) . '/config.php',
    dirname(__DIR__) . '/config.php',
    __DIR__ . '/config.php',
];
$config = null;
foreach ($cfgCandidates as $p) { if (is_file($p)) { $config = require $p; break; } }
if (!$config) { http_response_code(500); echo json_encode(['ok'=>false,'error'=>'config no encontrada']); exit; }

try {
    $pdo = new PDO(
        "mysql:host={$config['db']['host']};dbname={$config['db']['name']};charset=utf8mb4",
        $config['db']['user'],
        $config['db']['pass'],
        [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION]
    );

    $pdo->beginTransaction();

    // Asegura fila de totales
    $pdo->prepare("INSERT IGNORE INTO reactions_totals (slug) VALUES (?)")->execute([$slug]);

    if ($action === 'add') {
        // inserta voto si no existía
        $ins = $pdo->prepare("INSERT IGNORE INTO reactions_votes (slug,ip_hash,reaction) VALUES (?,?,?)");
        $ins->execute([$slug,$ip_hash,$reaction]);
        $changed = $ins->rowCount() > 0;
        if ($changed) {
            $upd = $pdo->prepare("UPDATE reactions_totals SET `$reaction` = `$reaction` + 1 WHERE slug=?");
            $upd->execute([$slug]);
        }
    } else { // remove
        $del = $pdo->prepare("DELETE FROM reactions_votes WHERE slug=? AND ip_hash=? AND reaction=?");
        $del->execute([$slug,$ip_hash,$reaction]);
        $changed = $del->rowCount() > 0;
        if ($changed) {
            $upd = $pdo->prepare("UPDATE reactions_totals SET `$reaction` = GREATEST(0, `$reaction` - 1) WHERE slug=?");
            $upd->execute([$slug]);
        }
    }

    // Totales actualizados
    $stmt = $pdo->prepare("SELECT toco,sumergirme,personajes,mundo,lugares FROM reactions_totals WHERE slug=?");
    $stmt->execute([$slug]);
    $totals = $stmt->fetch(PDO::FETCH_ASSOC);

    $pdo->commit();
    echo json_encode(['ok'=>true,'slug'=>$slug,'totals'=>$totals,'identity'=>$identity,'changed'=>$changed]);
} catch (Throwable $e) {
    if ($pdo?->inTransaction()) $pdo->rollBack();
    http_response_code(500);
    echo json_encode(['ok'=>false,'error'=>'DB']);
    error_log($e->getMessage());
}
