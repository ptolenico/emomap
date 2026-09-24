<?php
header('Content-Type: application/json; charset=utf-8');

$dataFile = __DIR__ . '/../data/routes.json';
$configFile = __DIR__ . '/config.php';
$maxBytes = 524288; // 512 KB per submission

function fail($code, $message) {
    http_response_code($code);
    echo json_encode(['error' => $message]);
    exit;
}

// Runs $change on the decoded submissions under an exclusive lock and writes the result back.
function update_data($dataFile, callable $change) {
    $dir = dirname($dataFile);
    if (!is_dir($dir) && !mkdir($dir, 0750, true)) fail(500, 'Storage directory could not be created.');
    $fp = fopen($dataFile, 'c+');
    if (!$fp || !flock($fp, LOCK_EX)) {
        if ($fp) fclose($fp);
        fail(500, 'Could not write to storage.');
    }
    $existing = stream_get_contents($fp);
    $data = $existing ? json_decode($existing, true) : [];
    if (!is_array($data)) $data = [];
    $result = $change($data);
    if ($result !== null) {
        ftruncate($fp, 0);
        rewind($fp);
        fwrite($fp, json_encode(array_values($result), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    }
    flock($fp, LOCK_UN);
    fclose($fp);
    return $result;
}

function require_admin($configFile, $input) {
    $config = is_file($configFile) ? include $configFile : null;
    $expected = is_array($config) ? (string) ($config['admin_password'] ?? '') : '';
    if ($expected === '' || $expected === 'change-me') {
        fail(503, 'Gallery management is not set up on the server (see api/config.example.php).');
    }
    $given = is_array($input) ? (string) ($input['password'] ?? '') : '';
    if (!hash_equals($expected, $given)) {
        sleep(1); // slow down password guessing
        fail(403, 'Wrong password.');
    }
}

// ---- GET: return all submissions ----
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    if (!file_exists($dataFile)) {
        echo '[]';
        exit;
    }
    readfile($dataFile);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'Method not allowed.');

$raw = file_get_contents('php://input', false, null, 0, $maxBytes + 1);
if (!$raw) fail(400, 'Empty body.');
if (strlen($raw) > $maxBytes) fail(413, 'Submission too large (max 512 KB).');
$input = json_decode($raw, true);
$action = $_GET['action'] ?? 'submit';

// ---- POST ?action=check: verify the admin password ----
if ($action === 'check') {
    require_admin($configFile, $input);
    echo json_encode(['ok' => true]);
    exit;
}

// ---- POST ?action=delete: remove one submission (admin only) ----
if ($action === 'delete') {
    require_admin($configFile, $input);
    $id = (string) ($input['id'] ?? '');
    if ($id === '') fail(400, 'Missing id.');
    $found = false;
    update_data($dataFile, function ($data) use ($id, &$found) {
        $kept = array_filter($data, function ($e) use ($id) { return ($e['id'] ?? null) !== $id; });
        $found = count($kept) !== count($data);
        return $found ? $kept : null;
    });
    if (!$found) fail(404, 'Submission not found.');
    echo json_encode(['ok' => true]);
    exit;
}

// ---- POST: save a new submission ----
if ($action !== 'submit') fail(400, 'Unknown action.');
if (!$input || empty($input['name']) || empty($input['routes']) || !is_array($input['routes'])) {
    fail(400, 'Invalid submission.');
}

$entry = [
    'id'          => bin2hex(random_bytes(8)),
    'name'        => mb_substr(strip_tags((string) $input['name']), 0, 80),
    'submittedAt' => gmdate('c'),
    'routeCount'  => count($input['routes']),
    'routes'      => $input['routes'],
];
update_data($dataFile, function ($data) use ($entry) {
    $data[] = $entry;
    return $data;
});

http_response_code(201);
echo json_encode(['ok' => true, 'id' => $entry['id']]);
