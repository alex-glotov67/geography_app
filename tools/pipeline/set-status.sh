#!/usr/bin/env bash
# Змінити статус задачі конвеєра: прибирає інші status:*, ставить новий (+ дозволені службові мітки).
# Використання: tools/pipeline/set-status.sh <issue> <status> [needs-pm|awaiting-acceptance|blocked]...
# status:accepted ставить лише людина після демо — цим скриптом не можна.
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "Використання: $0 <issue> <status> [needs-pm|awaiting-acceptance|blocked]..." >&2
  exit 2
fi
issue=$1
status=$2
shift 2

case "$status" in
  analysis | ready-for-dev | in-progress | in-review | qa | demo | changes-requested) ;;
  *)
    echo "Невідомий або заборонений агенту статус: $status" >&2
    exit 2
    ;;
esac

args=()
while read -r label; do
  [ -n "$label" ] && [ "$label" != "status:$status" ] && args+=(--remove-label "$label")
done < <(gh issue view "$issue" --json labels -q '.labels[].name | select(startswith("status:"))')
args+=(--add-label "status:$status")

for extra in "$@"; do
  case "$extra" in
    needs-pm | awaiting-acceptance | blocked) args+=(--add-label "$extra") ;;
    *)
      echo "Мітку $extra цим скриптом не ставлять" >&2
      exit 2
      ;;
  esac
done

gh issue edit "$issue" "${args[@]}"
echo "#$issue → status:$status $*"
