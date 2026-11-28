/*
 * Запуски агентів: розпізнати ліміт підписки, витягти підсумок з логу claude-code-action,
 * маркери в коментарях (стан конвеєра живе в GitHub, не в окремому сховищі).
 */
import type { Role } from './queue.ts'

const HOUR = 3_600_000
/** Довше ліміт підписки не триває; більший час з тексту помилки — підробка чи сміття */
const MAX_LIMIT_WAIT = 24 * HOUR

/*
 * Текст помилки ліміту не є стабільним API: шаблони — в одному місці, з тестами. Перевіряємо лише
 * підсумок запуску, що завершився помилкою (after-run.ts). Голе «429» не ловимо — це може бути
 * номер Issue чи помилка GitHub API. 529 overloaded — тимчасове, не ліміт підписки.
 */
const LIMIT_PATTERNS = [/usage limit/i, /\blimit reached\b/i, /rate_limit_error/i]

/** Після стількох лімітів на одній задачі — needs-pm, без нових повторів */
export const MAX_LIMIT_RETRIES = 3

export interface LimitCheck {
  hit: boolean
  retryAt: Date | null
}

export function detectLimit(text: string, now: Date): LimitCheck {
  if (!LIMIT_PATTERNS.some((p) => p.test(text))) return { hit: false, retryAt: null }
  const epoch = /\|(\d{10})\b/.exec(text)
  const reset = epoch ? new Date(Number(epoch[1]) * 1000) : null
  const fallback = new Date(now.getTime() + HOUR)
  const plausible = reset && reset > now && reset.getTime() - now.getTime() <= MAX_LIMIT_WAIT
  return { hit: true, retryAt: plausible ? reset : fallback }
}

export interface RunSummary {
  turns: number
  minutes: number
  costUsd: number | null
  isError: boolean
  text: string
}

interface ResultMessage {
  type: 'result'
  is_error?: boolean
  num_turns?: number
  duration_ms?: number
  total_cost_usd?: number
  result?: string
}

/** Підсумок з execution_file дії (JSON-масив повідомлень; останній — type: result) */
export function parseExecution(json: string): RunSummary | null {
  let messages: unknown
  try {
    messages = JSON.parse(json)
  } catch {
    return null
  }
  if (!Array.isArray(messages)) return null
  const result = [...messages].reverse().find((m): m is ResultMessage => (m as { type?: string })?.type === 'result')
  if (!result) return null
  return {
    turns: result.num_turns ?? 0,
    minutes: Math.round((result.duration_ms ?? 0) / 60_000),
    costUsd: typeof result.total_cost_usd === 'number' ? result.total_cost_usd : null,
    isError: result.is_error === true,
    text: result.result ?? '',
  }
}

export interface Marker {
  kind: string
  fields: Record<string, string>
}

export const buildMarker = (kind: string, fields: Record<string, string | number>): string =>
  `<!-- pipeline:${kind}${Object.entries(fields)
    .map(([k, v]) => ` ${k}=${v}`)
    .join('')} -->`

export function parseMarkers(body: string): Marker[] {
  return [...body.matchAll(/<!-- pipeline:([a-z-]+)((?:\s+[a-z]+=\S+)*)\s*-->/g)].map((m) => ({
    kind: m[1]!,
    fields: Object.fromEntries([...m[2]!.matchAll(/([a-z]+)=(\S+)/g)].map((f) => [f[1]!, f[2]!])),
  }))
}

/** run-name запуску agents.yml — з нього диспетчер бачить, хто що робить */
export const roleRunName = (role: Role, number: number) => `agent: ${role} #${number}`

export function parseRunName(name: string): { role: Role; number: number } | null {
  const m = /^agent: ([a-z-]+) #(\d+)$/.exec(name)
  return m ? { role: m[1] as Role, number: Number(m[2]) } : null
}
