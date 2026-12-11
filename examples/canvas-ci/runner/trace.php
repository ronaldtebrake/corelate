<?php
// This local PHP router is only used when collecting the trusted base.
$web = $_SERVER['DOCUMENT_ROOT'];
$line = (int) ($_COOKIE['corelate_line'] ?? 0);
if ($line > 0) {
    $file = "$web/modules/contrib/canvas/src/Hook/ReduxIntegratedFieldWidgetsHooks.php";
    $method = $_SERVER['REQUEST_METHOD'];
    $path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
    // Keep only the relevant Canvas form route. Drupal login URLs can contain tokens.
    if (!str_starts_with($path, '/canvas/api/v0/form/')) {
        $path = '[other]';
    }
    pcov\start();
    register_shutdown_function(static function () use ($line, $file, $method, $path) {
        pcov\stop();
        $hits = pcov\collect()[$file] ?? [];
        $lines = array_keys(array_filter($hits, static fn ($value) => $value > 0));
        $status = http_response_code();
        $record = compact('line', 'method', 'path', 'status', 'lines');
        file_put_contents(getenv('CANVAS_RESULTS') . '/coverage.ndjson',
            json_encode($record, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES) . "\n", FILE_APPEND | LOCK_EX);
    });
}
return require "$web/.ht.router.php";
