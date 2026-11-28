#!/usr/bin/env bash
# Покласти зображення (скрін баг-репорту чи демо) у гілку pipeline-assets і надрукувати пряме посилання
# для Markdown: ![опис](<url>). Відео сюди не кладемо — воно йде артефактом запуску.
# Використання: tools/pipeline/upload-asset.sh <issue> <файл.png|jpg|gif|webp>
set -euo pipefail

BRANCH=pipeline-assets
MAX_BYTES=$((5 * 1024 * 1024))
repo=${GITHUB_REPOSITORY:?потрібна GITHUB_REPOSITORY}
server=${GITHUB_SERVER_URL:?потрібна GITHUB_SERVER_URL}

if [ $# -ne 2 ]; then
  echo "Використання: $0 <issue> <файл>" >&2
  exit 2
fi
issue=$1
file=$2
case "$issue" in
  '' | *[!0-9]*) echo "Номер Issue — лише цифри" >&2; exit 2 ;;
esac
[ -f "$file" ] || { echo "Немає файлу $file" >&2; exit 2; }
case "$(printf '%s' "$file" | tr '[:upper:]' '[:lower:]')" in
  *.png | *.jpg | *.jpeg | *.gif | *.webp) ;;
  *) echo "Лише зображення (png, jpg, gif, webp); відео — артефактом" >&2; exit 2 ;;
esac
[ "$(wc -c < "$file")" -le "$MAX_BYTES" ] || { echo "Файл більший за 5 МБ" >&2; exit 2; }

# Гілка без історії main: лише файли конвеєра
if ! gh api "repos/$repo/branches/$BRANCH" > /dev/null 2>&1; then
  tree=$(gh api "repos/$repo/git/trees" \
    -f 'tree[][path]=README.md' -f 'tree[][mode]=100644' -f 'tree[][type]=blob' \
    -f 'tree[][content]=Скріни конвеєра агентів (docs/process.md). Не зливати в main.' -q .sha)
  commit=$(gh api "repos/$repo/git/commits" -f message='chore: pipeline-assets' -f tree="$tree" -q .sha)
  gh api "repos/$repo/git/refs" -f ref="refs/heads/$BRANCH" -f sha="$commit" > /dev/null
fi

# Ім'я — лише латиниця, цифри, «.», «-», «_»: шлях іде і в API, і в URL без кодування
name=$(printf '%s' "$(basename "$file")" | LC_ALL=C tr -c 'A-Za-z0-9._-' '_')
path="$issue/$(date -u +%Y%m%d-%H%M%S)-$name"
encoded=$(mktemp)
trap 'rm -f "$encoded"' EXIT
base64 < "$file" | tr -d '\n' > "$encoded"
jq -n --rawfile content "$encoded" --arg message "chore: скрін до #$issue" --arg branch "$BRANCH" \
  '{message: $message, branch: $branch, content: $content}' |
  gh api -X PUT "repos/$repo/contents/$path" --input - > /dev/null

echo "$server/$repo/raw/$BRANCH/$path"
