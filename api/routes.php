<?php
header('Content-Type: application/json; charset=utf-8');

$dataFile = __DIR__ . '/../data/routes.json';
$maxBytes = 524288; // 512 KB per submission

// ---- GET: return all submissions ----
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    if (!file_exists($dataFile)) {
        echo '[]';
        exit;
    }
    readfile($dataFile);
    exit;
}

// ---- POST: save a new submission ----
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $raw = file_get_contents('php://input', false, null, 0, $maxBytes + 1);
    if (!$raw) {
        http_response_code(400);
        echo json_encode(['error' => 'Empty body.']);
        exit;
    }
    if (strlen($raw) > $maxBytes) {
        http_response_code(413);
        echo json_encode(['error' => 'Submission too large (max 512 KB).']);
        exit;
    }

    $input = json_decode($raw, true);
    if (!$input || empty($input['name']) || empty($input['routes']) || !is_array($input['routes'])) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid submission.']);
        exit;
    }

    $entry = [
        'id'          => bin2hex(random_bytes(8)),
        'name'        => mb_substr(strip_tags((string) $input['name']), 0, 80),
        'submittedAt' => gmdate('c'),
        'routeCount'  => count($input['routes']),
        'routes'      => $input['routes'],
    ];

    // Create data directory if needed
    $dir = dirname($dataFile);
    if (!is_dir($dir) && !mkdir($dir, 0750, true)) {
        http_response_code(500);
        echo json_encode(['error' => 'Storage directory could not be created.']);
        exit;
    }

    // Write with exclusive lock to prevent corruption on concurrent saves
    $fp = fopen($dataFile, 'c+');
    if (!$fp || !flock($fp, LOCK_EX)) {
        http_response_code(500);
        echo json_encode(['error' => 'Could not write to storage.']);
        if ($fp) fclose($fp);
        exit;
    }
    $existing = stream_get_contents($fp);
    $data = $existing ? json_decode($existing, true) : [];
    if (!is_array($data)) $data = [];
    $data[] = $entry;
    ftruncate($fp, 0);
    rewind($fp);
    fwrite($fp, json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    flock($fp, LOCK_UN);
    fclose($fp);

    http_response_code(201);
    echo json_encode(['ok' => true, 'id' => $entry['id']]);
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'Method not allowed.']);
