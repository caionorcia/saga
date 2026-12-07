import { describe, expect, it } from 'vitest'
import { FakeClock } from '../../../src/core/clock'
import { openDb } from '../../../src/core/db/db'
import { Repo } from '../../../src/core/db/repo'
import { LIMITS, RateLimiter } from '../../../src/core/queue/limiter'
import { JobQueue } from '../../../src/core/queue/queue'
import { BREAK_IDLE_FLOOR_MS, SendBreak } from '../../../src/core/queue/sendBreak'
import { DEFAULT_SEND_BREAKS, type SendBreaks } from '../../../src/shared/sendBreaks'

const T0 = 1_700_000_000_000
const KEY = 'limiter:wa_send:break'
const MIN = 60_000

function setup(opts: { cfg?: Partial<SendBreaks>; rng?: () => number; repo?: Repo; clock?: FakeClock } = {}) {
  const clock = opts.clock ?? new FakeClock(T0)
  const repo = opts.repo ?? new Repo(openDb(':memory:'), clock)
  const cfg: SendBreaks = { ...DEFAULT_SEND_BREAKS, ...opts.cfg }
  const pauses: Array<{ streak: number; until: number }> = []
  const brk = new SendBreak(() => cfg, clock, opts.rng ?? (() => 0), { repo, key: KEY }, (p) => pauses.push(p))
  const lim = new RateLimiter(LIMITS.wa_send, clock, () => 0, { repo, key: 'limiter:wa_send' }, brk)
  /** um envio: começa, leva 5 s, termina; depois espera o intervalo normal (30 s com rng=0) */
  const send = () => {
    expect(lim.nextAllowedAt()).toBeLessThanOrEqual(clock.now())
    lim.record()
    clock.advance(5_000)
    lim.markFinished()
  }
  const waitGap = () => clock.advance(LIMITS.wa_send.minGapMs)
  return { clock, repo, cfg, brk, lim, send, waitGap, pauses }
}

describe('SendBreak (pausas maiores da fila de envio)', () => {
  it('rng=0: depois de 10 envios seguidos, pausa de 3 min a partir do fim do 10º; o intervalo normal não muda', () => {
    const t = setup()
    for (let i = 0; i < 9; i++) {
      t.send()
      // só o intervalo normal de 30 s
      expect(t.lim.nextAllowedAt()).toBe(t.clock.now() + 30_000)
      t.waitGap()
    }
    expect(t.pauses).toHaveLength(0)
    t.send()
    expect(t.pauses).toEqual([{ streak: 10, until: expect.any(Number) }])
    // a pausa conta a partir do fim do envio
    expect(t.lim.nextAllowedAt()).toBe(t.clock.now() + 3 * MIN)
    expect(t.brk.pauseUntil()).toBe(t.clock.now() + 3 * MIN)
    t.clock.advance(3 * MIN - 1)
    expect(t.lim.nextAllowedAt()).toBeGreaterThan(t.clock.now())
    t.clock.advance(1)
    expect(t.lim.nextAllowedAt()).toBeLessThanOrEqual(t.clock.now())
    expect(t.brk.pauseUntil()).toBeNull()
    // a sequência recomeçou: mais 9 sem pausa
    for (let i = 0; i < 9; i++) {
      t.send()
      t.waitGap()
    }
    expect(t.pauses).toHaveLength(1)
    t.send()
    expect(t.pauses).toHaveLength(2)
  })

  it('rng perto de 1: N = 15 e pausa de 6 min (os máximos)', () => {
    const t = setup({ rng: () => 0.9999999 })
    for (let i = 0; i < 14; i++) {
      t.send()
      t.waitGap()
    }
    expect(t.pauses).toHaveLength(0)
    t.send()
    expect(t.pauses).toHaveLength(1)
    expect(t.lim.nextAllowedAt()).toBe(t.clock.now() + 6 * MIN)
  })

  it('N e duração sorteados dentro das faixas configuradas', () => {
    let seed = 7
    const rng = () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    const t = setup({ rng, cfg: { everyMin: 5, everyMax: 8, pauseMinMin: 1, pauseMaxMin: 2 } })
    let since = 0
    // menos de 40 (o teto por hora): só as pausas maiores seguram
    for (let i = 0; i < 39; i++) {
      t.send()
      since++
      const until = t.brk.pauseUntil()
      if (until !== null) {
        expect(since).toBeGreaterThanOrEqual(5)
        expect(since).toBeLessThanOrEqual(8)
        expect(until - t.clock.now()).toBeGreaterThanOrEqual(1 * MIN)
        expect(until - t.clock.now()).toBeLessThanOrEqual(2 * MIN)
        since = 0
        t.clock.advance(until - t.clock.now())
      } else t.waitGap()
    }
    expect(t.pauses.length).toBeGreaterThanOrEqual(4)
  })

  it('fila parada pelo menos o mínimo da pausa: a sequência volta a zero (pausa natural)', () => {
    const t = setup()
    for (let i = 0; i < 9; i++) {
      t.send()
      t.waitGap()
    }
    expect(t.brk.state().streak).toBe(9)
    // parada natural de 3 min 15 s (o mínimo da pausa é 3 min, mas nunca menos que o maior intervalo normal com folga)
    t.clock.advance(BREAK_IDLE_FLOOR_MS)
    t.send()
    expect(t.brk.state().streak).toBe(1)
    expect(t.pauses).toHaveLength(0)
    for (let i = 0; i < 8; i++) {
      t.waitGap()
      t.send()
    }
    expect(t.pauses).toHaveLength(0)
    t.waitGap()
    t.send()
    expect(t.pauses).toHaveLength(1)
  })

  it('parada mais curta que o mínimo (ou um intervalo normal longo) não zera a sequência', () => {
    const t = setup({ cfg: { pauseMinMin: 1, pauseMaxMin: 2 } })
    for (let i = 0; i < 9; i++) {
      t.send()
      // intervalo do aquecimento: até 3 min
      t.clock.advance(3 * MIN)
    }
    expect(t.brk.state().streak).toBe(9)
    t.send()
    expect(t.pauses).toHaveLength(1)
  })

  it('pausa mínima maior que o piso: a parada precisa durar o mínimo configurado', () => {
    const t = setup({ cfg: { pauseMinMin: 10, pauseMaxMin: 12 } })
    for (let i = 0; i < 5; i++) {
      t.send()
      t.waitGap()
    }
    t.clock.advance(9 * MIN)
    t.send()
    expect(t.brk.state().streak).toBe(6)
    t.clock.advance(10 * MIN)
    t.send()
    expect(t.brk.state().streak).toBe(1)
  })

  it('reiniciar o app não zera a sequência nem a pausa em andamento (gravadas no banco)', () => {
    const clock = new FakeClock(T0)
    const repo = new Repo(openDb(':memory:'), clock)
    const a = setup({ clock, repo })
    for (let i = 0; i < 9; i++) {
      a.send()
      a.waitGap()
    }
    // "reinício": novas instâncias com o mesmo banco
    const b = setup({ clock, repo })
    expect(b.brk.state().streak).toBe(9)
    b.send()
    expect(b.pauses).toHaveLength(1)
    const until = b.brk.pauseUntil()!
    expect(until).toBe(clock.now() + 3 * MIN)
    clock.advance(MIN)
    const c = setup({ clock, repo })
    expect(c.brk.pauseUntil()).toBe(until)
    expect(c.lim.nextAllowedAt()).toBe(until)
    clock.advance(2 * MIN)
    expect(c.lim.nextAllowedAt()).toBeLessThanOrEqual(clock.now())
  })

  it('o app fechou no meio do envio que começou a pausa: a pausa conta do início dele', () => {
    const clock = new FakeClock(T0)
    const repo = new Repo(openDb(':memory:'), clock)
    const a = setup({ clock, repo })
    for (let i = 0; i < 9; i++) {
      a.send()
      a.waitGap()
    }
    a.lim.record()
    const started = clock.now()
    clock.advance(2_000)
    const b = setup({ clock, repo })
    expect(b.brk.pauseUntil()).toBe(started + 3 * MIN)
  })

  it('relógio voltou: a pausa nunca passa do máximo a partir de agora', () => {
    const clock = new FakeClock(T0)
    const repo = new Repo(openDb(':memory:'), clock)
    repo.setSetting(KEY, JSON.stringify({ streak: 0, target: 12, lastAt: T0, pauseFrom: T0 + 10 * 3_600_000, pauseUntil: T0 + 10 * 3_600_000 + 5 * MIN, pending: false }))
    const t = setup({ clock, repo })
    expect(t.brk.pauseUntil()).toBeLessThanOrEqual(clock.now() + 6 * MIN)
  })

  it('desligada: nenhuma pausa; desligar no meio da pausa libera a fila na hora', () => {
    const t = setup({ cfg: { enabled: false } })
    for (let i = 0; i < 30; i++) {
      t.send()
      t.waitGap()
    }
    expect(t.pauses).toHaveLength(0)
    const u = setup()
    for (let i = 0; i < 10; i++) {
      u.send()
      if (i < 9) u.waitGap()
    }
    expect(u.lim.nextAllowedAt()).toBe(u.clock.now() + 3 * MIN)
    u.cfg.enabled = false
    expect(u.lim.nextAllowedAt()).toBe(u.clock.now() + 30_000)
    expect(u.brk.pauseUntil()).toBeNull()
  })

  it('máximo reduzido nas Configurações durante a pausa: termina no novo máximo', () => {
    const t = setup({ cfg: { pauseMinMin: 10, pauseMaxMin: 10 } })
    for (let i = 0; i < 10; i++) {
      t.send()
      if (i < 9) t.waitGap()
    }
    expect(t.brk.pauseUntil()).toBe(t.clock.now() + 10 * MIN)
    t.cfg.pauseMinMin = 2
    t.cfg.pauseMaxMin = 2
    expect(t.brk.pauseUntil()).toBe(t.clock.now() + 2 * MIN)
  })

  it('graceMs: o tempo da pausa que um envio passou na fila', () => {
    const t = setup()
    for (let i = 0; i < 10; i++) {
      t.send()
      if (i < 9) t.waitGap()
    }
    const from = t.clock.now()
    const queuedAt = from - 60_000
    t.clock.advance(2 * MIN)
    expect(t.brk.graceMs(queuedAt)).toBe(2 * MIN)
    expect(t.brk.graceMs(from + MIN)).toBe(MIN)
    t.clock.advance(10 * MIN)
    expect(t.brk.graceMs(queuedAt)).toBe(3 * MIN)
    // entrou na fila depois da pausa: nada
    expect(t.brk.graceMs(from + 4 * MIN)).toBe(0)
  })

  it('na fila (JobQueue): durante a pausa o envio espera, não é descartado, e sai quando ela acaba', async () => {
    const t = setup()
    const q = new JobQueue(t.repo, t.clock, { send_message: t.lim })
    const ran: number[] = []
    q.register('send_message', async (p) => {
      ran.push((p as { n: number }).n)
      t.clock.advance(5_000)
    })
    for (let i = 0; i < 12; i++) q.enqueue('send_message', `s${i}`, { n: i })
    for (let i = 0; i < 10; i++) {
      expect(await q.tick()).toBe('ran')
      t.clock.advance(30_000)
    }
    expect(ran).toHaveLength(10)
    // a pausa (3 min a partir do fim do 10º): só espera
    expect(await q.tick()).toBe('waiting')
    t.clock.advance(2 * MIN)
    expect(await q.tick()).toBe('waiting')
    expect(q.stats().pending).toBe(2)
    expect(q.stats().nextRunAt).toBe(t.brk.pauseUntil())
    t.clock.advance(MIN)
    expect(await q.tick()).toBe('ran')
    expect(ran).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })
})
