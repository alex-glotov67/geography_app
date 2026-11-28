import { describe, expect, it } from 'vitest'
import { buildMarker, detectLimit, parseExecution, parseMarkers, roleRunName, parseRunName } from './runs.ts'

describe('detectLimit', () => {
  const now = new Date('2026-11-28T10:00:00Z')

  it('ліміт підписки з часом відновлення (epoch після «|»)', () => {
    expect(detectLimit('Claude AI usage limit reached|1795867200', now)).toEqual({ hit: true, retryAt: new Date(1795867200 * 1000) })
  })
  it('ліміт без часу — повтор через годину', () => {
    expect(detectLimit('Error: 5-hour limit reached ∙ resets 3pm', now)).toEqual({ hit: true, retryAt: new Date('2026-11-28T11:00:00Z') })
    expect(detectLimit('API Error: 429 rate_limit_error', now)).toMatchObject({ hit: true })
    expect(detectLimit('Дивись #429, там помилка 429 від GitHub', now)).toMatchObject({ hit: false })
  })
  it('інші помилки — не ліміт (overloaded — тимчасове, не підписка)', () => {
    expect(detectLimit('Error: tests failed', now)).toEqual({ hit: false, retryAt: null })
    expect(detectLimit('API Error: 529 overloaded_error', now)).toEqual({ hit: false, retryAt: null })
  })
  it('час відновлення понад 24 год (підробка у тексті) — повтор через годину', () => {
    expect(detectLimit('usage limit reached|9999999999', now).retryAt).toEqual(new Date('2026-11-28T11:00:00Z'))
  })
  it('час відновлення в минулому — повтор через годину', () => {
    expect(detectLimit('usage limit reached|1600000000', now).retryAt).toEqual(new Date('2026-11-28T11:00:00Z'))
  })
})

describe('parseExecution', () => {
  it('бере підсумковий запис result', () => {
    const log = JSON.stringify([
      { type: 'system', subtype: 'init' },
      { type: 'result', subtype: 'success', is_error: false, num_turns: 12, duration_ms: 600_000, total_cost_usd: 0.42, result: 'Готово' },
    ])
    expect(parseExecution(log)).toEqual({ turns: 12, minutes: 10, costUsd: 0.42, isError: false, text: 'Готово' })
  })
  it('зламаний чи порожній лог — null', () => {
    expect(parseExecution('')).toBeNull()
    expect(parseExecution('[{"type":"system"}]')).toBeNull()
  })
})

describe('маркери в коментарях', () => {
  it('туди й назад', () => {
    const marker = buildMarker('limit', { retry: '2026-11-28T11:00:00.000Z', role: 'engineer' })
    expect(marker).toBe('<!-- pipeline:limit retry=2026-11-28T11:00:00.000Z role=engineer -->')
    expect(parseMarkers(`Текст\n${marker}\n<!-- pipeline:window-start id=7 -->`)).toEqual([
      { kind: 'limit', fields: { retry: '2026-11-28T11:00:00.000Z', role: 'engineer' } },
      { kind: 'window-start', fields: { id: '7' } },
    ])
  })
})

describe('назва запуску', () => {
  it('роль і номер задачі туди й назад', () => {
    expect(roleRunName('qa-manual', 42)).toBe('agent: qa-manual #42')
    expect(parseRunName('agent: qa-manual #42')).toEqual({ role: 'qa-manual', number: 42 })
    expect(parseRunName('CI')).toBeNull()
  })
})
