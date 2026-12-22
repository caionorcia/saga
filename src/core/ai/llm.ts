import { shownText } from '../../shared/names'
import { createHash } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import { systemClock, type Clock } from '../clock'
import { mentorSide, type AnalysisRow, type MessageRow, type Repo } from '../db/repo'
import { selectExamples } from '../memory/memory'
import { knowledgeFor, sourcesOf, type KbContext } from '../kb/retrieve'
import type { RateLimiter } from '../queue/limiter'
import { BudgetExceededError, type CostTracker } from './budget'
import { InvalidOutputError, buildPrompt, parseSuggestions } from './prompt'
import { GroqModels, InvalidKeyError, ModelNotFoundError, ModelUnavailableError, isModelGone } from './groqModels'
import { createGeminiLlm, createMistralLlm } from './freeProviders'

export interface LlmResult {
  text: string
  inputTokens: number
  outputTokens: number
  /** modelo que de fato respondeu (para preço) */
  model?: string
  /** provedor que de fato respondeu (a corrente de reserva pode trocar a Groq pelo Gemini ou pelo Mistral) */
  provider?: LlmName
}

/** Provedores de conversa: os dois escolhíveis (Groq, Claude) e as reservas gratuitas (Gemini, Mistral). */
export type LlmName = 'groq' | 'claude' | 'gemini' | 'mistral'

export interface LlmProvider {
  name: LlmName
  /** `temperature`: só a Groq usa (padrão 0,7); a classificação de alertas pede uma baixa */
  complete(p: { system: string; user: string; temperature?: number; schema?: Record<string, unknown> }): Promise<LlmResult>
}

/** 429: o provedor pediu para esperar. */
export class LlmRateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super(`limite de pedidos da IA atingido; nova tentativa em ${Math.ceil(retryAfterMs / 1000)} s`)
    this.name = 'LlmRateLimitError'
  }
}

/** O contato não tem mensagens para analisar. */
export class NoMessagesError extends Error {
  constructor() {
    super('sem mensagens para analisar')
    this.name = 'NoMessagesError'
  }
}

/** O modelo recusou responder; a interface oferece "Tentar de novo". */
export class LlmRefusalError extends Error {
  constructor(readonly usage?: { inputTokens: number; outputTokens: number; model?: string }) {
    super('a IA recusou responder a este pedido')
    this.name = 'LlmRefusalError'
  }
}

/**
 * Só para exibição nas configurações: o modelo de verdade é escolhido na hora pela lista da Groq
 * (`GroqModels`). A setting `llm.groq.model`, se gravada, vale enquanto não der 404.
 */
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b'
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-6'
export const SETTING_GROQ_MODEL = 'llm.groq.model'
export const SETTING_CLAUDE_MODEL = 'llm.claude.model'

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions'
const DEFAULT_RETRY_AFTER_MS = 60_000

export function retryAfterMs(h: string | null | undefined): number {
  const s = h == null ? NaN : Number(h)
  return Number.isFinite(s) && s >= 0 ? Math.ceil(s * 1000) : DEFAULT_RETRY_AFTER_MS
}

const CLAUDE_SCHEMA = {
  type: 'object',
  properties: {
    resumo: { type: 'string' },
    sugestoes: { type: 'array', items: { type: 'string' } }
  },
  required: ['resumo', 'sugestoes'],
  additionalProperties: false
}

export interface CreateLlmOpts {
  repo?: Repo
  clock?: Clock
  diag?: (kind: string, detail: string) => void
  model?: string
  fetchImpl?: typeof fetch
  /** cliente do SDK já construído (testes) */
  client?: Anthropic
}

export function createLlm(kind: LlmName, apiKey: string, opts: CreateLlmOpts = {}): LlmProvider {
  if (kind === 'gemini') return createGeminiLlm(apiKey, opts)
  if (kind === 'mistral') return createMistralLlm(apiKey, opts)
  if (kind === 'groq') {
    const fetchImpl = opts.fetchImpl ?? fetch
    const models = new GroqModels({ apiKey, fetchImpl, repo: opts.repo, clock: opts.clock, diag: opts.diag })
    const explicit = opts.model ?? opts.repo?.getSetting(SETTING_GROQ_MODEL) ?? null
    const call = async (model: string, system: string, user: string, temperature = 0.7): Promise<LlmResult> => {
      const res = await fetchImpl(GROQ_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ],
          response_format: { type: 'json_object' },
          temperature
        })
      })
      if (res.status === 401) throw new InvalidKeyError()
      if (res.status === 429) throw new LlmRateLimitError(retryAfterMs(res.headers.get('retry-after')))
      if (await isModelGone(res)) throw new ModelNotFoundError(model)
      if (res.status === 400) {
        // modo json_object: saída inválida do modelo vem como 400 json_validate_failed
        const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null
        if (body?.error?.code === 'json_validate_failed') throw new InvalidOutputError('Groq: json_validate_failed')
        throw new Error('pedido à IA falhou: HTTP 400 (groq)')
      }
      if (!res.ok) throw new Error(`pedido à IA falhou: HTTP ${res.status} (groq)`)
      const j = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      return {
        text: j.choices?.[0]?.message?.content ?? '',
        inputTokens: j.usage?.prompt_tokens ?? 0,
        outputTokens: j.usage?.completion_tokens ?? 0,
        model
      }
    }
    return {
      name: 'groq',
      complete: async ({ system, user, temperature }) => {
        try {
          return await models.withModel('chat', explicit, (model) => call(model, system, user, temperature), undefined, (e) =>
            e instanceof LlmRateLimitError ? e.retryAfterMs : null
          )
        } catch (e) {
          // todos os modelos que sobraram estão no limite (cota gratuita esgotada): é um 429, não "modelo aposentado"
          const until = e instanceof ModelUnavailableError ? models.soonestLimitedUntil() : null
          if (until !== null) throw new LlmRateLimitError(until - (opts.clock ?? systemClock).now())
          throw e
        }
      }
    }
  }

  const client = opts.client ?? new Anthropic({ apiKey, maxRetries: 0, fetch: opts.fetchImpl })
  return {
    name: 'claude',
    async complete({ system, user, schema }) {
      const model = opts.model ?? opts.repo?.getSetting(SETTING_CLAUDE_MODEL) ?? DEFAULT_CLAUDE_MODEL
      let msg
      try {
        msg = await client.beta.messages.create({
          model,
          max_tokens: 4000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium', format: { type: 'json_schema', schema: schema ?? CLAUDE_SCHEMA } },
          system,
          messages: [{ role: 'user', content: user }]
        })
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) throw new InvalidKeyError()
        if (e instanceof Anthropic.RateLimitError) throw new LlmRateLimitError(retryAfterMs(e.headers?.get('retry-after')))
        throw e
      }
      if (msg.stop_reason === 'refusal') {
        throw new LlmRefusalError({
          inputTokens: msg.usage?.input_tokens ?? 0,
          outputTokens: msg.usage?.output_tokens ?? 0,
          model: msg.model ?? model
        })
      }
      // Opus 5.6: resposta fora do schema chega com status 200 e este stop_reason; vale como saída inválida (tenta de novo)
      if ((msg.stop_reason as string) === 'schema_enforcement_failed') throw new InvalidOutputError('Claude: schema_enforcement_failed')
      // o JSON vem no último bloco de texto (blocos de raciocínio vêm antes)
      const texts = msg.content.filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
      const text = texts.length ? texts[texts.length - 1].text : ''
      return {
        text,
        inputTokens: msg.usage?.input_tokens ?? 0,
        outputTokens: msg.usage?.output_tokens ?? 0,
        model: msg.model ?? model
      }
    }
  }
}

export interface AnalysisDeps {
  repo: Repo
  llm: LlmProvider
  limiter: RateLimiter
  cost: CostTracker
  capUsd: number
  clock: Clock
  /** injetável nos testes; padrão setTimeout */
  sleep?: (ms: number) => Promise<void>
  /** registro de diagnóstico (só contagens: nunca texto das mensagens nem da base) */
  diag?: (kind: string, detail: string) => void
}

const MAX_ATTEMPTS = 2
const PRIOR_LIMIT = 20
const NO_MENTOR_REPLY_LIMIT = 40
/** grupo: no máximo as últimas 40 mensagens depois da minha última (o grupo pode ter muita conversa) */
const GROUP_NEW_LIMIT = 40

function textOf(m: MessageRow): string {
  return (m.kind === 'text' ? shownText(m) : m.transcriptStatus === 'done' ? m.transcript : null) ?? ''
}

/** As mensagens usadas na análise de um contato. */
export interface AnalysisContext {
  /** histórico considerado, em ordem cronológica */
  all: MessageRow[]
  /** depois do último fromMe (sem nenhum fromMe: as últimas 40; em grupo, sempre no máximo as últimas 40) */
  newMessages: MessageRow[]
  /** até 20 mensagens antes das novas */
  priorMessages: MessageRow[]
  /** texto das mensagens novas (contexto da memória e de `approved_replies.context_text`) */
  contextText: string
  /** impressão do estado das transcrições dos áudios do contexto (novas + anteriores) */
  transcriptFp: string
  /** áudios do contexto ainda sem transcrição (nem pronta, nem indisponível, nem falha) */
  pendingAudios: number
}

/** Muda sempre que um áudio do contexto termina de ser transcrito (ou vira indisponível/falha). */
function transcriptFingerprint(msgs: MessageRow[]): string {
  const parts = msgs.filter((m) => m.kind === 'audio').map((m) => `${m.id}=${m.transcriptStatus ?? ''}`)
  return parts.length ? createHash('sha1').update(parts.join('\n')).digest('hex') : ''
}

/**
 * Novas = mensagens depois do último fromMe (sem nenhum fromMe: as últimas 40). Em grupo, no máximo as últimas 40.
 * Se o mentor falou por último, novas = [] (botão "Gerar novas" continua permitido).
 * `upToId`: o contexto como era quando essa mensagem era a última (ex.: a análise que gerou a sugestão salva);
 * se ela não estiver entre as mensagens recentes, usa todas. v0.9.0: só as dos últimos 30 dias (horário do WhatsApp).
 */
export function analysisContext(repo: Repo, jid: string, upToId?: string | null): AnalysisContext {
  // v0.9.0: a IA (resumo e sugestões) só olha os últimos 30 dias; o histórico mais antigo fica só guardado
  const since = repo.recentSince()
  let all = repo.listMessages(jid, PRIOR_LIMIT + NO_MENTOR_REPLY_LIMIT + 200).filter((m) => m.ts >= since)
  if (upToId) {
    const idx = all.findIndex((m) => m.id === upToId)
    if (idx >= 0) all = all.slice(0, idx + 1)
  }
  let lastMe = -1
  for (let i = all.length - 1; i >= 0; i--) {
    // v0.12.0: num grupo, a resposta de alguém da equipe da Saga também conta como do lado do mentor
    if (mentorSide(all[i])) {
      lastMe = i
      break
    }
  }
  let newMessages = lastMe === -1 ? all.slice(-NO_MENTOR_REPLY_LIMIT) : all.slice(lastMe + 1)
  if (repo.isGroup(jid)) newMessages = newMessages.slice(-GROUP_NEW_LIMIT)
  const newStart = all.length - newMessages.length
  const priorMessages = all.slice(Math.max(0, newStart - PRIOR_LIMIT), newStart)
  const used = [...priorMessages, ...newMessages]
  return {
    all,
    newMessages,
    priorMessages,
    contextText: newMessages.map(textOf).join('\n'),
    transcriptFp: transcriptFingerprint(used),
    pendingAudios: used.filter((m) => m.kind === 'audio' && m.transcriptStatus === null).length
  }
}

/** A análise guardada ainda vale: feita sobre a mesma última mensagem e com as mesmas transcrições. */
export function isAnalysisFresh(repo: Repo, jid: string, ctx: AnalysisContext = analysisContext(repo, jid)): boolean {
  const last = ctx.all[ctx.all.length - 1]
  const cached = repo.getAnalysis(jid)
  return !!last && !!cached && cached.lastMsgId === last.id && cached.transcriptFp === ctx.transcriptFp
}

/** Texto para a busca na base: as mensagens novas do contato (com transcrições); sem novas, as 3 últimas dele. */
export function knowledgeQuery(newMessages: MessageRow[], priorMessages: MessageRow[]): string {
  const theirs = newMessages.filter((m) => !mentorSide(m))
  const src = theirs.length ? theirs : priorMessages.filter((m) => !mentorSide(m)).slice(-3)
  return src.map(textOf).filter(Boolean).join('\n')
}

/** A base nunca derruba a sugestão: se a busca falhar, segue sem ela. */
function safeKnowledge(deps: AnalysisDeps, newMessages: MessageRow[], priorMessages: MessageRow[]): KbContext | null {
  try {
    const k = knowledgeFor(deps.repo.kb, knowledgeQuery(newMessages, priorMessages))
    if (k) {
      const n = (kind: string) => k.chunks.filter((c) => c.kind === kind).length
      deps.diag?.('kb_used', `regras=${k.rules.length} caracteres, trechos=${k.chunks.length} (conhecimento=${n('conhecimento')}, interno=${n('interno')})`)
    }
    return k
  } catch (e) {
    deps.diag?.('kb_error', e instanceof Error ? e.name : 'erro')
    return null
  }
}

/**
 * Gera (ou devolve do cache, se a última mensagem e as transcrições do contexto não mudaram) a análise do contato;
 * o prompt pede como retomar quando não há novas.
 */
export async function generateAnalysis(
  deps: AnalysisDeps,
  jid: string,
  opts: { force?: boolean } = {}
): Promise<AnalysisRow> {
  const { repo, llm, limiter, cost, capUsd, clock } = deps
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const ctx = analysisContext(repo, jid)
  const { all, newMessages, priorMessages, contextText } = ctx
  if (all.length === 0) throw new NoMessagesError()
  const lastId = all[all.length - 1].id

  if (!opts.force && isAnalysisFresh(repo, jid, ctx)) return repo.getAnalysis(jid)!

  const contact = repo.listContacts({ includeHidden: true }).find((c) => c.jid === jid)
  const knowledge = safeKnowledge(deps, newMessages, priorMessages)
  const prompt = buildPrompt({
    contactName: contact?.displayName ?? jid,
    notes: contact?.notes ?? null,
    newMessages,
    priorMessages,
    examples: selectExamples(repo, jid, contextText),
    isGroup: contact?.isGroup ?? false,
    knowledge
  })

  let lastErr: unknown
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (cost.overCap(capUsd)) throw new BudgetExceededError(cost.todayUsd(), capUsd)
    const wait = limiter.nextAllowedAt() - clock.now()
    if (wait > 0) await sleep(wait)
    limiter.record()
    try {
      let res: LlmResult
      try {
        res = await llm.complete(prompt)
      } catch (e) {
        if (e instanceof LlmRefusalError && e.usage) cost.add(llm.name, e.usage.inputTokens, e.usage.outputTokens, e.usage.model)
        throw e
      } finally {
        limiter.markFinished()
      }
      const who = res.provider ?? llm.name
      cost.add(who, res.inputTokens, res.outputTokens, res.model)
      const parsed = parseSuggestions(res.text)
      repo.saveAnalysis(jid, lastId, who, parsed.summary, parsed.suggestions, {
        transcriptFp: ctx.transcriptFp,
        pendingAudios: ctx.pendingAudios,
        sources: sourcesOf(knowledge)
      })
      return repo.getAnalysis(jid)!
    } catch (e) {
      // saída inválida (do parser ou 400 json_validate_failed da Groq): tenta de novo
      if (!(e instanceof InvalidOutputError)) throw e
      lastErr = e
      repo.logEvent('ai_invalid_output', `${llm.name}: ${e.message} (tentativa ${attempt + 1})`)
    }
  }
  throw lastErr
}
