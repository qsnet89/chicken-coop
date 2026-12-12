<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');

function reply(int $code, array $body): never {
    http_response_code($code);
    echo json_encode($body, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}

$configPath = __DIR__ . '/config.php';
if (!is_file($configPath)) reply(503, ['error' => 'server_not_configured']);
require $configPath;

if (
    !defined('COOP_DEVICE_TOKEN') ||
    !is_string(COOP_DEVICE_TOKEN) ||
    COOP_DEVICE_TOKEN === 'REPLACE_WITH_RANDOM_DEVICE_TOKEN' ||
    strlen(COOP_DEVICE_TOKEN) < 32
) {
    reply(503, ['error' => 'server_not_configured']);
}

$action = (string)($_GET['action'] ?? '');
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$dataDir = __DIR__ . '/data';
$dataFile = $dataDir . '/state.json';
if (!is_dir($dataDir) && !mkdir($dataDir, 0750, true) && !is_dir($dataDir)) reply(500, ['error' => 'storage_unavailable']);

function decode_state(string $raw): array {
    if ($raw === '') return ['status' => null, 'status_at' => 0, 'commands' => [], 'next_id' => 1];
    $state = json_decode($raw, true);
    if (
        !is_array($state) ||
        !array_key_exists('status', $state) ||
        !isset($state['status_at']) ||
        !is_array($state['commands'] ?? null) ||
        !isset($state['next_id'])
    ) {
        reply(500, ['error' => 'storage_corrupt']);
    }
    return $state;
}

function read_state(string $path): array {
    $handle = fopen($path, 'c+');
    if (!$handle) reply(500, ['error' => 'storage_unavailable']);
    flock($handle, LOCK_SH);
    $raw = stream_get_contents($handle);
    flock($handle, LOCK_UN);
    fclose($handle);
    return decode_state($raw);
}

function change_state(string $path, callable $change): mixed {
    $handle = fopen($path, 'c+');
    if (!$handle) reply(500, ['error' => 'storage_unavailable']);
    flock($handle, LOCK_EX);
    $raw = stream_get_contents($handle);
    $state = decode_state($raw);
    $result = $change($state);
    $encoded = json_encode($state, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    if ($encoded === false) {
        flock($handle, LOCK_UN);
        fclose($handle);
        reply(500, ['error' => 'storage_write_failed']);
    }
    rewind($handle);
    $written = ftruncate($handle, 0) && fwrite($handle, $encoded) === strlen($encoded) && fflush($handle);
    flock($handle, LOCK_UN);
    fclose($handle);
    if (!$written) reply(500, ['error' => 'storage_write_failed']);
    return $result;
}

function body_json(): array {
    $input = json_decode(file_get_contents('php://input') ?: '', true);
    if (json_last_error() !== JSON_ERROR_NONE) return [];
    return is_array($input) ? $input : [];
}

function is_finite_number(mixed $value): bool {
    return is_int($value) || (is_float($value) && is_finite($value));
}

function valid_status(array $payload): bool {
    $sensors = $payload['sensors'] ?? null;
    $devices = $payload['devices'] ?? null;
    $mode = $payload['mode'] ?? null;
    $thresholds = $payload['thresholds'] ?? null;
    if (!is_array($sensors) || !is_array($devices) || !is_array($mode) || !is_array($thresholds)) return false;

    $numericSensors = ['temperature', 'humidity', 'light_current_a', 'fan_current_a'];
    foreach ($numericSensors as $key) {
        if (!isset($sensors[$key]) || !is_finite_number($sensors[$key])) return false;
    }
    if (!isset($sensors['light_count']) || filter_var($sensors['light_count'], FILTER_VALIDATE_INT) === false) return false;
    $lightCount = (int)$sensors['light_count'];
    if ($lightCount < 0 || $lightCount > 2) return false;
    if ($sensors['temperature'] < -50 || $sensors['temperature'] > 100 ||
        $sensors['humidity'] < 0 || $sensors['humidity'] > 100 ||
        $sensors['light_current_a'] < 0 || $sensors['light_current_a'] > 20 ||
        $sensors['fan_current_a'] < 0 || $sensors['fan_current_a'] > 20) return false;

    if (!isset($devices['light_relay'], $devices['fan_relay']) ||
        !is_bool($devices['light_relay']) || !is_bool($devices['fan_relay'])) return false;
    if (!isset($mode['auto']) || !is_bool($mode['auto'])) return false;
    if (!isset($thresholds['fan_on_c'], $thresholds['fan_off_c']) ||
        !is_finite_number($thresholds['fan_on_c']) || !is_finite_number($thresholds['fan_off_c'])) return false;
    return $thresholds['fan_on_c'] >= $thresholds['fan_off_c'];
}

function device_authorized(): bool {
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!$header && function_exists('getallheaders')) {
        $headers = getallheaders();
        $header = $headers['Authorization'] ?? $headers['authorization'] ?? '';
    }
    return hash_equals('Bearer ' . COOP_DEVICE_TOKEN, trim($header));
}

if (str_starts_with($action, 'device/')) {
    if (!device_authorized()) reply(401, ['error' => 'device_unauthorized']);
    if ($action === 'device/next' && $method === 'GET') {
        $state = read_state($dataFile);
        reply(200, ['command' => $state['commands'][0] ?? null]);
    }
    if ($action === 'device/status' && $method === 'POST') {
        $payload = body_json();
        if (!valid_status($payload)) reply(400, ['error' => 'invalid_status']);
        change_state($dataFile, function (&$state) use ($payload) {
            $state['status'] = $payload;
            $state['status_at'] = time();
            return true;
        });
        reply(200, ['ok' => true]);
    }
    if ($action === 'device/ack' && $method === 'POST') {
        $id = filter_var(body_json()['id'] ?? null, FILTER_VALIDATE_INT);
        if (!$id) reply(400, ['error' => 'invalid_command_id']);
        $result = change_state($dataFile, function (&$state) use ($id) {
            if (!empty($state['commands']) && (int)$state['commands'][0]['id'] === $id) {
                array_shift($state['commands']);
                return true;
            }
            return false;
        });
        reply($result ? 200 : 409, ['ok' => $result]);
    }
    reply(404, ['error' => 'not_found']);
}

if ($action === 'status' && $method === 'GET') {
    $state = read_state($dataFile);
    reply(200, ['status' => $state['status'], 'online' => !empty($state['status_at']) && time() - (int)$state['status_at'] < 20, 'updated_at' => $state['status_at'] ?? 0]);
}
if ($action === 'control' && $method === 'POST') {
    $payload = body_json();
    $allowed = ['auto', 'lights', 'fan'];
    if (count($payload) !== 1 || !in_array(array_key_first($payload), $allowed, true) || !is_bool(reset($payload))) reply(400, ['error' => 'invalid_command']);
    $id = change_state($dataFile, function (&$state) use ($payload) {
        $state['commands'] = $state['commands'] ?? [];
        if (count($state['commands']) >= 50) return 0;
        $id = (int)($state['next_id'] ?? 1);
        $state['next_id'] = $id + 1;
        $state['commands'][] = ['id' => $id, 'payload' => $payload, 'created_at' => time()];
        return $id;
    });
    if ($id === 0) reply(429, ['error' => 'command_queue_full']);
    reply(202, ['queued' => true, 'id' => $id]);
}
reply(404, ['error' => 'not_found']);
