import { describe, expect, it } from 'vitest'
import { PENDING_REQUEST, parseCampaign, parsePending, resolveTarget } from '../../../src/core/copiloto/followups'
import { rosterHash, chatKey } from '../../../src/core/copiloto/identity'
import { campaignReport, campaignWindowAt, inCampaignWindow, nextCampaignSlot, spAt, spMinuteOfDay } from '../../../src/core/copiloto/campaign'
import { buildOutcomePrompt, parseOutcome } from '../../../src/core/ai/campaignOutcome'
import { isCampaignAction } from '../../../src/main/guards'
import { campaignsLine, type CampaignOutcome } from '../../../src/shared/copiloto'
import type { CampaignRow } from '../../../src/core/db/campaignRepo'

/** v0.14.0 (Adendo v2.2): campanha no privado. Números, nomes e textos fictícios. */
const ID = '33333333-3333-4333-8333-333333333333'
const PHONE = '5547999998888'
const OLD = '554799998888'
const iso = '2026-12-02T12:00:00Z'
const goal = (o: Record<string, unknown> = {}) => ({
  send_after: '2026-12-02T16:00:00.000Z',
  send_mode: 'confirm',
  end_day: 5,
  guidelines: null,
  pending_items: [],
  cadence_days: [],
  meetings: [],
  meeting: null,
  note: null,
  scheduling_link: null,
  ...o
})
const campanha = (o: Record<string, unknown> = {}) => ({
  id: ID,
  type: 'campanha',
  target: { kind: 'individual', phone_hashes: [rosterHash(PHONE), rosterHash(OLD)] },
  text: 'Oi! Tudo bem? Podemos marcar uma conversa rápida?',
  author: 'Equipe',
  created_at: iso,
  goal: goal(),
  ...o
})
const utc = (s: string) => Date.parse(s)
const MIN = 60_000

describe('campanha: followups_pending', () => {
  it('o pedido aceita onboarding, sumido e campanha', () => {
    expect(JSON.parse(PENDING_REQUEST)).toEqual({ version: 1, action: 'followups_pending', accepts: ['onboarding', 'sumido', 'campanha'] })
  })

  it('cadence_days vazio (ou ausente, ou em outro formato) não recusa a campanha; send_after vira epoch', () => {
    expect(parseCampaign(campanha())).toMatchObject({ id: ID, sendAfter: utc('2026-12-02T16:00:00Z'), endDay: 5, guidelines: null, sendModeRaw: 'confirm' })
    const { cadence_days: _c, ...noCadence } = goal()
    expect(parseCampaign(campanha({ goal: noCadence }))).not.toBeNull()
    expect(parseCampaign(campanha({ goal: goal({ cadence_days: 'x' }) }))).not.toBeNull()
    // o mesmo goal num sumido continua recusado (cadência obrigatória lá)
    const r = parsePending({ version: 2, followups: [campanha(), { ...campanha({ id: '44444444-4444-4444-8444-444444444444', type: 'sumido', text: null }), target: { kind: 'group', chat_key: chatKey('120363000000000001@g.us') } }], stopped: [] })
    expect(r?.campaigns.map((c) => c.id)).toEqual([ID])
    expect(r?.convos).toEqual([])
    expect(r?.invalid).toBe(1)
  })

  it('fora do contrato: alvo de grupo, sem send_after, send_after inválido, texto vazio, end_day fora de 0..365', () => {
    expect(parseCampaign(campanha({ target: { kind: 'group', chat_key: chatKey('120363000000000001@g.us') } }))).toBeNull()
    const { send_after: _s, ...noAfter } = goal()
    expect(parseCampaign(campanha({ goal: noAfter }))).toBeNull()
    expect(parseCampaign(campanha({ goal: goal({ send_after: 'amanhã' }) }))).toBeNull()
    expect(parseCampaign(campanha({ goal: null }))).toBeNull()
    expect(parseCampaign(campanha({ text: '   ' }))).toBeNull()
    expect(parseCampaign(campanha({ goal: goal({ end_day: -1 }) }))).toBeNull()
    expect(parseCampaign(campanha({ goal: goal({ end_day: 1.5 }) }))).toBeNull()
    expect(parseCampaign(campanha({ goal: goal({ end_day: null }) }))?.endDay).toBeNull()
    // qualquer send_mode vale como confirmação (guardado só para o registro)
    expect(parseCampaign(campanha({ goal: goal({ send_mode: 'auto' }) }))?.sendModeRaw).toBe('auto')
    // na v1.1 (sem version 2), campanha não existe
    expect(parsePending({ version: 1, followups: [campanha()] })?.campaigns).toEqual([])
  })

  it('a conversa individual pelas duas formas do 9º dígito (também por @lid com telefone); grupo nunca; sem conversa → null', () => {
    const t = parseCampaign(campanha())!.target
    const chats = [
      { jid: '120363000000000001@g.us', isGroup: true, lastTs: 5 },
      { jid: `${OLD}@s.whatsapp.net`, isGroup: false, lastTs: 1 }
    ]
    const phoneOf = (j: string) => (j.endsWith('@lid') ? (j === '999@lid' ? PHONE : null) : j.split('@')[0])
    expect(resolveTarget(t, chats, phoneOf)).toBe(`${OLD}@s.whatsapp.net`)
    expect(resolveTarget(t, [...chats, { jid: '999@lid', isGroup: false, lastTs: 9 }], phoneOf)).toBe('999@lid')
    expect(resolveTarget(t, [chats[0]], phoneOf)).toBeNull()
  })
})

describe('campanha: janela de Brasília e ritmo', () => {
  it('Brasília é UTC−3: 10:59Z = 07:59, 23:00Z = 20:00', () => {
    expect(spMinuteOfDay(utc('2026-12-02T10:59:00Z'))).toBe(7 * 60 + 59)
    expect(spMinuteOfDay(utc('2026-12-02T23:00:00Z'))).toBe(20 * 60)
    expect(spAt(utc('2026-12-02T23:30:00Z'), 8 * 60, 1)).toBe(utc('2026-12-03T11:00:00Z'))
    // depois da meia-noite UTC, ainda é o mesmo dia em Brasília
    expect(spAt(utc('2026-12-03T02:00:00Z'), 8 * 60, 1)).toBe(utc('2026-12-03T11:00:00Z'))
    expect(inCampaignWindow(utc('2026-12-02T11:00:00Z'))).toBe(true)
    expect(inCampaignWindow(utc('2026-12-02T22:59:59Z'))).toBe(true)
    expect(inCampaignWindow(utc('2026-12-02T23:00:00Z'))).toBe(false)
  })

  it('fora da janela: 08:00 + 1..10 min sorteados (mesmo dia antes das 08:00; dia seguinte depois das 20:00)', () => {
    expect(campaignWindowAt(utc('2026-12-02T15:00:00Z'), () => 0.5)).toBe(utc('2026-12-02T15:00:00Z'))
    expect(campaignWindowAt(utc('2026-12-02T09:00:00Z'), () => 0)).toBe(utc('2026-12-02T11:01:00Z'))
    expect(campaignWindowAt(utc('2026-12-02T23:10:00Z'), () => 1)).toBe(utc('2026-12-03T11:10:00Z'))
  })

  it('muitas confirmadas de uma vez: uma a cada 5 min (+ até 1 min), e a que passa das 20:00 fica para o dia seguinte', () => {
    let last: number | null = null
    const base = utc('2026-12-02T22:40:00Z') // 19:40
    const slots: number[] = []
    for (let i = 0; i < 6; i++) {
      last = nextCampaignSlot(base, last, () => 0)
      slots.push(last)
    }
    expect(slots.slice(0, 4).map((t) => (t - base) / MIN)).toEqual([0, 5, 10, 15])
    // 20:00 → amanhã 08:01; depois 08:06
    expect(slots[4]).toBe(utc('2026-12-03T11:01:00Z'))
    expect(slots[5]).toBe(utc('2026-12-03T11:06:00Z'))
    // com sorteio, nunca menos de 5 min
    expect(nextCampaignSlot(base, base, () => 1) - base).toBe(6 * MIN)
  })
})

describe('campanha: relatório, IA e interface', () => {
  const row = (o: Partial<CampaignRow> = {}): CampaignRow =>
    ({ id: ID, status: 'sent', repliedAt: utc('2026-12-02T17:00:00Z'), summary: null, outcome: null, ...o }) as CampaignRow

  it('o formato do followup_update: sent, declined, failed, no_reply e responded (com outcome e resumo ≤ 500)', () => {
    expect(campaignReport(row(), 'sent', { finalText: 'Oi!', sentAt: utc(iso) })).toEqual({ id: ID, status: 'sent', final_text: 'Oi!', sent_at: '2026-12-02T12:00:00.000Z', reason: null })
    expect(campaignReport(row(), 'declined', { reason: 'recusado_pelo_mentor' })).toEqual({ id: ID, status: 'declined', final_text: null, sent_at: null, reason: 'recusado_pelo_mentor' })
    expect(campaignReport(row(), 'no_reply')).toEqual({ id: ID, status: 'no_reply', final_text: null, sent_at: null, reason: null })
    const r = campaignReport(row({ summary: 'x'.repeat(600), outcome: 'accepted' }), 'responded')
    expect(r).toMatchObject({ status: 'responded', replied_at: '2026-12-02T17:00:00.000Z', outcome: 'accepted', final_text: null, sent_at: null, reason: null })
    expect((r.summary as string).length).toBe(500)
    // sem IA: unclear e resumo nulo
    expect(campaignReport(row(), 'responded')).toMatchObject({ outcome: 'unclear', summary: null })
  })

  it('a IA: topou/recusou/incerto; sem resultado = saída inválida; resumo sem telefone; o pedido sem links nem números', () => {
    const cases: Array<[string, CampaignOutcome]> = [
      ['topou', 'accepted'],
      ['recusou', 'declined'],
      ['incerto', 'unclear']
    ]
    for (const [r, o] of cases) expect(parseOutcome(JSON.stringify({ resultado: r, resumo: 'Disse que pode na quinta.' })).outcome).toBe(o)
    expect(() => parseOutcome(JSON.stringify({ resumo: 'x' }))).toThrow()
    const sum = parseOutcome(JSON.stringify({ resultado: 'topou', resumo: 'Ligar em (47) 99999-8888' })).summary
    expect(sum).toContain('[telefone]')
    expect(sum).not.toMatch(/99999/)
    expect(parseOutcome(JSON.stringify({ resultado: 'incerto', resumo: '' })).summary).toBeNull()
    const p = buildOutcomePrompt('Bora marcar? https://example.com/x', ['Pode ser, me liga no 47 99999-8888'])
    expect(p.user).not.toMatch(/example\.com|99999/)
    expect(p.system).toMatch(/Não invente/)
  })

  it("v0.20.2: ok curto, agradecimento e resposta colaborativa contam como topou; pergunta em aberto e resposta automática, incerto", () => {
    const { system, user } = buildOutcomePrompt("Estou finalizando o arquivo, te mando assim que ficar pronto.", ["Beleza", "Tks"])
    expect(user).toMatch(/^Mensagem do mentor:/)
    expect(system).toMatch(/"topou": sinal positivo/)
    for (const ok of ["beleza", "tá bem", "obrigado", "tks"]) expect(system).toContain(ok)
    expect(system).toMatch(/resposta curta e cordial a um aviso também é "topou"/)
    expect(system).toMatch(/"incerto": ainda falta o mentor agir/)
    expect(system).toMatch(/resposta é automática/)
  })

  it('os botões aceitos pelo IPC e a linha das Configurações', () => {
    expect(isCampaignAction({ kind: 'send', text: 'Oi' })).toBe(true)
    expect(isCampaignAction({ kind: 'send', text: '' })).toBe(false)
    expect(isCampaignAction({ kind: 'send', text: 'Oi', forced: true })).toBe(false)
    expect(isCampaignAction({ kind: 'decline' })).toBe(true)
    expect(isCampaignAction({ kind: 'cancel_send' })).toBe(true)
    expect(isCampaignAction({ kind: 'skip' })).toBe(false)
    expect(campaignsLine({ queued: 0, nextAt: null })).toBe('Campanhas: 0 na fila')
    const now = new Date(2026, 11, 2, 10, 0).getTime()
    expect(campaignsLine({ queued: 3, nextAt: new Date(2026, 11, 2, 14, 5).getTime() }, now)).toBe('Campanhas: 3 na fila, próximo envio às 14:05')
    // v0.15.1: outro dia (a janela da campanha empurrou para depois)
    expect(campaignsLine({ queued: 35, nextAt: new Date(2026, 11, 3, 9, 1).getTime() }, now)).toBe('Campanhas: 35 na fila, próximo envio 03/12 às 09:01')
  })
})
