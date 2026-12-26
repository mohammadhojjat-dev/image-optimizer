#!/usr/bin/env php
<?php
declare(strict_types=1);

if ($argc !== 3) {
    fwrite(STDERR, "Usage: {$argv[0]} <input_path> <output_path>\n");
    exit(2);
}

$envBin = getenv('IMAGE_OPTIMIZER_CLI');
$binary = ($envBin !== false && $envBin !== '') ? $envBin : 'image-optimizer-ssim';
$cmd = [$binary, $argv[1], '--output', $argv[2], '--width', '800', '--json'];

$proc = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
if ($proc === false) {
    fwrite(STDERR, "Failed to execute {$binary}\n");
    exit(1);
}

fclose($pipes[0]);
$stdout = stream_get_contents($pipes[1]);
fclose($pipes[1]);
$stderr = stream_get_contents($pipes[2]);
fclose($pipes[2]);
$exitCode = proc_close($proc);

if ($stderr !== false && $stderr !== '') {
    fwrite(STDERR, $stderr);
}
if ($stdout !== false && $stdout !== '') {
    fwrite(STDOUT, $stdout);
}
if ($exitCode !== 0) {
    exit($exitCode);
}

$data = json_decode((string)$stdout, true);
if (!is_array($data)) {
    fwrite(STDERR, "Invalid JSON output from {$binary}\n");
    exit(1);
}
if (($data['schemaVersion'] ?? null) !== 1) {
    fwrite(STDERR, "Unexpected or missing schemaVersion (expected 1)\n");
    exit(1);
}
if (($data['ok'] ?? null) !== true) {
    fwrite(STDERR, "Optimization failed (ok=false)\n");
    exit(1);
}
if (($data['thresholdMet'] ?? null) !== true) {
    fwrite(STDERR, "Best-effort miss: SSIM threshold was not met (thresholdMet=false)\n");
}

exit(0);
