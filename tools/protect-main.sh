#!/usr/bin/env bash
# Захист main для конвеєра агентів (docs/process.md, розділ «Запобіжники»). ЗАПУСКАЄ ЛИШЕ ВЛАСНИК.
# - мерж лише через PR із зеленими перевірками, включно з accepted-gate (status:accepted після демо);
# - обов'язкове рев'ю code owner (CODEOWNERS): PR від github-actions[bot] без твого approve не злити;
# - bypass для ролі admin (лише через PR): ти зливаєш власні PR з .github/ чи міграціями без чужого рев'ю;
# - заборона force-push і видалення main;
# - дозвіл GitHub Actions відкривати PR (потрібно engineer'у). Той самий перемикач GitHub дозволяє
#   ботові й схвалювати PR — але не власні, а схвалення code owner все одно потрібне тобі;
# - environment production: лише з гілки main (секрети prod недоступні запуску з гілки агента).
#   Обов'язкового рев'юера не ставимо: інакше щотижневий бекап за cron (backup.yml) чекав би «Approve».
#   Запустити workflow агенти не можуть узагалі — job agent не має actions: write (agents.yml).
# Повторний запуск оновлює наявні налаштування.
set -euo pipefail

NAME='main — конвеєр агентів'
ADMIN_ROLE_ID=5 # вбудована роль репозиторію «admin»
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)

ruleset=$(jq -n --arg name "$NAME" --argjson admin "$ADMIN_ROLE_ID" '{
  name: $name,
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  bypass_actors: [{ actor_id: $admin, actor_type: "RepositoryRole", bypass_mode: "pull_request" }],
  rules: [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "pull_request", parameters: {
        required_approving_review_count: 1,
        require_code_owner_review: true,
        require_last_push_approval: true,
        dismiss_stale_reviews_on_push: true,
        required_review_thread_resolution: false
    } },
    { type: "required_status_checks", parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [
          { context: "Фронт — lint, типи, тести, збірка" },
          { context: "БД, демо-зміст і e2e (локальний Supabase)" },
          { context: "Відкритий клас — перевірка" },
          { context: "accepted-gate" }
        ]
    } }
  ]
}')

existing=$(gh api "repos/$repo/rulesets" -q ".[] | select(.name == \"$NAME\") | .id")
if [ -n "$existing" ]; then
  echo "$ruleset" | gh api -X PUT "repos/$repo/rulesets/$existing" --input - > /dev/null
  echo "Ruleset оновлено (id $existing)"
else
  echo "$ruleset" | gh api -X POST "repos/$repo/rulesets" --input - > /dev/null
  echo "Ruleset створено"
fi

# engineer відкриває PR через GITHUB_TOKEN; типові права токена лишаються як були
current=$(gh api "repos/$repo/actions/permissions/workflow" -q .default_workflow_permissions)
gh api -X PUT "repos/$repo/actions/permissions/workflow" \
  -f default_workflow_permissions="$current" -F can_approve_pull_request_reviews=true > /dev/null
echo "GitHub Actions може відкривати PR (типові права токена: $current)"

# environment production: лише з main (наявні рев'юери environment, якщо ти їх ставив, лишаються)
jq -n '{ deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } }' |
  gh api -X PUT "repos/$repo/environments/production" --input - > /dev/null
if ! gh api "repos/$repo/environments/production/deployment-branch-policies" -q '.branch_policies[].name' | grep -qx main; then
  gh api "repos/$repo/environments/production/deployment-branch-policies" -f name=main -f type=branch > /dev/null
fi
echo "environment production: лише з main"
