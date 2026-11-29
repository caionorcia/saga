/**
 * v0.12.2: avaliações que o SagaZap recusava sem explicar ("Não foi possível salvar a avaliação"). Cada caminho de
 * falha: alerta da tela que já mudou, grupo em que a equipe (ou o mentor) falou por último, decisão que mudou entre a
 * tela e o clique, e o código estável que atravessa o IPC. Números e nomes fictícios.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { openDb } from '../../../src/core/db/db'
import { Repo } from '../../../src/core/db/repo'
import { FakeClock } from '../../../src/core/clock'
import { FeedbackError, rateAlert, reportMissedAlert } from '../../../src/core/ai/alertFeedback'
import { ReplyFeedbackError, confirmNoReply, setNeedsReply } from '../../../src/core/ai/needsReply'
import {
  ALERT_GONE_NOTE,
  ALERT_RESOLVED_SAVED_NOTE,
  ANSWERED_NOTE,
  FEEDBACK_ERROR_TEXT,
  TEAM_ANSWERED_NOTE,
  feedbackErrorCode,
  feedbackErrorText
} from '../../../src/shared/feedbackErrors'
import type { NormalizedMessage } from '../../../src/core/types'

const NOW = 1_764_000_000_000
const MIN = 60_000
const A = '5547999998888@s.whatsapp.net'
const G = '120363025555555555@g.us'
const ANA_IN_G = '5547999998888@s.whatsapp.net'
const TEAM = '5511977776666@s.whatsapp.net'

let repo: Repo
let seq = 0
const add = (jid: string, o: Partial<NormalizedMessage> & { minutesAgo: number }) =>
  repo.insertMessage({
    id: `m${++seq}`,
    jid,
    fromMe: false,
    kind: 'text',
    text: 'texto',
    mediaKeyJson: null,
    durationSec: null,
    ...(jid.endsWith('@g.us') ? { isGroup: true } : {}),
    ...o,
    ts: NOW - o.minutesAgo * MIN
  })
const contact = (jid: string) => repo.listContacts({ includeHidden: true }).find((c) => c.jid === jid)!

beforeEach(() => {
  seq = 0
  repo = new Repo(openDb(':memory:'), new FakeClock(NOW))
  repo.upsertContact({ jid: A, pushName: 'Ana' })
  repo.upsertContact({ jid: G, pushName: 'Mentoria Ana', isGroup: true })
  repo.setTeamJids([TEAM])
})

describe('alerta da tela que já mudou (varredura/reclassificação)', () => {
  it('alerta que não existe mais: não é erro, vira "já tinha sido resolvido"', () => {
    expect(rateAlert(repo, 999, 'up')).toEqual({ changed: false, note: ALERT_GONE_NOTE })
    expect(rateAlert(repo, 999, 'down', { code: 'outro' })).toEqual({ changed: false, note: ALERT_GONE_NOTE })
  })

  it('alerta resolvido e substituído por outro do mesmo tipo: a avaliação vale para o atual', () => {
    add(A, { minutesAgo: 30, text: 'Preciso de ajuda urgente' })
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'velho', msgId: 'm1' })
    const old = repo.listAlerts(A)[0].id
    repo.dismissAlertById(old)
    add(A, { minutesAgo: 10, text: 'Ainda preciso, é urgente' })
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'novo', msgId: 'm2' })
    const cur = repo.listAlerts(A)[0].id
    expect(cur).not.toBe(old)
    const r = rateAlert(repo, old, 'down', { code: 'exagerado' })
    expect(r).toEqual({ changed: true, note: null })
    expect(repo.listAlerts(A)).toEqual([])
    expect(repo.listFeedback()[0]).toMatchObject({ alertId: cur, verdict: 'down', msgId: 'm2' })
  })

  it('alerta resolvido sem outro no lugar: salva a avaliação e avisa', () => {
    add(A, { minutesAgo: 30, text: 'Preciso de ajuda urgente' })
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'x', msgId: 'm1' })
    const id = repo.listAlerts(A)[0].id
    repo.dismissAlertById(id)
    expect(rateAlert(repo, id, 'up')).toEqual({ changed: false, note: ALERT_RESOLVED_SAVED_NOTE })
    expect(repo.listFeedback()[0]).toMatchObject({ alertId: id, verdict: 'up' })
  })
})

describe('última mensagem do mentor ou da equipe', () => {
  const seedGroup = () => {
    add(G, { minutesAgo: 3 * 24 * 60 + 30, fromMe: true, text: 'Bom dia, turma' })
    add(G, { minutesAgo: 3 * 24 * 60, senderJid: ANA_IN_G, text: 'Mentor, segue minha dúvida sobre a aula' })
    add(G, { minutesAgo: 60, senderJid: TEAM, senderName: 'Rita da equipe', text: 'Oi! Já te respondo no privado' })
  }

  it('grupo em que a equipe falou por último: "Não precisa responder" salva para a última mensagem do mentorado', () => {
    seedGroup()
    repo.upsertAlert({ jid: G, kind: 'esperando', detail: 'Sem resposta há mais de 2 dias.', msgId: 'm2' })
    const alertId = repo.listAlerts(G)[0].id
    expect(contact(G).awaitingReply).toBe(false)
    const r = setNeedsReply(repo, G, false, { code: 'respondi_grupo' })
    expect(r.note).toBe(TEAM_ANSWERED_NOTE)
    expect(repo.listReplyFeedback()[0]).toMatchObject({ jid: G, msgId: 'm2', alertId, verdict: 'reply_not_needed', reasonCode: 'respondi_grupo' })
    expect(repo.listReplyFeedback()[0].contextText).toContain('segue minha dúvida')
    expect(repo.listAlerts(G)).toEqual([])
  })

  it('grupo em que a equipe falou por último: 👍 no "esperando" (Precisa sim) também salva, sem erro', () => {
    seedGroup()
    repo.upsertAlert({ jid: G, kind: 'esperando', detail: 'Sem resposta há mais de 2 dias.', msgId: 'm2' })
    const id = repo.listAlerts(G)[0].id
    expect(rateAlert(repo, id, 'up').note).toBe(TEAM_ANSWERED_NOTE)
    expect(repo.listReplyFeedback()[0]).toMatchObject({ msgId: 'm2', verdict: 'reply_needed', alertId: id })
  })

  it('o mentor falou por último: sucesso com o aviso "já foi respondida", nada gravado', () => {
    add(A, { minutesAgo: 30, text: 'Pode revisar?' })
    add(A, { minutesAgo: 10, fromMe: true, text: 'Revisei' })
    repo.upsertAlert({ jid: A, kind: 'esperando', detail: 'x', msgId: 'm1' })
    expect(setNeedsReply(repo, A, false, { code: 'outro' })).toEqual({ changed: true, note: ANSWERED_NOTE })
    expect(setNeedsReply(repo, A, true)).toEqual({ changed: false, note: ANSWERED_NOTE })
    expect(confirmNoReply(repo, A)).toEqual({ changed: false, note: ANSWERED_NOTE })
    expect(repo.listReplyFeedback()).toEqual([])
    expect(repo.listAlerts(A)).toEqual([])
  })

  it('sem motivo continua recusado, com código', () => {
    add(A, { minutesAgo: 30, text: 'Pode revisar?' })
    expect(() => setNeedsReply(repo, A, false)).toThrow(ReplyFeedbackError)
    try {
      setNeedsReply(repo, A, false)
    } catch (e) {
      expect(feedbackErrorCode(e)).toBe('no_reason')
    }
  })
})

describe('decisão que mudou entre a tela e o clique', () => {
  it('👍 em "O SagaZap acha que não precisa" depois que a IA mudou de ideia: recusa com o motivo "reply_changed"', () => {
    add(A, { minutesAgo: 30, text: 'Segue o comprovante' })
    repo.setAppReply({ jid: A, msgId: 'm1', needs: false, reason: 'Só informou', source: 'ai' })
    // chegou outra mensagem do contato (a decisão era sobre a anterior)
    add(A, { minutesAgo: 5, text: 'E o boleto?' })
    let err: unknown
    try {
      confirmNoReply(repo, A)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(ReplyFeedbackError)
    expect(feedbackErrorCode(err)).toBe('reply_changed')
  })

  it('👍 de novo depois de o mentor já ter confirmado: não é erro', () => {
    add(A, { minutesAgo: 30, text: 'Segue o comprovante' })
    repo.setAppReply({ jid: A, msgId: 'm1', needs: false, reason: 'Só informou', source: 'ai' })
    confirmNoReply(repo, A)
    repo.setAppReply({ jid: A, msgId: 'm1', needs: true, reason: 'mudou', source: 'ai' })
    expect(confirmNoReply(repo, A)).toEqual({ changed: false, note: null })
  })
})

describe('códigos estáveis através do IPC', () => {
  const electron = (inner: string) => new Error(`Error invoking remote method 'saga:setNeedsReply': Error: ${inner}`)

  it('códigos conhecidos viram o motivo em português', () => {
    expect(feedbackErrorText(electron('[no_reason] falta o motivo'))).toBe(FEEDBACK_ERROR_TEXT.no_reason)
    expect(feedbackErrorText(electron('[invalid_args] argumentos inválidos para setNeedsReply'))).toBe(FEEDBACK_ERROR_TEXT.invalid_args)
    expect(feedbackErrorText(electron('[reply_changed] x'))).toBe(FEEDBACK_ERROR_TEXT.reply_changed)
  })

  it('erro sem código: mostra o detalhe sem o prefixo do Electron', () => {
    const t = feedbackErrorText(electron('database is locked'))
    expect(t).toContain('database is locked')
    expect(t).not.toContain('Error invoking remote method')
  })

  it('os erros do núcleo levam o código', () => {
    add(A, { minutesAgo: 5, text: 'oi' })
    repo.upsertContact({ jid: '5511900000000@s.whatsapp.net', pushName: 'Outra' })
    add('5511900000000@s.whatsapp.net', { minutesAgo: 4, text: 'outra conversa' })
    const codeOf = (fn: () => unknown) => {
      try {
        fn()
      } catch (e) {
        expect(e).toBeInstanceOf(FeedbackError)
        return feedbackErrorCode(e)
      }
      return null
    }
    expect(codeOf(() => reportMissedAlert(repo, A, 'esperando', null, null))).toBe('invalid_kind')
    expect(codeOf(() => reportMissedAlert(repo, A, 'urgente', 'm2', null))).toBe('message_not_found')
    repo.upsertAlert({ jid: A, kind: 'esperando', detail: 'x', msgId: 'm1' })
    expect(codeOf(() => rateAlert(repo, repo.listAlerts(A)[0].id, 'down', { code: 'outro' }))).toBe('esperando_down')
    repo.upsertAlert({ jid: A, kind: 'urgente', detail: 'x', msgId: 'm1' })
    expect(codeOf(() => rateAlert(repo, repo.listAlerts(A).find((a) => a.kind === 'urgente')!.id, 'down'))).toBe('no_reason')
  })
})
