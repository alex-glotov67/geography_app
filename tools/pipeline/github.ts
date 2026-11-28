/*
 * Тонка обгортка над `gh api` для скриптів конвеєра. Токен — GH_TOKEN із workflow,
 * репозиторій — GITHUB_REPOSITORY (без зашитих імен).
 */
import { execFileSync } from 'node:child_process'
import { parseRunName } from './runs.ts'
import type { Role } from './queue.ts'

export const AGENTS_WORKFLOW = 'agents.yml'
export const CONSOLE_LABEL = 'pipeline:console'
const UNFINISHED = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending'])

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Немає змінної середовища ${name}`)
  return value
}

export const repo = () => requireEnv('GITHUB_REPOSITORY')

function gh(args: string[], input?: string): string {
  return execFileSync('gh', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 })
}

export function api<T>(path: string, method = 'GET', body?: unknown): T {
  const args = ['api', '-X', method, `repos/${repo()}${path ? `/${path}` : ''}`]
  const out = body === undefined ? gh(args) : gh([...args, '--input', '-'], JSON.stringify(body))
  return (out.trim() ? JSON.parse(out) : null) as T
}

/** Усі сторінки списку */
export function paginate<T>(path: string): T[] {
  const out = gh(['api', '--paginate', '--slurp', `repos/${repo()}/${path}`])
  return (JSON.parse(out) as T[][]).flat()
}

export interface Issue {
  number: number
  title: string
  updated_at: string
  locked: boolean
  user: { login: string } | null
  labels: { name: string }[]
  pull_request?: unknown
}

export const labelNames = (issue: Pick<Issue, 'labels'>) => issue.labels.map((l) => l.name)

export function openIssues(label: string): Issue[] {
  return paginate<Issue>(`issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`).filter((i) => !i.pull_request)
}

export const getIssue = (n: number) => api<Issue>(`issues/${n}`)

export interface Comment {
  id: number
  body: string
  created_at: string
  author_association: string
  user: { login: string } | null
}

export const BOT = 'github-actions[bot]'

/** Коментар від workflow цього репозиторію — лише такі маркери (ліміт, вікна) мають силу */
export const byBot = (c: Pick<Comment, 'user'>) => c.user?.login === BOT

export const issueComments = (n: number) => paginate<Comment>(`issues/${n}/comments?per_page=100`)

export const comment = (n: number, body: string) => api(`issues/${n}/comments`, 'POST', { body })

export const addLabels = (n: number, labels: string[]) => api(`issues/${n}/labels`, 'POST', { labels })

export function removeLabel(n: number, label: string): void {
  try {
    api(`issues/${n}/labels/${encodeURIComponent(label)}`, 'DELETE')
  } catch {
    // мітки вже немає — нічого робити
  }
}

export interface Run {
  id: number
  name: string
  display_title: string
  status: string
  conclusion: string | null
  created_at: string
  run_started_at: string
  updated_at: string
  html_url: string
}

export function agentRuns(perPage = 100): Run[] {
  return api<{ workflow_runs: Run[] }>(`actions/workflows/${AGENTS_WORKFLOW}/runs?per_page=${perPage}`).workflow_runs
}

/** Незавершені запуски агентів: номер задачі → запуск */
export function runningAgents(runs: readonly Run[]): { number: number; role: Role; run: Run }[] {
  return runs.flatMap((run) => {
    const parsed = UNFINISHED.has(run.status) ? parseRunName(run.display_title) : null
    return parsed ? [{ ...parsed, run }] : []
  })
}

/** Тривалості (хв) успішних запусків ролі — для оцінки «чи встигне до кінця вікна» */
export function roleDurations(runs: readonly Run[], role: Role, limit = 10): number[] {
  return runs
    .filter((r) => r.conclusion === 'success' && parseRunName(r.display_title)?.role === role)
    .slice(0, limit)
    .map((r) => (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 60_000)
}

export function dispatchWorkflow(workflow: string, ref: string, inputs: Record<string, string>): void {
  api(`actions/workflows/${workflow}/dispatches`, 'POST', { ref, inputs })
}

/** Скасувати запуск; уже завершений (409) — не помилка */
export function cancelRun(id: number): boolean {
  try {
    api(`actions/runs/${id}/cancel`, 'POST')
    return true
  } catch {
    return false
  }
}

/** Закрити розмову: коментувати можуть лише співавтори (захист від prompt injection у публічному репо) */
export function lockConversation(n: number): void {
  api(`issues/${n}/lock`, 'PUT', {})
}

export interface Pull {
  number: number
  locked: boolean
  user: { login: string } | null
  head: { ref: string; sha: string; repo: { full_name: string } | null }
  labels: { name: string }[]
}

/** PR задачі: гілка feat/<n>-<slug> у цьому репозиторії, відкрита engineer'ом (не fork-PR стороннього) */
export function pullForStory(n: number): Pull | null {
  return (
    paginate<Pull>('pulls?state=open&per_page=100').find(
      (p) => p.head.ref.startsWith(`feat/${n}-`) && p.head.repo?.full_name === repo() && p.user?.login === BOT,
    ) ?? null
  )
}

interface CheckRun {
  name: string
  status: string
  conclusion: string | null
}

export type ChecksState = 'green' | 'pending' | 'red'

const PASSED = ['success', 'skipped', 'neutral']

/** Стан CI коміту (accepted-gate чекає людину — не враховуємо) */
export function checksState(sha: string): ChecksState {
  const runs = paginate<{ check_runs: CheckRun[] }>(`commits/${sha}/check-runs?per_page=100`)
    .flatMap((page) => page.check_runs)
    .filter((c) => c.name !== 'accepted-gate')
  if (!runs.length || runs.some((c) => c.status !== 'completed')) return 'pending'
  return runs.every((c) => PASSED.includes(c.conclusion ?? '')) ? 'green' : 'red'
}

export interface IssueEvent {
  event: string
  created_at: string
  label?: { name: string }
  actor: { login: string } | null
}

export const issueEvents = (n: number) => paginate<IssueEvent>(`issues/${n}/events?per_page=100`)

export const labeledEvents = (events: readonly IssueEvent[], label: string) =>
  events.filter((e) => e.event === 'labeled' && e.label?.name === label)

function hasWritePermission(login: string): boolean {
  try {
    const { permission } = api<{ permission: string }>(`collaborators/${encodeURIComponent(login)}/permission`)
    return ['admin', 'maintain', 'write'].includes(permission)
  } catch {
    return false // не співавтор
  }
}
const permissions = new Map<string, boolean>()

/** Право write+ у репозиторії; github-actions[bot] — це workflow цього ж репозиторію */
export function canWrite(login: string): boolean {
  // Власник — без запиту: API прав співавторів може бути недоступне токену з мінімальними правами
  if (login === BOT || login === process.env.GITHUB_REPOSITORY_OWNER) return true
  if (!permissions.has(login)) {
    permissions.set(login, hasWritePermission(login))
  }
  return permissions.get(login)!
}

export const defaultBranch = () => api<{ default_branch: string }>('').default_branch
