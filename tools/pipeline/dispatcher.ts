/*
 * Диспетчер конвеєра (#32 п. 10, пульт #35). Запуск: `tsx tools/pipeline/dispatcher.ts tick`
 * (cron, події, workflow_dispatch) або `... command <comment-id>` (коментар власника в пульті).
 * Поза вікном нічого не запускає: мітки й PR лише лежать у черзі до наступного вікна.
 * Працює завжди з коду main (pipeline.yml), а не з гілок агентів.
 */
import {
  addLabels,
  agentRuns,
  AGENTS_WORKFLOW,
  BOT,
  byBot,
  cancelRun,
  canWrite,
  checksState,
  comment,
  CONSOLE_LABEL,
  defaultBranch,
  dispatchWorkflow,
  getIssue,
  issueComments,
  issueEvents,
  labeledEvents,
  labelNames,
  lockConversation,
  openIssues,
  pullForStory,
  removeLabel,
  roleDurations,
  runningAgents,
  type Comment,
  type IssueEvent,
  type Run,
} from './github.ts'
import { estimateMinutes, MAX_PARALLEL, planDispatch, roleFor, statusOf, type QueueItem, type Role } from './queue.ts'
import { buildMarker, MAX_LIMIT_RETRIES, parseMarkers, parseRunName } from './runs.ts'
import { currentWindow, formatKyiv, parseCommand, replayCommands, type WorkWindow } from './windows.ts'

import { RUNNING_LABEL } from './dispatcher-labels.ts'

// RUNNING_LABEL: поки запуск ще не з'явився в API, другий tick задачу не дублює
/** Мітка старша за це — запуск зник (скасовано до старту): задача знову вільна */
const RUNNING_STALE_MINUTES = 150
const EXTRA_ROUND_LABEL = 'extra-round'
const PIPELINE_WORKFLOW = 'pipeline.yml'
/** Статуси, на яких зелений CI — передумова; червоний CI повертає задачу engineer'у */
const NEEDS_GREEN_CI = new Set(['in-review', 'qa', 'demo'])

const minutesSince = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / 60_000

function findConsole(): number {
  const found = openIssues(CONSOLE_LABEL)
  if (found.length !== 1) throw new Error(`Має бути рівно одна відкрита Issue з міткою ${CONSOLE_LABEL}, знайдено ${found.length}`)
  return found[0]!.number
}

const toConsoleComments = (comments: readonly Comment[]) =>
  comments.map((c) => ({ id: c.id, createdAt: c.created_at, body: c.body, association: c.author_association }))

/*
 * Публічний репозиторій: задачу беремо, лише якщо її мітки type:* і status:* поставив хтось
 * з правом write (або workflow цього репозиторію). Issue від стороннього з автоміткою шаблону
 * чекає, доки власник сам не поставить мітку.
 */
function trusted(author: string | undefined, labels: readonly string[], events: readonly IssueEvent[]): boolean {
  return labels
    .filter((l) => l.startsWith('type:') || l.startsWith('status:'))
    .every((l) => {
      const actor = labeledEvents(events, l).pop()?.actor?.login
      if (actor === undefined || !canWrite(actor)) return false
      // Тип від бота — лише на задачах, які створив сам конвеєр (ba). Інакше агент під prompt
      // injection міг би «усиновити» Issue стороннього: тип чужої задачі ставить лише людина.
      return !(l.startsWith('type:') && actor === BOT && author !== BOT)
    })
}

interface Candidate {
  item: QueueItem
  events: IssueEvent[]
}

function candidates(): Candidate[] {
  const issues = new Map([...openIssues('type:brief'), ...openIssues('type:story')].map((i) => [i.number, i]))
  return [...issues.values()].flatMap((issue) => {
    const base: QueueItem = { number: issue.number, labels: labelNames(issue), updatedAt: issue.updated_at }
    if (!roleFor(base)) return []
    const events = issueEvents(issue.number)
    if (!trusted(issue.user?.login, base.labels, events)) return []
    // Коло = скільки разів задачу повертали в changes-requested, а не скільки разів запускали
    const item: QueueItem = {
      ...base,
      rounds: labeledEvents(events, 'status:changes-requested').length,
      extraRounds: labeledEvents(events, EXTRA_ROUND_LABEL).length,
    }
    return [{ item, events }]
  })
}

/** Задачі, для яких агент уже працює або щойно запущений */
function busyNumbers(runs: readonly Run[], list: readonly Candidate[], now: Date): number[] {
  const fromRuns = runningAgents(runs).map((r) => r.number)
  const fromLabels = list
    .filter(({ item, events }) => {
      const at = labeledEvents(events, RUNNING_LABEL).pop()?.created_at
      return item.labels.includes(RUNNING_LABEL) && at !== undefined && minutesSince(at, now) < RUNNING_STALE_MINUTES
    })
    .map(({ item }) => item.number)
  return [...new Set([...fromRuns, ...fromLabels])]
}

/** Передумови reviewer / qa-manual / demo: PR є і CI зелений — перевіряє код, не агент */
function ready(item: QueueItem, role: Role): boolean {
  if (!['reviewer', 'qa-manual', 'demo'].includes(role)) return true
  const pull = pullForStory(item.number)
  return pull !== null && checksState(pull.head.sha) === 'green'
}

/** Червоний CI на PR задачі, що чекає рев'ю / QA / демо, — назад engineer'у з поясненням */
function bounceRedCi(list: readonly Candidate[]): void {
  for (const { item } of list) {
    if (!NEEDS_GREEN_CI.has(statusOf(item.labels) ?? '')) continue
    const pull = pullForStory(item.number)
    if (!pull || checksState(pull.head.sha) !== 'red') continue
    removeLabel(item.number, `status:${statusOf(item.labels)}`)
    addLabels(item.number, ['status:changes-requested'])
    comment(item.number, `CI PR #${pull.number} червоний (коміт \`${pull.head.sha.slice(0, 7)}\`) — повертаю engineer'у.`)
  }
}

const limitMarkers = (n: number) =>
  issueComments(n)
    .filter(byBot)
    .flatMap((c) => parseMarkers(c.body))
    .filter((m) => m.kind === 'limit')

/** Найпізніший ще не настав час відновлення ліміту — поки він є, диспетчер на паузі */
function activeLimitUntil(now: Date): Date | null {
  const pending = openIssues('limit')
    .map((i) => Date.parse(limitMarkers(i.number).pop()?.fields.retry ?? ''))
    .filter((t) => !Number.isNaN(t) && t > now.getTime())
  return pending.length ? new Date(Math.max(...pending)) : null
}

/** Ліміт минув — повертаємо задачу в чергу; після MAX_LIMIT_RETRIES лімітів — needs-pm */
function releaseLimits(now: Date): void {
  for (const issue of openIssues('limit')) {
    const markers = limitMarkers(issue.number)
    const retry = Date.parse(markers.at(-1)?.fields.retry ?? '')
    if (Number.isNaN(retry) || retry > now.getTime()) continue
    removeLabel(issue.number, 'limit')
    if (markers.length >= MAX_LIMIT_RETRIES) {
      addLabels(issue.number, ['needs-pm'])
      comment(issue.number, `Ліміт підписки вже ${markers.length} рази — більше не повторюю. Ставлю \`needs-pm\`; ще спроба — зняти \`needs-pm\` і \`blocked\`.`)
      continue
    }
    // blocked, який поставила людина, не чіпаємо
    if (labeledEvents(issueEvents(issue.number), 'blocked').pop()?.actor?.login === BOT) removeLabel(issue.number, 'blocked')
    comment(issue.number, 'Ліміт підписки мав відновитися — повертаю задачу в чергу.')
  }
}

/** Розмову задачі й PR закрито для сторонніх: агенти читають коментарі, репозиторій публічний */
function lockThread(n: number): void {
  const issue = getIssue(n)
  if (!issue.locked) lockConversation(n)
  const pull = pullForStory(n)
  if (pull && !pull.locked) lockConversation(pull.number)
}

/** Перед новим колом engineer'а прийняття демо скасовується */
function resetAcceptance(n: number): void {
  removeLabel(n, 'awaiting-acceptance')
  const pull = pullForStory(n)
  if (pull && pull.labels.some((l) => l.name === 'status:accepted')) removeLabel(pull.number, 'status:accepted')
}

function startRun(item: QueueItem, role: Role, timeoutMinutes: number, round: number | null, ref: string): void {
  lockThread(item.number)
  if (round !== null) {
    item.labels.filter((l) => l.startsWith('round:')).forEach((l) => removeLabel(item.number, l))
    addLabels(item.number, [`round:${round}`])
  }
  if (role === 'engineer') resetAcceptance(item.number)
  if (item.labels.includes(EXTRA_ROUND_LABEL)) removeLabel(item.number, EXTRA_ROUND_LABEL)
  addLabels(item.number, [RUNNING_LABEL])
  dispatchWorkflow(AGENTS_WORKFLOW, ref, { role, number: String(item.number), timeout_minutes: String(timeoutMinutes) })
}

function dispatchQueue(window: WorkWindow, now: Date, runs: readonly Run[]): string[] {
  const list = candidates()
  const decisions = planDispatch(
    list.map((c) => c.item),
    {
      now,
      windowEnd: window.end,
      running: busyNumbers(runs, list, now),
      maxParallel: MAX_PARALLEL,
      estimate: (role) => estimateMinutes(roleDurations(runs, role)),
      ready,
    },
  )
  const ref = defaultBranch()
  return decisions.map((d) => {
    if (d.kind === 'escalate') {
      addLabels(d.item.number, ['needs-pm'])
      comment(
        d.item.number,
        `${d.reason} Ставлю \`needs-pm\` і зупиняю запуски. Дати ще одне коло — мітка \`${EXTRA_ROUND_LABEL}\` і зняти \`needs-pm\`.`,
      )
      return `#${d.item.number} → needs-pm`
    }
    startRun(d.item, d.role, d.timeoutMinutes, d.round, ref)
    return `#${d.item.number} → ${d.role}${d.round ? ` (коло ${d.round})` : ''}`
  })
}

function runsBetween(runs: readonly Run[], from: Date, to: Date): Run[] {
  return runs.filter((r) => parseRunName(r.display_title) && Date.parse(r.created_at) >= from.getTime() && Date.parse(r.created_at) < to.getTime())
}

function windowSummary(w: WorkWindow, runs: readonly Run[]): string {
  const done = runsBetween(runs, w.start, w.end)
  const lines = done.map((r) => `- ${r.display_title} — ${r.conclusion ?? r.status} ([запуск](${r.html_url}))`)
  const waiting = candidates().map((c) => `#${c.item.number}`)
  const limited = openIssues('limit').map((i) => `#${i.number}`)
  return [
    `### Вікно ${formatKyiv(w.start)}–${formatKyiv(w.end)} завершено`,
    '',
    done.length ? `**Запуски (${done.length}):**\n${lines.join('\n')}` : 'Запусків не було.',
    '',
    `**Чекає в черзі:** ${waiting.length ? waiting.join(', ') : 'нічого'}`,
    `**Ліміт підписки:** ${limited.length ? `так — ${limited.join(', ')}` : 'не впирались'}`,
    buildMarker('window-end', { id: w.id }),
  ].join('\n')
}

/** Журнал у пульті: початок і кінець кожного вікна (без дублів — за маркерами бота) */
function logWindows(consoleNo: number, comments: readonly Comment[], windows: readonly WorkWindow[], now: Date, runs: readonly Run[]): void {
  const markers = comments.filter(byBot).flatMap((c) => parseMarkers(c.body))
  const has = (kind: string, id: number) => markers.some((m) => m.kind === kind && m.fields.id === String(id))
  for (const w of windows) {
    if (!has('window-start', w.id) && w.start <= now && now < w.end) {
      comment(consoleNo, `Вікно відкрито: ${formatKyiv(w.start)}–${formatKyiv(w.end)} (Київ).\n${buildMarker('window-start', { id: w.id })}`)
    }
    // Підсумок — і для вікна, що повністю випало між тіками
    if (w.end <= now && !has('window-end', w.id)) comment(consoleNo, windowSummary(w, runs))
  }
}

/** Ідемпотентний /stop: запуски, створені до останнього /stop, скасовуються з кожним тіком */
function enforceStop(stoppedAt: Date | null, runs: readonly Run[]): void {
  if (!stoppedAt) return
  runningAgents(runs)
    .filter((r) => Date.parse(r.run.created_at) < stoppedAt.getTime())
    .forEach((r) => cancelRun(r.run.id))
}

export function tick(now = new Date()): void {
  const consoleNo = findConsole()
  const comments = issueComments(consoleNo)
  const { windows, stoppedAt } = replayCommands(toConsoleComments(comments))
  const runs = agentRuns()
  enforceStop(stoppedAt, runs)
  logWindows(consoleNo, comments, windows, now, runs)

  const window = currentWindow(windows, now)
  if (!window) {
    console.info('Поза вікном — нічого не запускаю.')
    return
  }
  releaseLimits(now)
  const pausedUntil = activeLimitUntil(now)
  if (pausedUntil) {
    console.info(`Ліміт підписки — пауза до ${formatKyiv(pausedUntil)} (Київ).`)
    return
  }
  bounceRedCi(candidates())
  const started = dispatchQueue(window, now, runs)
  console.info(started.length ? `Запущено: ${started.join('; ')}` : 'Черга порожня або нічого не встигне до кінця вікна.')
}

function statusReport(windows: readonly WorkWindow[], now: Date): string {
  const runs = agentRuns()
  const current = currentWindow(windows, now)
  const upcoming = windows.filter((w) => w.start > now).map((w) => `${formatKyiv(w.start)}–${formatKyiv(w.end)}`)
  const running = runningAgents(runs).map((r) => `- [${r.run.display_title}](${r.run.html_url})`)
  const queue = candidates().map((c) => `#${c.item.number} → ${roleFor(c.item)}`)
  const pausedUntil = activeLimitUntil(now)
  const limited = openIssues('limit').map((i) => `#${i.number}`)
  return [
    `**Вікно зараз:** ${current ? `${formatKyiv(current.start)}–${formatKyiv(current.end)}` : 'немає'}`,
    `**Наступні вікна:** ${upcoming.length ? upcoming.join(', ') : 'немає'}`,
    `**У роботі:**${running.length ? `\n${running.join('\n')}` : ' нічого'}`,
    `**Черга:** ${queue.length ? queue.join(', ') : 'порожня'}`,
    `**Ліміт підписки:** ${limited.length ? `${limited.join(', ')}${pausedUntil ? `; пауза до ${formatKyiv(pausedUntil)}` : ''}` : 'не впирались'}`,
  ].join('\n')
}

function stopAll(): number {
  return runningAgents(agentRuns()).filter((r) => cancelRun(r.run.id)).length
}

export function command(commentId: number, now = new Date()): void {
  const consoleNo = findConsole()
  const comments = issueComments(consoleNo)
  const target = comments.find((c) => c.id === commentId)
  // Команди — лише від власника репозиторію (#35); решту мовчки ігноруємо
  if (!target || target.author_association !== 'OWNER') return
  const parsed = parseCommand(target.body, new Date(target.created_at))
  if (!parsed) return
  const { windows } = replayCommands(toConsoleComments(comments))

  if (parsed.kind === 'error') comment(consoleNo, `Команду не прийнято: ${parsed.message}`)
  if (parsed.kind === 'status') comment(consoleNo, statusReport(windows, now))
  if (parsed.kind === 'stop') {
    const cancelled = stopAll()
    comment(consoleNo, `Зупинено. Скасовано запусків: ${cancelled}. Поточне вікно закрито, майбутні скасовано.`)
  }
  if (parsed.kind === 'window') {
    comment(consoleNo, `Вікно прийнято: ${formatKyiv(parsed.start)}–${formatKyiv(parsed.end)} (Київ).`)
  }
  // Тик одразу (вікно вже почалося / підсумок після /stop), але окремим запуском у групі pipeline-tick:
  // виклик tick() тут ішов би паралельно з cron-тіком і міг би запустити задачу двічі
  if (parsed.kind === 'stop' || parsed.kind === 'window') dispatchWorkflow(PIPELINE_WORKFLOW, defaultBranch(), {})
}

const [mode, arg] = process.argv.slice(2)
if (mode === 'tick') tick()
else if (mode === 'command' && arg) command(Number(arg))
else if (mode) throw new Error('Використання: dispatcher.ts tick | command <comment-id>')
