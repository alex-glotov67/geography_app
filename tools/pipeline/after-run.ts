/*
 * Після кожного запуску агента — окремий job `after` в agents.yml, з коду main (не з гілки агента):
 * підсумок у задачі, ліміт підписки, захист від зациклення і запуск CI для гілки агента
 * (події від GITHUB_TOKEN самі CI не запускають).
 * Змінні: ROLE, NUMBER, OUTCOME (success|failure|cancelled|skipped), STATUS_BEFORE, STARTED_AT,
 * TIMEOUT_MINUTES, OUTPUT_DIR (артефакт агента: execution.json, comment.md), ARTIFACT_URL, RUN_URL.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { RUNNING_LABEL } from './dispatcher-labels.ts'
import { addLabels, comment, dispatchWorkflow, getIssue, labelNames, pullForStory, removeLabel } from './github.ts'
import { ROLE_TIMEOUT, statusOf, type Role } from './queue.ts'
import { buildMarker, detectLimit, parseExecution, type RunSummary } from './runs.ts'
import { formatKyiv } from './windows.ts'

/** Ролі, що пушать у гілку фічі — після них проганяємо CI на гілці */
const PUSHING: Role[] = ['qa-auto', 'engineer']
const CI_WORKFLOWS = ['ci.yml', 'classroom.yml']

const env = (name: string) => process.env[name] ?? ''
const outputFile = (name: string) => path.join(env('OUTPUT_DIR') || 'pipeline-output', name)

function summaryLine(role: Role, outcome: string, s: RunSummary | null): string {
  const cost = s?.costUsd != null ? `$${s.costUsd.toFixed(2)}` : 'за підпискою'
  const stats = s ? `${s.turns} ходів, ${s.minutes} хв, ${cost}` : 'підсумку немає'
  return `**${role}** — ${outcome}: ${stats}. [Лог запуску](${env('RUN_URL')})`
}

/** Чи зрушила роль задачу; інакше диспетчер запускав би її знову й знову */
function progressed(role: Role, before: string, labels: string[]): boolean {
  if (role === 'demo') return labels.includes('awaiting-acceptance')
  return statusOf(labels) !== (before || null) || labels.includes('needs-pm') || labels.includes('blocked')
}

/*
 * Запуск обірвав тайм-аут кінця вікна — не збій, задача продовжиться в наступному вікні.
 * Якщо ж агент вичерпав повний ROLE_TIMEOUT ролі, це збій (інакше горів би щовікна).
 */
function hitWindowEnd(role: Role): boolean {
  const started = Date.parse(env('STARTED_AT'))
  const timeout = Number(env('TIMEOUT_MINUTES'))
  const cutByWindow = timeout < ROLE_TIMEOUT[role]
  return cutByWindow && !Number.isNaN(started) && Date.now() - started >= (timeout - 1) * 60_000
}

function readText(file: string): string | null {
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

/** Збій запуску CI не має губити підсумок і зняття agent:running — лише примітка */
function runCiOnBranch(number: number): string | null {
  try {
    const pull = pullForStory(number)
    if (!pull) return null
    CI_WORKFLOWS.forEach((w) => dispatchWorkflow(w, pull.head.ref, {}))
    return null
  } catch (error) {
    console.error('runCiOnBranch', error)
    return 'CI на гілці не запустився — запусти «CI» і «Відкритий клас» вручну на гілці PR.'
  }
}

function outcomeNotes(role: Role, number: number, outcome: string, summary: RunSummary | null): string[] {
  const limit = detectLimit(summary?.text ?? '', new Date())
  if ((outcome !== 'success' || summary?.isError) && limit.hit) {
    addLabels(number, ['blocked', 'limit'])
    return [
      `Ліміт підписки: ставлю \`blocked\`. Повтор — після ${formatKyiv(limit.retryAt!)} (Київ) і лише у вікні роботи; до того диспетчер на паузі.`,
      buildMarker('limit', { retry: limit.retryAt!.toISOString(), role }),
    ]
  }
  if (outcome === 'failure' && hitWindowEnd(role)) return ['Не встиг до кінця вікна — продовжить у наступному вікні.']
  if (outcome === 'failure') {
    addLabels(number, ['blocked'])
    return ['Запуск упав — ставлю `blocked`. Подивись лог; зняти `blocked` = повернути в чергу.']
  }
  if (outcome === 'success' && !progressed(role, env('STATUS_BEFORE'), labelNames(getIssue(number)))) {
    addLabels(number, ['blocked'])
    return ['Роль завершилась, але статус задачі не змінився — ставлю `blocked`, щоб не запускати по колу.']
  }
  return []
}

function main(): void {
  const role = env('ROLE') as Role
  const number = Number(env('NUMBER'))
  const outcome = env('OUTCOME')
  const log = readText(outputFile('execution.json'))
  const summary = log ? parseExecution(log) : null

  const notes = outcomeNotes(role, number, outcome, summary)
  const ciNote = outcome !== 'cancelled' && PUSHING.includes(role) ? runCiOnBranch(number) : null
  if (ciNote) notes.push(ciNote)
  removeLabel(number, RUNNING_LABEL)

  const fromRole = readText(outputFile('comment.md'))?.replaceAll('{{ARTIFACT_URL}}', env('ARTIFACT_URL') || env('RUN_URL')) ?? null
  comment(number, [fromRole, [summaryLine(role, outcome, summary), ...notes].join('\n\n')].filter(Boolean).join('\n\n---\n\n'))
}

main()
