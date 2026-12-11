#!/usr/bin/env bash
# Run upstream Canvas tests against an isolated, installed Drupal site.
set -euo pipefail
runner=$(cd "$(dirname "$0")" && pwd -P)
web=$(cd "$1/web" && pwd -P)
module="$web/modules/contrib/canvas"
mkdir -p "$2"
export CANVAS_RESULTS
CANVAS_RESULTS=$(cd "$2" && pwd -P)
shift 2
export DRUPAL_TEST_BASE_URL=http://127.0.0.1:8137
export DRUPAL_TEST_DB_URL=sqlite://localhost/sites/default/files/db.sqlite
# Each worker creates a new prefixed test site. CI discards the entire installation.
export DRUPAL_TEST_PLAYWRIGHT_SKIP_TEARDOWN=true

spec=componentOperations.spec.ts
args=()
for line in "$@"; do
  [[ "$line" =~ ^[1-9][0-9]*$ ]] || exit 2
  args+=("$spec:$line")
done
if (($# == 0)); then args=("$spec"); fi

fixture="$module/tests/src/Playwright/fixtures/DrupalSite.ts"
server=
backup=
cleanup() {
  if [[ -n $server ]]; then
    kill "$server" 2>/dev/null || true
    wait "$server" 2>/dev/null || true
  fi
  if [[ -n $backup ]]; then mv "$backup" "$fixture"; fi
}
trap cleanup EXIT
cd "$web"
router="$web/.ht.router.php"
options=(-d memory_limit=512M -d pcov.enabled=0)
if [[ ${CAPTURE_COVERAGE:-0} == 1 ]]; then
  php -d pcov.enabled=1 -r 'exit(function_exists("pcov\\start") ? 0 : 1);'
  router="$runner/trace.php"
  options+=(-d pcov.enabled=1 -d "pcov.directory=$module/src/Hook")
  : > "$CANVAS_RESULTS/coverage.ndjson"
  # Tag browser requests per test, without changing the spec or its line numbers.
  cp "$fixture" "$CANVAS_RESULTS/DrupalSite.ts"
  backup="$CANVAS_RESULTS/DrupalSite.ts"
  cat >> "$fixture" <<'TS'

test.beforeEach(async ({ context }, info) => {
  await context.addCookies([{
    name: 'corelate_line', value: String(info.line), httpOnly: true,
    url: process.env.DRUPAL_TEST_BASE_URL + '/',
  }]);
});
TS
fi
php "${options[@]}" -S 127.0.0.1:8137 "$router" > "$CANVAS_RESULTS/server.log" 2>&1 &
server=$!
for n in 1 2 3 4 5; do
  sleep 0.3
  kill -0 "$server" || { cat "$CANVAS_RESULTS/server.log"; exit 1; }
  curl -s "$DRUPAL_TEST_BASE_URL/robots.txt" -o /dev/null && break
done
curl -sS "$DRUPAL_TEST_BASE_URL/robots.txt" -o /dev/null
cd "$module"
node_modules/.bin/playwright test --config="$runner/playwright.config.cjs" "${args[@]}"
