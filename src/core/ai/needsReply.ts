/**
 * "Para responder" (v0.2.2): nem toda conversa com a última mensagem do contato precisa de resposta.
 * - Regra barata, sem IA: a última mensagem do contato é só agradecimento, "ok", emoji ou figurinha (v0.12.1: até 6
 *   palavras, com um nome junto, sem pergunta ou pedido antes dela na mesma espera) → não precisa responder.
 * - O job `classify` (IA gratuita, Groq) também responde `needsReply` + `reason` para a última mensagem do contato.
 * - O mentor corrige ("Não precisa responder" / "Precisa sim") e confirma (👍); cada avaliação vira exemplo para a IA.
 * A decisão vale só para a última mensagem do contato: uma mensagem nova dele recomeça tudo.
 */
import { shownText } from '../../shared/names'
import { groupAnswerReason, mentorSide, type MessageRow, type Repo, type ReplyFeedbackRow } from '../db/repo'
import {
  REASON_TEXT_MAX,
  REPLY_REASON_LABELS,
  REPLY_VERDICT_LABELS,
  type ReplyQuality,
  type ReplyReason
} from '../../shared/feedback'
import { ANSWERED_NOTE, TEAM_ANSWERED_NOTE, codedMessage, type FeedbackErrorCode } from '../../shared/feedbackErrors'
import { render } from './prompt'

/** "reason" da IA: até este tamanho */
export const REPLY_REASON_MAX = 100
/** a regra olha no máximo estas mensagens do contato (mais que isso não é "só um obrigado") */
export const RULE_MAX_MESSAGES = 6
/** v0.12.1: palavras numa mensagem de agradecimento/ok (com o nome: "Muito obrigado pela ajuda, Ana!") */
export const RULE_MAX_WORDS = 6
/** v0.12.1: mensagem curta: mais que isto não é "só um obrigado" */
export const RULE_MAX_CHARS = 60
/** o motivo mostrado quando a regra decidiu */
export const RULE_REASON = 'Só agradecimento, "ok" ou emoji.'
/** mensagens do contato guardadas como trecho da avaliação */
const CONTEXT_MESSAGES = 8
const CONTEXT_TEXT_MAX = 4000
/** exemplos do "Para responder" no prompt do classify */
export const REPLY_EXAMPLES_MAX = 4
const EXAMPLE_CONTEXT_MAX = 300
const QUALITY_DAYS = 30

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Palavras que, sozinhas, encerram o assunto (sem acento, minúsculas). */
const ACK_CORE = new Set(
  (
    'ok okay okey okk blz beleza valeu vlw obrigado obrigada obrigadao obrigadinho obrigadinha obg obgd brigado brigada grato grata ' +
    'agradeco agradecido agradecida gratidao show top perfeito perfeita otimo otima combinado combinadissimo fechado fechou ' +
    'certo certinho entendi entendido joia legal massa maravilha maravilhoso excelente sensacional ' +
    'tranquilo tranquila demais sucesso amem tchau ate abraco abracos abs bjs bj beijo beijos uhum aham tmj tamojunto ' +
    'noite firmeza thanks thx'
  ).split(' ')
)
/** Palavras que só acompanham ("muito obrigado pela ajuda", "valeu mentor", "até mais", "boa noite", "obrigado(a)"). */
const ACK_FILLER = new Set(
  (
    'muito mt mto muitissimo mesmo entao pela pelo por tudo ajuda atencao dica dicas forca mais logo breve amanha mentor ' +
    'professor professora prof e de da do sim ta boa bom bola junto nos a o voce vc todos todas pessoal'
  ).split(' ')
)
/**
 * v0.12.1: palavras de pedido ou pergunta: nunca são "o nome" depois do agradecimento, e numa mensagem anterior sem
 * resposta seguram a regra (a IA decide).
 */
const REQUEST_WORDS = new Set(
  (
    'preciso precisa precisamos precisava pode podes poderia podemos posso consegue consigo conseguiria quando como onde ' +
    'qual quais quanto quanta quantos quantas porque pq quem mas porem entretanto duvida duvidas problema erro ' +
    'urgente ajudar ajuda-me me nao falta faltou sabe saber tem tenho'
  ).split(' ')
)
/** Risadas: kkk, haha, rsrs. */
const LAUGH = /^(k{2,}|(ha){2,}h?|(he){2,}|(rs)+)$/
/** Emojis que pedem atenção (dúvida, tristeza, socorro): não contam como "só emoji". */
const ATTENTION_EMOJI = /[❓❔⁉‼❗😢😭😞😔😟😕🙁☹😩😫😰😥😣😖🆘💔]/u
const EMOJI = /\p{Extended_Pictographic}/u
/** sobra de um texto só de emoji: modificadores, seletor de variação, junção, espaços e pontuação leve */
const EMOJI_LEFTOVER = /^[\s\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{20E3}.,!~*]*$/u

/** As palavras de um texto como a regra as lê: sem emoji, sem pontuação, com a forma original (para ver maiúsculas). */
function wordsOf(t: string): Array<{ raw: string; w: string }> {
  return t
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, w: fold(raw) }))
}

/**
 * A mensagem é só agradecimento, "ok", confirmação, despedida curta, risada, emoji ou figurinha? (Na dúvida, não.)
 * v0.12.1 (contrato v1.6): sem acento e sem maiúsculas; curta (até 6 palavras e 60 caracteres); nunca com "?" ou
 * palavra de pedido; aceita um nome junto do agradecimento ("Valeu, Ana! 🙏": uma só palavra com maiúscula, que não é
 * pedido).
 */
export function isAckOnly(m: MessageRow): boolean {
  if (mentorSide(m)) return false
  if (m.kind === 'other') return m.text === '[figurinha]'
  if (m.kind !== 'text' || !m.text) return false
  const t = m.text.trim()
  if (!t || t.includes('?') || t.length > RULE_MAX_CHARS) return false
  if (EMOJI.test(t) && t.replace(/\p{Extended_Pictographic}/gu, '').match(EMOJI_LEFTOVER)) return !ATTENTION_EMOJI.test(t)
  if (ATTENTION_EMOJI.test(t)) return false
  const words = wordsOf(t)
  if (words.length === 0 || words.length > RULE_MAX_WORDS) return false
  let core = false
  let name = false
  for (const { raw, w } of words) {
    if (ACK_CORE.has(w) || LAUGH.test(w)) core = true
    else if (ACK_FILLER.has(w)) continue
    else if (!name && isNameLike(raw, w)) name = true
    else return false
  }
  return core
}

/** Um nome junto do agradecimento: só letras, começa com maiúscula, não é pedido. */
function isNameLike(raw: string, w: string): boolean {
  return /^\p{Lu}\p{L}+$/u.test(raw) && !REQUEST_WORDS.has(w)
}

/**
 * v0.12.1: uma mensagem anterior (na mesma espera) que pergunta ou pede algo: com "?", palavra de pedido, ou áudio
 * (sem transcrição não dá para saber; com, vale o texto dela).
 */
function asksSomething(m: MessageRow): boolean {
  if (isAckOnly(m)) return false
  const text = m.kind === 'audio' ? (m.transcriptStatus === 'done' ? m.transcript : null) : shownText(m)
  if (m.kind === 'audio' && !text) return true
  if (!text) return false
  if (text.includes('?')) return true
  return wordsOf(text).some(({ w }) => REQUEST_WORDS.has(w))
}

/**
 * A última mensagem do contato fecha o assunto? v0.12.1 (contrato v1.6): vale a última (só agradecimento, ok,
 * confirmação, despedida ou emoji), para conversa individual e grupo, desde que nenhuma mensagem anterior da mesma espera
 * (depois da última resposta do mentor ou da equipe) peça ou pergunte algo — aí a IA decide ("Pode revisar?" +
 * "obrigado" continua precisando de resposta).
 */
export function ruleSaysNoReply(repo: Repo, jid: string): { lastId: string } | null {
  const last = repo.lastMessage(jid)
  if (!last || mentorSide(last) || !isAckOnly(last)) return null
  const run = repo.latestContactRun(jid, RULE_MAX_MESSAGES)
  if (run.more || run.messages.length === 0 || run.messages.some(asksSomething)) return null
  return { lastId: last.id }
}

/**
 * Aplica a regra (sem IA) à conversa: grava "não precisa responder" para a última mensagem do contato quando ela
 * fecha o assunto. Não mexe numa decisão da IA ou do mentor sobre a mesma mensagem. `true` se algo mudou.
 */
export function applyReplyRule(repo: Repo, jid: string): boolean {
  const hit = ruleSaysNoReply(repo, jid)
  if (!hit) return false
  const cur = repo.getReplyCheck(jid)
  if (cur && cur.msgId === hit.lastId && (cur.appSource === 'ai' || cur.userNeeds !== null)) return false
  return repo.setAppReply({ jid, msgId: hit.lastId, needs: false, reason: RULE_REASON, source: 'rule' })
}

/** As últimas mensagens do contato (as que esperavam resposta), como a IA as lê: o trecho da avaliação. */
export function replyContext(repo: Repo, jid: string): string {
  const run = repo.latestContactRun(jid, CONTEXT_MESSAGES)
  const isGroup = repo.isGroup(jid)
  const text = run.messages.map((m) => render(m, isGroup)).join('\n')
  return text.length > CONTEXT_TEXT_MAX ? text.slice(-CONTEXT_TEXT_MAX) : text
}

/**
 * v0.12.2: a mensagem começa com o código ("[no_reason] falta o motivo"): o Electron só leva a mensagem pelo IPC e a
 * interface mostra o motivo em português (`shared/feedbackErrors.ts`).
 */
export class ReplyFeedbackError extends Error {
  readonly code: FeedbackErrorCode
  constructor(code: FeedbackErrorCode, message: string) {
    super(codedMessage(code, message))
    this.name = 'ReplyFeedbackError'
    this.code = code
  }
}

/** O que uma avaliação fez: `changed` = a lista ou os alertas mudaram; `note` = aviso curto para a tela (ou null). */
export interface FeedbackOutcome {
  changed: boolean
  note: string | null
}

const clean = (s: string | null | undefined): string | null => {
  const t = s?.replace(/\s+/g, ' ').trim()
  return t ? t.slice(0, REASON_TEXT_MAX) : null
}

/** O que o SagaZap achava da última mensagem do contato (vai para a avaliação). */
interface AppView {
  appNeeds: boolean | null
  appReason: string | null
  /** 'rule' | 'ai' | 'group' */
  appSource: string | null
  model: string | null
}

/**
 * A última mensagem do contato e o que o SagaZap tinha decidido sobre ela. A regra do grupo (o mentor escreveu num grupo
 * do contato depois da mensagem dele) vence a regra de agradecimento e a IA, como na lista.
 */
function current(repo: Repo, jid: string): { last: MessageRow; app: AppView } {
  const last = repo.lastMessage(jid)
  if (!last || mentorSide(last)) throw new ReplyFeedbackError('not_waiting', 'a conversa não está esperando resposta')
  return { last, app: appView(repo, jid, last) }
}

function appView(repo: Repo, jid: string, last: MessageRow): AppView {
  const group = repo.groupAnswer(jid)
  if (group) {
    return { appNeeds: false, appReason: groupAnswerReason(group), appSource: 'group', model: null }
  }
  const cur = repo.getReplyCheck(jid)
  const same = cur && cur.msgId === last.id ? cur : null
  return {
    appNeeds: same?.appNeeds ?? null,
    appReason: same?.appReason ?? null,
    appSource: same?.appSource ?? null,
    model: same?.model ?? null
  }
}

/**
 * v0.12.2: a conversa já foi respondida (a última mensagem é do mentor ou, num grupo, da equipe). Num grupo em que a
 * equipe respondeu depois do mentorado (e o mentor não), a última mensagem do mentorado dessa espera, com o trecho.
 */
function menteeAnsweredByTeam(repo: Repo, jid: string): { msg: MessageRow; context: string } | null {
  const all = repo.listMessages(jid, 300)
  let start = 0
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i].fromMe) {
      start = i + 1
      break
    }
  }
  const theirs = all.slice(start).filter((m) => !mentorSide(m))
  if (theirs.length === 0) return null
  const isGroup = repo.isGroup(jid)
  const text = theirs.slice(-CONTEXT_MESSAGES).map((m) => render(m, isGroup)).join('\n')
  return { msg: theirs[theirs.length - 1], context: text.length > CONTEXT_TEXT_MAX ? text.slice(-CONTEXT_TEXT_MAX) : text }
}

/**
 * "Não precisa responder" / "Precisa sim" numa conversa que já foi respondida (a tela ainda mostrava a espera): resolve
 * o "esperando" que sobrou e, se a equipe respondeu o mentorado, grava a avaliação para a última mensagem dele.
 */
function answeredAlready(repo: Repo, jid: string, needed: boolean, reason: ReplyReason | undefined, alertId: number | null): FeedbackOutcome {
  if (alertId === null) alertId = repo.listAlerts(jid).find((a) => a.kind === 'esperando')?.id ?? null
  const resolved = repo.resolveAlerts({ jids: [jid] }).length > 0
  const changed = repo.dismissAlert(jid, 'esperando', 'respondido') || resolved
  const target = menteeAnsweredByTeam(repo, jid)
  if (!target) return { changed, note: ANSWERED_NOTE }
  repo.saveReplyFeedback({
    jid,
    msgId: target.msg.id,
    alertId,
    verdict: needed ? 'reply_needed' : 'reply_not_needed',
    ...appView(repo, jid, target.msg),
    reasonCode: needed ? null : reason!.code,
    reasonText: needed ? null : clean(reason!.text),
    contextText: target.context
  })
  return { changed, note: TEAM_ANSWERED_NOTE }
}

/**
 * O mentor diz se a conversa precisa de resposta (vale até chegar outra mensagem do contato) e a avaliação é gravada:
 * `false` ("Não precisa responder", com o motivo) tira da lista e resolve o "esperando"; `true` ("Precisa sim", ou 👍 no
 * "esperando") devolve/mantém na lista. `alertId`: o "esperando" de onde veio a avaliação. `true` se algo mudou.
 */
export function setNeedsReply(
  repo: Repo,
  jid: string,
  needed: boolean,
  reason?: ReplyReason,
  alertId: number | null = null
): FeedbackOutcome {
  if (!needed && !reason) throw new ReplyFeedbackError('no_reason', 'falta o motivo')
  const latest = repo.lastMessage(jid)
  if (latest && mentorSide(latest)) return answeredAlready(repo, jid, needed, reason, alertId)
  const { last, app } = current(repo, jid)
  if (alertId === null && !needed) alertId = repo.listAlerts(jid).find((a) => a.kind === 'esperando')?.id ?? null
  repo.saveReplyFeedback({
    jid,
    msgId: last.id,
    alertId,
    verdict: needed ? 'reply_needed' : 'reply_not_needed',
    ...app,
    reasonCode: needed ? null : reason!.code,
    reasonText: needed ? null : clean(reason!.text),
    contextText: replyContext(repo, jid)
  })
  let changed = repo.setUserReply(jid, last.id, needed)
  if (!needed) changed = repo.dismissAlert(jid, 'esperando', 'nao_precisa') || changed
  return { changed, note: null }
}

/** 👍 no "O SagaZap acha que esta conversa não precisa de resposta": grava `reply_ok` (fica fora da lista). */
export function confirmNoReply(repo: Repo, jid: string): FeedbackOutcome {
  const latest = repo.lastMessage(jid)
  if (latest && mentorSide(latest)) return { changed: false, note: ANSWERED_NOTE }
  const { last, app } = current(repo, jid)
  if (app.appNeeds !== false) {
    // o mentor já tinha confirmado (clique repetido, ou a IA reavaliou depois): fica como ele disse
    const cur = repo.getReplyCheck(jid)
    if (cur && cur.msgId === last.id && cur.userNeeds === false) return { changed: false, note: null }
    // a decisão mudou entre a tela e o clique (mensagem nova ou a IA reavaliou)
    throw new ReplyFeedbackError('reply_changed', 'o SagaZap não decidiu que esta conversa dispensa resposta')
  }
  repo.saveReplyFeedback({
    jid,
    msgId: last.id,
    alertId: null,
    verdict: 'reply_ok',
    ...app,
    reasonCode: null,
    reasonText: null,
    contextText: replyContext(repo, jid)
  })
  return { changed: repo.setUserReply(jid, last.id, false), note: null }
}

// --- aprendizado ---

/** Motivos que não dizem nada sobre as mensagens (o mentor respondeu em outro lugar): não viram exemplo para a IA. */
const ANSWERED_ELSEWHERE = new Set(['respondi_grupo', 'ligacao'])

/** Serve de exemplo? "Respondi no grupo dele" e "Respondi por ligação/pessoalmente" não dizem nada sobre as mensagens. */
const teaches = (f: ReplyFeedbackRow): boolean => f.contextText.trim() !== '' && !ANSWERED_ELSEWHERE.has(f.reasonCode ?? '')

/** Até 4 avaliações recentes para o prompt do classify: primeiro as da mesma conversa. */
export function selectReplyExamples(repo: Repo, jid: string, max = REPLY_EXAMPLES_MAX): ReplyFeedbackRow[] {
  const pool = repo.listReplyFeedback({ limit: 200 }).filter(teaches)
  return [...pool.filter((f) => f.jid === jid), ...pool.filter((f) => f.jid !== jid)].slice(0, max)
}

function snippet(context: string): string {
  const t = context.replace(/\s*\n+\s*/g, ' / ').replace(/\s+/g, ' ').trim()
  return t.length > EXAMPLE_CONTEXT_MAX ? `…${t.slice(-(EXAMPLE_CONTEXT_MAX - 1)).trimStart()}` : t
}

function replyVerdictLine(f: ReplyFeedbackRow): string {
  const note = f.reasonText ? ` (comentário do mentor: "${f.reasonText.slice(0, 200)}")` : ''
  if (f.verdict === 'reply_needed') return `→ o mentor PRECISAVA responder${note}`
  const why = f.reasonCode ? `: ${REPLY_REASON_LABELS[f.reasonCode].toLowerCase()}` : ''
  return `→ o mentor NÃO precisava responder${why}${note}`
}

/** Bloco de exemplos do "Para responder" para o prompt (vazio sem exemplos). */
export function renderReplyExamples(rows: ReplyFeedbackRow[]): string {
  if (rows.length === 0) return ''
  return [
    'Correções anteriores do mentor sobre precisar ou não de resposta (exemplos para calibrar "needsReply"):',
    ...rows.map((f) => `Exemplo: mensagens "${snippet(f.contextText)}" ${replyVerdictLine(f)}.`)
  ].join('\n')
}

/** O SagaZap acertou nesta avaliação? (o que ele achava na hora × o que o mentor disse; sem decisão = "precisa") */
export function sagaWasRight(f: Pick<ReplyFeedbackRow, 'verdict' | 'appNeeds'>): boolean {
  const sagaNeeds = f.appNeeds !== false
  if (f.verdict === 'reply_ok') return true
  return f.verdict === 'reply_needed' ? sagaNeeds : !sagaNeeds
}

/** "Para responder" nos últimos 30 dias: removidos pelo mentor, devolvidos, confirmados e % de acerto do SagaZap. */
export function replyQuality(repo: Repo, now: number): ReplyQuality {
  const rows = repo.listReplyFeedback({ since: now - QUALITY_DAYS * 86_400_000 })
  const right = rows.filter(sagaWasRight).length
  return {
    removed: rows.filter((f) => f.verdict === 'reply_not_needed').length,
    restored: rows.filter((f) => f.verdict === 'reply_needed' && f.appNeeds === false).length,
    confirmed: rows.filter((f) => f.verdict === 'reply_ok' || (f.verdict === 'reply_needed' && f.appNeeds !== false)).length,
    correctRate: rows.length ? right / rows.length : null
  }
}

/** Detalhe da linha no CSV: o que o SagaZap achava. */
export function replyCsvDetail(f: ReplyFeedbackRow): string {
  if (f.appNeeds === null) return 'SagaZap: deixou em "Para responder"'
  if (f.appSource === 'group') return `SagaZap (grupo): não precisa responder${f.appReason ? ` — ${f.appReason}` : ''}`
  const by = f.appSource === 'rule' ? 'regra' : 'IA'
  return f.appNeeds ? `SagaZap (${by}): precisa responder` : `SagaZap (${by}): não precisa responder${f.appReason ? ` — ${f.appReason}` : ''}`
}

export { REPLY_VERDICT_LABELS }
