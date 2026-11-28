import { describe, expect, it } from 'vitest'
import { parseArgs } from './args.ts'

describe('parseArgs', () => {
  it('за замовчуванням — цільовий сценарій CI: 30 ботів, 2 хв, усі дії', () => {
    expect(parseArgs(['--room', 'invite-link'])).toEqual({ room: 'invite-link', count: 30, durationSeconds: 120, behaviours: ['walk', 'sit', 'mic'] })
  })
  it('явні значення', () => {
    expect(parseArgs(['--room', 'r', '--count', '5', '--duration', '30', '--behaviour', 'sit'])).toMatchObject({ count: 5, durationSeconds: 30, behaviours: ['sit'] })
  })
  it('помилки: без кімнати, понад 50, невідома дія, нечисло', () => {
    expect(() => parseArgs([])).toThrow('--room')
    expect(() => parseArgs(['--room', 'r', '--count', '51'])).toThrow('50')
    expect(() => parseArgs(['--room', 'r', '--behaviour', 'dance'])).toThrow('dance')
    expect(() => parseArgs(['--room', 'r', '--duration', 'abc'])).toThrow('--duration')
  })
})
