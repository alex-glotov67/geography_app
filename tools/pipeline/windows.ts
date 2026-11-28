/*
 * Вікна роботи агентів (#32 п. 10, пульт #35). Стан не зберігається окремо: його щоразу
 * відтворюємо з коментарів власника в пульті — /window додає вікно, /stop обрізає поточне
 * й скасовує майбутні. Час у командах — Europe/Kyiv (з переходом на літній час).
 */

export const TZ = 'Europe/Kyiv'
const MINUTE = 60_000

export interface ConsoleComment {
  id: number
  createdAt: string
  body: string
  /** author_association з GitHub API: діє лише OWNER */
  association: string
}

export interface WorkWindow {
  /** id коментаря з /window */
  id: number
  start: Date
  end: Date
}

export type Command =
  | { kind: 'window'; start: Date; end: Date }
  | { kind: 'stop' }
  | { kind: 'status' }
  | { kind: 'error'; message: string }

const FORMAT_HELP = 'Формат: `/window 2026-11-29 09:00-13:00`, `/window today 09:00-13:00` або `/window now 30m` (час — Київ).'

/** Зсув Києва від UTC у мс у момент `at` */
function kyivOffset(at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  const local = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'))
  return local - Math.floor(at.getTime() / MINUTE) * MINUTE
}

/** Дата й час за Києвом → момент UTC */
export function kyivToUtc(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  const naive = Date.UTC(y!, m! - 1, d!, hh!, mm!)
  // Двічі: зсув у момент переходу на літній/зимовий час може відрізнятися від першої оцінки
  const first = naive - kyivOffset(new Date(naive))
  return new Date(naive - kyivOffset(new Date(first)))
}

/** YYYY-MM-DD за Києвом */
export function kyivDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
}

/** «29.11 09:00» за Києвом — для коментарів */
export function formatKyiv(at: Date): string {
  return new Intl.DateTimeFormat('uk-UA', { timeZone: TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(at)
}

const validDate = (date: string) => {
  const [y, m, d] = date.split('-').map(Number)
  const probe = new Date(Date.UTC(y!, m! - 1, d!))
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m! - 1 && probe.getUTCDate() === d
}
const validTime = (time: string) => {
  const [hh, mm] = time.split(':').map(Number)
  return hh! <= 23 && mm! <= 59
}

function parseWindow(args: string, now: Date): Command {
  const relative = /^now\s+(\d+)\s*(m|h)$/i.exec(args)
  if (relative) {
    const minutes = Number(relative[1]) * (relative[2]!.toLowerCase() === 'h' ? 60 : 1)
    if (minutes <= 0 || minutes > 24 * 60) return { kind: 'error', message: 'Тривалість — від 1 хв до 24 год.' }
    return { kind: 'window', start: now, end: new Date(now.getTime() + minutes * MINUTE) }
  }

  const absolute = /^(today|\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/i.exec(args)
  if (!absolute) return { kind: 'error', message: `Не розібрав вікно. ${FORMAT_HELP}` }
  const [, day, from, to] = absolute
  const date = day!.toLowerCase() === 'today' ? kyivDate(now) : day!
  if (!validDate(date) || !validTime(from!) || !validTime(to!)) {
    return { kind: 'error', message: `Неіснуюча дата чи час. ${FORMAT_HELP}` }
  }
  const start = kyivToUtc(date, from!)
  let end = kyivToUtc(date, to!)
  // 22:00-02:00 — нічне вікно до ранку наступного дня
  if (end <= start) end = new Date(end.getTime() + 24 * 60 * MINUTE)
  if (end <= now) return { kind: 'error', message: 'Це вікно вже минуло.' }
  return { kind: 'window', start, end }
}

/** Команда з першого рядка коментаря; null — це не команда */
export function parseCommand(body: string, now: Date): Command | null {
  const line = body.trim().split('\n')[0]!.trim()
  const match = /^\/(window|stop|status)\b\s*(.*)$/i.exec(line)
  if (!match) return null
  const name = match[1]!.toLowerCase()
  if (name === 'stop') return { kind: 'stop' }
  if (name === 'status') return { kind: 'status' }
  return parseWindow(match[2]!.trim(), now)
}

export interface ConsoleState {
  windows: WorkWindow[]
  /** Час останнього /stop */
  stoppedAt: Date | null
}

/** Вікна з команд власника, у хронологічному порядку коментарів */
export function replayCommands(comments: readonly ConsoleComment[]): ConsoleState {
  const ordered = [...comments]
    .filter((c) => c.association === 'OWNER')
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id)

  return ordered.reduce<ConsoleState>(
    (state, c) => {
      const at = new Date(c.createdAt)
      const command = parseCommand(c.body, at)
      if (command?.kind === 'window') {
        return { ...state, windows: [...state.windows, { id: c.id, start: command.start, end: command.end }] }
      }
      if (command?.kind === 'stop') {
        const windows = state.windows
          .filter((w) => w.start < at) // майбутні — скасовано
          .map((w) => (w.end > at ? { ...w, end: at } : w)) // поточне — обрізано
        return { windows, stoppedAt: at }
      }
      return state
    },
    { windows: [], stoppedAt: null },
  )
}

/** Вікно, що діє зараз; з перекриттям — те, що закінчується пізніше */
export function currentWindow(windows: readonly WorkWindow[], now: Date): WorkWindow | null {
  return windows.filter((w) => w.start <= now && now < w.end).sort((a, b) => b.end.getTime() - a.end.getTime())[0] ?? null
}
