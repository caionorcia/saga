/**
 * Fila do dia e alertas (v0.2.0): constantes usadas pelo core e pela interface.
 * Sem dependências: pode ser importado dos dois lados.
 */

/** Tipos de alerta, do mais grave para o menos grave (ordem de "Com alerta"). */
export const ALERT_KINDS = ['urgente', 'desanimo', 'travado', 'reuniao', 'esperando'] as const
export type AlertKind = (typeof ALERT_KINDS)[number]
/** Tipos que a IA pode marcar; `esperando` vem de regra (sem IA). */
export const AI_ALERT_KINDS: ReadonlyArray<AlertKind> = ['urgente', 'desanimo', 'travado', 'reuniao']

/** 0 = mais grave. */
export const alertSeverity = (k: AlertKind): number => ALERT_KINDS.indexOf(k)

const HOUR = 3_600_000
/**
 * "Respondido no grupo": num grupo com até este número de participantes conhecidos (o grupo do mentorado), qualquer
 * mensagem do mentor conta como resposta; em grupos maiores (ou de tamanho desconhecido), só se mencionar (@) o contato
 * ou citar uma mensagem dele.
 */
export const GROUP_ANSWER_MAX_MEMBERS = 10

/** espera a partir da qual o selo fica âmbar */
export const WAIT_AMBER_MS = 24 * HOUR
/** espera a partir da qual o selo fica vermelho e nasce o alerta "esperando" */
export const WAIT_RED_MS = 48 * HOUR

/**
 * v0.13.0: por que um alerta saiu de "Com alerta" (fica no histórico da conversa, marcado como resolvido).
 * 'respondido': o mentor escreveu na conversa depois da mensagem do alerta; 'equipe': alguém da equipe escreveu no grupo
 * depois dela; 'grupo': conversa individual respondida no grupo do mentorado; 'nao_precisa': a conversa foi marcada "não
 * precisa responder"; 'expirado': 7 dias sem mensagem nova do mentorado; 'manual': "Resolver" ou 👎 do mentor.
 */
export const RESOLVED_REASONS = ['respondido', 'equipe', 'grupo', 'nao_precisa', 'expirado', 'manual'] as const
export type ResolvedReason = (typeof RESOLVED_REASONS)[number]

/** Alerta ativo sem mensagem nova do mentorado há este tempo (desde a criação) se resolve sozinho ('expirado'). */
export const ALERT_STALE_MS = 7 * 24 * HOUR

/** O texto curto do "Resolvido (…)" no histórico de alertas da conversa. */
export const RESOLVED_REASON_LABEL: Record<ResolvedReason, string> = {
  respondido: 'respondido',
  equipe: 'equipe respondeu',
  grupo: 'respondido no grupo',
  nao_precisa: 'não precisa responder',
  expirado: 'expirou',
  manual: 'por você'
}
