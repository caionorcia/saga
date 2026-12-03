import { describe, expect, it } from 'vitest'
import { parseCampaign, parsePending, parseSendWindow } from '../../../src/core/copiloto/followups'
import { rosterHash } from '../../../src/core/copiloto/identity'
import {
  DEFAULT_CAMPAIGN_WINDOW,
  campaignWindowAt,
  effectiveWindow,
  findCampaignSlot,
  inWindow,
  spDayKey,
  spMinuteOfDay,
  spWeekday,
  windowAt
} from '../../../src/core/copiloto/campaign'
import type { CampaignSlotRef } from '../../../src/core/db/campaignRepo'

/** v0.15.1 (Adendo v2.3): a janela de envio da campanha (puro). Brasília = UTC−3. Números e textos fictícios. */
const ID = '44444444-4444-4444-8444-444444444444'
const MIN = 60_000
const utc = (s: string) => Date.parse(s)
/** hora de parede em Brasília (2025-11-24 é uma segunda-feira) */
const sp = (date: string, hm: string) => utc(`${date}T${hm}:00-03:00`)
const WIN = { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', max_per_day: 10, timezone: 'America/Sao_Paulo' }
const item = (goal: Record<string, unknown>) => ({
  id: ID,
  type: 'campanha',
  target: { kind: 'individual', phone_hashes: [rosterHash('5547999998888')] },
  text: 'Oi! Podemos marcar uma conversa?',
  author: 'Equipe',
  created_at: '2025-11-24T12:00:00Z',
  goal: { send_after: '2025-11-24T12:00:00Z', send_mode: 'auto', ...goal }
})

describe('goal.campaign_id e goal.send_window (parse)', () => {
  it('janela válida: dias sem repetir em ordem, minutos, limite; campaign_id guardado', () => {
    const c = parseCampaign(item({ campaign_id: 'camp-1', send_window: { ...WIN, days: [5, 1, 3, 1] } }))!
    expect(c.campaignId).toBe('camp-1')
    expect(c.sendWindow).toEqual({ days: [1, 3, 5], startMin: 540, endMin: 1080, maxPerDay: 10 })
    expect(c.windowIgnored).toBeNull()
  })

  it('sem campaign_id nem send_window: o item vale como na v0.15.0', () => {
    const c = parseCampaign(item({}))!
    expect(c).toMatchObject({ campaignId: null, sendWindow: null, windowIgnored: null })
  })

  it.each([
    ['dias vazios', { days: [] }],
    ['dia 0', { days: [0, 1] }],
    ['dia 8', { days: [8] }],
    ['dia não inteiro', { days: [1.5] }],
    ['dias não lista', { days: '1-5' }],
    ['início = fim', { start: '09:00', end: '09:00' }],
    ['início depois do fim', { start: '18:00', end: '09:00' }],
    ['hora fora do formato', { start: '9:00' }],
    ['hora 24:00', { end: '24:00' }],
    ['limite 0', { max_per_day: 0 }],
    ['limite 201', { max_per_day: 201 }],
    ['limite não inteiro', { max_per_day: 2.5 }]
  ])('fora do contrato (%s): a janela é ignorada, o item NÃO é recusado', (_l, patch) => {
    const c = parseCampaign(item({ campaign_id: 'camp-1', send_window: { ...WIN, ...patch } }))
    expect(c).not.toBeNull()
    expect(c).toMatchObject({ campaignId: 'camp-1', sendWindow: null, windowIgnored: 'invalid' })
  })

  it('outro fuso (ou sem fuso): a janela é ignorada e contada à parte', () => {
    expect(parseSendWindow({ ...WIN, timezone: 'America/Manaus' })).toEqual({ window: null, ignored: 'timezone' })
    expect(parseSendWindow({ ...WIN, timezone: undefined })).toEqual({ window: null, ignored: 'timezone' })
    expect(parseSendWindow('09-18')).toEqual({ window: null, ignored: 'invalid' })
    expect(parseSendWindow(null)).toEqual({ window: null, ignored: null })
  })

  it('campaign_id em outro formato vira null; a fila v2 continua aceitando o item', () => {
    expect(parseCampaign(item({ campaign_id: 42 }))!.campaignId).toBeNull()
    expect(parseCampaign(item({ campaign_id: '  ' }))!.campaignId).toBeNull()
    const p = parsePending({ version: 2, followups: [item({ send_window: { ...WIN, timezone: 'UTC' } })], stopped: [] })!
    expect(p.invalid).toBe(0)
    expect(p.campaigns[0]).toMatchObject({ sendWindow: null, windowIgnored: 'timezone' })
  })
})

describe('a janela que vale (limitada a 06:00–22:00)', () => {
  it('sem janela: a da v0.15.0 (todo dia, 08:00–20:00, sem limite próprio)', () => {
    expect(effectiveWindow(null)).toBe(DEFAULT_CAMPAIGN_WINDOW)
  })

  it('09:00–18:00, 10 por dia: espaçamento de 54 min', () => {
    const w = effectiveWindow({ days: [1, 2, 3, 4, 5], startMin: 540, endMin: 1080, maxPerDay: 10 })
    expect(w).toMatchObject({ startMin: 540, endMin: 1080, maxPerDay: 10, spacingMs: 54 * MIN, own: true })
  })

  it('05:00–23:30 vira 06:00–22:00; espaçamento nunca abaixo de 5 min', () => {
    const w = effectiveWindow({ days: [1, 2, 3, 4, 5, 6, 7], startMin: 300, endMin: 1410, maxPerDay: 200 })
    expect(w).toMatchObject({ startMin: 360, endMin: 1320, spacingMs: 5 * MIN })
    expect(inWindow(w, sp('2025-11-24', '05:59'))).toBe(false)
    expect(inWindow(w, sp('2025-11-24', '06:00'))).toBe(true)
    expect(inWindow(w, sp('2025-11-24', '21:59'))).toBe(true)
    expect(inWindow(w, sp('2025-11-24', '22:00'))).toBe(false)
  })

  it('janela toda fora de 06:00–22:00 (22:30–23:30): como sem janela', () => {
    expect(effectiveWindow({ days: [1], startMin: 1350, endMin: 1410, maxPerDay: 5 })).toBe(DEFAULT_CAMPAIGN_WINDOW)
  })

  it('dia da semana em Brasília (não no UTC)', () => {
    expect(spWeekday(sp('2025-11-24', '00:30'))).toBe(1) // segunda
    expect(spWeekday(sp('2025-11-23', '22:30'))).toBe(7) // domingo, já segunda no UTC
    expect(spWeekday(sp('2025-11-29', '10:00'))).toBe(6)
  })

  it('fora da janela: o próximo dia da janela no início (+ 1..10 min); fim de semana pula para segunda', () => {
    const w = effectiveWindow({ days: [1, 2, 3, 4, 5], startMin: 540, endMin: 1080, maxPerDay: 10 })
    // segunda 07:00 → segunda 09:01
    expect(windowAt(w, sp('2025-11-24', '07:00'), () => 0)).toBe(sp('2025-11-24', '09:01'))
    // segunda 18:00 (fim, exclusivo) → terça 09:01
    expect(windowAt(w, sp('2025-11-24', '18:00'), () => 0)).toBe(sp('2025-11-25', '09:01'))
    // sexta 18:30 → segunda 09:10 (sorteio máximo)
    expect(windowAt(w, sp('2025-11-28', '18:30'), () => 1)).toBe(sp('2025-12-01', '09:10'))
    // sábado 10:00 (dentro do horário, mas fora dos dias) → segunda
    expect(windowAt(w, sp('2025-11-29', '10:00'), () => 0)).toBe(sp('2025-12-01', '09:01'))
    // dentro: o próprio horário
    expect(windowAt(w, sp('2025-11-26', '12:34'), () => 0)).toBe(sp('2025-11-26', '12:34'))
    // só sábado: de quarta vai para sábado
    const sat = effectiveWindow({ days: [6], startMin: 600, endMin: 720, maxPerDay: 3 })
    expect(windowAt(sat, sp('2025-11-26', '11:00'), () => 0)).toBe(sp('2025-11-29', '10:01'))
    // sem janela: igual à v0.15.0
    expect(windowAt(DEFAULT_CAMPAIGN_WINDOW, sp('2025-11-29', '21:00'), () => 0)).toBe(campaignWindowAt(sp('2025-11-29', '21:00'), () => 0))
  })
})

describe('o agendador por campanha (findCampaignSlot)', () => {
  const W = effectiveWindow({ days: [1, 2, 3, 4, 5], startMin: 540, endMin: 1080, maxPerDay: 10 })
  /** agenda n itens em sequência (como a volta do envio automático), cada um vendo os já reservados */
  function schedule(n: number, base: number, key: string, w = W, refs: CampaignSlotRef[] = [], rng: () => number = () => 0): number[] {
    const out: number[] = []
    for (let i = 0; i < n; i++) {
      const t = findCampaignSlot(base, w, key, refs, rng)
      refs.push({ id: `${key}-${i}`, key, t, dispatched: false })
      out.push(t)
    }
    return out
  }
  const perDay = (ts: number[]) => ts.reduce<Record<string, number>>((m, t) => ((m[spDayKey(t)] = (m[spDayKey(t)] ?? 0) + 1), m), {})

  it('35 itens, 09–18 seg–sex, 10 por dia: 10 por dia, 54 min (+ sorteio) entre eles, nunca fora da janela', () => {
    const ts = schedule(35, sp('2025-11-24', '07:00'), 'camp', W, [], () => 0.5)
    expect(perDay(ts)).toEqual({ '2025-11-24': 10, '2025-11-25': 10, '2025-11-26': 10, '2025-11-27': 5 })
    for (const t of ts) expect(inWindow(W, t)).toBe(true)
    for (let i = 1; i < ts.length; i++) {
      if (spDayKey(ts[i]) !== spDayKey(ts[i - 1])) continue
      const gap = (ts[i] - ts[i - 1]) / MIN
      expect(gap).toBeGreaterThanOrEqual(54)
      expect(gap).toBeLessThanOrEqual(55)
    }
    expect(ts[0]).toBe(sp('2025-11-24', '09:00') + Math.round(0.5 * 9 * MIN) + MIN)
  })

  it('sexta à tarde: o que passa do limite ou do horário vai para segunda (pula o fim de semana)', () => {
    const ts = schedule(6, sp('2025-11-28', '15:00'), 'camp')
    // 15:00, 15:54, 16:48, 17:42 → 18:36 passa das 18:00: segunda 09:01, 09:55
    expect(ts.map((t) => spDayKey(t))).toEqual(['2025-11-28', '2025-11-28', '2025-11-28', '2025-11-28', '2025-12-01', '2025-12-01'])
    expect(ts[4]).toBe(sp('2025-12-01', '09:01'))
    expect(ts[5]).toBe(sp('2025-12-01', '09:55'))
  })

  it('limite do dia conta também os já postos na fila (manuais e automáticos) da mesma campanha', () => {
    const w = effectiveWindow({ days: [1, 2, 3, 4, 5], startMin: 540, endMin: 1080, maxPerDay: 3 })
    const refs: CampaignSlotRef[] = [
      { id: 'm1', key: 'camp', t: sp('2025-11-24', '09:10'), dispatched: true },
      { id: 'a1', key: 'camp', t: sp('2025-11-24', '10:00'), dispatched: true },
      // outra campanha não conta no limite desta
      { id: 'x1', key: 'outra', t: sp('2025-11-24', '11:00'), dispatched: true }
    ]
    const [a, b] = schedule(2, sp('2025-11-24', '11:00'), 'camp', w, refs)
    // 3 por dia, 180 min de espaçamento: 13:00 (a 3ª de hoje); a 4ª só amanhã
    expect(a).toBe(sp('2025-11-24', '13:00'))
    expect(spDayKey(b)).toBe('2025-11-25')
  })

  it('espaçamento da campanha e mínimo global de 5 min de qualquer outra campanha', () => {
    const refs: CampaignSlotRef[] = [{ id: 'o', key: 'outra', t: sp('2025-11-24', '10:02'), dispatched: false }]
    // 10:00 bate com a outra (2 min): 10:07
    expect(findCampaignSlot(sp('2025-11-24', '10:00'), W, 'camp', refs, () => 0)).toBe(sp('2025-11-24', '10:07'))
    refs.push({ id: 'c', key: 'camp', t: sp('2025-11-24', '10:07'), dispatched: false })
    // a próxima desta campanha: 54 min depois da anterior dela
    expect(findCampaignSlot(sp('2025-11-24', '10:08'), W, 'camp', refs, () => 0)).toBe(sp('2025-11-24', '11:01'))
    // uma terceira campanha sem janela cabe no vão entre as duas (5 min de cada)
    expect(findCampaignSlot(sp('2025-11-24', '10:08'), DEFAULT_CAMPAIGN_WINDOW, 'sem-janela', refs, () => 0)).toBe(sp('2025-11-24', '10:12'))
  })

  it('duas campanhas intercaladas: cada uma no seu ritmo, nunca duas a menos de 5 min', () => {
    const wa = effectiveWindow({ days: [1, 2, 3, 4, 5], startMin: 540, endMin: 600, maxPerDay: 6 }) // 10 min
    const wb = effectiveWindow({ days: [1, 2, 3, 4, 5], startMin: 540, endMin: 600, maxPerDay: 4 }) // 15 min
    const refs: CampaignSlotRef[] = []
    const base = sp('2025-11-24', '08:00')
    const a: number[] = []
    const b: number[] = []
    for (let i = 0; i < 6; i++) {
      a.push(findCampaignSlot(base, wa, 'A', refs, () => 0))
      refs.push({ id: `a${i}`, key: 'A', t: a[i], dispatched: false })
      if (i < 4) {
        b.push(findCampaignSlot(base, wb, 'B', refs, () => 0))
        refs.push({ id: `b${i}`, key: 'B', t: b[i], dispatched: false })
      }
    }
    const all = [...a, ...b].sort((x, y) => x - y)
    for (let i = 1; i < all.length; i++) expect(all[i] - all[i - 1]).toBeGreaterThanOrEqual(5 * MIN)
    for (let i = 1; i < a.length; i++) if (spDayKey(a[i]) === spDayKey(a[i - 1])) expect(a[i] - a[i - 1]).toBeGreaterThanOrEqual(10 * MIN)
    for (let i = 1; i < b.length; i++) if (spDayKey(b[i]) === spDayKey(b[i - 1])) expect(b[i] - b[i - 1]).toBeGreaterThanOrEqual(15 * MIN)
    // as duas andam no mesmo dia (B não espera A acabar)
    expect(spDayKey(b[0])).toBe('2025-11-24')
    expect(b[0]).toBeLessThan(a[1])
    for (const t of [...a, ...b]) expect(spMinuteOfDay(t) >= 540 && spMinuteOfDay(t) < 600).toBe(true)
  })
})
