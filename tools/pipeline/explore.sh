#!/usr/bin/env bash
# Прогін дослідницьких / демо-сценаріїв Playwright проти preview-URL з відео (qa-manual, demo).
# Сценарії — apps/classroom/e2e/explore/ (не комітяться). Відео — apps/classroom/test-results/.
# Використання: tools/pipeline/explore.sh <preview-url> [фільтр, напр. demo-42]
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Використання: $0 <preview-url> [фільтр]" >&2
  exit 2
fi
url=$1
filter=${2:-explore/}
case "$url" in
  https://*) ;;
  *) echo "Потрібен https-URL preview з коментаря в PR" >&2; exit 2 ;;
esac

PLAYWRIGHT_BASE_URL="$url" PW_VIDEO=on npx playwright test --config apps/classroom/playwright.config.ts "$filter"
