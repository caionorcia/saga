import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COPILOTO_KEYS, COPILOTO_LIMITS, CopilotoSync } from '../../../src/core/copiloto/sync'
import { EventBuilder } from '../../../src/core/copiloto/events'
import { chatKey, isMenteePhone, isTeamPhone, messageEventId, phoneOfJid, rosterHash } from '../../../src/core/copiloto/identity'
import { runCopilotoSearch } from '../../../src/core/copiloto/search'
import { classifyWindow } from '../../../src/core/ai/classify'
import { analysisContext } from '../../../src/core/ai/llm'
import { render } from '../../../src/core/ai/prompt'
import { ANA, ANA_PHONE, BIA, BIA_PHONE, G_ANA, ROSTER_PHONES, WEBHOOK, fakeCipher, rosterOf, setup } from './helpers'

/**
 * v0.12.0 (contrato v1.5): a equipe da Saga no roster (`team_phones`). Números e nomes fictícios.
 */

/** alguém da equipe (celular novo, 13 dígitos; o servidor manda as duas formas) */
const TEAM_PHONE = '5511966665555'
const TEAM = `${TEAM_PHONE}@s.whatsapp.net`
/** alguém da equipe que também está cadastrado como mentorado (nas duas listas): vale a equipe */
const BOTH_PHONE = '5521955554444'
const BOTH = `${BOTH_PHONE}@s.whatsapp.net`
/** alguém da equipe que manda pelo @lid, com o telefone conhecido pelo par guardado */
const TEAM_LID = '555555555555555@lid'
const TEAM_LID_PHONE = '5511944443333'
/** o grupo só com gente da equipe (um grupo interno de exemplo) */
const G_TEAM = '120363000000000009@g.us'

const forms = (p: string) => [p, `${p.slice(0, 4)}${p.slice(5)}`]
const PHONES = rosterOf([...ROSTER_PHONES, ...forms(BOTH_PHONE)])
const TEAM_HASHES = rosterOf([...forms(TEAM_PHONE), ...forms(BOTH_PHONE), ...forms(TEAM_LID_PHONE)])

let ctx: ReturnType<typeof setup>
let sync: CopilotoSync
let calls: Array<{ body: any }>
/** o que o roster devolve (`team_phones` ausente quando undefined) */
let teamPhones: string[] | undefined
let pending: unknown[]
let searches: unknown[]

const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? ''))
  calls.push({ body })
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: PHONES, ...(teamPhones ? { team_phones: teamPhones } : {}) }), { status: 200 })
  if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 1, followups: pending }), { status: 200 })
  if (body.action === 'followup_update') return new Response(JSON.stringify({ results: body.updates.map((u: { id: string }) => ({ id: u.id, status: 'updated' })) }), { status: 200 })
  if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches, cancelled_ids: [] }), { status: 200 })
  if (body.action === 'search_result') return new Response(JSON.stringify({ status: 'stored' }), { status: 200 })
  if (body.action === 'group_membership') return new Response(JSON.stringify({ results: [] }), { status: 200 })
  return new Response(JSON.stringify({ results: body.events.map((e: { id: string }) => ({ id: e.id, status: 'stored' })) }), { status: 200 })
})

const sent = () => calls.filter((c) => c.body.events).flatMap((c) => c.body.events)
const eventOf = (jid: string, id: string) => sent().filter((e: any) => e.id === messageEventId(jid, id)).at(-1)
const sentChats = () => new Set(sent().map((e: any) => e.chat.key))

function makeSync(): CopilotoSync {
  return new CopilotoSync({
    repo: ctx.repo,
    cipher: fakeCipher,
    clock: ctx.clock,
    fetchImpl: fetchMock as unknown as typeof fetch,
    pnForLid: (lid) => ctx.repo.pnForLid(lid),
    waReady: () => true
  })
}

async function enable(): Promise<void> {
  expect(sync.save({ url: WEBHOOK }).ok).toBe(true)
  expect(sync.generateCode().ok).toBe(true)
  expect(sync.save({ enabled: true }).ok).toBe(true)
}

async function drain(max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    const next = await sync.tick()
    if (next === null) return
    if (ctx.repo.copiloto.pendingCount() === 0 && ctx.repo.copiloto.dirtyCount() === 0 && i > 4) return
    ctx.clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
  }
}

/** O grupo da Ana: a pergunta dela, a resposta da equipe e uma mensagem de quem não é ninguém (nome em número). */
function menteeGroup() {
  ctx.repo.upsertContact({ jid: G_ANA, isGroup: true, pushName: 'Turma de exemplo', nameRank: 2 })
  ctx.repo.setGroupMembers(G_ANA, [ANA, TEAM, BIA])
  const question = ctx.add(G_ANA, { senderJid: ANA, senderName: 'Ana', text: 'qual o próximo passo?', minutesAgo: 30 })
  const stranger = ctx.add(G_ANA, { senderJid: BIA, senderName: '5511 98888-7777', text: 'oi pessoal', minutesAgo: 25 })
  const team = ctx.add(G_ANA, { senderJid: TEAM, senderName: 'Rita da equipe', text: 'o próximo passo é a aula 3', minutesAgo: 20 })
  return { question, stranger, team }
}

/** O grupo interno: só gente da equipe (uma delas também está em `phones`) e o mentor. */
function teamGroup() {
  ctx.repo.upsertContact({ jid: G_TEAM, isGroup: true, pushName: 'Grupo interno de exemplo', nameRank: 2 })
  ctx.repo.setGroupMembers(G_TEAM, [TEAM, BOTH])
  const a = ctx.add(G_TEAM, { senderJid: TEAM, senderName: 'Rita da equipe', text: 'assunto interno', minutesAgo: 15 })
  const b = ctx.add(G_TEAM, { senderJid: BOTH, senderName: 'Leo da equipe', text: 'combinado', minutesAgo: 14 })
  ctx.add(G_TEAM, { fromMe: true, text: 'ok', minutesAgo: 13 })
  return { a, b }
}

beforeEach(() => {
  ctx = setup()
  calls = []
  teamPhones = TEAM_HASHES
  pending = []
  searches = []
  fetchMock.mockClear()
  sync = makeSync()
})

describe('identidade: mentorado × equipe', () => {
  it('as duas formas do 9º dígito; um telefone nas duas listas é da equipe', () => {
    const roster = new Set(PHONES)
    const team = new Set(TEAM_HASHES)
    expect(isTeamPhone(TEAM_PHONE, team)).toBe(true)
    // conta antiga (12 dígitos) da mesma pessoa
    expect(isTeamPhone('551166665555', team)).toBe(true)
    expect(isMenteePhone(ANA_PHONE, roster, team)).toBe(true)
    expect(isMenteePhone(BOTH_PHONE, roster, team)).toBe(false)
    expect(isTeamPhone(BOTH_PHONE, team)).toBe(true)
    // sem equipe: como antes
    expect(isMenteePhone(BOTH_PHONE, roster, new Set())).toBe(true)
    expect(isTeamPhone(ANA_PHONE, new Set())).toBe(false)
  })
})

describe('roster com team_phones', () => {
  it('guarda a equipe com o roster; sem team_phones → []; um roster guardado sem equipe é buscado de novo', async () => {
    await enable()
    await drain(4)
    expect(sync.status()).toMatchObject({ rosterSize: PHONES.length, teamSize: TEAM_HASHES.length })
    // sem o campo: lista vazia (nada quebra)
    teamPhones = undefined
    sync = makeSync()
    ctx.repo.deleteSetting(COPILOTO_KEYS.roster)
    await drain(4)
    expect(sync.status().teamSize).toBe(0)
    expect(JSON.parse(ctx.repo.getSetting(COPILOTO_KEYS.roster)!).team).toEqual([])
    // roster de uma versão anterior (sem `team`): vale como vencido
    const before = calls.filter((c) => c.body.action === 'roster').length
    ctx.repo.setSetting(COPILOTO_KEYS.roster, JSON.stringify({ at: ctx.clock.now(), phones: PHONES }))
    teamPhones = TEAM_HASHES
    await drain(4)
    expect(calls.filter((c) => c.body.action === 'roster').length).toBe(before + 1)
    expect(sync.status().teamSize).toBe(TEAM_HASHES.length)
  })

  it('hash fora do formato é descartado', async () => {
    teamPhones = [...TEAM_HASHES, 'nao-e-hash', 'A'.repeat(64)]
    await enable()
    await drain(4)
    expect(sync.status().teamSize).toBe(TEAM_HASHES.length)
  })
})

describe('remetente das mensagens de grupo (contrato v1.5)', () => {
  it('mentorado → telefone + nome; equipe → telefone + nome + is_mentor; outro → só o nome; nome em número → null', async () => {
    const { question, stranger, team } = menteeGroup()
    await enable()
    await drain()
    expect(eventOf(G_ANA, question.id).sender).toEqual({ phone: ANA_PHONE, name: 'Ana', is_mentor: false })
    expect(eventOf(G_ANA, team.id).sender).toEqual({ phone: TEAM_PHONE, name: 'Rita da equipe', is_mentor: true })
    expect(eventOf(G_ANA, stranger.id).sender).toEqual({ phone: null, name: null, is_mentor: false })
    // o grupo leva só o telefone do mentorado (a equipe e quem não é ninguém ficam de fora)
    expect(eventOf(G_ANA, question.id).chat.phones).toEqual([ANA_PHONE])
    const json = JSON.stringify(sent())
    expect(json).not.toContain(BIA_PHONE)
    expect(json).not.toContain('@lid')
  })

  it('equipe pelo @lid com o par conhecido: o telefone real, nunca o @lid', () => {
    ctx.repo.upsertContact({ jid: G_ANA, isGroup: true })
    ctx.repo.setGroupMembers(G_ANA, [ANA])
    ctx.repo.saveLidPn(TEAM_LID, `${TEAM_LID_PHONE}@s.whatsapp.net`)
    const m = ctx.add(G_ANA, { senderJid: TEAM_LID, senderName: 'Bruno da equipe', text: 'oi' })
    const b = new EventBuilder({ repo: ctx.repo, roster: new Set(PHONES), team: new Set(TEAM_HASHES), pnForLid: (l) => ctx.repo.pnForLid(l) })
    expect(b.message(ctx.repo.getMessage(m.id)!)!.event).toMatchObject({ direction: 'inbound', sender: { phone: TEAM_LID_PHONE, name: 'Bruno da equipe', is_mentor: true } })
  })

  it('quem está nas duas listas manda como equipe', () => {
    ctx.repo.upsertContact({ jid: G_ANA, isGroup: true })
    ctx.repo.setGroupMembers(G_ANA, [ANA, BOTH])
    const m = ctx.add(G_ANA, { senderJid: BOTH, senderName: 'Leo da equipe', text: 'oi' })
    const b = new EventBuilder({ repo: ctx.repo, roster: new Set(PHONES), team: new Set(TEAM_HASHES) })
    const ev = b.message(ctx.repo.getMessage(m.id)!)!.event as any
    expect(ev.sender).toEqual({ phone: BOTH_PHONE, name: 'Leo da equipe', is_mentor: true })
    expect(ev.chat.phones).toEqual([ANA_PHONE])
  })
})

describe('grupo só da equipe', () => {
  it('não vai ao Copiloto: nem na carga, nem no reenvio, nem como alvo de follow-up, nem na busca', async () => {
    menteeGroup()
    teamGroup()
    const F = '44444444-4444-4444-8444-444444444444'
    pending = [{ id: F, target: { kind: 'group', chat_key: chatKey(G_TEAM) }, text: 'lembrete', author: 'Equipe · Fulana', created_at: '2026-11-26T12:00:00-03:00' }]
    await enable()
    await drain()
    expect(sentChats().has(chatKey(G_ANA))).toBe(true)
    expect(sentChats().has(chatKey(G_TEAM))).toBe(false)
    // o reenvio dos grupos também não manda
    calls = []
    sync.repairGroupsNow(new Set(PHONES))
    await drain()
    expect(sentChats().has(chatKey(G_TEAM))).toBe(false)
    expect(sentChats().has(chatKey(G_ANA))).toBe(true)
    // follow-up para ele: "conversa não encontrada"
    ctx.clock.advance(10 * 60_000)
    await drain()
    expect(ctx.repo.followups.get(F)).toMatchObject({ jid: null, status: 'failed' })
    // busca pela chave dele: nada
    const r = runCopilotoSearch(
      ctx.repo,
      { id: 's1', phoneHashes: [], chatKeys: [chatKey(G_TEAM), chatKey(G_ANA)], query: 'assunto interno', from: null, to: null, invalid: null },
      { phoneOf: (j) => phoneOfJid(j), roster: new Set(PHONES), team: new Set(TEAM_HASHES), groupAllowed: (j) => j !== G_TEAM }
    )
    expect(r.total_found).toBe(0)
  })
})

describe('"Não enviar este grupo ao Copiloto"', () => {
  it('excluído: nada sai e os pendentes saem da fila; desfeito: o que ficou de fora (30 dias) vai, com os mesmos ids', async () => {
    menteeGroup()
    await enable()
    // antes da primeira volta (os eventos estão para sair): tira o grupo
    await drain(3)
    expect(sync.save({ excludeGroup: { jid: G_ANA, excluded: true } }).ok).toBe(true)
    expect(sync.status().excludedGroups).toEqual([{ jid: G_ANA, name: 'Turma de exemplo' }])
    calls = []
    const later = ctx.add(G_ANA, { senderJid: ANA, senderName: 'Ana', text: 'outra pergunta', minutesAgo: 1 })
    await drain()
    expect(sentChats().has(chatKey(G_ANA))).toBe(false)
    expect(ctx.repo.copiloto.pendingCount()).toBe(0)
    // persistido: outra instância também não manda
    sync = makeSync()
    sync.repairGroupsNow(new Set(PHONES))
    await drain()
    expect(sentChats().has(chatKey(G_ANA))).toBe(false)
    // desfaz
    expect(sync.save({ excludeGroup: { jid: G_ANA, excluded: false } }).ok).toBe(true)
    expect(sync.status().excludedGroups).toEqual([])
    await drain()
    expect(eventOf(G_ANA, later.id)?.id).toBe(messageEventId(G_ANA, later.id))
    expect(new Set(sent().map((e: any) => e.id)).size).toBe(sent().length)
  })

  it('só grupo', () => {
    expect(sync.save({ excludeGroup: { jid: ANA, excluded: true } }).ok).toBe(false)
  })
})

describe('reenvio único da v0.12.0', () => {
  it('depois da atualização: as mensagens de grupo voltam com os mesmos ids e o remetente da equipe corrigido; o grupo só da equipe fica de fora', async () => {
    const { question, team } = menteeGroup()
    teamGroup()
    // como na v0.11.2: o servidor ainda não mandava a equipe (a mensagem dela ia como "outro")
    teamPhones = undefined
    await enable()
    await drain()
    const before = eventOf(G_ANA, team.id)
    expect(before.sender).toEqual({ phone: null, name: 'Rita da equipe', is_mentor: false })
    // banco da v0.11.2: o roster guardado sem `team`, o reenvio da v0.12.0 ainda não feito
    ctx.repo.setSetting(COPILOTO_KEYS.roster, JSON.stringify({ at: ctx.clock.now(), phones: PHONES }))
    ctx.repo.deleteSetting(COPILOTO_KEYS.teamRepairDone)
    teamPhones = TEAM_HASHES
    calls = []
    sync = makeSync()
    await drain()
    const after = eventOf(G_ANA, team.id)
    expect(after.id).toBe(before.id)
    expect(after.sender).toEqual({ phone: TEAM_PHONE, name: 'Rita da equipe', is_mentor: true })
    expect(eventOf(G_ANA, question.id).id).toBe(messageEventId(G_ANA, question.id))
    expect(sentChats().has(chatKey(G_TEAM))).toBe(false)
    expect(ctx.repo.getSetting(COPILOTO_KEYS.teamRepairDone)).toBe('1')
    // não roda de novo
    calls = []
    await drain()
    expect(sent().filter((e: any) => e.type === 'message')).toHaveLength(0)
  })

  it('sem roster com a equipe ainda (servidor fora do ar), o reenvio espera', async () => {
    menteeGroup()
    await enable()
    await drain()
    ctx.repo.setSetting(COPILOTO_KEYS.roster, JSON.stringify({ at: ctx.clock.now(), phones: PHONES }))
    ctx.repo.deleteSetting(COPILOTO_KEYS.teamRepairDone)
    fetchMock.mockImplementationOnce(async () => new Response('{}', { status: 503 }))
    sync = makeSync()
    await sync.tick()
    ctx.clock.advance(COPILOTO_LIMITS.gapMs)
    await sync.tick()
    expect(ctx.repo.getSetting(COPILOTO_KEYS.teamRepairDone)).toBeNull()
  })
})

describe('"Para responder", follow-ups e IA com a equipe', () => {
  it('a equipe respondeu no grupo do mentorado: o grupo sai de "Para responder"; o reply_state nunca aponta para a mensagem da equipe', async () => {
    const { stranger } = menteeGroup()
    // antes de saber da equipe: o grupo espera (a última não é do mentor)
    expect(ctx.repo.listContacts({ includeHidden: true }).find((c) => c.jid === G_ANA)!.awaitingReply).toBe(true)
    await enable()
    await drain()
    const g = ctx.repo.listContacts({ includeHidden: true }).find((c) => c.jid === G_ANA)!
    expect(g.awaitingReply).toBe(false)
    expect(g.needsReply).toBe(false)
    expect(ctx.repo.triageCounts().awaiting).toBe(0)
    const rs = sent().filter((e: any) => e.type === 'reply_state' && e.chat.key === chatKey(G_ANA)).at(-1)
    expect(rs).toMatchObject({ needs_reply: false, last_inbound_message_id: messageEventId(G_ANA, stranger.id) })
    // o mentorado escreve de novo: volta a esperar, desde a mensagem nova
    const again = ctx.add(G_ANA, { senderJid: ANA, text: 'e depois?', minutesAgo: 0 })
    const g2 = ctx.repo.listContacts({ includeHidden: true }).find((c) => c.jid === G_ANA)!
    expect(g2.awaitingReply).toBe(true)
    expect(g2.waitingSince).toBe(again.ts)
  })

  it('a mensagem da equipe não é resposta do mentorado (follow-up) nem do mentor (eco): isMenteeSender/isTeamSender', async () => {
    menteeGroup()
    await enable()
    await drain(4)
    expect(sync.isMenteeSender(ANA)).toBe(true)
    expect(sync.isMenteeSender(TEAM)).toBe(false)
    expect(sync.isTeamSender(TEAM)).toBe(true)
    expect(sync.isMenteeSender(BOTH)).toBe(false)
    expect(sync.isTeamSender(BIA)).toBe(false)
    // nunca é mensagem do mentor
    const m = ctx.repo.listMessages(G_ANA, 10).find((x) => x.senderJid === TEAM)!
    expect(m.fromMe).toBe(false)
    expect(m.fromTeam).toBe(true)
  })

  it('alertas e IA: o texto da equipe não é do mentorado; no prompt aparece como equipe', async () => {
    menteeGroup()
    await enable()
    await drain(4)
    const win = classifyWindow(ctx.repo, G_ANA, ctx.clock.now())
    expect(win.newMessages.every((m) => m.senderJid !== TEAM)).toBe(true)
    // a equipe respondeu por último: nada novo para sugerir
    expect(analysisContext(ctx.repo, G_ANA).newMessages).toEqual([])
    const m = ctx.repo.listMessages(G_ANA, 10).find((x) => x.senderJid === TEAM)!
    expect(render(m, true)).toMatch(/^Equipe da Saga \(/)
  })

  it('busca: a equipe aparece como mentor, com o nome', () => {
    const { team } = menteeGroup()
    const r = runCopilotoSearch(
      ctx.repo,
      { id: 's2', phoneHashes: [rosterHash(ANA_PHONE)], chatKeys: [], query: 'aula', from: null, to: null, invalid: null },
      { phoneOf: (j) => phoneOfJid(j), roster: new Set(PHONES), team: new Set(TEAM_HASHES) }
    )
    expect(r.results).toHaveLength(1)
    expect(r.results[0]).toMatchObject({ sender: 'mentor', from_mentor: false, sent_at: new Date(team.ts).toISOString() })
  })
})
