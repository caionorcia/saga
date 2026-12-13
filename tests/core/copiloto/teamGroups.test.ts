import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COPILOTO_KEYS, COPILOTO_LIMITS, CopilotoSync } from '../../../src/core/copiloto/sync'
import { chatKey, messageEventId } from '../../../src/core/copiloto/identity'
import { MEMBERSHIP_KEYS, REPLY_COLLECTIVE_KEYS, TEAM_KEYS, TEAM_SLOTS, collectiveAcceptsReply } from '../../../src/shared/membership'
import { ANA, ANA_PHONE, BIA, BIA_PHONE, G_ANA, NOW, ROSTER_PHONES, WEBHOOK, fakeCipher, rosterOf, setup } from './helpers'

/**
 * v0.17.0 (Adendo v3.1, contrato v1.7 do Copiloto): grupos da equipe. Números, nomes e grupos fictícios.
 */

const TEAM_PHONE = '5511966665555'
const TEAM = `${TEAM_PHONE}@s.whatsapp.net`
const G_FIN = '120363000000000081@g.us'
const G_OPS = '120363000000000082@g.us'
const G_COM = '120363000000000083@g.us'
const FU_OK = '11111111-1111-4111-8111-111111111111'
const FU_RO = '22222222-2222-4222-8222-222222222222'
const FU_EX = '33333333-3333-4333-8333-333333333333'
const CV = '44444444-4444-4444-8444-444444444444'

type Call = { body: any }
let ctx: ReturnType<typeof setup>
let sync: CopilotoSync
let calls: Call[]
let pending: unknown[]
let version: 1 | 2

const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}'))
  calls.push({ body })
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: rosterOf(ROSTER_PHONES), team_phones: rosterOf([TEAM_PHONE]) }), { status: 200 })
  if (body.action === 'followups_pending') return new Response(JSON.stringify({ version, followups: pending, ...(version === 2 ? { stopped: [] } : {}) }), { status: 200 })
  if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
  if (body.action === 'group_membership') return new Response(JSON.stringify({ status: 'stored', groups: {} }), { status: 200 })
  if (body.action === 'followup_update') return new Response(JSON.stringify({ results: body.updates.map((u: { id: string }) => ({ id: u.id, status: 'updated' })) }), { status: 200 })
  return new Response(JSON.stringify({ results: (body.events ?? []).map((e: { id: string }) => ({ id: e.id, status: 'stored' })) }), { status: 200 })
})

const events = () => calls.filter((c) => c.body?.events).flatMap((c) => c.body.events)
const lastEvent = (jid: string, id: string) => events().filter((e: any) => e.id === messageEventId(jid, id)).at(-1)
const updates = () => calls.filter((c) => c.body?.action === 'followup_update').flatMap((c) => c.body.updates)
const avulso = (id: string, jid: string) => ({ id, type: 'avulso', target: { kind: 'group', chat_key: chatKey(jid) }, text: 'Recebido, obrigado!', author: 'Equipe', goal: null, created_at: new Date(NOW - 60_000).toISOString() })

function enable(): void {
  expect(sync.save({ url: WEBHOOK }).ok).toBe(true)
  expect(sync.generateCode().ok).toBe(true)
  expect(sync.save({ enabled: true }).ok).toBe(true)
}

async function drain(max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    const next = await sync.tick()
    if (next === null) return
    ctx.clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
  }
}

beforeEach(() => {
  ctx = setup()
  calls = []
  pending = []
  version = 1
  fetchMock.mockClear()
  sync = new CopilotoSync({ repo: ctx.repo, cipher: fakeCipher, clock: ctx.clock, fetchImpl: fetchMock as unknown as typeof fetch, pnForLid: (l) => ctx.repo.pnForLid(l), waReady: () => true })
  ctx.repo.setGroupSubject(G_FIN, 'Grupo financeiro de exemplo')
  ctx.repo.setGroupSubject(G_OPS, 'Grupo de operações de exemplo')
  ctx.repo.setGroupSubject(G_COM, 'Comunidade de exemplo')
  ctx.repo.setGroupMembers(G_FIN, [TEAM, BIA])
  ctx.repo.setGroupMembers(G_OPS, [TEAM])
  ctx.repo.setGroupMembers(G_COM, [ANA, BIA])
})

afterEach(() => {
  sync.stop()
})

describe('v0.17.0 grupos da equipe (contrato v1.7)', () => {
  it('as chaves do contrato e os grupos que aceitam resposta', () => {
    const extras = Array.from({ length: 10 }, (_, i) => `grupo_equipe_${i + 1}`)
    // v0.20.0 (contrato v1.9): os 4 fixos + até 10 "outros grupos da equipe"
    expect(TEAM_KEYS).toEqual(['grupo_financeiro', 'grupo_mentores', 'grupo_operacoes', 'grupo_video_tasks', ...extras])
    expect(TEAM_SLOTS.filter((s) => !s.extra).map((s) => s.label)).toEqual(['Financeiro', 'Mentores', 'Operações', 'Video Tasks'])
    expect(TEAM_SLOTS.filter((s) => s.extra).map((s) => s.key)).toEqual(extras)
    expect([...REPLY_COLLECTIVE_KEYS].sort()).toEqual(['grupo_avisos', 'grupo_financeiro', 'grupo_mentores', 'grupo_operacoes', 'grupo_video_tasks', ...extras].sort())
    // as duas comunidades e o SOS Tráfego: só de leitura
    const readOnly = MEMBERSHIP_KEYS.filter((k) => k !== 'grupo_avisos')
    expect(readOnly).toHaveLength(3)
    for (const k of readOnly) expect(collectiveAcceptsReply(k)).toBe(false)
  })

  it('v0.20.0: um "outro grupo da equipe" vai como chat.collective grupo_equipe_N, aceita resposta e sai com "Não usar"', () => {
    expect(sync.membership.setTeamGroup('grupo_equipe_1', G_FIN)).toBe(true)
    expect(sync.membership.collectiveJids().get(G_FIN)).toBe('grupo_equipe_1')
    expect(collectiveAcceptsReply('grupo_equipe_1')).toBe(true)
    const v = sync.membership.teamView(new Set())
    expect(v.slots.find((s) => s.key === 'grupo_equipe_1')).toMatchObject({ extra: true, jid: G_FIN })
    expect(v.slots.filter((s) => s.extra && s.jid === null)).toHaveLength(9)
    expect(sync.membership.setTeamGroup('grupo_equipe_1', null)).toBe(true)
    expect(sync.membership.collectiveJids().has(G_FIN)).toBe(false)
    expect(sync.membership.setTeamGroup('grupo_equipe_11' as never, G_FIN)).toBe(false)
  })

  it('mensagens vão com chat.collective da equipe e phones vazio; remetentes pelas regras da v1.5; só eventos message', async () => {
    expect(sync.membership.setTeamGroup('grupo_financeiro', G_FIN)).toBe(true)
    expect(sync.membership.setTeamGroup('grupo_operacoes', G_OPS)).toBe(true)
    const fromTeam = ctx.add(G_FIN, { senderJid: TEAM, senderName: 'Equipe Exemplo', text: 'pagamento ok' })
    const fromBia = ctx.add(G_FIN, { senderJid: BIA, senderName: 'Bia', text: 'boleto?' })
    const fromAna = ctx.add(G_OPS, { senderJid: ANA, senderName: 'Ana', text: 'oi' })
    enable()
    await drain()
    const fin = { key: chatKey(G_FIN), kind: 'group', name: 'Grupo financeiro de exemplo', phones: [], collective: 'grupo_financeiro' }
    expect(lastEvent(G_FIN, fromTeam.id)).toMatchObject({ chat: fin, sender: { phone: TEAM_PHONE, name: 'Equipe Exemplo', is_mentor: true } })
    expect(lastEvent(G_FIN, fromBia.id)).toMatchObject({ chat: fin, sender: { phone: null, name: 'Bia', is_mentor: false } })
    expect(lastEvent(G_OPS, fromAna.id)).toMatchObject({ chat: { collective: 'grupo_operacoes', phones: [] }, sender: { phone: ANA_PHONE } })
    const ofTeam = events().filter((e: any) => e.chat.key === chatKey(G_FIN) || e.chat.key === chatKey(G_OPS))
    expect(new Set(ofTeam.map((e: any) => e.type))).toEqual(new Set(['message']))
    expect(JSON.stringify(ofTeam)).not.toContain(BIA_PHONE)
    expect(sync.status().collectiveMessages).toBe(ofTeam.length)
  })

  it('grupos da equipe não entram na conferência (nenhum group_membership) e não viram marca da mentoria', async () => {
    expect(sync.membership.setTeamGroup('grupo_mentores', G_FIN)).toBe(true)
    enable()
    expect(sync.checkMembershipNow()).toMatchObject({ ok: false })
    await drain()
    ctx.clock.advance(24 * 60 * 60_000)
    await drain()
    expect(calls.filter((c) => c.body?.action === 'group_membership')).toEqual([])
    expect(sync.membership.chosen()).toEqual({})
    expect(sync.membership.onJoin(G_FIN)).toBe(false)
  })

  it('mudar a escolha refaz a carga dos últimos 30 dias (uma vez)', async () => {
    const m = ctx.add(G_OPS, { senderJid: TEAM, text: 'aviso' })
    enable()
    await drain()
    expect(lastEvent(G_OPS, m.id)).toBeUndefined()
    expect(sync.save({ teamGroup: { key: 'grupo_operacoes', jid: G_OPS } }).ok).toBe(true)
    await drain()
    expect(lastEvent(G_OPS, m.id)).toMatchObject({ chat: { collective: 'grupo_operacoes' } })
    expect(sync.syncCollective()).toBe(false)
    expect(JSON.parse(ctx.repo.getSetting(COPILOTO_KEYS.collectiveJids)!)).toContainEqual([G_OPS, 'grupo_operacoes'])
    // "Não usar"
    expect(sync.save({ teamGroup: { key: 'grupo_operacoes', jid: null } }).ok).toBe(true)
    expect(sync.syncCollective()).toBe(true)
    expect(sync.membership.chosenTeam()).toEqual({})
  })

  it('a exclusão à mão vence e a tela mostra o aviso no grupo', async () => {
    expect(sync.membership.setTeamGroup('grupo_financeiro', G_FIN)).toBe(true)
    enable()
    expect(sync.status().team?.slots.find((s) => s.key === 'grupo_financeiro')).toMatchObject({ jid: G_FIN, name: 'Grupo financeiro de exemplo', excluded: false })
    expect(sync.save({ excludeGroup: { jid: G_FIN, excluded: true } }).ok).toBe(true)
    expect(sync.status().team?.slots.find((s) => s.key === 'grupo_financeiro')?.excluded).toBe(true)
    ctx.add(G_FIN, { senderJid: TEAM, text: 'depois de excluir', minutesAgo: 0 })
    await drain()
    expect(events().filter((e: any) => e.chat.key === chatKey(G_FIN))).toEqual([])
  })

  it('respostas do Copiloto: grupo que aceita → espera para sair; só leitura → failed grupo_somente_leitura; excluído → failed grupo_excluido', async () => {
    expect(sync.membership.setTeamGroup('grupo_financeiro', G_FIN)).toBe(true)
    expect(sync.membership.setTeamGroup('grupo_operacoes', G_OPS)).toBe(true)
    expect(sync.membership.setGroup('comunidade_saga', G_COM)).toBe(true)
    for (const g of [G_FIN, G_OPS, G_COM]) ctx.add(g, { senderJid: TEAM, text: 'oi' })
    enable()
    expect(sync.save({ excludeGroup: { jid: G_OPS, excluded: true } }).ok).toBe(true)
    pending = [avulso(FU_OK, G_FIN), avulso(FU_RO, G_COM), avulso(FU_EX, G_OPS)]
    await drain()
    expect(ctx.repo.followups.get(FU_OK)).toMatchObject({ jid: G_FIN, status: 'waiting', autoSend: true })
    expect(ctx.repo.followups.get(FU_RO)).toMatchObject({ jid: null, status: 'failed', reason: 'grupo_somente_leitura' })
    expect(ctx.repo.followups.get(FU_EX)).toMatchObject({ jid: null, status: 'failed', reason: 'grupo_excluido' })
    expect(updates()).toContainEqual({ id: FU_RO, status: 'failed', final_text: null, sent_at: null, reason: 'grupo_somente_leitura' })
    expect(updates()).toContainEqual({ id: FU_EX, status: 'failed', final_text: null, sent_at: null, reason: 'grupo_excluido' })
    expect(updates().some((u: any) => u.id === FU_OK)).toBe(false)
    // conferido de novo antes de sair
    expect(sync.collectiveSendRefusal(G_FIN)).toBeNull()
    expect(sync.collectiveSendRefusal(G_COM)).toBe('grupo_somente_leitura')
    expect(sync.collectiveSendRefusal(G_OPS)).toBe('grupo_excluido')
    expect(sync.collectiveSendRefusal(G_ANA)).toBeNull()
  })

  it('onboarding/sumido num grupo coletivo → failed grupo_coletivo_so_avulso (só o avulso vale lá)', async () => {
    const delivered: Array<{ id: string; jid: string | null; reason?: string }> = []
    sync.setConvoHandler({ deliver: (p, jid, reason) => (delivered.push({ id: p.id, jid, reason }), 'new'), stop: () => false, onReportResult: () => {} })
    expect(sync.membership.setTeamGroup('grupo_financeiro', G_FIN)).toBe(true)
    ctx.add(G_FIN, { senderJid: TEAM, text: 'oi' })
    enable()
    version = 2
    pending = [
      { id: CV, type: 'onboarding', target: { kind: 'group', chat_key: chatKey(G_FIN) }, text: null, author: 'Equipe', created_at: new Date(NOW - 60_000).toISOString(), goal: { cadence_days: [0, 2] } }
    ]
    await drain()
    // (o motor de teste não guarda: cada busca entrega de novo, sempre igual)
    expect(delivered.length).toBeGreaterThan(0)
    for (const d of delivered) expect(d).toEqual({ id: CV, jid: null, reason: 'grupo_coletivo_so_avulso' })
  })
})
