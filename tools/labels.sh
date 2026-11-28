#!/usr/bin/env bash
# Мітки конвеєра агентів (docs/process.md). Повторний запуск оновлює кольори й описи (--force).
# Використання: tools/labels.sh [номер Issue-пульта, щоб позначити її pipeline:console]
set -euo pipefail

label() { gh label create "$1" --color "$2" --description "$3" --force; }

label 'type:brief' '5319e7' 'Бриф від PM — вхід для ba'
label 'type:story' '1d76db' 'Історія користувача з критеріями приймання'
label 'type:bug' 'd73a4a' 'Баг-репорт (qa-manual чи людина)'
label 'type:chore' 'c5def5' 'Службова задача'

label 'status:analysis' 'fef2c0' 'ba аналізує'
label 'status:ready-for-dev' 'c2e0c6' 'Готово до тестів (qa-auto)'
label 'status:in-progress' '0e8a16' 'engineer реалізує'
label 'status:in-review' 'fbca04' 'reviewer дивиться PR'
label 'status:qa' 'f9d0c4' 'qa-manual тестує preview'
label 'status:demo' 'bfd4f2' 'demo записує прохід'
label 'status:accepted' '0b5d1e' 'Прийнято людиною — можна зливати'
label 'status:changes-requested' 'e99695' 'Повернуто engineer (коло +1)'

label 'needs-pm' 'b60205' 'Потрібне рішення PM; агенти чекають'
label 'blocked' '000000' 'Зупинено: агенти не беруть задачу'
label 'limit' '6f42c1' 'Уперлися в ліміт підписки; повтор після відновлення у вікні'
label 'awaiting-acceptance' '0052cc' 'Демо готове — чекає status:accepted або changes-requested'
label 'pipeline:console' 'ededed' 'Пульт конвеєра: вікна роботи й команди'
label 'agent:running' 'c2e0c6' 'Агент запущений (ставить і знімає конвеєр)'
label 'extra-round' 'd4c5f9' 'PM дає ще одне коло «інженер ↔ QA» понад 3'
for n in 1 2 3; do label "round:$n" 'd4c5f9' "Коло «інженер ↔ QA» $n з 3"; done
for n in 0 1 2 3 4 5 6 7 8; do label "epic:$n" 'ededed' "Епік $n (#33)"; done

if [ $# -ge 1 ]; then
  gh issue edit "$1" --add-label 'pipeline:console'
  echo "Issue #$1 — пульт конвеєра"
fi
