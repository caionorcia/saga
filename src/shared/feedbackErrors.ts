/**
 * v0.12.2: por que uma avaliação (👍/👎, "Não precisa responder", "Precisa sim", "Faltou um alerta?") não foi salva.
 * O Electron só leva a mensagem do erro pelo IPC (a classe se perde e ganha o prefixo "Error invoking remote method
 * '…': Error: "), então o processo principal manda um código estável no começo da mensagem: "[codigo] detalhe".
 * A interface tira o prefixo do Electron, lê o código e mostra o motivo em português simples.
 */

export const FEEDBACK_ERROR_CODES = [
  'no_reason',
  'not_waiting',
  'reply_changed',
  'esperando_down',
  'invalid_kind',
  'message_not_found',
  'invalid_args',
  'untrusted',
  'db',
  'unknown'
] as const
export type FeedbackErrorCode = (typeof FEEDBACK_ERROR_CODES)[number]

/** O que a interface mostra para cada código (o detalhe técnico fica de fora). */
export const FEEDBACK_ERROR_TEXT: Record<Exclude<FeedbackErrorCode, 'unknown'>, string> = {
  no_reason: 'Não foi possível salvar: escolha um motivo antes de salvar.',
  not_waiting: 'Não foi possível salvar: esta conversa ainda não tem mensagens do contato.',
  reply_changed:
    'Não foi possível salvar: a conversa mudou enquanto você olhava (chegou mensagem nova ou o SagaZap reavaliou). A tela foi atualizada: confira e avalie de novo.',
  esperando_down: 'Não foi possível salvar: para o alerta "Sem resposta", use "Não precisa responder".',
  invalid_kind: 'Não foi possível salvar: esse tipo de alerta não pode ser marcado à mão.',
  message_not_found:
    'Não foi possível salvar: a mensagem escolhida não está nesta conversa. Escolha outra ou "Nenhuma em especial".',
  invalid_args:
    'Não foi possível salvar: o SagaZap não reconheceu os dados desta avaliação. Feche e abra a conversa e tente de novo; se continuar, copie o diagnóstico em Configurações.',
  untrusted: 'Não foi possível salvar: o pedido não veio da janela do SagaZap.',
  db: 'Erro interno ao salvar (banco). Tente de novo; se repetir, mande o diagnóstico.'
}

/** v0.12.4: erro do banco local (node:sqlite: `code` 'ERR_SQLITE_ERROR', ou "SQLITE"/"constraint failed" na mensagem). */
export function isDbError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const code = (err as { code?: unknown }).code
  return code === 'ERR_SQLITE_ERROR' || /\bSQLITE_|constraint failed|database is locked|no such (?:table|column)/i.test(err.message)
}

/** Avaliação salva (ou não precisava salvar), com um aviso curto para a tela quando o resultado não é o esperado. */
export interface FeedbackResult {
  note: string | null
}

/** A conversa já foi respondida (a última mensagem é do mentor ou, num grupo, da equipe). */
export const ANSWERED_NOTE = 'Essa conversa já foi respondida (por você ou pela equipe).'
/** Grupo em que a equipe respondeu por último: a avaliação vale para a última mensagem do mentorado. */
export const TEAM_ANSWERED_NOTE = 'Avaliação salva. A equipe já respondeu esta conversa.'
/** O alerta da tela já não existe ou já tinha sido resolvido. */
export const ALERT_GONE_NOTE = 'Esse alerta já tinha sido resolvido.'
/** O alerta da tela já tinha sido resolvido, mas a avaliação foi guardada. */
export const ALERT_RESOLVED_SAVED_NOTE = 'Avaliação salva. Esse alerta já tinha sido resolvido.'

/** "[codigo] detalhe": a mensagem do erro que atravessa o IPC. */
export const codedMessage = (code: FeedbackErrorCode, detail: string): string => `[${code}] ${detail}`

const isCode = (v: string): v is FeedbackErrorCode => (FEEDBACK_ERROR_CODES as readonly string[]).includes(v)

/** O código de um erro (o "[codigo]" da mensagem), ou null. */
export function feedbackErrorCode(err: unknown): FeedbackErrorCode | null {
  const m = /\[([a-z_]+)\]/.exec(messageOf(err))
  return m && isCode(m[1]) ? m[1] : null
}

export function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message
  return typeof err === 'string' ? err : ''
}

/** A mensagem sem o prefixo do Electron ("Error invoking remote method 'saga:x': Error: ") nem o código. */
export function stripIpcPrefix(message: string): string {
  return message
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^(?:[A-Za-z]*Error):\s*/, '')
    .replace(/^\[[a-z_]+\]\s*/, '')
    .trim()
}

/** O texto para a tela: o motivo conhecido, ou o detalhe do erro; o genérico só quando não há detalhe nenhum. */
export function feedbackErrorText(err: unknown): string {
  const code = feedbackErrorCode(err)
  if (code && code !== 'unknown') return FEEDBACK_ERROR_TEXT[code]
  const detail = stripIpcPrefix(messageOf(err)).slice(0, 160)
  return detail
    ? `Não foi possível salvar a avaliação (erro: ${detail}). Tente de novo; se continuar, copie o diagnóstico em Configurações.`
    : 'Não foi possível salvar a avaliação. Tente de novo.'
}
