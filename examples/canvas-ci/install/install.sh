#!/usr/bin/env bash
# Historical regression fixture only. Use a disposable runner and bind PHP to loopback.
set -euo pipefail
site=${1:?Pass a fresh directory for the Drupal test site}
here=$(cd "$(dirname "$0")" && pwd)
mkdir "$site"
cp "$here"/composer.{json,lock} "$site/"
cd "$site"
composer install --prefer-dist --no-interaction --no-progress
mkdir -p web/sites/{default/files,simpletest}
cd web/modules/contrib/canvas

# The Drupal release includes its compiled editor, original specs and npm lock.
# Assert the same code and spec used by the demo before applying the PR change.
sha256sum -c - <<'HASHES'
2cd4d99f900cc7af98178e561977aad1d175559007a76c2dd7ad06dfb4e63695  src/Hook/ReduxIntegratedFieldWidgetsHooks.php
2b68181bf0f75949ef8f93f48b17d0956f5e5a7341434b22b37b23bd8335589c  tests/src/Playwright/componentOperations.spec.ts
95772eebcc0ac749f422487c27ce6e9e4cea0ce8aa623a53900807c9bd8eeba7  package-lock.json
HASHES
npm ci --ignore-scripts --no-audit --no-fund
./node_modules/.bin/playwright install --with-deps chromium
