import { describe, expect, it } from 'vitest'
import { currentWindow, kyivToUtc, parseCommand, replayCommands, type ConsoleComment } from './windows.ts'

const at = (iso: string) => new Date(iso)
const owner = (id: number, createdAt: string, body: string): ConsoleComment => ({ id, createdAt, body, association: 'OWNER' })

describe('kyivToUtc', () => {
  it('зимовий час — UTC+2', () => {
    expect(kyivToUtc('2026-11-29', '09:00').toISOString()).toBe('2026-11-29T07:00:00.000Z')
  })
  it('літній час — UTC+3', () => {
    expect(kyivToUtc('2027-07-01', '09:00').toISOString()).toBe('2027-07-01T06:00:00.000Z')
  })
})

describe('parseCommand', () => {
  const now = at('2026-11-28T10:00:00Z') // 12:00 за Києвом

  it('разове вікно з датою', () => {
    expect(parseCommand('/window 2026-11-29 09:00-13:00', now)).toEqual({
      kind: 'window',
      start: at('2026-11-29T07:00:00Z'),
      end: at('2026-11-29T11:00:00Z'),
    })
  })
  it('«today» — дата за Києвом у момент коментаря', () => {
    // 23:30 UTC 28.11 — це вже 29.11 за Києвом
    const late = at('2026-11-28T23:30:00Z')
    expect(parseCommand('/window today 09:00-10:00', late)).toMatchObject({ start: at('2026-11-29T07:00:00Z') })
  })
  it('«now 30m» — від моменту коментаря', () => {
    expect(parseCommand('/window now 30m', now)).toEqual({ kind: 'window', start: now, end: at('2026-11-28T10:30:00Z') })
  })
  it('нічне вікно через північ закінчується наступного дня', () => {
    expect(parseCommand('/window 2026-11-29 22:00-02:00', now)).toMatchObject({ end: at('2026-11-30T00:00:00Z') })
  })
  it('/stop і /status — з будь-яким текстом після', () => {
    expect(parseCommand('/stop досить на сьогодні', now)).toEqual({ kind: 'stop' })
    expect(parseCommand('  /status\n', now)).toEqual({ kind: 'status' })
  })
  it('помилки формату й минулі вікна', () => {
    expect(parseCommand('/window завтра зранку', now)).toMatchObject({ kind: 'error' })
    expect(parseCommand('/window 2026-11-29 25:00-26:00', now)).toMatchObject({ kind: 'error' })
    expect(parseCommand('/window 2026-02-30 09:00-10:00', now)).toMatchObject({ kind: 'error' })
    expect(parseCommand('/window 2026-11-27 09:00-10:00', now)).toMatchObject({ kind: 'error', message: expect.stringContaining('минуло') })
    expect(parseCommand('/window now 0m', now)).toMatchObject({ kind: 'error' })
  })
  it('звичайний текст — не команда', () => {
    expect(parseCommand('Дякую, гляну /window пізніше', now)).toBeNull()
  })
})

describe('replayCommands', () => {
  it('враховує лише власника репозиторію', () => {
    const { windows } = replayCommands([
      { ...owner(1, '2026-11-28T08:00:00Z', '/window 2026-11-29 09:00-13:00'), association: 'NONE' },
      { ...owner(2, '2026-11-28T08:00:00Z', '/window 2026-11-29 09:00-13:00'), association: 'COLLABORATOR' },
    ])
    expect(windows).toEqual([])
  })

  it('/stop обрізає поточне вікно і скасовує майбутні; пізніші вікна знову діють', () => {
    const { windows, stoppedAt } = replayCommands([
      owner(1, '2026-11-28T08:00:00Z', '/window 2026-11-28 09:00-13:00'), // 07:00–11:00 UTC
      owner(2, '2026-11-28T08:00:00Z', '/window 2026-11-29 09:00-13:00'),
      owner(3, '2026-11-28T09:00:00Z', '/stop'),
      owner(4, '2026-11-28T09:30:00Z', '/window now 30m'),
    ])
    expect(windows).toEqual([
      { id: 1, start: at('2026-11-28T07:00:00Z'), end: at('2026-11-28T09:00:00Z') },
      { id: 4, start: at('2026-11-28T09:30:00Z'), end: at('2026-11-28T10:00:00Z') },
    ])
    expect(stoppedAt).toEqual(at('2026-11-28T09:00:00Z'))
  })

  it('порядок — за часом коментаря, не за порядком у масиві', () => {
    const { windows } = replayCommands([
      owner(3, '2026-11-28T09:00:00Z', '/stop'),
      owner(1, '2026-11-28T08:00:00Z', '/window 2026-11-29 09:00-13:00'),
    ])
    expect(windows).toEqual([])
  })
})

describe('currentWindow', () => {
  const windows = [
    { id: 1, start: at('2026-11-28T07:00:00Z'), end: at('2026-11-28T11:00:00Z') },
    { id: 2, start: at('2026-11-28T10:00:00Z'), end: at('2026-11-28T12:00:00Z') },
  ]
  it('поза вікнами — null; кінець вікна не входить', () => {
    expect(currentWindow(windows, at('2026-11-28T06:59:00Z'))).toBeNull()
    expect(currentWindow(windows, at('2026-11-28T12:00:00Z'))).toBeNull()
  })
  it('з перекриттям — те, що закінчується пізніше', () => {
    expect(currentWindow(windows, at('2026-11-28T10:30:00Z'))?.id).toBe(2)
  })
})
