import { beforeEach, describe, expect, it } from 'vitest'
import { openDb } from '../../../src/core/db/db'
import { Repo, type AlertKind } from '../../../src/core/db/repo'
import { FakeClock } from '../../../src/core/clock'
import { ALERT_STALE_MS } from '../../../src/shared/triage'
import { setNeedsReply } from '../../../src/core/ai/needsReply'
import { rateAlert } from '../../../src/core/ai/alertFeedback'
import type { NormalizedMessage } from '../../../src/core/types'

/** v0.13.0: o ciclo de vida dos alertas (regras 1–3, motivo gravado, varredura). */
const A = '5547999998888@s.whatsapp.net'
const B = '5511988887777@s.whatsapp.net'
const G = '120363025555555555@g.us'
const TEAM = '5511900001111@s.whatsapp.net'
const NOW = 1_800_000_000_000
const H = 3_600_000
const KINDS: AlertKind[] = ['urgente', 'desanimo', 'travado', 'reuniao', 'esperando']

function msg(over: Partial<NormalizedMessage>): NormalizedMessage {
  return { id: 'm1', jid: A, fromMe: false, ts: NOW, kind: 'text', text: 'oi', mediaKeyJson: null, durationSec: null, ...over }
}

describe('ciclo de vida dos alertas (v0.13.0)', () => {
  let repo: Repo
  let clock: FakeClock

  beforeEach(() => {
    clock = new FakeClock(NOW)
    repo = new Repo(openDb(':memory:'), clock)
    repo.upsertContact({ jid: A, pushName: 'Ana' })
    repo.upsertContact({ jid: B, pushName: 'Bia' })
    repo.upsertContact({ jid: G, pushName: 'Mentoria Ana', isGroup: true })
  })

  const reasonOf = (jid: string, kind: AlertKind) => repo.listResolvedAlerts(jid, 0).find((a) => a.kind === kind)?.resolvedReason

  for (const kind of KINDS) {
    describe(`tipo ${kind}`, () => {
      it('regra 1: o mentor escreve na conversa depois → respondido', () => {
        repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
        repo.upsertAlert({ jid: A, kind, detail: 'x', msgId: 'c1' })
        expect(repo.resolveAlerts({ jids: [A] })).toEqual([])
        repo.insertMessage(msg({ id: 'me1', ts: NOW - H / 2, fromMe: true }))
        expect(repo.resolveAlerts({ jids: [A] })).toEqual([expect.objectContaining({ jid: A, reason: 'respondido' })])
        expect(repo.listAlerts(A)).toEqual([])
        expect(reasonOf(A, kind)).toBe('respondido')
      })

      it('regra 1: a equipe escreve no grupo depois → equipe', () => {
        repo.setTeamJids([TEAM])
        repo.insertMessage(msg({ id: 'g1', jid: G, ts: NOW - H, senderJid: B, isGroup: true }))
        repo.upsertAlert({ jid: G, kind, detail: 'x', msgId: 'g1' })
        repo.insertMessage(msg({ id: 'g2', jid: G, ts: NOW - H / 2, senderJid: TEAM, isGroup: true, text: 'Oi, eu ajudo' }))
        expect(repo.resolveAlerts().map((r) => r.reason)).toEqual(['equipe'])
        expect(reasonOf(G, kind)).toBe('equipe')
      })

      it('regra 1: conversa individual respondida no grupo do mentorado → grupo', () => {
        repo.setGroupMembers(G, [A, B, '5511911112222@s.whatsapp.net'])
        repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
        repo.upsertAlert({ jid: A, kind, detail: 'x', msgId: 'c1' })
        repo.insertMessage(msg({ id: 'g1', jid: G, ts: NOW - H / 2, fromMe: true, isGroup: true, text: 'Ana, respondi aqui' }))
        expect(repo.resolveAlerts({ jids: [G], individuals: true }).map((r) => r.reason)).toEqual(['grupo'])
        expect(reasonOf(A, kind)).toBe('grupo')
      })

      it('regra 1: a equipe escreve no grupo do mentorado → grupo (o "Para responder" continua só com o mentor)', () => {
        repo.setTeamJids([TEAM])
        repo.setGroupMembers(G, [A, TEAM, '5511911112222@s.whatsapp.net'])
        repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
        repo.upsertAlert({ jid: A, kind, detail: 'x', msgId: 'c1' })
        repo.insertMessage(msg({ id: 'g1', jid: G, ts: NOW - H / 2, senderJid: TEAM, isGroup: true, text: 'Ana, a equipe responde' }))
        expect(repo.resolveAlerts({ jids: [G], individuals: true }).map((r) => r.reason)).toEqual(['grupo'])
        expect(reasonOf(A, kind)).toBe('grupo')
        expect(repo.groupAnswer(A)).toBeNull()
        expect(repo.listContacts({ includeHidden: true }).find((c) => c.jid === A)!.replyDecision).toBeNull()
      })

      it('regra 2: "não precisa responder" (mentor) resolve na hora → nao_precisa', () => {
        repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
        repo.upsertAlert({ jid: A, kind, detail: 'x', msgId: 'c1' })
        repo.setUserReply(A, 'c1', false)
        expect(repo.listAlerts(A)).toEqual([])
        expect(reasonOf(A, kind)).toBe('nao_precisa')
      })

      it('regra 3: 7 dias sem mensagem nova do mentorado → expirado', () => {
        repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
        repo.upsertAlert({ jid: A, kind, detail: 'x', msgId: 'c1' })
        clock.advance(ALERT_STALE_MS - 1)
        expect(repo.resolveAlerts()).toEqual([])
        clock.advance(1)
        expect(repo.resolveAlerts().map((r) => r.reason)).toEqual(['expirado'])
        expect(reasonOf(A, kind)).toBe('expirado')
      })
    })
  }

  it('regra 2: a IA ou a regra do agradecimento dizendo "não precisa" resolve todos os tipos; "precisa" não', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
    for (const k of KINDS) repo.upsertAlert({ jid: A, kind: k, detail: 'x', msgId: 'c1' })
    repo.setAppReply({ jid: A, msgId: 'c1', needs: true, reason: null, source: 'ai' })
    expect(repo.listAlerts(A)).toHaveLength(5)
    repo.insertMessage(msg({ id: 'c2', ts: NOW - H / 2, text: 'obrigada!' }))
    repo.setAppReply({ jid: A, msgId: 'c2', needs: false, reason: 'agradecimento', source: 'rule' })
    expect(repo.listAlerts(A)).toEqual([])
    expect(repo.listResolvedAlerts(A, 0).map((a) => a.resolvedReason)).toEqual(Array(5).fill('nao_precisa'))
  })

  it('regra 2: "não precisa" numa mensagem anterior ao alerta não resolve', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - 2 * H }))
    repo.setAppReply({ jid: A, msgId: 'c1', needs: false, reason: 'ok', source: 'rule' })
    repo.insertMessage(msg({ id: 'c2', ts: NOW - H }))
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'x', msgId: 'c2' })
    expect(repo.resolveAlerts()).toEqual([])
    expect(repo.listAlerts(A)).toHaveLength(1)
  })

  it('regra 2 pelo setNeedsReply (botão "Não precisa responder") resolve todos os tipos, desânimo incluído', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
    repo.upsertAlert({ jid: A, kind: 'desanimo', detail: 'cansada', msgId: 'c1' })
    repo.upsertAlert({ jid: A, kind: 'esperando', detail: 'x', msgId: 'c1' })
    setNeedsReply(repo, A, false, { code: 'outro', text: 'já resolvido' })
    expect(repo.listAlerts(A)).toEqual([])
    expect(reasonOf(A, 'desanimo')).toBe('nao_precisa')
  })

  it('regra 3: mensagem nova do mentorado reinicia os 7 dias', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
    repo.upsertAlert({ jid: A, kind: 'travado', detail: 'x', msgId: 'c1' })
    clock.advance(5 * 24 * H)
    repo.insertMessage(msg({ id: 'c2', ts: clock.now() }))
    clock.advance(3 * 24 * H)
    expect(repo.resolveAlerts()).toEqual([])
    clock.advance(4 * 24 * H)
    expect(repo.resolveAlerts().map((r) => r.reason)).toEqual(['expirado'])
  })

  it('equipe num grupo grande (sem @ nem citação) não resolve a conversa individual', () => {
    repo.setTeamJids([TEAM])
    repo.setGroupMembers(G, [A, TEAM, ...Array.from({ length: 12 }, (_, i) => `55119000000${String(i).padStart(2, '0')}@s.whatsapp.net`)])
    repo.insertMessage(msg({ id: 'c1', ts: NOW - H }))
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'x', msgId: 'c1' })
    repo.insertMessage(msg({ id: 'g1', jid: G, ts: NOW - H / 2, senderJid: TEAM, isGroup: true }))
    expect(repo.resolveAlerts()).toEqual([])
  })

  it('mensagem de outro participante (não equipe) no grupo não resolve', () => {
    repo.setTeamJids([TEAM])
    repo.insertMessage(msg({ id: 'g1', jid: G, ts: NOW - H, senderJid: B, isGroup: true }))
    repo.upsertAlert({ jid: G, kind: 'urgente', detail: 'x', msgId: 'g1' })
    repo.insertMessage(msg({ id: 'g2', jid: G, ts: NOW - H / 2, senderJid: A, isGroup: true }))
    expect(repo.resolveAlerts()).toEqual([])
  })

  it('alerta marcado pelo mentor conta a partir de quando ele marcou', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - 3 * H }))
    repo.insertMessage(msg({ id: 'me', ts: NOW - 2 * H, fromMe: true }))
    repo.upsertAlert({ jid: A, kind: 'desanimo', detail: 'x', msgId: 'c1', source: 'user' })
    expect(repo.resolveAlerts()).toEqual([])
    clock.advance(H)
    repo.insertMessage(msg({ id: 'me2', ts: clock.now(), fromMe: true }))
    expect(repo.resolveAlerts().map((r) => r.reason)).toEqual(['respondido'])
  })

  it('varredura única (alertas ativos de antes da atualização): cada um com o seu motivo; o resto fica', () => {
    repo.setTeamJids([TEAM])
    repo.setGroupMembers(G, [A, TEAM])
    // A: respondido (desânimo também); B: ainda precisa de ação; G: a equipe respondeu
    repo.insertMessage(msg({ id: 'a1', ts: NOW - 3 * H }))
    repo.upsertAlert({ jid: A, kind: 'desanimo', detail: 'x', msgId: 'a1' })
    repo.insertMessage(msg({ id: 'a2', ts: NOW - 2 * H, fromMe: true }))
    repo.insertMessage(msg({ id: 'b1', jid: B, ts: NOW - H }))
    repo.upsertAlert({ jid: B, kind: 'urgente', detail: 'x', msgId: 'b1' })
    repo.insertMessage(msg({ id: 'g1', jid: G, ts: NOW - 3 * H, senderJid: A, isGroup: true }))
    repo.upsertAlert({ jid: G, kind: 'travado', detail: 'x', msgId: 'g1' })
    repo.insertMessage(msg({ id: 'g2', jid: G, ts: NOW - 2 * H, senderJid: TEAM, isGroup: true }))
    expect(repo.triageCounts().withAlerts).toBe(3)
    const done = repo.resolveAlerts()
    expect(done.map((d) => [d.jid, d.reason]).sort()).toEqual([
      [G, 'equipe'],
      [A, 'respondido']
    ])
    expect(repo.triageCounts().withAlerts).toBe(1)
    expect(repo.listAlerts().map((a) => a.jid)).toEqual([B])
    // a varredura de novo não muda nada
    expect(repo.resolveAlerts()).toEqual([])
  })

  it('mensagem nova depois da resolução cria um alerta novo normalmente (o resolvido fica no histórico)', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - 2 * H }))
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'primeiro', msgId: 'c1' })
    repo.insertMessage(msg({ id: 'me', ts: NOW - H, fromMe: true }))
    repo.resolveAlerts()
    repo.insertMessage(msg({ id: 'c2', ts: NOW }))
    expect(repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'segundo', msgId: 'c2' })).toBe(true)
    expect(repo.resolveAlerts()).toEqual([])
    expect(repo.listAlerts(A).map((a) => a.detail)).toEqual(['segundo'])
    expect(repo.listResolvedAlerts(A, 0).map((a) => [a.detail, a.resolvedReason])).toEqual([['primeiro', 'respondido']])
  })

  it('"Resolver" e 👎 gravam o motivo manual; 👍/👎 continuam valendo no alerta resolvido (exato, sem trocar pelo ativo)', () => {
    repo.insertMessage(msg({ id: 'c1', ts: NOW - 2 * H }))
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'primeiro', msgId: 'c1' })
    const first = repo.listAlerts(A)[0].id
    repo.insertMessage(msg({ id: 'me', ts: NOW - H, fromMe: true }))
    repo.resolveAlerts()
    repo.insertMessage(msg({ id: 'c2', ts: NOW }))
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'segundo', msgId: 'c2' })
    expect(rateAlert(repo, first, 'down', { code: 'brincadeira' }, true)).toEqual({ changed: false, note: null })
    expect(repo.getAlert(first)!.rating).toBe('down')
    expect(repo.listAlerts(A)).toHaveLength(1)
    expect(repo.listAlerts(A)[0].rating).toBeNull()
    expect(repo.listResolvedAlerts(A, 0)[0]).toMatchObject({ id: first, rating: 'down', resolvedReason: 'respondido' })
    expect(repo.dismissAlert(A, 'urgente')).toBe(true)
    expect(repo.listResolvedAlerts(A, 0)[0]).toMatchObject({ detail: 'segundo', resolvedReason: 'manual' })
  })
})
