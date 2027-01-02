<?php
declare(strict_types=1);

/**
 * Endpoint MCP de solo lectura para responder preguntas sobre el sitio.
 *
 * Expone obras (catálogo de portfolio.html) y entradas del diario (posts.json).
 * No expone texto completo de libros, formularios, newsletter, reacciones ni datos de usuarios.
 * Ver llms.txt, sección [Permisos] y [Restricciones], para los límites de uso.
 */

const MCP_PROTOCOL_VERSION = '2025-06-18';
const MCP_SERVER_NAME = 'la-pluma-el-faro-y-la-llama';
const MCP_SERVER_VERSION = '1.0.0';
const MCP_MAX_QUERY_LENGTH = 120;
const MCP_MAX_LIMIT = 20;
const MCP_RATE_WINDOW_SECONDS = 60;
const MCP_RATE_MAX_PER_IP = 30;      // peticiones por IP y ventana
const MCP_RATE_MAX_GLOBAL = 600;     // peticiones totales por ventana, para proteger el hosting

header('Content-Type: application/json; charset=UTF-8');
header('X-Robots-Tag: noindex');

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if ($method !== 'POST') {
    http_response_code(405);
    header('Allow: POST');
    echo json_encode(['error' => 'Use POST con JSON-RPC 2.0']);
    exit;
}

mcp_rate_limit();

$raw = file_get_contents('php://input', false, null, 0, 65536);
$req = json_decode((string)$raw, true);
if (!is_array($req) || ($req['jsonrpc'] ?? '') !== '2.0' || !isset($req['method'])) {
    mcp_error(null, -32600, 'Solicitud JSON-RPC inválida');
}

$id = $req['id'] ?? null;
$params = is_array($req['params'] ?? null) ? $req['params'] : [];

switch ($req['method']) {
    case 'initialize':
        mcp_result($id, [
            'protocolVersion' => MCP_PROTOCOL_VERSION,
            'capabilities' => ['tools' => new stdClass()],
            'serverInfo' => ['name' => MCP_SERVER_NAME, 'version' => MCP_SERVER_VERSION],
            'instructions' => 'Solo lectura. Responde preguntas sobre obras y entradas del diario de La Pluma, el Faro y la Llama. No entrega texto completo de libros.',
        ]);
        break;

    case 'notifications/initialized':
        http_response_code(202);
        exit;

    case 'ping':
        mcp_result($id, new stdClass());
        break;

    case 'tools/list':
        mcp_result($id, ['tools' => mcp_tools()]);
        break;

    case 'tools/call':
        $name = (string)($params['name'] ?? '');
        $args = is_array($params['arguments'] ?? null) ? $params['arguments'] : [];
        $payload = match ($name) {
            'buscar_obras' => tool_buscar_obras($args),
            'listar_entradas_diario' => tool_listar_entradas_diario($args),
            'leer_entrada_diario' => tool_leer_entrada_diario($args),
            default => null,
        };
        if ($payload === null) {
            mcp_error($id, -32602, 'Herramienta desconocida: ' . $name);
        }
        mcp_result($id, [
            'content' => [['type' => 'text', 'text' => json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)]],
            'isError' => false,
        ]);
        break;

    default:
        mcp_error($id, -32601, 'Método no soportado: ' . $req['method']);
}

/**
 * Límite de tasa simple basado en archivos temporales.
 * Guarda marcas de tiempo por IP (hasheada, no se guarda la IP en claro)
 * y un contador global. Responde 429 si se excede cualquiera de los dos.
 */
function mcp_rate_limit(): void {
    $dir = sys_get_temp_dir() . '/plumafarollama-mcp-ratelimit';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        return; // si no se puede escribir, no bloqueamos el servicio
    }

    $now = time();
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'desconocida');
    $ipFile = $dir . '/ip_' . hash('sha256', $ip) . '.json';
    $globalFile = $dir . '/global.json';

    $fh = @fopen($dir . '/lock', 'c');
    if ($fh === false) {
        return;
    }
    flock($fh, LOCK_EX);

    $global = mcp_read_window($globalFile, $now);
    $perIp = mcp_read_window($ipFile, $now);

    if (count($global) >= MCP_RATE_MAX_GLOBAL || count($perIp) >= MCP_RATE_MAX_PER_IP) {
        flock($fh, LOCK_UN);
        fclose($fh);
        header('Retry-After: ' . MCP_RATE_WINDOW_SECONDS);
        http_response_code(429);
        echo json_encode(['jsonrpc' => '2.0', 'id' => null, 'error' => ['code' => -32029, 'message' => 'Demasiadas solicitudes. Intenta de nuevo en un minuto.']]);
        exit;
    }

    $global[] = $now;
    $perIp[] = $now;
    file_put_contents($globalFile, json_encode($global));
    file_put_contents($ipFile, json_encode($perIp));

    flock($fh, LOCK_UN);
    fclose($fh);
}

function mcp_read_window(string $file, int $now): array {
    $data = is_file($file) ? json_decode((string)@file_get_contents($file), true) : [];
    if (!is_array($data)) {
        return [];
    }
    return array_values(array_filter($data, fn($t) => is_int($t) && $t > $now - MCP_RATE_WINDOW_SECONDS));
}

function mcp_result($id, $result): void {
    echo json_encode(['jsonrpc' => '2.0', 'id' => $id, 'result' => $result], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function mcp_error($id, int $code, string $message): void {
    echo json_encode(['jsonrpc' => '2.0', 'id' => $id, 'error' => ['code' => $code, 'message' => $message]], JSON_UNESCAPED_UNICODE);
    exit;
}

function mcp_tools(): array {
    return [
        [
            'name' => 'buscar_obras',
            'description' => 'Busca obras publicadas en el sitio por título, autor o palabra clave. Devuelve título, autor, categoría y una descripción breve. No devuelve el texto completo de los libros.',
            'inputSchema' => [
                'type' => 'object',
                'properties' => [
                    'consulta' => ['type' => 'string', 'maxLength' => MCP_MAX_QUERY_LENGTH],
                    'autor' => ['type' => 'string', 'description' => 'Lauren Cuervo, A.C. Elysia o Draco Sahir'],
                ],
            ],
            'annotations' => ['readOnlyHint' => true],
        ],
        [
            'name' => 'listar_entradas_diario',
            'description' => 'Lista las entradas publicadas del diario, de la más reciente a la más antigua. Devuelve título, autor, fecha, temas y enlace.',
            'inputSchema' => [
                'type' => 'object',
                'properties' => [
                    'limite' => ['type' => 'integer', 'minimum' => 1, 'maximum' => MCP_MAX_LIMIT],
                    'autor' => ['type' => 'string'],
                ],
            ],
            'annotations' => ['readOnlyHint' => true],
        ],
        [
            'name' => 'leer_entrada_diario',
            'description' => 'Devuelve el fragmento de una entrada del diario y su enlace. No devuelve el contenido completo de la entrada.',
            'inputSchema' => [
                'type' => 'object',
                'properties' => ['slug' => ['type' => 'string', 'maxLength' => 200]],
                'required' => ['slug'],
            ],
            'annotations' => ['readOnlyHint' => true],
        ],
    ];
}

function base_url(): string {
    return 'https://plumafarollama.com/';
}

function clean_query($value): string {
    $s = trim((string)$value);
    return mb_substr($s, 0, MCP_MAX_QUERY_LENGTH);
}

function clamp_limit($value): int {
    $n = (int)$value;
    return max(1, min(MCP_MAX_LIMIT, $n === 0 ? 10 : $n));
}

/** Obras: se leen del catálogo de portfolio.html. */
function load_works(): array {
    $path = __DIR__ . '/portfolio.html';
    $html = @file_get_contents($path);
    if ($html === false) {
        return [];
    }
    $dom = new DOMDocument();
    libxml_use_internal_errors(true);
    $dom->loadHTML('<?xml encoding="UTF-8">' . $html);
    libxml_clear_errors();
    $xp = new DOMXPath($dom);

    $works = [];
    foreach ($xp->query("//div[contains(concat(' ', normalize-space(@class), ' '), ' portfolio-item--catalog ')]") as $node) {
        $title = trim($xp->evaluate('string(.//h3)', $node));
        $author = trim($xp->evaluate('string(.//*[contains(@class,"portfolio-item__tag")])', $node));
        $desc = trim(preg_replace('/\s+/u', ' ', $xp->evaluate('string(.//p)', $node)));
        if ($title === '') {
            continue;
        }
        $works[] = [
            'titulo' => $title,
            'autor' => $author,
            'categoria' => (string)$node->getAttribute('data-category'),
            'descripcion' => $desc,
            'enlace' => base_url() . 'portfolio.html',
        ];
    }
    return $works;
}

function tool_buscar_obras(array $args): array {
    $q = mb_strtolower(clean_query($args['consulta'] ?? ''));
    $autor = mb_strtolower(clean_query($args['autor'] ?? ''));
    $results = [];
    foreach (load_works() as $w) {
        if ($autor !== '' && mb_stripos($w['autor'], $autor) === false) {
            continue;
        }
        $haystack = mb_strtolower($w['titulo'] . ' ' . $w['descripcion'] . ' ' . $w['autor']);
        if ($q !== '' && mb_strpos($haystack, $q) === false) {
            continue;
        }
        $results[] = $w;
    }
    return ['ok' => true, 'total' => count($results), 'obras' => array_slice($results, 0, MCP_MAX_LIMIT)];
}

/** Entradas del diario: se leen de posts.json, sin fechas futuras. */
function load_diary(): array {
    $json = @file_get_contents(__DIR__ . '/posts.json');
    $data = $json === false ? null : json_decode($json, true);
    if (!is_array($data)) {
        return [];
    }
    $today = gmdate('Y-m-d');
    $posts = array_values(array_filter($data, function ($p) use ($today) {
        return is_array($p) && !empty($p['slug']) && !empty($p['fecha']) && (string)$p['fecha'] <= $today;
    }));
    usort($posts, fn($a, $b) => strcmp((string)$b['fecha'], (string)$a['fecha']));
    return $posts;
}

function diary_summary(array $p): array {
    return [
        'titulo' => (string)($p['titulo'] ?? ''),
        'autor' => (string)($p['autor'] ?? ''),
        'fecha' => (string)$p['fecha'],
        'temas' => array_values((array)($p['categoria_temas'] ?? [])),
        'slug' => (string)$p['slug'],
        'enlace' => base_url() . 'blog/' . rawurlencode((string)$p['slug']) . '.html',
    ];
}

function tool_listar_entradas_diario(array $args): array {
    $autor = mb_strtolower(clean_query($args['autor'] ?? ''));
    $limit = clamp_limit($args['limite'] ?? 10);
    $items = [];
    foreach (load_diary() as $p) {
        if ($autor !== '' && mb_stripos((string)($p['autor'] ?? ''), $autor) === false) {
            continue;
        }
        $items[] = diary_summary($p);
        if (count($items) >= $limit) {
            break;
        }
    }
    return ['ok' => true, 'entradas' => $items];
}

function tool_leer_entrada_diario(array $args): array {
    $slug = clean_query($args['slug'] ?? '');
    foreach (load_diary() as $p) {
        if ((string)$p['slug'] === $slug) {
            $summary = diary_summary($p);
            $summary['fragmento'] = (string)($p['fragmento'] ?? '');
            return ['ok' => true, 'entrada' => $summary];
        }
    }
    return ['ok' => false, 'error' => 'Entrada no encontrada'];
}
