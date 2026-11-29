import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WAMessage } from '@whiskeysockets/baileys'
import { COPILOTO_LIMITS, CopilotoSync } from '../../../src/core/copiloto/sync'
import { EventBuilder, type ReplyStateEvent } from '../../../src/core/copiloto/events'
import { replyStateEventId } from '../../../src/core/copiloto/identity'
import { normalize, ownerMentioned } from '../../../src/core/wa/normalize'
import { applyReplyRule, isAckOnly, ruleSaysNoReply } from '../../../src/core/ai/needsReply'
import type { MessageRow } from '../../../src/core/db/repo'
import { ANA, BIA, G_ANA, ROSTER_PHONES, WEBHOOK, fakeCipher, rosterOf, setup } from './helpers'

/**
 * v0.12.1 (contrato v1.6): `mentions_me` no reply_state e "agradecimento não precisa de resposta". Números e nomes
 * fictícios.
 */

/** as minhas formas (o dono do WhatsApp): telefone com dispositivo e @lid com dispositivo, como vêm em `creds.me` */
const OWN_PN = '5511900001111'
const OWN = { ownJid: `${OWN_PN}:7@s.whatsapp.net`, ownLid: '900000000000001:7@lid' }
const OWN_PN_JID = `${OWN_PN}@s.whatsapp.net`
const OWN_LID_JID = '900000000000001@lid'
/** alguém da equipe (fictício) */
const TEAM_PHONE = '5511966665555'
const TEAM = `${TEAM_PHONE}@s.whatsapp.net`
/** remetente @lid sem telefone conhecido */
const UNKNOWN_LID = '777777777777777@lid'

const PHONES = rosterOf(ROSTER_PHONES)
const TEAM_HASHES = rosterOf([TEAM_PHONE, '551166665555'])

function wa(message: any, participant = ANA): WAMessage {
  return { key: { remoteJid: G_ANA, fromMe: false, id: 'M1', participant }, messageTimestamp: 1763900000, message } as WAMessage
}
const ctxInfo = (mentionedJid: string[], extra: any = {}) => ({ contextInfo: { mentionedJid, ...extra } })

describe('menções (@) nas mensagens de grupo do contato', () => {
  it.each([
    ['telefone', [OWN_PN_JID]],
    ['@lid', [OWN_LID_JID]],
    ['telefone com dispositivo', [`${OWN_PN}:3@s.whatsapp.net`]],
    ['@lid com dispositivo', ['900000000000001:2@lid']],
    ['@hosted.lid', ['900000000000001@hosted.lid']],
    ['entre outras menções', [BIA, OWN_LID_JID]]
  ])('texto que me menciona pelo %s → true', (_n, jids) => {
    const n = normalize(wa({ extendedTextMessage: { text: '@Mentor olha isso', ...ctxInfo(jids) } }), OWN)!
    expect(n.mentionsOwner).toBe(true)
  })

  it('legendas de imagem, vídeo e documento também contam; a menção guardada vem normalizada', () => {
    const img = normalize(wa({ imageMessage: { caption: '@Mentor segue', ...ctxInfo(['900000000000001:4@lid']) } }), OWN)!
    expect(img).toMatchObject({ kind: 'other', text: '@Mentor segue', mentionsOwner: true, mentioned: [OWN_LID_JID] })
    const vid = normalize(wa({ videoMessage: { caption: 'vejam', ...ctxInfo([`${OWN_PN}:9@s.whatsapp.net`]) } }), OWN)!
    expect(vid.mentionsOwner).toBe(true)
    const doc = normalize(
      wa({ documentWithCaptionMessage: { message: { documentMessage: { fileName: 'a.pdf', caption: 'oi', ...ctxInfo([OWN_PN_JID]) } } } }),
      OWN
    )!
    expect(doc.mentionsOwner).toBe(true)
  })

  it('sem menção, menção a outra pessoa ou só citação de uma mensagem minha → false', () => {
    expect(normalize(wa({ conversation: 'oi' }), OWN)!.mentionsOwner).toBe(false)
    expect(normalize(wa({ extendedTextMessage: { text: '@Bia', ...ctxInfo([BIA]) } }), OWN)!.mentionsOwner).toBe(false)
    const quote = normalize(wa({ extendedTextMessage: { text: 'isso', contextInfo: { participant: OWN_PN_JID, stanzaId: 'Q' } } }), OWN)!
    expect(quote).toMatchObject({ mentionsMe: true, mentionsOwner: false })
  })

  it('não se sabe (null) quando a forma mencionada é de um tipo que eu não conheço; minhas mensagens não guardam', () => {
    expect(ownerMentioned(['123456789000000@lid'], { ownJid: OWN.ownJid })).toBeNull()
    expect(ownerMentioned([BIA], { ownLid: OWN.ownLid })).toBeNull()
    expect(ownerMentioned([], {})).toBe(false)
    expect(ownerMentioned([OWN_PN_JID], { ownJid: OWN.ownJid })).toBe(true)
    const mine = normalize({ ...wa({ extendedTextMessage: { text: '@Ana', ...ctxInfo([ANA]) } }), key: { remoteJid: G_ANA, fromMe: true, id: 'M2' } } as WAMessage, OWN)!
    expect(mine.mentionsOwner).toBeUndefined()
    expect(mine.mentioned).toBeUndefined()
  })
})

describe('reply_state.mentions_me (só grupo, a última mensagem do mentorado)', () => {
  let ctx: ReturnType<typeof setup>
  const builder = () => new EventBuilder({ repo: ctx.repo, roster: new Set(PHONES), team: new Set(TEAM_HASHES), pnForLid: (l) => ctx.repo.pnForLid(l) })
  const state = () => builder().replyState(G_ANA)!.event as ReplyStateEvent

  beforeEach(() => {
    ctx = setup()
    ctx.repo.upsertContact({ jid: G_ANA, isGroup: true, pushName: 'Turma de exemplo', nameRank: 2 })
    ctx.repo.setGroupMembers(G_ANA, [ANA, TEAM, BIA])
    ctx.repo.setTeamJids([TEAM])
  })

  it('a última do mentorado me menciona → true; não menciona → false', () => {
    ctx.add(G_ANA, { senderJid: ANA, text: '@Mentor pode ver?', mentioned: [OWN_LID_JID], mentionsOwner: true, minutesAgo: 10 })
    expect(state().mentions_me).toBe(true)
    ctx.add(G_ANA, { senderJid: ANA, text: 'e mais uma coisa', mentioned: [], mentionsOwner: false, minutesAgo: 5 })
    expect(state().mentions_me).toBe(false)
  })

  it('mensagem guardada antes da v0.12.1 (menção desconhecida): o campo não vai', () => {
    ctx.add(G_ANA, { senderJid: ANA, text: 'antiga', minutesAgo: 10 })
    expect(state()).not.toHaveProperty('mentions_me')
  })

  it('a da equipe e a de quem não é mentorado não contam: vale a última do mentorado', () => {
    ctx.add(G_ANA, { senderJid: ANA, text: '@Mentor dúvida', mentioned: [OWN_PN_JID], mentionsOwner: true, minutesAgo: 20 })
    ctx.add(G_ANA, { senderJid: TEAM, senderName: 'Pessoa da equipe', text: 'já vejo', mentioned: [], mentionsOwner: false, minutesAgo: 15 })
    ctx.add(G_ANA, { senderJid: BIA, senderName: 'Convidada', text: 'oi', mentioned: [], mentionsOwner: false, minutesAgo: 10 })
    expect(state().mentions_me).toBe(true)
  })

  it('remetente sem telefone conhecido antes da do mentorado: não se sabe qual é a última dele → omitido', () => {
    ctx.add(G_ANA, { senderJid: ANA, text: '@Mentor', mentioned: [OWN_PN_JID], mentionsOwner: true, minutesAgo: 20 })
    ctx.add(G_ANA, { senderJid: UNKNOWN_LID, text: 'oi', mentioned: [], mentionsOwner: false, minutesAgo: 10 })
    expect(state()).not.toHaveProperty('mentions_me')
    // v0.12.1: com a equipe conhecida, a mensagem de um @lid sem telefone continua sendo do contato (o SQL da equipe
    // dava NULL para o remetente sem telefone e a escondia: a conversa ficava sem "esperando desde")
    expect(ctx.repo.copiloto.lastInbound(G_ANA)).toMatchObject({ ts: ctx.clock.now() - 10 * 60_000 })
    expect(ctx.repo.listContacts({ includeHidden: true }).find((c) => c.jid === G_ANA)).toMatchObject({ awaitingReply: true, waitingSince: expect.any(Number) })
  })

  it('nenhuma mensagem do mentorado (só da equipe): omitido; conversa individual: omitido', () => {
    ctx.add(G_ANA, { senderJid: TEAM, text: 'aviso', mentioned: [OWN_PN_JID], mentionsOwner: true, minutesAgo: 10 })
    expect(state()).not.toHaveProperty('mentions_me')
    ctx.add(ANA, { text: 'oi', minutesAgo: 5 })
    expect(builder().replyState(ANA)!.event).not.toHaveProperty('mentions_me')
  })

  it('a mesma mensagem chegando de novo com a menção conhecida atualiza (era desconhecida)', () => {
    const m = ctx.add(G_ANA, { senderJid: ANA, text: '@Mentor', minutesAgo: 10 })
    expect(state()).not.toHaveProperty('mentions_me')
    ctx.repo.insertMessage({ ...m, mentioned: [OWN_LID_JID], mentionsOwner: true })
    expect(state().mentions_me).toBe(true)
  })
})

describe('agradecimento não precisa de resposta (regra sem IA, v1.6)', () => {
  const msg = (text: string): MessageRow => ({
    id: 'x', jid: ANA, fromMe: false, ts: 1, kind: 'text', text, mediaKeyJson: null, durationSec: null,
    audioPath: null, transcript: null, transcriptStatus: null, senderJid: null, senderName: null, senderLabel: null, mentionsMe: false
  })

  it.each([
    'Valeu Ana!', 'Valeu, Ana! 🙏', 'Combinado', 'Fechou', '🙏', 'Obrigado(a)', 'Obrigada!!', 'Show', 'Top', 'Beleza', 'Ok',
    'Perfeito', 'Tmj', '👍', 'Até mais', 'Boa noite', 'BOA NOITE, ANA', 'obrigadão', 'Muito obrigado pela ajuda, Ana!',
    'Ana, obrigada!', 'Show de bola', 'Gratidão 🙏', 'Combinado, Ana! 👍', 'Perfeito, obrigada'
  ])('"%s" → só agradecimento', (t) => expect(isAckOnly(msg(t))).toBe(true))

  it.each([
    'Valeu, mas tenho uma dúvida', 'Combinado? ', 'Ok, preciso de ajuda', 'Obrigado, pode me ligar', 'Valeu! Quando é a aula',
    'Obrigado Ana Maria', 'Valeu, Preciso', 'Boa tarde', 'Bom dia', 'valeu ana como faço', 'Obrigado, como faço o módulo 2 depois da aula'
  ])('"%s" → fica para a IA', (t) => expect(isAckOnly(msg(t))).toBe(false))

  it('individual e grupo: a última mensagem é só agradecimento → decide a regra; pedido antes dela na mesma espera → IA', () => {
    const ctx = setup()
    ctx.add(ANA, { text: 'Mandei o relatório', minutesAgo: 30 })
    ctx.add(ANA, { text: 'Valeu, Ana! 🙏', minutesAgo: 20 })
    expect(applyReplyRule(ctx.repo, ANA)).toBe(true)
    expect(ctx.repo.getReplyCheck(ANA)).toMatchObject({ appNeeds: false, appSource: 'rule' })

    ctx.repo.upsertContact({ jid: G_ANA, isGroup: true })
    ctx.add(G_ANA, { senderJid: ANA, text: 'Pode revisar meu texto?', minutesAgo: 15 })
    ctx.add(G_ANA, { senderJid: ANA, text: 'Obrigada!', minutesAgo: 14 })
    expect(ruleSaysNoReply(ctx.repo, G_ANA)).toBeNull()
    ctx.add(G_ANA, { fromMe: true, text: 'Revisei', minutesAgo: 10 })
    ctx.add(G_ANA, { senderJid: ANA, text: 'Fechou, tmj', minutesAgo: 5 })
    expect(applyReplyRule(ctx.repo, G_ANA)).toBe(true)
  })
})

describe('reply_state reenviado na hora com o mesmo id (decided_by rule)', () => {
  let ctx: ReturnType<typeof setup>
  let calls: Array<{ body: any }>
  const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? ''))
    calls.push({ body })
    if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: PHONES, team_phones: TEAM_HASHES }), { status: 200 })
    if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 1, followups: [] }), { status: 200 })
    if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
    if (body.action === 'group_membership') return new Response(JSON.stringify({ results: [] }), { status: 200 })
    if (body.events) return new Response(JSON.stringify({ results: body.events.map((e: { id: string }) => ({ id: e.id, status: 'stored' })) }), { status: 200 })
    return new Response(JSON.stringify({}), { status: 200 })
  })

  it('o "obrigado" chega: o reply_state da conversa vai de novo, mesmo id, needs_reply false', async () => {
    ctx = setup()
    calls = []
    const sync = new CopilotoSync({
      repo: ctx.repo,
      cipher: fakeCipher,
      clock: ctx.clock,
      fetchImpl: fetchMock as unknown as typeof fetch,
      pnForLid: (lid) => ctx.repo.pnForLid(lid),
      waReady: () => true
    })
    expect(sync.save({ url: WEBHOOK }).ok).toBe(true)
    expect(sync.generateCode().ok).toBe(true)
    expect(sync.save({ enabled: true }).ok).toBe(true)
    const drain = async () => {
      for (let i = 0; i < 40; i++) {
        const next = await sync.tick()
        if (next === null) return
        if (ctx.repo.copiloto.pendingCount() === 0 && ctx.repo.copiloto.dirtyCount() === 0 && i > 4) return
        ctx.clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
      }
    }
    ctx.add(ANA, { text: 'Qual o link da aula?', minutesAgo: 30 })
    ctx.add(ANA, { fromMe: true, text: 'Segue o link', minutesAgo: 20 })
    await drain()
    ctx.add(ANA, { text: 'Valeu, Ana! 🙏', minutesAgo: 1 })
    expect(applyReplyRule(ctx.repo, ANA)).toBe(true)
    await drain()
    const states = calls.filter((c) => c.body.events).flatMap((c) => c.body.events).filter((e: any) => e.type === 'reply_state')
    const last = states.at(-1)
    expect(states.every((e: any) => e.id === replyStateEventId(ANA))).toBe(true)
    expect(states.length).toBeGreaterThanOrEqual(2)
    expect(last).toMatchObject({ needs_reply: false, decided_by: 'rule', resolution: 'not_needed' })
  })
})
