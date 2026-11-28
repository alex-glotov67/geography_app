import { describe, expect, it } from 'vitest'
import { estimateMinutes, planDispatch, roleFor, type QueueItem } from './queue.ts'

const now = new Date('2026-11-28T10:00:00Z')
const windowEnd = new Date('2026-11-28T12:00:00Z')

const story = (number: number, status: string, extra: string[] = [], updatedAt = '2026-11-28T09:00:00Z'): QueueItem => ({
  number,
  labels: ['type:story', `status:${status}`, ...extra],
  updatedAt,
})

const ctx = (overrides: Partial<Parameters<typeof planDispatch>[1]> = {}) => ({
  now,
  windowEnd,
  running: [] as number[],
  maxParallel: 2,
  estimate: () => 30,
  ready: () => true,
  ...overrides,
})

describe('roleFor', () => {
  it('статус → роль', () => {
    expect(roleFor({ number: 1, labels: ['type:brief'], updatedAt: '' })).toBe('ba')
    expect(roleFor({ number: 1, labels: ['type:brief', 'status:analysis'], updatedAt: '' })).toBe('ba')
    expect(roleFor({ number: 1, labels: ['type:brief', 'status:in-progress'], updatedAt: '' })).toBeNull()
    expect(roleFor(story(1, 'analysis'))).toBe('ba')
    expect(roleFor(story(1, 'ready-for-dev'))).toBe('qa-auto')
    expect(roleFor(story(1, 'in-progress'))).toBe('engineer')
    expect(roleFor(story(1, 'changes-requested'))).toBe('engineer')
    expect(roleFor(story(1, 'in-review'))).toBe('reviewer')
    expect(roleFor(story(1, 'qa'))).toBe('qa-manual')
    expect(roleFor(story(1, 'demo'))).toBe('demo')
  })
  it('людські стани й стоп-мітки агентів не запускають', () => {
    expect(roleFor(story(1, 'accepted'))).toBeNull()
    expect(roleFor(story(1, 'demo', ['awaiting-acceptance']))).toBeNull()
    expect(roleFor(story(1, 'in-progress', ['blocked']))).toBeNull()
    expect(roleFor(story(1, 'analysis', ['needs-pm']))).toBeNull()
    expect(roleFor({ number: 1, labels: ['type:bug', 'status:in-progress'], updatedAt: '' })).toBeNull()
  })
})

describe('planDispatch', () => {
  it('пріоритет: ближче до демо — вище; однаковий статус — старші першими', () => {
    const items = [
      story(1, 'analysis'),
      story(2, 'in-progress', [], '2026-11-28T09:30:00Z'),
      story(3, 'demo'),
      story(4, 'in-progress', [], '2026-11-28T08:00:00Z'),
      story(5, 'qa'),
    ]
    const plan = planDispatch(items, ctx({ maxParallel: 5 }))
    expect(plan.filter((p) => p.kind === 'dispatch').map((p) => p.item.number)).toEqual([3, 5, 4, 2, 1])
  })

  it('не більше 2 одночасно, з урахуванням уже запущених; задачу в роботі не дублює', () => {
    const items = [story(1, 'qa'), story(2, 'qa'), story(3, 'qa')]
    const plan = planDispatch(items, ctx({ running: [1] }))
    expect(plan).toEqual([{ kind: 'dispatch', item: items[1], role: 'qa-manual', timeoutMinutes: 60, round: null }])
  })

  it('не стартує, якщо не встигне до кінця вікна (з допуском 5 хв); тайм-аут — залишок вікна мінус підготовка', () => {
    const late = ctx({ now: new Date('2026-11-28T11:36:00Z') }) // 24 хв + 5 допуску < 30
    expect(planDispatch([story(1, 'qa')], late)).toEqual([])
    const ok = ctx({ now: new Date('2026-11-28T11:25:00Z') }) // 35 хв
    expect(planDispatch([story(1, 'qa')], ok)).toMatchObject([{ kind: 'dispatch', timeoutMinutes: 30 }])
  })

  it('/window now 30m: tick на хвилину пізніше все одно запускає першу роль', () => {
    const fresh = ctx({ now: new Date('2026-11-28T11:31:00Z'), windowEnd: new Date('2026-11-28T12:00:00Z') })
    expect(planDispatch([{ number: 1, labels: ['type:brief', 'status:analysis'], updatedAt: '' }], fresh)).toMatchObject([
      { kind: 'dispatch', role: 'ba', timeoutMinutes: 24 },
    ])
  })

  it('не готове (CI ще не зелений) — пропускає, слот не займає', () => {
    const items = [story(1, 'in-review'), story(2, 'qa')]
    const plan = planDispatch(items, ctx({ maxParallel: 1, ready: (item) => item.number !== 1 }))
    expect(plan.map((p) => p.item.number)).toEqual([2])
  })

  it('коло = скільки разів задачу повертали (не скільки разів запускали); після 3 — needs-pm без запуску', () => {
    const back = (rounds: number, extraRounds = 0) => ({ ...story(1, 'changes-requested'), rounds, extraRounds })
    expect(planDispatch([back(1)], ctx())).toMatchObject([{ kind: 'dispatch', role: 'engineer', round: 1 }])
    expect(planDispatch([back(3)], ctx())).toMatchObject([{ kind: 'dispatch', round: 3 }])
    // PM дав ще одне коло міткою extra-round
    expect(planDispatch([back(4, 1)], ctx())).toMatchObject([{ kind: 'dispatch', round: 4 }])
    // Ескалація не займає слот: qa з єдиним слотом усе одно стартує
    expect(planDispatch([back(4), story(2, 'qa')], ctx({ maxParallel: 1 }))).toEqual([
      expect.objectContaining({ kind: 'dispatch', item: expect.objectContaining({ number: 2 }) }),
      { kind: 'escalate', item: expect.objectContaining({ number: 1 }), reason: expect.stringContaining('3') },
    ])
  })

  it('in-progress не рахує коло', () => {
    expect(planDispatch([{ ...story(1, 'in-progress'), rounds: 5 }], ctx())).toMatchObject([{ kind: 'dispatch', round: null }])
  })
})

describe('estimateMinutes', () => {
  it('медіана останніх успішних запусків ролі, за замовчуванням 30', () => {
    expect(estimateMinutes([])).toBe(30)
    expect(estimateMinutes([10, 50, 20])).toBe(20)
    expect(estimateMinutes([10, 20])).toBe(15)
    expect(estimateMinutes([0.2, 0.5])).toBe(5) // не менше 5 хв — інакше тайм-аут вийшов би 0
  })
})
