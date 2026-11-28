/*
 * Аргументи CLI ботів-учасників (#32 п. 6). Чиста функція — тестується без мережі.
 */

export type Behaviour = 'walk' | 'sit' | 'mic'

export interface BotOptions {
  /** Посилання-запрошення в кімнату */
  room: string
  count: number
  durationSeconds: number
  behaviours: Behaviour[]
}

export const MAX_BOTS = 50 // ліміт кімнати (docs/classroom/concept.md)
const BEHAVIOURS: readonly Behaviour[] = ['walk', 'sit', 'mic']

const USAGE = 'Використання: tools/bots/cli.ts --room <посилання> [--count 30] [--duration 120] [--behaviour walk,sit,mic]'

function value(argv: readonly string[], flag: string): string | undefined {
  const i = argv.indexOf(flag)
  return i >= 0 ? argv[i + 1] : undefined
}

function positiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name}: потрібне ціле число > 0. ${USAGE}`)
  return n
}

export function parseArgs(argv: readonly string[]): BotOptions {
  const room = value(argv, '--room')
  if (!room) throw new Error(`Немає --room. ${USAGE}`)
  const count = positiveInt(value(argv, '--count'), 30, '--count')
  if (count > MAX_BOTS) throw new Error(`--count: не більше ${MAX_BOTS} (ліміт кімнати)`)
  const behaviours = (value(argv, '--behaviour') ?? 'walk,sit,mic').split(',').map((b) => b.trim())
  const unknown = behaviours.filter((b) => !BEHAVIOURS.includes(b as Behaviour))
  if (unknown.length) throw new Error(`--behaviour: невідомо ${unknown.join(', ')}; є ${BEHAVIOURS.join(', ')}`)
  return { room, count, durationSeconds: positiveInt(value(argv, '--duration'), 120, '--duration'), behaviours: behaviours as Behaviour[] }
}
