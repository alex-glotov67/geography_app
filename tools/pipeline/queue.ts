/*
 * Черга диспетчера: яка роль бере задачу, у якому порядку і чи встигне до кінця вікна (#32 п. 4, 10).
 * Чиста логіка — дані з GitHub приносить dispatcher.ts.
 */

export type Role = 'ba' | 'qa-auto' | 'engineer' | 'reviewer' | 'qa-manual' | 'demo'

export interface QueueItem {
  number: number
  labels: string[]
  updatedAt: string
  /** Скільки разів задачу повертали в changes-requested (події labeled) — коло «інженер ↔ QA» */
  rounds?: number
  /** Додаткові кола, які дав PM міткою extra-round */
  extraRounds?: number
}

export type Decision =
  | { kind: 'dispatch'; item: QueueItem; role: Role; timeoutMinutes: number; round: number | null }
  | { kind: 'escalate'; item: QueueItem; reason: string }

export interface DispatchContext {
  now: Date
  windowEnd: Date
  /** Номери задач, для яких агент уже працює */
  running: readonly number[]
  maxParallel: number
  /** Оцінка тривалості запуску ролі, хв */
  estimate: (role: Role) => number
  /** Передумова ролі (напр., reviewer — лише із зеленим CI) */
  ready: (item: QueueItem, role: Role) => boolean
}

export const MAX_PARALLEL = 2
export const MAX_ROUNDS = 3
export const DEFAULT_ESTIMATE_MINUTES = 30
const MIN_ESTIMATE_MINUTES = 5
/*
 * Допуск «чи встигне»: tick стартує на хвилину-дві пізніше за початок вікна (/window now 30m),
 * а cron запізнюється. Без допуску 30-хвилинне вікно з оцінкою 30 хв не запустило б нічого.
 */
export const WINDOW_GRACE_MINUTES = 5
/** Підготовка job'а до старту агента (npm ci, браузери) — не входить у тайм-аут агента */
export const PREP_MINUTES = 5

/** Верхня межа тривалості запуску ролі, хв (job timeout) */
export const ROLE_TIMEOUT: Record<Role, number> = {
  ba: 30,
  'qa-auto': 60,
  engineer: 90,
  reviewer: 40,
  'qa-manual': 60,
  demo: 40,
}

/** Ближче до демо — вище (менше число) */
const RANK: Record<string, number> = {
  demo: 0,
  qa: 1,
  'in-review': 2,
  'in-progress': 3,
  'changes-requested': 3,
  'ready-for-dev': 4,
  analysis: 5,
}

const STORY_ROLE: Record<string, Role> = {
  analysis: 'ba',
  'ready-for-dev': 'qa-auto',
  'in-progress': 'engineer',
  'changes-requested': 'engineer',
  'in-review': 'reviewer',
  qa: 'qa-manual',
  demo: 'demo',
}

const HOLD_LABELS = ['blocked', 'needs-pm']

export const statusOf = (labels: readonly string[]): string | null =>
  labels.find((l) => l.startsWith('status:'))?.slice('status:'.length) ?? null

export function roleFor(item: QueueItem): Role | null {
  if (item.labels.some((l) => HOLD_LABELS.includes(l))) return null
  const status = statusOf(item.labels)
  if (item.labels.includes('type:brief')) return status === null || status === 'analysis' ? 'ba' : null
  if (!item.labels.includes('type:story') || status === null) return null
  // Після демо задача чекає на людину: status:accepted або changes-requested
  if (status === 'demo' && item.labels.includes('awaiting-acceptance')) return null
  return STORY_ROLE[status] ?? null
}

const rankOf = (item: QueueItem) => RANK[statusOf(item.labels) ?? 'analysis'] ?? RANK.analysis!

const byPriority = (a: QueueItem, b: QueueItem) => rankOf(a) - rankOf(b) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt)

export function planDispatch(items: readonly QueueItem[], ctx: DispatchContext): Decision[] {
  const minutesLeft = (ctx.windowEnd.getTime() - ctx.now.getTime()) / 60_000
  let free = ctx.maxParallel - ctx.running.length
  const decisions: Decision[] = []

  for (const item of [...items].sort(byPriority)) {
    const role = roleFor(item)
    if (!role || ctx.running.includes(item.number)) continue

    const reworking = statusOf(item.labels) === 'changes-requested'
    const round = reworking ? Math.max(1, item.rounds ?? 1) : null
    const allowed = MAX_ROUNDS + (item.extraRounds ?? 0)
    if (round !== null && round > allowed) {
      decisions.push({ kind: 'escalate', item, reason: `Ліміт кіл «інженер ↔ QA» (${allowed}) вичерпано.` })
      continue
    }

    if (free <= 0 || ctx.estimate(role) > minutesLeft + WINDOW_GRACE_MINUTES || !ctx.ready(item, role)) continue
    const timeoutMinutes = Math.floor(Math.min(ROLE_TIMEOUT[role], minutesLeft - PREP_MINUTES))
    if (timeoutMinutes < MIN_ESTIMATE_MINUTES) continue
    decisions.push({ kind: 'dispatch', item, role, timeoutMinutes, round })
    free -= 1
  }
  return decisions
}

/** Медіана тривалостей останніх успішних запусків ролі, хв */
export function estimateMinutes(durations: readonly number[]): number {
  if (!durations.length) return DEFAULT_ESTIMATE_MINUTES
  const sorted = [...durations].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  return Math.max(MIN_ESTIMATE_MINUTES, median)
}
