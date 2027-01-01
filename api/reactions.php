<?php
declare(strict_types=1);

require __DIR__ . '/http.php';
http(['GET']);
header('Cache-Control: no-store');

$batch = array_key_exists('slugs', $_GET);
$slug = $_GET['slug'] ?? '';
$slugs = [];
if ($batch) {
    $value = $_GET['slugs'];
    if (!is_string($value) || strlen($value) > 5120 || array_key_exists('slug', $_GET)) {
        http_response_code(400); echo json_encode(['ok'=>false,'error'=>'slugs inválidos']); exit;
    }
    $slugs = explode(',', $value);
    if (count($slugs) > 20 || count($slugs) < 1) {
        http_response_code(400); echo json_encode(['ok'=>false,'error'=>'máximo 20 slugs']); exit;
    }
    foreach ($slugs as $s) {
        if (strlen($s) > 255 || !preg_match('~^(?:[a-z0-9_-]+|books/[a-z0-9_-]+/[a-z0-9_-]+)$~iD', $s)) {
            http_response_code(400); echo json_encode(['ok'=>false,'error'=>'slug inválido']); exit;
        }
    }
    $slugs = array_values(array_unique($slugs));
} else {
    $slug = is_string($slug) ? trim($slug) : '';
    if ($slug === '' || strlen($slug) > 255) {
        http_response_code(400); echo json_encode(['ok'=>false,'error'=>'slug requerido']); exit;
    }
}

// Cargar config (fuera de public_html si existe)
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
        [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC]
    );

    // Consultas por lote: sólo los mismos cinco contadores públicos por slug.
    // Nunca devuelve tokens, IP, votos individuales ni un listado de slugs.
    if ($batch) {
        $empty = ['toco'=>0,'sumergirme'=>0,'personajes'=>0,'mundo'=>0,'lugares'=>0];
        $placeholders = implode(',', array_fill(0, count($slugs), '?'));
        $stmt = $pdo->prepare("SELECT slug,toco,sumergirme,personajes,mundo,lugares FROM reactions_totals WHERE slug IN ($placeholders)");
        $stmt->execute($slugs);
        $rows = [];
        foreach ($stmt->fetchAll() as $row) {
            $key = $row['slug'];
            unset($row['slug']);
            $rows[$key] = array_map('intval', $row);
        }
        $items = array_map(fn($s) => ['slug'=>$s,'totals'=>$rows[$s] ?? $empty], $slugs);
        echo json_encode(['ok'=>true,'items'=>$items]);
        exit;
    }

    $stmt = $pdo->prepare("SELECT toco,sumergirme,personajes,mundo,lugares FROM reactions_totals WHERE slug=?");
    $stmt->execute([$slug]);
    $data = $stmt->fetch() ?: ['toco'=>0,'sumergirme'=>0,'personajes'=>0,'mundo'=>0,'lugares'=>0];

    echo json_encode(['ok'=>true,'slug'=>$slug,'totals'=>$data,'readerTokens'=>true]);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['ok'=>false,'error'=>'DB']);
    error_log($e->getMessage());
}
