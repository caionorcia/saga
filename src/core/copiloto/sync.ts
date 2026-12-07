/**
 * Copiloto da Saga (v0.5.0): a fila de saída e o envio para o Copiloto (HTTPS para o Supabase; não toca no WhatsApp,
 * por isso não passa pela fila de jobs do WhatsApp). Contrato: `docs/superpowers/specs/2026-11-26-copiloto-integration.md`.
 *
 * - Uma requisição por vez, no mínimo 2 s entre elas; lotes de até 100 eventos e 512 KB (413 → lote menor).
 * - 200: cada evento do lote está concluído, seja qual for o status dele. 400: o lote inteiro fica inválido.
 * - 401: para tudo e mostra "Código do Copiloto inválido". 429, 5xx, rede: espera crescente de 1 min até 30 min.
 * - Roster (telefones dos mentorados, em hash) ao ligar e a cada 6 h; conversa nova de mentorado ganha a carga dos
 *   últimos 30 dias. v0.12.0 (contrato v1.5): com ele vêm os `team_phones` (a equipe da Saga), guardados juntos.
 * - Registro: só contagens e códigos de status. Nunca o conteúdo, telefones, o endereço ou o código.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Clock } from '../clock'
import { senderOf, type MessageRow, type Repo } from '../db/repo'
import type { MediaRow, OutboxRow } from '../db/copilotoRepo'
import { ATTACHMENT_LIMITS, SEND_MIME_ALLOW, attachmentFileName, attachmentInfo, baseMime, extForMime } from '../media'
import type { Cipher } from '../settings'
import {
  COPILOTO_TEXT,
  isCopilotoUrl,
  type CopilotoCodeResult,
  type CopilotoGroupHistory,
  type CopilotoGroupRepair,
  type CopilotoRepairResult,
  type CopilotoSearchStats,
  type CopilotoSenderRepair,
  type CopilotoPatch,
  type CopilotoSaveResult,
  type CopilotoStatus,
  type CopilotoTestResult
} from '../../shared/copiloto'
import { CONVO_TEST, FOLLOWUP_AUTO, FOLLOWUP_LIMITS, FOLLOWUP_REASON, emptySenderSources, senderSourcesLine, type CampaignBrake, type FollowupStatus, type SenderSources } from '../../shared/copiloto'
import { isLidJid, personJid, resolvePnJid } from '../wa/jid'
import { SEND_ACTIVE } from '../../shared/send'
import { findSentEcho } from '../send/logic'
import type { FollowupRow } from '../db/followupRepo'
import { EventBuilder, serialize } from './events'
import { PENDING_REQUEST, parsePending, resolveTarget, shortReason, type FollowupUpdate, type ParsedPending, type PendingCampaign, type PendingConvo, type PendingFollowup } from './followups'
import { chatKey, generateCode, isMenteePhone, isRosterHash, isTeamPhone, messageEventId, resolvePhone } from './identity'
import { TEAM_TEXT, collectiveAcceptsReply } from '../../shared/membership'
import { mayHaveOlder, runView, localDayStart as localDay } from '../wa/groupHistory'
import { COPILOTO_SEARCH_LIMITS, parseSearchPending, runCopilotoSearch } from './search'
import { GroupMembership } from './membership'
import { CAMPAIGN_AUTO_KEYS } from './campaignAuto'
import { HistoryImport } from './historyImport'
import { HISTORY_IMPORT_TEXT, type HistoryImportAction, type HistoryImportWait } from '../../shared/copiloto'
import type { SendSchedule } from '../../shared/sendHours'

export const COPILOTO_LIMITS = {
  batchEvents: 100,
  batchBytes: 512 * 1024,
  gapMs: 2_000,
  retryMinMs: 60_000,
  retryMaxMs: 30 * 60_000,
  rosterEveryMs: 6 * 60 * 60_000,
  backfillDays: 30,
  timeoutMs: 30_000,
  idleMs: 15_000,
  dirtyPerTick: 500,
  /** eventos já aceitos: a impressão fica este tempo (evita reenviar o mesmo estado) */
  keepDoneMs: 45 * 24 * 60 * 60_000,
  rosterMax: 100_000,
  /** v0.7.0: o servidor recusa `final_text` acima disso (`invalid` nunca se resolve): corta antes */
  finalTextMax: 10_000,
  /** enviado sem o eco ter chegado: espera ele até este tempo para o `sent_at`; depois vale a hora do envio */
  echoWaitMs: 2 * 60_000,
  /** v0.8.1: grupos ainda sem carga são conferidos de novo contra o roster neste intervalo (e logo que a participação muda) */
  regroupEveryMs: 10 * 60_000,
  /**
   * v0.8.3: depois de um histórico importado (aparelho vinculado de novo por QR, ou a busca no celular), os follow-ups que
   * chegarem até este tempo depois ficam para a confirmação do mentor (nada sai sozinho por causa do histórico antigo)
   */
  historyHoldMs: 24 * 60 * 60_000,
  /** v0.16.0 (Adendo v3.0): algo mudou (mensagem, transcrição…): a volta roda em até isto (o lote sai em ~3 s) */
  realtimeDebounceMs: 700,
  /** v0.16.0: subida de um anexo (PUT no Storage do Copiloto) e download do anexo de um avulso */
  mediaTimeoutMs: 120_000,
  /** v0.16.0: tentativas de subir um anexo antes de desistir dele (o evento já foi sem `media`) */
  mediaMaxAttempts: 6,
  /** v0.16.0: servidor sem `media_upload_url` (400/404/resposta fora do contrato): pausa as subidas e espera crescente */
  mediaUnsupportedPauseMs: 30 * 60_000,
  mediaUnsupportedMaxMs: 12 * 60 * 60_000,
  /** v0.16.0: tentativas de baixar o anexo de um avulso (rede/5xx) antes de devolver "anexo_indisponivel" */
  outMediaMaxAttempts: 3
} as const

const DAY = 24 * 60 * 60_000

export const COPILOTO_KEYS = {
  enabled: 'copiloto.enabled',
  url: 'copiloto.url',
  code: 'key.copiloto',
  roster: 'copiloto.roster',
  lastSentAt: 'copiloto.lastSentAt',
  lastError: 'copiloto.lastError',
  lastErrorAt: 'copiloto.lastErrorAt',
  authFailed: 'copiloto.authFailed',
  /** v0.8.0: "Enviar follow-ups do Copiloto automaticamente" ('1' = ligado; padrão desligado) */
  autoFollowups: 'copiloto.autoFollowups',
  /** quando a opção foi ligada (epoch ms): só os follow-ups recebidos depois disso saem sozinhos */
  autoFollowupsAt: 'copiloto.autoFollowupsAt',
  /** falhas seguidas da conferência antes do envio automático e até quando todos esperam (espera crescente) */
  autoPollFailures: 'copiloto.autoPollFailures',
  /** v0.15.0: "Enviar campanhas automaticamente" ('1' = ligado; padrão desligado) e quando foi ligada (epoch ms) */
  autoCampaigns: 'copiloto.autoCampaigns',
  autoCampaignsAt: 'copiloto.autoCampaignsAt',
  autoPollUntil: 'copiloto.autoPollUntil',
  /** v0.8.1: o reenvio do histórico dos grupos já rodou uma vez neste computador ('1') */
  groupRepairDone: 'copiloto.groupRepairV081',
  /** o botão "Reenviar histórico dos grupos" pediu um reenvio que ainda espera o roster ('1') */
  groupRepairPending: 'copiloto.groupRepairPending',
  /** o resultado do último reenvio (JSON `{at, groups, messages, empty}`: só contagens) */
  groupRepairResult: 'copiloto.groupRepairResult',
  /**
   * o reenvio das mensagens de grupo com o telefone de quem mandou já rodou uma vez neste computador ('1'). v0.11.2: de
   * novo (chave nova), com o remetente do histórico, o nome de WhatsApp e o caminho único do telefone
   */
  senderRepairDone: 'copiloto.senderRepairV0112',
  /** v0.11.2: o reenvio pelos remetentes não roda antes disto (epoch ms; depois de vincular de novo, o histórico chegar) */
  senderRepairAfter: 'copiloto.senderRepairAfter',
  /** o resultado do último reenvio pelos remetentes (JSON `{at, messages, unresolved}`: só contagens) */
  senderRepairResult: 'copiloto.senderRepairResult',
  /** v0.8.3: até quando (epoch ms) os follow-ups recebidos ficam para a confirmação, por causa de um histórico importado */
  autoHoldUntil: 'copiloto.autoHoldUntil',
  /** v0.15.2: o diálogo das mensagens do Copiloto que já esperavam foi respondido (ou não precisou) nesta versão ('1') */
  followupsAdoptAsked: 'copiloto.followupsAdoptAskedV0152',
  /** v0.9.0: pesquisas do Copiloto respondidas (JSON `{day, count, lastAt}`: só contagens, nunca o texto procurado) */
  searchStats: 'copiloto.searchStats',
  /** v0.10.0: "Modo de teste dos follow-ups" ligado até (epoch ms) */
  followupTestUntil: 'copiloto.followupTestUntil',
  /**
   * v0.12.0 (contrato v1.5): o reenvio único das mensagens de grupo dos últimos 30 dias com o remetente pelas regras da
   * equipe (`is_mentor` + telefone + nome), mesmos ids, já rodou ('1'). Só roda com um roster que já trouxe `team_phones`.
   */
  teamRepairDone: 'copiloto.teamRepairV0120',
  /** v0.12.0: os grupos que o mentor tirou do Copiloto ("Não enviar este grupo ao Copiloto"): JSON com os JIDs */
  excludedGroups: 'copiloto.excludedGroups',
  /**
   * v0.16.0 (Adendo v3.0): os grupos coletivos da última carga (JSON `[[jid, chave], …]`). Diferente dos de agora (ou
   * ausente: a primeira abertura desta versão): a carga deles (últimos 30 dias) é feita de novo, uma vez.
   */
  collectiveJids: 'copiloto.collectiveV0160',
  /** v0.16.0: os anexos das conversas que já iam ao Copiloto (últimos 30 dias) já foram anotados, uma vez ('1') */
  mediaBackfillDone: 'copiloto.mediaBackfillV0160'
} as const

/** v0.11.2: depois de vincular por QR, o reenvio pelos remetentes espera o histórico chegar. */
const SENDER_REPAIR_AFTER_PAIRING_MS = 10 * 60_000

/** v0.10.0: no modo de teste, a busca de follow-ups roda a cada minuto (a cadência anda de 2 em 2 min). */
const TEST_POLL_MS = 60_000

/** v0.10.0: quem cuida das conversas de follow-up (onboarding/sumido): o motor do serviço. */
export interface ConvoHandler {
  deliver(p: PendingConvo, jid: string | null, failReason?: string): 'new' | 'updated' | null
  stop(id: string, why: 'cancelled' | 'duplicate'): boolean
  onReportResult(convoId: string, result: string): void
}

/** v0.14.0 (Adendo v2.2): quem cuida das campanhas no privado: o motor do serviço. */
export interface CampaignHandler {
  deliver(p: PendingCampaign, jid: string | null): 'new' | null
  /** v0.15.1: entregue de novo: o `campaign_id` e a `send_window` de agora */
  refresh?(p: PendingCampaign): 'updated' | null
  stop(id: string): boolean
  onReportResult(id: string, result: string): void
}

const K = COPILOTO_KEYS

export interface CopilotoSyncDeps {
  repo: Repo
  cipher: Cipher
  clock: Clock
  fetchImpl?: typeof fetch
  /** o telefone que o cliente do WhatsApp conhece para um @lid */
  pnForLid?: (lid: string) => string | null
  /** v0.18.0: o limite diário configurado dos follow-ups automáticos (para os textos da interface) */
  autoFollowupsPerDay?: () => number
  diag?: (kind: string, detail: string) => void
  /** v0.7.0: os follow-ups mudaram (a interface busca de novo) */
  onFollowups?: () => void
  /** v1.2.1: um envio desta conversa mudou (cancelado porque o follow-up foi cancelado no Copiloto) */
  onSendChanged?: (jid: string) => void
  /**
   * v0.8.1: o WhatsApp está conectado há algum tempo (o mapa @lid → telefone já carregou). O reenvio automático dos grupos
   * espera por isso; sem a função, vale sempre.
   */
  waReady?: () => boolean
  /** v0.11.0 (Adendo v1.4): o horário de envio (a conferência diária dos grupos sai no começo dele) */
  schedule?: () => SendSchedule | null
  rng?: () => number
  /** v0.11.0: a consulta só de um grupo escolhido cujos participantes ainda não são conhecidos (pela fila do WhatsApp) */
  requestGroupMeta?: (groupJid: string) => void
  /** v0.12.0: quem é da equipe neste computador mudou ("Para responder" muda: a lista de conversas busca de novo) */
  onTeamChanged?: () => void
  /** v0.16.0 (Adendo v3.0): a pasta dos arquivos de mídia (anexos baixados ficam aqui até subir) */
  mediaDir?: string
  /** v0.16.0: pede o download de um anexo pela fila do WhatsApp (job `download_media`, limitador próprio) */
  requestMediaDownload?: (msgId: string, ts: number) => void
  /**
   * v0.19.0 (Adendo v3.2): por que o "Importar histórico (12 meses)" não pode andar agora (WhatsApp desconectado, "Pausar
   * tudo", freio); null/ausente = pode
   */
  historyGate?: () => HistoryImportWait | null
  /** v0.19.0: pede ao celular as mensagens anteriores de uma conversa até `target` (job `fetch_history`) */
  requestPhoneHistory?: (jid: string, target: number, maxRequests: number) => 'started' | 'busy' | 'unavailable'
}

/** v0.8.1: o que o reenvio do histórico dos grupos pôs na fila (só contagens). */
export type GroupRepairResult = CopilotoGroupRepair

interface Roster {
  at: number
  phones: string[]
  /** v0.12.0 (contrato v1.5): os hashes da equipe; ausente = roster guardado por uma versão anterior (busca de novo) */
  team?: string[]
}

type PostResult = { kind: 'network' } | { kind: 'http'; status: number; body: unknown }

/** v0.16.0: o caminho no Storage do Copiloto (`sagazap/<ano>/<mes>/<sha256>.<ext>`): só caracteres seguros, sem "..". */
export function isMediaPath(v: string): boolean {
  return v.length > 0 && v.length <= 512 && /^[A-Za-z0-9][A-Za-z0-9/_.-]*$/.test(v) && !v.includes('..')
}

/** Contrato v1.6: `sagazap/AAAA/MM/<sha256 hex minúsculo>.<ext 1–8 letras/números>` (mês do registro do anexo, UTC). */
export function mediaUploadPath(sha256: string, mime: string, at: number): string {
  const d = new Date(at)
  const ext = extForMime(mime)
  return `sagazap/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${sha256.toLowerCase()}.${/^[A-Za-z0-9]{1,8}$/.test(ext) ? ext : 'bin'}`
}

/** v0.16.0: endereço https sem usuário/senha. */
export function isHttpsUrl(v: string): boolean {
  if (v.length > 4096) return false
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password
  } catch {
    return false
  }
}

export class CopilotoSync {
  private readonly repo: Repo
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private stopped = true
  /** uma requisição por vez (envio, roster e "Testar conexão") */
  private lock: Promise<unknown> = Promise.resolve()
  private nextRequestAt = 0
  private failures = 0
  private rosterRetryAt = 0
  private maxBatch: number = COPILOTO_LIMITS.batchEvents
  private rosterCache: { raw: string; set: Set<string>; team: Set<string> } | null = null
  /** v0.7.0 follow-ups: próxima busca (0 = já), falhas seguidas da busca e dos relatórios */
  private followupPollAt = 0
  private followupFailures = 0
  private reportFailures = 0
  /** v0.8.1: quando conferir de novo os grupos ainda sem carga (0 = na próxima volta) */
  private regroupAt = 0
  /** v0.9.0 pesquisas do Copiloto: próxima consulta (0 = já) e falhas seguidas dela */
  private searchPollAt = 0
  private searchFailures = 0
  /** quando a última consulta saiu (com eventos na fila, a consulta espera no máximo 2 min depois dela) */
  private lastSearchPollAt: number
  /**
   * resultados prontos esperando a confirmação do Copiloto (id → corpo e próxima tentativa). Só na memória: o Copiloto
   * devolve de novo, na próxima consulta, um pedido que ficou sem resultado (por até 10 min).
   */
  private searchOut = new Map<string, { body: string; attempts: number; nextAt: number }>()
  /** pedidos já respondidos (ou cancelados) há pouco: vindo de novo, não são refeitos */
  private searchAnswered = new Map<string, number>()

  private convos: ConvoHandler | null = null
  private campaigns: CampaignHandler | null = null
  /** v0.15.1: a última contagem de janelas ignoradas registrada (a mesma não se repete a cada busca) */
  private lastBadWindowLog = '0/0'
  private convoReportFailures = 0
  /** v0.16.0: quando a última busca de follow-ups saiu (com eventos na fila, ela espera no máximo 60 s depois dela) */
  private lastFollowupPollAt: number
  /** v0.16.0 (tempo real): a volta pedida por uma mudança (epoch ms); null = nenhuma */
  private wantAt: number | null = null
  private timerAt: number | null = null
  /** v0.16.0: subidas de anexos pausadas até (servidor sem `media_upload_url`) e as recusas seguidas dele */
  private mediaPausedUntil = 0
  private mediaUnsupported = 0
  /** v0.11.0 (Adendo v1.4): a conferência dos grupos da mentoria */
  readonly membership: GroupMembership
  /** v0.19.0 (Adendo v3.2): o "Importar histórico (12 meses)" */
  readonly history: HistoryImport

  constructor(private readonly deps: CopilotoSyncDeps) {
    this.repo = deps.repo
    this.lastSearchPollAt = deps.clock.now()
    this.lastFollowupPollAt = deps.clock.now()
    this.membership = new GroupMembership({
      repo: deps.repo,
      clock: deps.clock,
      ...(deps.rng ? { rng: deps.rng } : {}),
      ...(deps.schedule ? { schedule: deps.schedule } : {}),
      ...(deps.pnForLid ? { pnForLid: deps.pnForLid } : {}),
      ...(deps.requestGroupMeta ? { requestMeta: deps.requestGroupMeta } : {}),
      diag: (k, d) => this.diag(k, d)
    })
    this.history = new HistoryImport({
      repo: deps.repo,
      clock: deps.clock,
      rng: deps.rng ?? Math.random,
      builder: () => {
        const set = this.rosterSet()
        return set ? this.builder(set) : null
      },
      post: async (body) => {
        const url = this.url()
        const code = this.code()
        if (!url || !code) return { kind: 'network' as const }
        const r = await this.post(url, code, body)
        this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
        return r
      },
      authFailed: () => this.authFailed('histórico'),
      gate: () => this.deps.historyGate?.() ?? null,
      ...(deps.requestPhoneHistory ? { requestPhone: deps.requestPhoneHistory } : {}),
      diag: (k, d) => this.diag(k, d)
    })
  }

  /** v0.10.0: o motor das conversas de follow-up (criado depois, no serviço). */
  setConvoHandler(h: ConvoHandler): void {
    this.convos = h
  }

  /** v0.14.0: o motor das campanhas no privado (criado depois, no serviço). */
  setCampaignHandler(h: CampaignHandler): void {
    this.campaigns = h
  }

  /** v0.10.0: "Modo de teste dos follow-ups" ligado agora? (desliga sozinho depois de 2 h) */
  followupTestOn(): boolean {
    const until = Number(this.repo.getSetting(K.followupTestUntil) ?? 0) || 0
    return until > this.deps.clock.now()
  }

  followupTestUntil(): number | null {
    const until = Number(this.repo.getSetting(K.followupTestUntil) ?? 0) || 0
    return until > this.deps.clock.now() ? until : null
  }

  /**
   * v0.10.0: o remetente (JID de pessoa, ou @lid com telefone conhecido) é mentorado ou segunda cadeira? Pelo roster
   * (hashes); sem roster, ninguém é.
   */
  isMenteeSender(senderJid: string | null): boolean {
    if (!senderJid) return false
    const set = this.rosterSet()
    const phone = this.phoneOf(senderJid)
    // v0.12.0: alguém da equipe nunca é mentorado (a mensagem dele não é resposta do mentorado)
    return !!set && !!phone && isMenteePhone(phone, set, this.teamSet())
  }

  /** v0.12.0 (contrato v1.5): o remetente é da equipe da Saga (`team_phones`)? Sem roster, ninguém é. */
  isTeamSender(senderJid: string | null): boolean {
    if (!senderJid) return false
    const phone = this.phoneOf(senderJid)
    return !!phone && isTeamPhone(phone, this.teamSet())
  }

  // --- grupos excluídos à mão (v0.12.0) ---

  /** Os grupos que o mentor tirou do Copiloto. */
  excludedGroups(): Set<string> {
    try {
      const v = JSON.parse(this.repo.getSetting(K.excludedGroups) ?? '[]') as unknown
      return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.endsWith('@g.us')) : [])
    } catch {
      return new Set()
    }
  }

  /**
   * "Não enviar este grupo ao Copiloto" (e o desfazer). Excluído: nada dele sai mais (os pendentes saem da fila, a carga
   * é esquecida); voltando, a carga dos últimos 30 dias é feita de novo, com os mesmos ids. `false` se não é um grupo.
   */
  setGroupExcluded(jid: string, excluded: boolean): boolean {
    if (typeof jid !== 'string' || !jid.endsWith('@g.us')) return false
    const set = this.excludedGroups()
    if (set.has(jid) === excluded) return true
    if (excluded) set.add(jid)
    else set.delete(jid)
    this.repo.setSetting(K.excludedGroups, JSON.stringify([...set].sort()))
    if (excluded) {
      const dropped = this.repo.copiloto.dropPendingOf(jid)
      this.diag('copiloto_groups', `grupo excluído à mão; pendentes removidos=${dropped}`)
    } else this.diag('copiloto_groups', 'grupo excluído à mão voltou a ser enviado')
    this.repo.copiloto.forgetChat(jid)
    this.repo.logEvent('copiloto_groups', excluded ? 'um grupo foi tirado do Copiloto (Não enviar este grupo ao Copiloto)' : 'um grupo voltou a ser enviado ao Copiloto')
    this.regroupAt = 0
    if (this.enabled()) this.kick()
    return true
  }

  private excludedView(): Array<{ jid: string; name: string }> {
    return [...this.excludedGroups()].map((jid) => ({ jid, name: this.repo.copiloto.rawName(jid) ?? 'Grupo sem nome' }))
  }

  // --- configurações ---

  enabled(): boolean {
    return this.repo.getSetting(K.enabled) === '1'
  }

  /** v0.8.0: a opção "Enviar follow-ups do Copiloto automaticamente" (desligada por padrão). */
  autoFollowups(): boolean {
    return this.repo.getSetting(K.autoFollowups) === '1'
  }

  /**
   * Quando a opção foi ligada (epoch ms); só os recebidos a partir daí saem sozinhos. v0.8.3: depois de um histórico
   * importado, só os recebidos depois de `autoHoldUntil` (os de antes, mesmo marcados como automáticos, viram cartão).
   */
  autoFollowupsAt(): number {
    const v = Number(this.repo.getSetting(K.autoFollowupsAt) ?? NaN)
    const hold = Number(this.repo.getSetting(K.autoHoldUntil) ?? NaN)
    return Math.max(Number.isFinite(v) ? v : Infinity, Number.isFinite(hold) ? hold : -Infinity)
  }

  /** v0.15.0: a opção "Enviar campanhas automaticamente" (desligada por padrão). */
  autoCampaigns(): boolean {
    return this.repo.getSetting(K.autoCampaigns) === '1'
  }

  /**
   * v0.15.0: só as campanhas recebidas a partir daqui saem sozinhas: quando a opção foi ligada e, depois de vincular de
   * novo (ou de um histórico importado), o fim da espera de 24 h (a mesma dos follow-ups automáticos).
   */
  autoCampaignsAt(): number {
    const v = Number(this.repo.getSetting(K.autoCampaignsAt) ?? NaN)
    const hold = Number(this.repo.getSetting(K.autoHoldUntil) ?? NaN)
    return Math.max(Number.isFinite(v) ? v : Infinity, Number.isFinite(hold) ? hold : -Infinity)
  }

  /**
   * v0.8.3: um histórico foi importado (vínculo novo por QR ou busca no celular): os follow-ups recebidos até
   * `historyHoldMs` daqui ficam para a confirmação do mentor. Só estende, nunca encurta.
   */
  /**
   * v0.11.2: aparelho vinculado de novo (QR): o histórico chega de novo e preenche o remetente das mensagens de grupo
   * guardadas sem ele. O reenvio pelos remetentes roda outra vez depois de o histórico chegar (10 min), para a linha de
   * Configurações contar o estado novo (os eventos corrigidos já voltam à fila pelos gatilhos, com os mesmos ids).
   */
  senderRepairAfterPairing(): void {
    if (!this.enabled()) return
    this.repo.setSetting(K.senderRepairAfter, String(this.deps.clock.now() + SENDER_REPAIR_AFTER_PAIRING_MS))
    this.repo.deleteSetting(K.senderRepairDone)
  }

  holdAutoFollowups(): void {
    const until = this.deps.clock.now() + COPILOTO_LIMITS.historyHoldMs
    const cur = Number(this.repo.getSetting(K.autoHoldUntil) ?? 0) || 0
    if (until <= cur) return
    this.repo.setSetting(K.autoHoldUntil, String(until))
    if (cur < this.deps.clock.now()) this.repo.logEvent('copiloto_auto', 'histórico importado: os follow-ups e as campanhas das próximas 24 h ficam para a sua confirmação')
    this.deps.onFollowups?.()
  }

  /** A integração está ligada, configurada e o Copiloto não recusou o código (401). */
  healthy(): boolean {
    return this.enabled() && this.repo.getSetting(K.authFailed) !== '1' && !!this.url() && this.code() !== null
  }

  private url(): string | null {
    return this.repo.getSetting(K.url)
  }

  /** O código, só para o cabeçalho da requisição. Nunca registrar nem mandar à interface. */
  private code(): string | null {
    const raw = this.repo.getSetting(K.code)
    if (!raw) return null
    try {
      return this.deps.cipher.decrypt(Buffer.from(raw, 'base64')) || null
    } catch {
      return null
    }
  }

  private roster(): Roster | null {
    const raw = this.repo.getSetting(K.roster)
    if (!raw) return null
    try {
      const v = JSON.parse(raw) as Roster
      if (typeof v?.at === 'number' && Array.isArray(v.phones)) return v
    } catch {
      // ilegível: busca de novo
    }
    return null
  }

  private rosterSet(): Set<string> | null {
    const raw = this.repo.getSetting(K.roster)
    if (!raw) return null
    if (this.rosterCache?.raw === raw) return this.rosterCache.set
    const r = this.roster()
    if (!r) return null
    this.rosterCache = { raw, set: new Set(r.phones), team: new Set(r.team ?? []) }
    return this.rosterCache.set
  }

  /** v0.12.0: os hashes da equipe (`team_phones`) do roster guardado; vazio sem roster ou sem equipe. */
  private teamSet(): Set<string> {
    return this.rosterSet() ? this.rosterCache!.team : new Set()
  }

  /**
   * v0.12.0: recalcula quem deste computador é da equipe (os JIDs de pessoa, telefone e @lid, cujo telefone está em
   * `team_phones`) para o "Para responder" e a IA. Mudou: o "Para responder" dos grupos volta à fila. Público para os testes.
   */
  refreshTeam(): boolean {
    const team = this.teamSet()
    const jids = new Set<string>()
    if (team.size > 0) {
      for (const raw of this.repo.groupPersonJids()) {
        const phone = this.phoneOf(raw)
        if (!phone || !isTeamPhone(phone, team)) continue
        jids.add(raw)
        const pj = personJid(raw)
        if (pj) jids.add(pj)
        const pn = resolvePnJid(raw, this.deps.pnForLid)
        if (pn) jids.add(pn)
      }
    }
    let changed = false
    try {
      changed = this.repo.setTeamJids(jids)
    } catch {
      return false
    }
    if (changed && this.enabled()) {
      const refs = this.repo.copiloto.listChats().filter((c) => c.isGroup).map((c) => ({ ref: `r:${c.jid}`, jid: c.jid }))
      if (refs.length) this.repo.copiloto.addDirty(refs)
      this.diag('copiloto_team', `equipe neste computador: ${jids.size} identificador(es)`)
    }
    if (changed) this.deps.onTeamChanged?.()
    return changed
  }

  status(): CopilotoStatus {
    const num = (k: string) => {
      const v = Number(this.repo.getSetting(k) ?? NaN)
      return Number.isFinite(v) ? v : null
    }
    const r = this.roster()
    return {
      enabled: this.enabled(),
      url: this.url(),
      hasCode: this.code() !== null,
      pending: this.repo.copiloto.pendingCount(),
      lastSentAt: num(K.lastSentAt),
      lastError: this.repo.getSetting(K.lastError),
      lastErrorAt: num(K.lastErrorAt),
      authFailed: this.repo.getSetting(K.authFailed) === '1',
      rosterSize: r?.phones.length ?? 0,
      teamSize: r?.team?.length ?? 0,
      rosterAt: r?.at ?? null,
      excludedGroups: this.excludedView(),
      chats: this.repo.copiloto.chatCount(),
      autoFollowups: this.autoFollowups(),
      groupRepair: this.groupRepairResult(),
      groupRepairPending: this.repo.getSetting(K.groupRepairPending) === '1',
      senderRepair: this.senderRepairResult(),
      groupHistory: this.groupHistory(),
      historyFetch: runView(this.repo, this.deps.clock.now()),
      searches: this.searchStats(),
      followupTestUntil: this.followupTestUntil(),
      convosActive: this.repo.convos.activeCount(),
      campaigns: this.repo.campaigns.queueStats(),
      autoCampaigns: this.autoCampaigns(),
      campaignBrake: this.campaignBrake(),
      campaignsAdoptable: this.campaignsAdoptable(),
      followupsAdoptable: this.followupsAdoptable(),
      autoFollowupsQueue: this.autoFollowupsQueue(),
      autoFollowupsPerDay: this.deps.autoFollowupsPerDay?.() ?? FOLLOWUP_AUTO.perDay,
      membership: this.membership.view(),
      team: this.membership.teamView(this.excludedGroups()),
      media: this.repo.copiloto.mediaCounts(localDay(this.deps.clock.now())),
      collectiveMessages: this.repo.copiloto.doneMessagesIn([...this.collectiveMap().keys()]),
      historyImport: this.historyImportView()
    }
  }

  /** v0.19.0: o progresso da importação; parada porque o envio ao Copiloto não funciona: diz isso. */
  private historyImportView(): ReturnType<HistoryImport['view']> {
    const v = this.history.view()
    if (v.state === 'running' && !this.healthy()) return { ...v, wait: 'copiloto' }
    if (v.state === 'running' && !v.wait && !this.rosterSet()) return { ...v, wait: 'roster' }
    return v
  }

  /**
   * v0.19.0 (Adendo v3.2): os botões do "Importar histórico (12 meses)". Só com o envio ao Copiloto ligado (pausar vale
   * sempre) e, para começar, com a lista de mentorados já recebida.
   */
  historyImportAction(action: HistoryImportAction): CopilotoRepairResult {
    const enabled = this.enabled() && this.repo.getSetting(K.authFailed) !== '1'
    if ((action === 'start' || action === 'restart') && enabled && !this.rosterSet()) {
      this.kick()
      return { ok: false, message: HISTORY_IMPORT_TEXT.noRoster }
    }
    const refused = this.history.act(action, enabled)
    if (refused) return { ok: false, message: refused }
    if (this.enabled()) this.kick()
    return { ok: true, status: this.status() }
  }

  /**
   * v0.15.0: quantas campanhas não tocadas com send_mode "auto" esperam o mentor (o "N" do diálogo ao ligar a opção).
   * 0 com a opção já ligada ou durante a espera de 24 h depois de vincular de novo (lá a adoção não valeria).
   */
  campaignsAdoptable(): number {
    if (this.autoCampaigns()) return 0
    const hold = Number(this.repo.getSetting(K.autoHoldUntil) ?? 0) || 0
    if (hold > this.deps.clock.now()) return 0
    return this.repo.campaigns.countAdoptable()
  }

  /**
   * v0.15.2: quantas mensagens do Copiloto (avulso) não tocadas esperam o mentor fora do envio automático (o "N" do
   * diálogo ao ligar a opção e do botão das Configurações). 0 durante a espera de 24 h depois de vincular de novo (lá a
   * adoção não valeria).
   */
  followupsAdoptable(): number {
    const hold = Number(this.repo.getSetting(K.autoHoldUntil) ?? 0) || 0
    if (hold > this.deps.clock.now()) return 0
    return this.repo.followups.countAdoptable(this.autoFollowups() ? this.autoFollowupsAt() : Infinity)
  }

  /**
   * v0.15.2: o diálogo da primeira abertura desta versão: com a opção já ligada e N > 0, o N (uma vez: até o mentor
   * responder). Com N = 0 nesta primeira vez, não pergunta mais (o que chegar depois já é automático por padrão).
   */
  followupsAdoptPrompt(): number {
    if (!this.enabled() || !this.autoFollowups() || this.repo.getSetting(K.followupsAdoptAsked) === '1') return 0
    const n = this.followupsAdoptable()
    if (n === 0) this.repo.setSetting(K.followupsAdoptAsked, '1')
    return n
  }

  /** v0.15.2: os follow-ups no envio automático esperando a hora: quantos e a próxima hora marcada. */
  private autoFollowupsQueue(): { count: number; nextAt: number | null } {
    if (!this.autoFollowups()) return { count: 0, nextAt: null }
    const list = this.repo.followups.listAutoWaiting(this.autoFollowupsAt())
    const ats = list.map((f) => f.autoAt).filter((x): x is number => x !== null)
    return { count: list.length, nextAt: ats.length ? Math.min(...ats) : null }
  }

  /** v0.15.0: o freio das campanhas automáticas (gravado pelo envio automático das campanhas). */
  campaignBrake(): CampaignBrake | null {
    try {
      const b = JSON.parse(this.repo.getSetting(CAMPAIGN_AUTO_KEYS.brake) || 'null') as CampaignBrake | null
      return b && typeof b.at === 'number' && typeof b.code === 'string' ? { at: b.at, code: b.code } : null
    } catch {
      return null
    }
  }

  /** v0.9.0: as pesquisas respondidas hoje (dia local) e a hora da última. */
  private searchStats(): CopilotoSearchStats {
    const st = this.readSearchStats()
    return { today: st.day === localDay(this.deps.clock.now()) ? st.count : 0, lastAt: st.lastAt }
  }

  private readSearchStats(): { day: number; count: number; lastAt: number | null } {
    try {
      const v = JSON.parse(this.repo.getSetting(K.searchStats) ?? 'null') as { day?: unknown; count?: unknown; lastAt?: unknown } | null
      if (v && typeof v.day === 'number' && typeof v.count === 'number') return { day: v.day, count: v.count, lastAt: typeof v.lastAt === 'number' ? v.lastAt : null }
    } catch {
      // ilegível: começa de novo
    }
    return { day: 0, count: 0, lastAt: null }
  }

  private countSearch(now: number): void {
    const st = this.readSearchStats()
    const day = localDay(now)
    const count = st.day === day ? st.count + 1 : 1
    this.repo.setSetting(K.searchStats, JSON.stringify({ day, count, lastAt: now }))
  }

  private oldestCache: { key: string; ts: number | null } | null = null

  /** v0.8.3: o histórico dos grupos já aceito pelo Copiloto (só contagens; a mais antiga recalculada só quando muda). */
  private groupHistory(): CopilotoGroupHistory {
    const c = this.repo.copiloto.groupMessageCounts()
    const key = `${c.messages}:${c.groups}`
    if (this.oldestCache?.key !== key) this.oldestCache = { key, ts: c.messages > 0 ? this.oldestSentGroupMessage() : null }
    return { oldestTs: this.oldestCache.ts, ...c }
  }

  private oldestSentGroupMessage(): number | null {
    let oldest: number | null = null
    for (const [jid, ids] of this.repo.copiloto.doneGroupMessageIds()) {
      for (const m of this.repo.copiloto.messageIdsAsc(jid)) {
        if (oldest !== null && m.ts >= oldest) break
        if (ids.has(messageEventId(jid, m.id))) {
          oldest = m.ts
          break
        }
      }
    }
    return oldest
  }

  /**
   * v0.8.3: as conversas de mentorados para a busca no celular. v0.9.0 (contrato v1.3): as individuais e os grupos de
   * mentorados com mensagem guardada aqui (o ponto de partida), menos as que o celular já disse não ter nada antes da mais
   * antiga; e quantos grupos não têm mensagem nenhuma aqui (sem ponto de partida). null sem a lista de mentorados.
   */
  historyCandidates(): { jids: string[]; noAnchor: number } | null {
    const set = this.rosterSet()
    if (!set) return null
    const b = this.builder(set)
    const jids: string[] = []
    let noAnchor = 0
    const groups = this.repo.copiloto.groupJids()
    const people = this.repo.copiloto.listChats().filter((c) => !c.isGroup).map((c) => c.jid)
    for (const jid of [...people, ...groups]) {
      // v0.16.0: os grupos coletivos não entram na busca no celular (são grandes; só as novas e os últimos 30 dias)
      if (b.isCollective(jid)) continue
      if (!b.chat(jid)) {
        if (jid.endsWith('@g.us') && !this.repo.copiloto.chat(jid) && b.groupPhones(jid).length > 0) noAnchor++
        continue
      }
      const oldest = this.repo.oldestMessage(jid)
      if (!oldest) {
        if (jid.endsWith('@g.us')) noAnchor++
      } else if (mayHaveOlder(this.repo, jid, oldest.id)) jids.push(jid)
    }
    return { jids, noAnchor }
  }

  private senderRepairResult(): CopilotoSenderRepair | null {
    try {
      const v = JSON.parse(this.repo.getSetting(K.senderRepairResult) ?? 'null') as CopilotoSenderRepair | null
      return v && typeof v.at === 'number' ? v : null
    } catch {
      return null
    }
  }

  private groupRepairResult(): GroupRepairResult | null {
    try {
      const v = JSON.parse(this.repo.getSetting(K.groupRepairResult) ?? 'null') as GroupRepairResult | null
      return v && typeof v.at === 'number' ? v : null
    } catch {
      return null
    }
  }

  /** Liga/desliga e o endereço. Ligar exige endereço e código; desligar apaga a fila local. */
  save(patch: CopilotoPatch): CopilotoSaveResult {
    if (patch.excludeGroup && !this.setGroupExcluded(patch.excludeGroup.jid, patch.excludeGroup.excluded)) return { ok: false, message: COPILOTO_TEXT.excludeNotGroup }
    // v0.17.0 (Adendo v3.1): um grupo da equipe; a carga dos últimos 30 dias é refeita na próxima volta (syncCollective)
    if (patch.teamGroup) {
      if (!this.membership.setTeamGroup(patch.teamGroup.key, patch.teamGroup.jid)) return { ok: false, message: TEAM_TEXT.invalid }
      if (this.enabled()) this.kick()
    }
    if (patch.followupTest !== undefined && patch.followupTest !== this.followupTestOn()) {
      if (patch.followupTest) this.repo.setSetting(K.followupTestUntil, String(this.deps.clock.now() + CONVO_TEST.durationMs))
      else this.repo.deleteSetting(K.followupTestUntil)
      this.repo.logEvent('copiloto_test', patch.followupTest ? 'modo de teste dos follow-ups ligado (2 h)' : 'modo de teste dos follow-ups desligado')
      // a próxima busca já sai no ritmo novo
      this.followupPollAt = 0
      this.deps.onFollowups?.()
    }
    if (patch.autoFollowups !== undefined && patch.autoFollowups !== this.autoFollowups()) {
      if (patch.autoFollowups) {
        this.repo.setSetting(K.autoFollowups, '1')
        // os que já estavam aqui (mostrados como cartão) continuam esperando o mentor, a não ser que ele diga "Sim" no
        // diálogo (`adoptWaitingFollowups`, logo abaixo); ligar nesta versão já responde o diálogo da primeira abertura
        this.repo.setSetting(K.autoFollowupsAt, String(this.deps.clock.now()))
        this.repo.setSetting(K.followupsAdoptAsked, '1')
      } else {
        this.repo.setSetting(K.autoFollowups, '0')
        // ligada de novo, escolhe outros horários (com as mesmas regras)
        this.repo.followups.clearAutoSchedule()
      }
      this.repo.logEvent('copiloto_auto', patch.autoFollowups ? 'envio automático dos follow-ups ligado' : 'envio automático dos follow-ups desligado')
      this.deps.onFollowups?.()
    }
    // v0.15.2: as mensagens do Copiloto que já esperavam ("Sim" / "Só as novas" no diálogo, ou o botão das Configurações)
    if (patch.adoptWaitingFollowups !== undefined) {
      this.repo.setSetting(K.followupsAdoptAsked, '1')
      if (patch.adoptWaitingFollowups === true && this.autoFollowups()) {
        const now = this.deps.clock.now()
        const n = this.followupsAdoptable() > 0 ? this.repo.followups.adoptWaiting(now, this.autoFollowupsAt()) : 0
        this.repo.logEvent('copiloto_auto', `mensagens do Copiloto que já esperavam adotadas no envio automático: ${n}`)
        this.deps.onFollowups?.()
      }
    }
    if (patch.autoCampaigns !== undefined && patch.autoCampaigns !== this.autoCampaigns()) {
      if (patch.autoCampaigns) {
        this.repo.setSetting(K.autoCampaigns, '1')
        // as campanhas que já estavam aqui (mostradas como cartão) continuam esperando o mentor, a não ser que ele
        // tenha dito "Sim" no diálogo: as não tocadas com send_mode "auto" entram no envio automático (mesmas travas)
        const now = this.deps.clock.now()
        this.repo.setSetting(K.autoCampaignsAt, String(now))
        if (patch.adoptWaitingCampaigns === true) {
          const n = this.repo.campaigns.adoptWaiting(now)
          this.repo.logEvent('copiloto_auto', `campanhas que já esperavam adotadas no envio automático: ${n}`)
        }
      } else {
        this.repo.setSetting(K.autoCampaigns, '0')
        // ligada de novo, escolhe outros horários (com as mesmas regras)
        this.repo.campaigns.clearAutoSchedule()
      }
      this.repo.logEvent('copiloto_auto', patch.autoCampaigns ? 'envio automático das campanhas ligado' : 'envio automático das campanhas desligado')
      this.deps.onFollowups?.()
    }
    if (patch.url !== undefined) {
      const url = typeof patch.url === 'string' ? patch.url.trim() : ''
      if (url && !isCopilotoUrl(url)) return { ok: false, message: COPILOTO_TEXT.invalidUrl }
      if (url !== (this.url() ?? '')) {
        if (url) this.repo.setSetting(K.url, url)
        else this.repo.deleteSetting(K.url)
        // outro servidor: a lista de mentorados e o bloqueio por código recusado valem de novo
        this.repo.deleteSetting(K.roster)
        this.repo.deleteSetting(K.authFailed)
        this.rosterRetryAt = 0
      }
    }
    if (patch.enabled === true && !this.enabled()) {
      if (!this.url() || !this.code()) return { ok: false, message: COPILOTO_TEXT.needsSetup }
      this.repo.setSetting(K.enabled, '1')
      this.repo.deleteSetting(K.authFailed)
      // roster novo ao ligar (e a carga inicial das conversas de mentorados)
      this.repo.deleteSetting(K.roster)
      // ligada agora (fila vazia, carga nova com a regra dos grupos da v0.8.1): o reenvio único não é preciso
      this.repo.setSetting(K.groupRepairDone, '1')
      this.repo.setSetting(K.senderRepairDone, '1')
      this.repo.setSetting(K.teamRepairDone, '1')
      this.resetBackoff()
      this.repo.logEvent('copiloto_on', 'integração com o Copiloto ligada')
    } else if (patch.enabled === false && this.enabled()) {
      this.repo.setSetting(K.enabled, '0')
      this.repo.copiloto.clearAll()
      this.searchOut.clear()
      this.membership.reset()
      this.repo.followups.clearAll()
      this.repo.convos.clearAll()
      this.repo.campaigns.clearAll()
      this.history.clear()
      this.deps.onFollowups?.()
      this.repo.deleteSetting(K.roster)
      this.refreshTeam()
      this.repo.deleteSetting(K.lastError)
      this.repo.deleteSetting(K.lastErrorAt)
      this.repo.logEvent('copiloto_off', 'integração com o Copiloto desligada; fila local apagada')
    }
    if (this.enabled()) this.kick()
    else this.clearTimer()
    return { ok: true, status: this.status() }
  }

  /** "Gerar código": guarda cifrado e devolve uma vez só. */
  generateCode(): CopilotoCodeResult {
    if (!this.deps.cipher.isAvailable()) return { ok: false, message: COPILOTO_TEXT.encryption }
    const code = generateCode()
    this.repo.setSetting(K.code, this.deps.cipher.encrypt(code).toString('base64'))
    this.repo.deleteSetting(K.authFailed)
    this.resetBackoff()
    this.repo.logEvent('copiloto_code', 'código novo gerado')
    if (this.enabled()) this.kick()
    return { ok: true, code }
  }

  /** "Testar conexão": pede o roster agora. */
  test(): Promise<CopilotoTestResult> {
    return this.exclusive(async () => {
      const url = this.url()
      const code = this.code()
      if (!url || !code) return { ok: false, message: COPILOTO_TEXT.needsSetup }
      const r = await this.fetchRoster(url, code)
      if (!r.ok) return { ok: false, message: r.message }
      const chats = this.applyRoster(r.phones, r.team)
      this.repo.deleteSetting(K.authFailed)
      this.repo.logEvent('copiloto_test', `conexão ok: ${r.phones.length} telefone(s) no roster, ${chats} conversa(s)`)
      if (this.enabled()) this.kick()
      return { ok: true, phones: r.phones.length, chats }
    })
  }

  // --- ciclo ---

  start(): void {
    this.stopped = false
    if (this.enabled()) this.schedule(COPILOTO_LIMITS.gapMs)
  }

  stop(): void {
    this.stopped = true
    this.clearTimer()
  }

  /** Algo mudou (ligou, código novo): roda logo, respeitando o intervalo entre requisições. */
  kick(): void {
    if (!this.stopped) this.schedule(0)
  }

  /**
   * v0.16.0 (Adendo v3.0, tempo real): algo capturado mudou (mensagem nova, transcrição, envio…). A volta roda em até
   * 0,7 s (rajadas viram uma volta só) e o lote sai assim que o intervalo de 2 s entre requisições permitir: ~3 s no
   * pior caso. Continua uma requisição por vez, com a espera crescente depois de falhas (o `nextRequestAt` vale).
   */
  changed(): void {
    if (this.stopped || !this.enabled()) return
    const at = this.deps.clock.now() + COPILOTO_LIMITS.realtimeDebounceMs
    this.wantAt = this.wantAt === null ? at : Math.min(this.wantAt, at)
    // já vai rodar antes disso: nada a fazer
    if (this.timer && this.timerAt !== null && this.timerAt <= at) return
    this.schedule(COPILOTO_LIMITS.realtimeDebounceMs)
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.timerAt = null
  }

  private schedule(ms: number): void {
    this.clearTimer()
    if (this.stopped) return
    // v0.16.0: uma mudança pedida durante a volta anterior não espera a volta ociosa (15 s)
    const now = this.deps.clock.now()
    if (this.wantAt !== null) ms = Math.min(ms, Math.max(0, this.wantAt - now))
    this.timerAt = now + Math.max(0, ms)
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.timerAt = null
        this.wantAt = null
        void this.tick()
          .then((next) => {
            if (next !== null) this.schedule(next)
          })
          .catch((e) => {
            this.diag('copiloto_error', `volta falhou: ${e instanceof Error ? e.name : 'erro'}`)
            this.schedule(COPILOTO_LIMITS.idleMs)
          })
      },
      Math.max(0, ms)
    )
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  /**
   * Uma volta: roster (se preciso), o que mudou → fila, e no máximo um lote. Devolve em quanto tempo rodar de novo
   * (null = parado: desligado ou código recusado). Público para os testes.
   */
  async tick(): Promise<number | null> {
    if (this.running) return COPILOTO_LIMITS.gapMs
    this.running = true
    try {
      return await this.exclusive(() => this.step())
    } finally {
      this.running = false
    }
  }

  private async step(): Promise<number | null> {
    if (!this.enabled() || this.repo.getSetting(K.authFailed) === '1') return null
    const url = this.url()
    const code = this.code()
    if (!url || !code) return null
    const now = this.deps.clock.now()
    const wait = this.nextRequestAt - now
    const roster = this.roster()
    // v0.12.0: um roster guardado antes dos `team_phones` vale como vencido (a equipe chega logo depois da atualização)
    const stale = !roster || roster.team === undefined || now - roster.at >= COPILOTO_LIMITS.rosterEveryMs
    if (stale && now >= this.rosterRetryAt) {
      if (wait > 0) return wait
      const r = await this.fetchRoster(url, code)
      this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
      if (r.ok) {
        this.applyRoster(r.phones, r.team)
        this.repo.logEvent('copiloto_roster', `${r.phones.length} telefone(s) de mentorados, ${r.team.length} da equipe; ${this.repo.copiloto.chatCount()} conversa(s)`)
        this.repo.copiloto.pruneDone(now - COPILOTO_LIMITS.keepDoneMs)
        this.repo.followups.prune(now - COPILOTO_LIMITS.keepDoneMs)
        this.repo.convos.prune(now - COPILOTO_LIMITS.keepDoneMs)
        this.repo.campaigns.prune(now - COPILOTO_LIMITS.keepDoneMs)
        void this.cleanupOutMedia()
      } else if (r.auth) {
        return null
      } else {
        this.rosterRetryAt = this.deps.clock.now() + COPILOTO_LIMITS.retryMinMs * 5
      }
      return COPILOTO_LIMITS.gapMs
    }
    // v0.7.0: relatórios de follow-up primeiro (o mentor já agiu); a busca de novos vem depois dos eventos
    const fu = await this.followupReports(url, code, now, wait)
    if (fu !== undefined) return fu
    // v0.16.0 (Adendo v3.0): o anexo de um avulso do Copiloto (o endereço assinado vale ≥ 1 h: baixa logo que chega)
    const fm = await this.followupMediaStep(now, wait)
    if (fm !== undefined) return fm
    // v0.9.0: pesquisas do Copiloto (alguém da equipe espera): um resultado pronto sai antes dos eventos; a consulta de
    // 60 s espera a vez dos eventos, mas nunca mais de 2 min (a carga inicial não segura as pesquisas até expirarem)
    const sr = await this.searchStep(url, code, now, wait, false)
    if (sr !== undefined) return sr
    // sem roster nenhum ainda: nada vira evento (o que mudou fica anotado, só local)
    const set = this.rosterSet()
    if (!set) return Math.max(this.rosterRetryAt - now, COPILOTO_LIMITS.gapMs)
    // v0.11.0 (Adendo v1.4): a conferência dos grupos da mentoria (uma por dia, e depois de alguém entrar num deles)
    const ms = await this.membershipStep(url, code, now, wait, set)
    if (ms !== undefined) return ms
    // v0.8.1: o reenvio único dos grupos (depois da atualização, com o WhatsApp de pé) ou o pedido pelo botão
    const waOk = this.deps.waReady?.() ?? true
    // v0.12.0 (contrato v1.5): o reenvio único com o remetente pelas regras da equipe, só com um roster que já trouxe
    // `team_phones` (o mesmo reenvio dos grupos: últimos 30 dias + a mais recente, mesmos ids)
    const teamRepairDue = this.repo.getSetting(K.teamRepairDone) !== '1' && this.roster()?.team !== undefined && waOk
    const repairDue = this.repo.getSetting(K.groupRepairPending) === '1' || (this.repo.getSetting(K.groupRepairDone) !== '1' && waOk) || teamRepairDue
    if (repairDue) this.repairGroupsNow(set)
    // v0.10.1: o reenvio único das mensagens de grupo com o telefone de quem mandou (depois da atualização)
    else if (
      this.repo.getSetting(K.senderRepairDone) !== '1' &&
      now >= (Number(this.repo.getSetting(K.senderRepairAfter) ?? 0) || 0) &&
      (this.deps.waReady?.() ?? true)
    )
      this.repairSendersNow(set)
    // v0.16.0 (Adendo v3.0): grupos coletivos novos (ou a primeira abertura desta versão): a carga deles, uma vez
    if (this.syncCollective()) this.regroupAt = 0
    // v0.8.1: grupo que passou a casar (participantes conhecidos depois, @lid que ganhou telefone): carga dele agora
    if (now >= this.regroupAt) {
      this.refreshTeam()
      this.matchNewGroups(set)
      this.regroupAt = now + COPILOTO_LIMITS.regroupEveryMs
    }
    const processed = this.processDirty(set)
    // v0.16.0: os anexos dos últimos 30 dias das conversas que já iam ao Copiloto, uma vez depois da atualização
    if (this.repo.getSetting(K.mediaBackfillDone) !== '1' && waOk) this.backfillMedia(set)
    // v0.16.0 (Adendo v3.0): as respostas da caixa de entrada do Copiloto não esperam uma carga grande inteira: com
    // eventos na fila, a busca de follow-ups sai no máximo 60 s depois da anterior
    if (now >= this.followupPollAt && now - this.lastFollowupPollAt >= FOLLOWUP_LIMITS.maxPollDelayMs && this.repo.copiloto.nextDueAt() !== null) {
      if (wait > 0) return wait
      await this.pollFollowups(url, code)
      if (this.repo.getSetting(K.authFailed) === '1') return null
      return COPILOTO_LIMITS.gapMs
    }
    if (wait > 0) return wait
    const rows = this.repo.copiloto.due(now, this.maxBatch)
    if (rows.length > 0) {
      await this.sendBatch(url, code, rows)
      if (this.repo.getSetting(K.authFailed) === '1') return null
      return Math.max(this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
    }
    if (processed > 0 || this.repo.copiloto.dirtyCount() > 0) return COPILOTO_LIMITS.gapMs
    // v0.16.0: a busca de follow-ups (a cada 30 s) e a consulta das pesquisas (a cada 60 s) nunca saem juntas: a de
    // follow-ups primeiro quando as duas venceram (cada uma é uma requisição, com 2 s entre elas)
    if (now >= this.followupPollAt && now >= this.searchPollAt && this.searchOut.size === 0) {
      await this.pollFollowups(url, code)
      if (this.repo.getSetting(K.authFailed) === '1') return null
      return COPILOTO_LIMITS.gapMs
    }
    // v0.16.0 (Adendo v3.0): um anexo baixado sobe ao Copiloto (uma requisição por volta, depois dos eventos)
    const media = now >= this.mediaPausedUntil ? this.repo.copiloto.mediaDueUpload(now) : null
    if (media) {
      await this.uploadMedia(url, code, media)
      if (this.repo.getSetting(K.authFailed) === '1') return null
      return Math.max(this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
    }
    // nenhum evento para sair agora: a consulta das pesquisas do Copiloto (a cada 60 s)
    const idleSearch = await this.searchStep(url, code, now, wait, true)
    if (idleSearch !== undefined) return idleSearch
    // a busca de follow-ups (ao ligar, ao abrir o app e a cada 5 min)
    if (now >= this.followupPollAt) {
      await this.pollFollowups(url, code)
      if (this.repo.getSetting(K.authFailed) === '1') return null
      return COPILOTO_LIMITS.gapMs
    }
    // v0.19.0 (Adendo v3.2): o histórico importado, por último (nenhum evento ao vivo esperando na fila)
    const liveBusy = this.repo.copiloto.pendingCount() > 0 || this.repo.copiloto.dirtyCount() > 0
    const hist = await this.history.step(now, wait, liveBusy)
    if (hist !== undefined) {
      if (this.repo.getSetting(K.authFailed) === '1') return null
      return hist === null ? null : Math.max(hist, this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
    }
    const next = this.repo.copiloto.nextDueAt()
    const nextReport = this.repo.followups.nextReportAt()
    const nextConvo = this.repo.convos.nextReportAt()
    const nextAt = Math.min(
      next ?? Infinity,
      nextReport ?? Infinity,
      nextConvo ?? Infinity,
      this.followupPollAt,
      this.searchPollAt,
      this.nextSearchOutAt(),
      this.membership.nextAt(now) ?? Infinity,
      Math.max(this.repo.copiloto.mediaNextUploadAt() ?? Infinity, this.mediaPausedUntil),
      this.followupMediaNextAt(),
      this.history.nextAt() ?? Infinity
    )
    return Math.min(COPILOTO_LIMITS.idleMs, Math.max(nextAt - now, COPILOTO_LIMITS.gapMs))
  }

  /**
   * v0.11.0: um pedido `group_membership`, se venceu (no máximo um por volta, na fila de uma requisição por vez).
   * `undefined` = nada agora (segue para os eventos).
   */
  private async membershipStep(url: string, code: string, now: number, wait: number, roster: ReadonlySet<string>): Promise<number | null | undefined> {
    const at = this.membership.nextAt(now)
    if (at === null || at > now) return undefined
    if (wait > 0) return wait
    const req = this.membership.take(roster, now)
    if (!req) return undefined
    const r = await this.post(url, code, req.body)
    this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
    if (this.membership.handle(req, r) === 'auth') {
      this.authFailed('conferência dos grupos')
      return null
    }
    return Math.max(this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
  }

  /** v0.11.0: "Conferir agora" (no máximo uma vez a cada 10 min); sai na próxima volta. */
  checkMembershipNow(): ReturnType<GroupMembership['requestNow']> {
    const r = this.membership.requestNow(this.healthy())
    if (r.ok) this.kick()
    return r
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.lock.then(fn, fn)
    this.lock = p.catch(() => {})
    return p
  }

  private resetBackoff(): void {
    this.failures = 0
    this.nextRequestAt = 0
    this.rosterRetryAt = 0
    this.maxBatch = COPILOTO_LIMITS.batchEvents
    this.followupPollAt = 0
    this.followupFailures = 0
    this.reportFailures = 0
    this.regroupAt = 0
    this.searchPollAt = 0
    this.searchFailures = 0
  }

  // --- grupos (v0.8.1) ---

  /**
   * A participação nos grupos mudou (participantes de um grupo, um @lid que ganhou telefone): os grupos sem carga são
   * conferidos de novo na próxima volta.
   */
  membershipChanged(): void {
    // vários de uma vez (histórico chegando): uma conferência só, logo depois
    const at = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
    if (this.regroupAt > at) this.regroupAt = at
  }

  /**
   * Os grupos que ainda não tiveram carga e agora casam com o roster ganham a carga dos últimos 30 dias (ou a mensagem
   * mais recente). Antes só o roster (ao ligar e a cada 6 h) ou uma mudança no próprio grupo faziam isso. Público para os testes.
   */
  matchNewGroups(roster: ReadonlySet<string>): number {
    const pending = this.repo.copiloto.groupsNotBackfilled()
    if (pending.length === 0) return 0
    const b = this.builder(roster)
    const since = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    let groups = 0
    let messages = 0
    for (const jid of pending) {
      if (!b.chat(jid)) continue
      messages += this.repo.copiloto.backfill(jid, since)
      groups++
    }
    if (groups) this.repo.logEvent('copiloto_groups', `grupos que passaram a ser de mentorados: ${groups}; mensagens anotadas: ${messages}`)
    return groups
  }

  /** "Reenviar histórico dos grupos": agora, se o roster já chegou; senão, assim que chegar. */
  repairGroups(): Promise<CopilotoRepairResult> {
    return this.exclusive(async () => {
      if (!this.enabled()) return { ok: false as const, message: COPILOTO_TEXT.repairOff }
      const set = this.rosterSet()
      if (set) this.repairGroupsNow(set)
      else {
        this.repo.setSetting(K.groupRepairPending, '1')
        this.kick()
      }
      return { ok: true as const, status: this.status() }
    })
  }

  /**
   * O reenvio do histórico dos grupos: para cada grupo que casa com o roster, todas as mensagens dos últimos 30 dias
   * (ou a mais recente guardada, se não houver nenhuma nesse tempo), os alertas, os envios, o "Para responder" e o resumo,
   * com os mesmos ids e o mesmo formato da captura normal, de volta a pendentes (mesmo já aceitos). A fila tem uma linha
   * por id e o servidor faz upsert pelo id: rodar de novo não duplica nada. Público para os testes.
   */
  repairGroupsNow(roster: ReadonlySet<string>): GroupRepairResult {
    this.refreshTeam()
    const b = this.builder(roster)
    const repo = this.repo.copiloto
    const since = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    const out: GroupRepairResult = { at: this.deps.clock.now(), groups: 0, messages: 0, empty: 0 }
    // v0.10.1: o telefone de quem mandou, pelo que já se sabe, antes de montar os eventos
    this.backfillSenders()
    const senders: CopilotoSenderRepair = { at: out.at, messages: 0, unresolved: 0, sources: emptySenderSources() }
    const put = (built: ReturnType<EventBuilder['message']>, jid: string): boolean => {
      if (!built || built.jid !== jid) return false
      const { json, hash } = serialize(built.event)
      repo.upsert(built.id, built.jid, json, hash, true)
      return true
    }
    for (const jid of repo.groupJids()) {
      if (!b.chat(jid)) {
        // grupo de mentorado conhecido só pelos participantes (nenhuma conversa aqui): não há o que mandar
        if (!repo.chat(jid) && b.groupPhones(jid).length > 0) out.empty++
        continue
      }
      const ids = repo.backfillMessageIds(jid, since)
      if (ids.length === 0) {
        out.empty++
        continue
      }
      let n = 0
      for (const id of ids) {
        const m = this.repo.getMessage(id)
        if (m && m.jid === jid && put(b.message(m), jid)) {
          n++
          if (!m.fromMe) this.countSender(b, m, senders)
        }
      }
      const extras = repo.backfillExtras(jid, since)
      for (const id of extras.sends) put(b.send(id), jid)
      for (const id of extras.alerts) put(b.alert(id), jid)
      put(b.replyState(jid), jid)
      put(b.summary(jid), jid)
      repo.markBackfilled(jid)
      if (n > 0) out.groups++
      out.messages += n
    }
    this.repo.setSetting(K.groupRepairResult, JSON.stringify(out))
    this.repo.setSetting(K.groupRepairDone, '1')
    this.repo.deleteSetting(K.groupRepairPending)
    this.repo.setSetting(K.senderRepairDone, '1')
    this.repo.setSetting(K.teamRepairDone, '1')
    this.saveSenderRepair(senders)
    this.repo.logEvent('copiloto_groups', `reenvio dos grupos: ${out.groups} grupo(s), ${out.messages} mensagem(ns) na fila; ${out.empty} grupo(s) sem nenhuma mensagem neste computador`)
    return out
  }

  /**
   * v0.10.1: o reenvio único depois da atualização. Antes, nos grupos, quem mandou chegava quase sempre como @lid sem
   * telefone conhecido (o histórico não traz o telefone na chave; os pares @lid → telefone ficavam só na memória) e o
   * evento ia com `sender.phone` null. Agora: o `sender_pn` das mensagens guardadas pelo que já se sabe e, nos grupos de
   * mentorados, as mensagens dos últimos 30 dias (ou a mais recente) que não são do mentor de volta à fila, com os mesmos
   * ids e o telefone certo. Público para os testes.
   */
  repairSendersNow(roster: ReadonlySet<string>): CopilotoSenderRepair {
    const b = this.builder(roster)
    const repo = this.repo.copiloto
    const since = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    this.backfillSenders()
    const out: CopilotoSenderRepair = { at: this.deps.clock.now(), messages: 0, unresolved: 0, sources: emptySenderSources() }
    for (const jid of repo.groupJids()) {
      if (!b.chat(jid)) continue
      for (const id of repo.backfillMessageIds(jid, since)) {
        const m = this.repo.getMessage(id)
        if (!m || m.jid !== jid || m.fromMe) continue
        const built = b.message(m)
        if (!built || built.jid !== jid) continue
        const { json, hash } = serialize(built.event)
        repo.upsert(built.id, built.jid, json, hash, true)
        this.countSender(b, m, out)
      }
    }
    this.repo.setSetting(K.senderRepairDone, '1')
    this.saveSenderRepair(out)
    return out
  }

  /** O `sender_pn` das mensagens guardadas pelos pares já conhecidos (nunca quebra o reenvio). */
  private backfillSenders(): number {
    try {
      return this.repo.backfillSenderPn()
    } catch {
      return 0
    }
  }

  private countSender(b: EventBuilder, m: MessageRow, out: CopilotoSenderRepair): void {
    out.messages++
    const src = this.senderSource(b, m)
    if (src === 'unresolved' || src === 'none') out.unresolved++
    if (out.sources) out.sources[src]++
  }

  /** v0.11.2 (diagnóstico): de onde veio o telefone de quem mandou uma mensagem de grupo. */
  private senderSource(b: EventBuilder, m: MessageRow): keyof SenderSources {
    if (!m.senderJid && !m.senderPn) return 'none'
    if (!b.phoneOf(senderOf(m))) return 'unresolved'
    const lid = personJid(m.senderJid)
    if (!lid || !isLidJid(lid)) return 'key'
    let src: string | null = null
    try {
      src = this.repo.lidPnSource(lid)
    } catch {
      src = null
    }
    if (src === 'participants' || src === 'store' || src === 'key') return src
    if (src || this.repo.pnForLid(lid)) return 'lid_pn'
    return m.senderPn ? 'key' : 'lid_pn'
  }

  private saveSenderRepair(r: CopilotoSenderRepair): void {
    this.repo.setSetting(K.senderRepairResult, JSON.stringify(r))
    // só contagens, nunca telefone, @lid ou nome
    this.repo.logEvent('copiloto_senders', `remetentes dos grupos: ${r.messages} mensagem(ns) reenviada(s); ${r.unresolved} ainda sem telefone identificado`)
    if (r.sources) this.repo.logEvent('copiloto_senders', senderSourcesLine(r.sources))
  }

  private diag(kind: string, detail: string): void {
    try {
      this.deps.diag?.(kind, detail)
    } catch {
      // registrar nunca quebra o envio
    }
  }

  private setError(text: string | null): void {
    if (text === null) {
      this.repo.deleteSetting(K.lastError)
      this.repo.deleteSetting(K.lastErrorAt)
      return
    }
    this.repo.setSetting(K.lastError, text)
    this.repo.setSetting(K.lastErrorAt, String(this.deps.clock.now()))
  }

  // --- roster ---

  /**
   * Guarda o roster novo (v0.12.0: com a equipe) e acerta as conversas: carga inicial das novas, fora da fila as que
   * saíram (as só da equipe e as excluídas à mão também).
   */
  private applyRoster(phones: string[], team: string[]): number {
    const roster: Roster = { at: this.deps.clock.now(), phones, team }
    this.repo.setSetting(K.roster, JSON.stringify(roster))
    const set = this.rosterSet()!
    this.refreshTeam()
    const b = this.builder(set)
    const chats = new Set(this.repo.copiloto.listChats().filter((c) => b.chat(c.jid) !== null).map((c) => c.jid))
    if (!this.enabled()) return chats.size
    const dropped = this.repo.copiloto.dropPendingExcept(chats)
    this.repo.copiloto.forgetChatsExcept(chats)
    const since = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    let fresh = 0
    for (const jid of chats) {
      if (this.repo.copiloto.isBackfilled(jid)) continue
      this.repo.copiloto.backfill(jid, since)
      fresh++
    }
    if (fresh || dropped) this.diag('copiloto_backfill', `conversas novas=${fresh} pendentes removidos=${dropped}`)
    return chats.size
  }

  private async fetchRoster(url: string, code: string): Promise<{ ok: true; phones: string[]; team: string[] } | { ok: false; auth: boolean; message: string }> {
    const r = await this.post(url, code, JSON.stringify({ action: 'roster' }))
    if (r.kind === 'network') {
      this.diag('copiloto_roster', 'falhou: rede')
      return { ok: false, auth: false, message: COPILOTO_TEXT.network }
    }
    if (r.status === 401) {
      this.authFailed('roster')
      return { ok: false, auth: true, message: COPILOTO_TEXT.invalidCode }
    }
    const body = r.body as { version?: unknown; phones?: unknown; team_phones?: unknown } | null
    if (r.status !== 200 || !body || body.version !== 1 || !Array.isArray(body.phones) || body.phones.length > COPILOTO_LIMITS.rosterMax) {
      this.diag('copiloto_roster', `falhou: status=${r.status}`)
      return { ok: false, auth: false, message: `${COPILOTO_TEXT.server} (HTTP ${r.status})` }
    }
    const phones = [...new Set(body.phones.filter(isRosterHash))]
    // v0.12.0 (contrato v1.5): `team_phones`, mesmo formato; ausente (ou fora do formato) = []
    const rawTeam = Array.isArray(body.team_phones) ? body.team_phones.slice(0, COPILOTO_LIMITS.rosterMax) : []
    const team = [...new Set(rawTeam.filter(isRosterHash))]
    return { ok: true, phones, team }
  }

  private authFailed(where: string): void {
    this.repo.setSetting(K.authFailed, '1')
    this.setError(COPILOTO_TEXT.invalidCode)
    this.repo.logEvent('copiloto_error', `status=401 (${where}): envio parado até gerar outro código ou testar a conexão`)
  }

  // --- o que mudou → fila ---

  private builder(roster: ReadonlySet<string>): EventBuilder {
    // v0.9.0: só os últimos 30 dias viram evento `message` (o histórico mais antigo fica só neste computador)
    const minTs = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    return new EventBuilder({
      repo: this.repo,
      roster,
      team: this.teamSet(),
      excluded: this.excludedGroups(),
      collective: this.collectiveMap(),
      minTs,
      ...(this.deps.pnForLid ? { pnForLid: this.deps.pnForLid } : {})
    })
  }

  /** Transforma as mudanças anotadas em eventos (só de mentorados) e põe na fila. Devolve quantas olhou. */
  processDirty(roster: ReadonlySet<string>): number {
    const refs = this.repo.copiloto.takeDirty(COPILOTO_LIMITS.dirtyPerTick)
    if (refs.length === 0) return 0
    const b = this.builder(roster)
    const since = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    const extra: Array<{ ref: string; jid: string }> = []
    let queued = 0
    for (const { ref, jid } of refs) {
      if (!b.chat(jid)) {
        // v0.8.1: a carga desta conversa foi anotada quando ela casava e agora não casa (o telefone de um @lid ainda não
        // carregou, por exemplo): esquece a carga, que é refeita quando ela voltar a casar (antes ela se perdia)
        if (this.repo.copiloto.isBackfilled(jid)) this.repo.copiloto.forgetChat(jid)
        continue
      }
      if (!this.repo.copiloto.isBackfilled(jid)) this.repo.copiloto.backfill(jid, since)
      const sep = ref.indexOf(':')
      const kind = ref.slice(0, sep)
      const key = ref.slice(sep + 1)
      let built = null
      if (kind === 'm') {
        const m = this.repo.getMessage(key)
        if (m && m.jid === jid) {
          built = b.message(m)
          // v0.16.0 (Adendo v3.0): o anexo dela (últimos 30 dias) entra na fila de download
          if (built) this.ensureMedia(b, m)
          // o mentor escreveu num grupo: o "Respondido no grupo" das conversas individuais dos participantes pode mudar
          // (v0.16.0: grupo coletivo não tem "Para responder")
          if (m.fromMe && jid.endsWith('@g.us') && !b.isCollective(jid)) {
            for (const p of this.repo.copiloto.groupParticipants(jid)) if (b.chat(p)) extra.push({ ref: `r:${p}`, jid: p })
          }
        }
      } else if (kind === 'a') built = b.alert(Number(key))
      else if (kind === 'r') built = b.replyState(jid)
      else if (kind === 's') built = b.summary(jid)
      else if (kind === 'x') built = b.send(Number(key))
      else if (kind === 'n') {
        // v0.8.1: o grupo ganhou (ou trocou de) nome: a mensagem mais recente volta à fila com o `chat.name` novo
        // (v0.9.0: só se ela for dos últimos 30 dias)
        const last = this.repo.copiloto.latestMessageId(jid)
        const m = last ? this.repo.getMessage(last) : null
        if (m && m.jid === jid) built = b.message(m)
      }
      if (!built || built.jid !== jid) continue
      const { json, hash } = serialize(built.event)
      if (this.repo.copiloto.upsert(built.id, built.jid, json, hash)) queued++
    }
    this.repo.copiloto.removeDirty(refs.map((r) => r.ref))
    if (extra.length) this.repo.copiloto.addDirty(extra)
    if (queued) this.diag('copiloto_queue', `mudanças=${refs.length} eventos na fila=${queued}`)
    return refs.length
  }

  // --- grupos coletivos (v0.16.0, Adendo v3.0) ---

  /** Os grupos coletivos de agora (JID → chave da marca), pelos grupos escolhidos em "Grupos da mentoria". */
  collectiveMap(): Map<string, string> {
    try {
      return this.membership.collectiveJids()
    } catch {
      return new Map()
    }
  }

  /**
   * Os grupos coletivos mudaram desde a última carga (ou é a primeira abertura desta versão): a carga dos que entraram
   * ou saíram é esquecida e refeita (últimos 30 dias, mesmos ids; o `chat` novo troca o evento). `true` se mudou.
   * Público para os testes.
   */
  syncCollective(): boolean {
    const now = [...this.collectiveMap()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
    const raw = JSON.stringify(now)
    const stored = this.repo.getSetting(K.collectiveJids)
    if (stored === raw) return false
    let before: Array<[string, string]> = []
    try {
      const v = JSON.parse(stored ?? '[]') as unknown
      if (Array.isArray(v)) before = v.filter((x): x is [string, string] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string')
    } catch {
      before = []
    }
    const old = new Map(before)
    const cur = new Map(now)
    let changed = 0
    for (const jid of new Set([...old.keys(), ...cur.keys()])) {
      if (old.get(jid) === cur.get(jid)) continue
      this.repo.copiloto.forgetChat(jid)
      changed++
    }
    this.repo.setSetting(K.collectiveJids, raw)
    if (changed) this.repo.logEvent('copiloto_groups', `grupos coletivos: ${cur.size} grupo(s); carga dos últimos 30 dias refeita para ${changed}`)
    return changed > 0
  }

  // --- anexos (v0.16.0, Adendo v3.0) ---

  /**
   * O anexo de uma mensagem que vai ao Copiloto (dos últimos 30 dias): anotado uma vez. Imagem, vídeo e documento até
   * 16 MB e o arquivo do áudio (além da transcrição); figurinha, localização e contato não. Guardada sem a chave da mídia
   * (antes desta versão): sem arquivo (o evento segue com `has_media`). O download sai pela fila do WhatsApp.
   */
  private ensureMedia(b: EventBuilder, m: MessageRow): void {
    if (m.kind === 'text' || !b.inWindow(m.ts)) return
    try {
      if (this.repo.copiloto.mediaGet(m.id)) return
      const info = attachmentInfo(m.mediaKeyJson)
      if (!info) return
      const base = { msgId: m.id, jid: m.jid, kind: info.kind, mime: info.mime, fileName: info.fileName, durationSec: info.durationSec ?? m.durationSec, caption: info.caption }
      if (info.size !== null && info.size > ATTACHMENT_LIMITS.maxBytes) {
        this.repo.copiloto.mediaInsert({ ...base, status: 'too_large', localPath: null, size: info.size })
        return
      }
      if (!this.repo.copiloto.mediaInsert({ ...base, status: 'queued', localPath: null, size: info.size })) return
      this.deps.requestMediaDownload?.(m.id, m.ts)
    } catch {
      // o anexo é um extra: nunca segura o evento da mensagem
    }
  }

  /** Os anexos dos últimos 30 dias das conversas que já vão ao Copiloto (uma vez, depois da atualização). Público para os testes. */
  backfillMedia(roster: ReadonlySet<string>): number {
    const b = this.builder(roster)
    const since = this.deps.clock.now() - COPILOTO_LIMITS.backfillDays * DAY
    let n = 0
    for (const c of this.repo.copiloto.listChats()) {
      if (!b.chat(c.jid)) continue
      for (const id of this.repo.copiloto.backfillMessageIds(c.jid, since)) {
        const m = this.repo.getMessage(id)
        if (!m || m.jid !== c.jid || m.kind === 'text' || this.repo.copiloto.mediaGet(id)) continue
        this.ensureMedia(b, m)
        if (this.repo.copiloto.mediaGet(id)) n++
      }
    }
    this.repo.setSetting(K.mediaBackfillDone, '1')
    if (n) this.repo.logEvent('copiloto_media', `anexos dos últimos 30 dias anotados: ${n}`)
    return n
  }

  /** Uma falha da subida: espera crescente e, depois de `mediaMaxAttempts`, desiste (o evento já foi sem `media`). */
  private mediaRetry(row: MediaRow, code: string, unsupported: boolean): void {
    const now = this.deps.clock.now()
    const attempts = row.attempts + 1
    if (attempts >= COPILOTO_LIMITS.mediaMaxAttempts) {
      this.repo.copiloto.mediaUpdate(row.msgId, { status: 'failed', attempts, lastStatus: code }, ['downloaded'])
      this.diag('copiloto_media', `subida desistida status=${code} tentativas=${attempts}`)
      void this.dropLocal(row)
      return
    }
    let delay = this.backoff(attempts)
    if (unsupported) {
      // servidor sem o pedido novo (versão antiga do Copiloto): pausa todas as subidas, em espera crescente
      this.mediaUnsupported++
      delay = Math.min(COPILOTO_LIMITS.mediaUnsupportedMaxMs, COPILOTO_LIMITS.mediaUnsupportedPauseMs * 2 ** (this.mediaUnsupported - 1))
      this.mediaPausedUntil = now + delay
    }
    this.repo.copiloto.mediaUpdate(row.msgId, { attempts, nextAt: now + delay, lastStatus: code }, ['downloaded'])
    this.diag('copiloto_media', `subida status=${code} tentativa=${attempts} nova tentativa em ${Math.round(delay / 60_000)} min`)
  }

  /**
   * `{action: "media_upload_url"}` e o PUT do arquivo no endereço assinado. `ok` → sobe; `exists` (mesmo sha256) → nada a
   * subir. Depois, a mensagem volta à fila com `media` (mesmo id). Registro: só status e contagens; nunca o endereço, o
   * caminho ou o nome do arquivo.
   */
  private async uploadMedia(url: string, code: string, row: MediaRow): Promise<void> {
    let buf: Buffer
    try {
      if (!row.localPath) throw new Error('sem arquivo')
      buf = await readFile(row.localPath)
    } catch {
      this.repo.copiloto.mediaUpdate(row.msgId, { status: 'unavailable', lastStatus: 'sem_arquivo', localPath: null }, ['downloaded'])
      return
    }
    if (buf.length > ATTACHMENT_LIMITS.maxBytes) {
      this.repo.copiloto.mediaUpdate(row.msgId, { status: 'too_large', size: buf.length }, ['downloaded'])
      await this.dropLocal(row)
      return
    }
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const mime = row.mime ?? 'application/octet-stream'
    // contrato v1.6 do Copiloto: o SagaZap propõe o caminho `sagazap/AAAA/MM/<sha256>.<ext>` (mesmo arquivo = mesmo caminho)
    const body = JSON.stringify({ version: 1, action: 'media_upload_url', path: mediaUploadPath(sha256, mime, row.createdAt), mime, size: buf.length })
    const r = await this.post(url, code, body)
    this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
    if (r.kind === 'network') return this.mediaRetry(row, 'network', false)
    if (r.status === 401) {
      this.authFailed('anexos')
      return
    }
    if (r.status === 413) {
      this.repo.copiloto.mediaUpdate(row.msgId, { status: 'too_large', size: buf.length, lastStatus: '413' }, ['downloaded'])
      await this.dropLocal(row)
      return
    }
    if (r.status === 400 || r.status === 404) return this.mediaRetry(row, String(r.status), true)
    if (r.status !== 200) return this.mediaRetry(row, String(r.status), false)
    const b = r.body as { status?: unknown; path?: unknown; upload_url?: unknown; method?: unknown } | null
    if (b?.status === 'invalid') {
      // pedido fora do formato para este anexo: não insiste (os outros anexos seguem)
      this.repo.copiloto.mediaUpdate(row.msgId, { status: 'failed', lastStatus: 'invalid' }, ['downloaded'])
      await this.dropLocal(row)
      this.diag('copiloto_media', `anexo recusado pelo Copiloto (formato) (${row.kind})`)
      return
    }
    if (b?.status === 'ok' && b.method !== undefined && b.method !== 'PUT') return this.mediaRetry(row, 'invalid', true)
    const path = typeof b?.path === 'string' && isMediaPath(b.path) ? b.path : null
    if (b?.status === 'exists' && path) return this.mediaUploaded(row, path, sha256, buf.length)
    const put = b?.status === 'ok' && path && typeof b.upload_url === 'string' && isHttpsUrl(b.upload_url) ? b.upload_url : null
    if (!put || !path) return this.mediaRetry(row, 'invalid', true)
    this.mediaUnsupported = 0
    const res = await this.put(put, mime, buf)
    this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
    // 409: o arquivo já estava lá (outra subida do mesmo sha256)
    if (res !== null && ((res >= 200 && res < 300) || res === 409)) return this.mediaUploaded(row, path, sha256, buf.length)
    this.mediaRetry(row, res === null ? 'put_network' : `put_${res}`, false)
  }

  private async put(target: string, mime: string, buf: Buffer): Promise<number | null> {
    const fetchImpl = this.deps.fetchImpl ?? fetch
    try {
      const res = await fetchImpl(target, {
        method: 'PUT',
        headers: { 'Content-Type': mime },
        body: new Uint8Array(buf),
        redirect: 'error',
        signal: AbortSignal.timeout(COPILOTO_LIMITS.mediaTimeoutMs)
      })
      try {
        await res.arrayBuffer()
      } catch {
        // corpo da resposta não importa
      }
      return res.status
    } catch {
      return null
    }
  }

  private async mediaUploaded(row: MediaRow, path: string, sha256: string, size: number): Promise<void> {
    const now = this.deps.clock.now()
    this.mediaPausedUntil = 0
    this.mediaUnsupported = 0
    if (!this.repo.copiloto.mediaUpdate(row.msgId, { status: 'uploaded', remotePath: path, sha256, size, uploadedAt: now, lastStatus: 'ok' }, ['downloaded'])) return
    await this.dropLocal(row)
    // o evento da mensagem volta à fila com `media` (mesmo id: o Copiloto atualiza)
    this.repo.copiloto.addDirty([{ ref: `m:${row.msgId}`, jid: row.jid }])
    this.diag('copiloto_media', `anexo enviado (${row.kind})`)
  }

  /** O arquivo local de imagem/vídeo/documento sai depois da subida; o do áudio fica (ouvir e transcrever). */
  private async dropLocal(row: MediaRow): Promise<void> {
    if (row.kind === 'audio' || !row.localPath) return
    try {
      await unlink(row.localPath)
    } catch {
      // já apagado
    }
    this.repo.copiloto.mediaUpdate(row.msgId, { localPath: null })
  }

  // --- anexo do avulso (v0.16.0, Adendo v3.0) ---

  private followupMediaNextAt(): number {
    try {
      return this.repo.followups.mediaNextAt() ?? Infinity
    } catch {
      return Infinity
    }
  }

  /**
   * Baixa (HTTPS, uma requisição por vez) o anexo de um avulso que chegou: até 16 MB, do tipo declarado e aceito. Falha
   * de vez (4xx, grande demais, tipo errado, ou 3 tentativas de rede/5xx) → o follow-up volta como "anexo_indisponivel".
   * Até baixar, o item não sai (nem sozinho nem pelo cartão). `undefined` = nada agora. Registro: só status e contagens.
   */
  private async followupMediaStep(now: number, wait: number): Promise<number | undefined> {
    const f = this.repo.followups.mediaDue(now)
    if (!f || !f.media) return undefined
    if (wait > 0) return wait
    const r = await this.fetchAttachment(f.media.url, f.media.mime)
    this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
    if (r.ok) {
      const dir = this.deps.mediaDir
      let file: string | null = null
      if (dir) {
        try {
          await mkdir(dir, { recursive: true })
          file = join(dir, attachmentFileName('out', f.id, f.media.mime))
          await writeFile(`${file}.tmp`, r.buf)
          await rename(`${file}.tmp`, file)
        } catch {
          file = null
        }
      }
      if (file && this.repo.followups.setMedia(f.id, { state: 'ready', path: file })) {
        this.diag('copiloto_followups', `anexo do avulso baixado (${f.media.kind})`)
        this.followupsChanged()
        return COPILOTO_LIMITS.gapMs
      }
      this.failFollowupMedia(f.id, 'sem_pasta')
      return COPILOTO_LIMITS.gapMs
    }
    const attempts = f.mediaAttempts + 1
    if (r.permanent || attempts >= COPILOTO_LIMITS.outMediaMaxAttempts) this.failFollowupMedia(f.id, r.code)
    else {
      const delay = this.backoff(attempts)
      this.repo.followups.setMedia(f.id, { attempts, nextAt: this.deps.clock.now() + delay })
      this.diag('copiloto_followups', `anexo do avulso: status=${r.code} tentativa=${attempts}`)
    }
    return COPILOTO_LIMITS.gapMs
  }

  /**
   * Os anexos de avulsos que já saíram (ou não vão mais sair) são apagados daqui (a cada atualização do roster, 6 h);
   * só os com mais de 1 dia, para nunca pegar um download em andamento. Público para os testes.
   */
  async cleanupOutMedia(): Promise<number> {
    const dir = this.deps.mediaDir
    if (!dir) return 0
    const keep = new Set<string>()
    for (const st of ['waiting', 'sending'] as const) for (const f of this.repo.followups.listByStatus(st)) if (f.mediaPath) keep.add(f.mediaPath)
    for (const sd of this.repo.sends.listByStatus('queued', 'typing', 'sending', 'unknown')) if (sd.media) keep.add(sd.media.path)
    let n = 0
    try {
      for (const name of await readdir(dir)) {
        if (!name.startsWith('out_')) continue
        const file = join(dir, name)
        if (keep.has(file)) continue
        const info = await stat(file)
        if (this.deps.clock.now() - info.mtimeMs < DAY) continue
        await unlink(file)
        n++
      }
    } catch {
      // pasta ausente ou arquivo em uso: fica para a próxima
    }
    return n
  }

  private failFollowupMedia(id: string, code: string): void {
    this.repo.followups.setMedia(id, { state: 'failed' })
    this.diag('copiloto_followups', `anexo do avulso indisponível: ${code}`)
    this.finishFollowup(id, 'failed', FOLLOWUP_REASON.attachment)
  }

  /** GET do anexo: https, sem redirecionar, até 16 MB (cabeçalho e corpo), tipo conferido. Nunca registra o endereço. */
  private async fetchAttachment(url: string, mime: string): Promise<{ ok: true; buf: Buffer } | { ok: false; permanent: boolean; code: string }> {
    const fetchImpl = this.deps.fetchImpl ?? fetch
    if (!isHttpsUrl(url)) return { ok: false, permanent: true, code: 'endereco' }
    let res: Response
    try {
      res = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(COPILOTO_LIMITS.mediaTimeoutMs) })
    } catch {
      return { ok: false, permanent: false, code: 'network' }
    }
    if (res.status === 429 || res.status >= 500) return { ok: false, permanent: false, code: String(res.status) }
    if (res.status !== 200) return { ok: false, permanent: true, code: String(res.status) }
    const len = Number(res.headers.get('content-length') ?? NaN)
    if (Number.isFinite(len) && len > ATTACHMENT_LIMITS.maxBytes) return { ok: false, permanent: true, code: 'grande_demais' }
    // o tipo que o Storage devolve, quando vem, precisa ser o declarado (ou genérico)
    const got = baseMime(res.headers.get('content-type'))
    if (got && got !== mime && got !== 'application/octet-stream') return { ok: false, permanent: true, code: 'tipo' }
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      const reader = res.body?.getReader()
      if (!reader) {
        const all = new Uint8Array(await res.arrayBuffer())
        if (all.length > ATTACHMENT_LIMITS.maxBytes) return { ok: false, permanent: true, code: 'grande_demais' }
        chunks.push(all)
        size = all.length
      } else {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.length
          if (size > ATTACHMENT_LIMITS.maxBytes) {
            await reader.cancel().catch(() => {})
            return { ok: false, permanent: true, code: 'grande_demais' }
          }
          chunks.push(value)
        }
      }
    } catch {
      return { ok: false, permanent: false, code: 'network' }
    }
    if (size === 0) return { ok: false, permanent: true, code: 'vazio' }
    return { ok: true, buf: Buffer.concat(chunks) }
  }

  // --- envio ---

  private async post(url: string, code: string, body: string): Promise<PostResult> {
    const fetchImpl = this.deps.fetchImpl ?? fetch
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${code}` },
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(COPILOTO_LIMITS.timeoutMs)
      })
      let parsed: unknown = null
      try {
        parsed = await res.json()
      } catch {
        // corpo vazio ou não-JSON
      }
      return { kind: 'http', status: res.status, body: parsed }
    } catch {
      return { kind: 'network' }
    }
  }

  private async sendBatch(url: string, code: string, rows: OutboxRow[]): Promise<void> {
    const L = COPILOTO_LIMITS
    const head = '{"version":1,"events":['
    const overhead = Buffer.byteLength(head) + 2
    const batch: OutboxRow[] = []
    let bytes = overhead
    for (const r of rows) {
      const size = Buffer.byteLength(r.payloadJson) + 1
      if (overhead + size > L.batchBytes) {
        // um evento sozinho maior que o limite nunca vai passar
        this.repo.copiloto.finish([r], 'invalid', () => 'too_large')
        continue
      }
      if (bytes + size > L.batchBytes) break
      batch.push(r)
      bytes += size
    }
    if (batch.length === 0) return
    const body = `${head}${batch.map((r) => r.payloadJson).join(',')}]}`
    const res = await this.post(url, code, body)
    const now = this.deps.clock.now()
    this.nextRequestAt = now + L.gapMs
    if (res.kind === 'network') return this.retry(batch, 'network', COPILOTO_TEXT.network)
    const st = res.status
    if (st === 200) {
      const results = new Map<string, string>()
      const list = (res.body as { results?: unknown } | null)?.results
      if (Array.isArray(list)) {
        for (const x of list) {
          const o = x as { id?: unknown; status?: unknown }
          if (typeof o?.id === 'string' && typeof o.status === 'string') results.set(o.id, o.status.slice(0, 32))
        }
      }
      this.repo.copiloto.finish(batch, 'done', (id) => results.get(id) ?? 'ok')
      this.failures = 0
      this.maxBatch = Math.min(L.batchEvents, this.maxBatch * 2)
      this.repo.setSetting(K.lastSentAt, String(now))
      this.setError(null)
      const counts = new Map<string, number>()
      for (const r of batch) {
        const s = results.get(r.eventId) ?? 'sem_status'
        counts.set(s, (counts.get(s) ?? 0) + 1)
      }
      this.diag('copiloto_batch', `status=200 eventos=${batch.length} ${[...counts].map(([k, n]) => `${k}=${n}`).join(' ')}`)
      return
    }
    if (st === 401) {
      this.authFailed('envio')
      return
    }
    if (st === 400) {
      this.repo.copiloto.finish(batch, 'invalid', () => '400')
      this.setError('O Copiloto recusou um lote de eventos (formato inválido).')
      this.repo.logEvent('copiloto_error', `status=400 eventos=${batch.length} marcados como inválidos`)
      return
    }
    if (st === 413) {
      if (batch.length > 1) {
        this.maxBatch = Math.max(1, Math.floor(batch.length / 2))
        this.diag('copiloto_batch', `status=413 eventos=${batch.length} lote dividido`)
      } else {
        this.repo.copiloto.finish(batch, 'invalid', () => '413')
        this.diag('copiloto_batch', 'status=413 evento grande demais')
      }
      return
    }
    return this.retry(batch, String(st), `${COPILOTO_TEXT.server} (HTTP ${st})`)
  }

  /** 429, 5xx, rede (e qualquer outra resposta inesperada): espera crescente, 1 min → 30 min. */
  private retry(batch: OutboxRow[], code: string, text: string): void {
    this.failures++
    const delay = Math.min(COPILOTO_LIMITS.retryMaxMs, COPILOTO_LIMITS.retryMinMs * 2 ** (this.failures - 1))
    const at = this.deps.clock.now() + delay
    this.repo.copiloto.retryLater(batch, at, code)
    this.nextRequestAt = Math.max(this.nextRequestAt, at)
    this.setError(text)
    this.repo.logEvent('copiloto_error', `status=${code} eventos=${batch.length} tentativa=${this.failures} nova tentativa em ${Math.round(delay / 60_000)} min`)
  }

  // --- pesquisa pelo Copiloto (v0.9.0, contrato v1.3) ---

  private nextSearchOutAt(): number {
    let at = Infinity
    for (const s of this.searchOut.values()) if (s.nextAt < at) at = s.nextAt
    return at
  }

  /**
   * Um passo das pesquisas (no máximo um pedido): manda um resultado pronto que ainda não foi confirmado ou, a cada
   * 60 s, consulta os pedidos novos. `undefined` = nada a fazer agora (segue para os eventos).
   */
  private async searchStep(url: string, code: string, now: number, wait: number, idle: boolean): Promise<number | null | undefined> {
    let due: string | null = null
    for (const [id, s] of this.searchOut) {
      if (s.nextAt <= now) {
        due = id
        break
      }
    }
    // a consulta: na vez dela (sem eventos esperando) ou atrasada demais (eventos na fila há mais de 2 min)
    const pollDue = now >= this.searchPollAt && (idle || now - this.lastSearchPollAt >= COPILOTO_SEARCH_LIMITS.maxPollDelayMs)
    if (due === null && !pollDue) return undefined
    if (wait > 0) return wait
    if (due !== null) await this.postSearchResult(url, code, due)
    else await this.pollSearches(url, code)
    if (this.repo.getSetting(K.authFailed) === '1') return null
    return Math.max(this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
  }

  /**
   * `{action: "search_pending"}`: os cancelados saem; cada pedido novo é procurado aqui (só o banco local) e o resultado
   * fica pronto para sair. Registro: só contagens.
   */
  private async pollSearches(url: string, code: string): Promise<void> {
    const r = await this.post(url, code, JSON.stringify({ version: 1, action: 'search_pending' }))
    const now = this.deps.clock.now()
    this.nextRequestAt = now + COPILOTO_LIMITS.gapMs
    this.lastSearchPollAt = now
    if (r.kind === 'http' && r.status === 401) {
      this.authFailed('pesquisas')
      return
    }
    const parsed = r.kind === 'http' && r.status === 200 ? parseSearchPending(r.body) : null
    if (!parsed) {
      this.searchFailures++
      const delay = this.backoff(this.searchFailures)
      this.searchPollAt = now + delay
      const st = r.kind === 'network' ? 'network' : String(r.status)
      this.repo.logEvent('copiloto_error', `pesquisas: status=${st} tentativa=${this.searchFailures} nova consulta em ${Math.round(delay / 60_000)} min`)
      return
    }
    this.searchFailures = 0
    this.searchPollAt = now + COPILOTO_SEARCH_LIMITS.pollEveryMs
    for (const [id, at] of this.searchAnswered) if (now - at > COPILOTO_SEARCH_LIMITS.keepAnsweredMs) this.searchAnswered.delete(id)
    let cancelled = 0
    for (const id of parsed.cancelledIds) {
      if (this.searchOut.delete(id)) cancelled++
      this.searchAnswered.set(id, now)
    }
    let fresh = 0
    let found = 0
    const roster = this.rosterSet()
    const gb = roster ? this.builder(roster) : null
    const ctx = {
      phoneOf: (jid: string) => this.phoneOf(jid),
      roster: roster ?? new Set<string>(),
      team: this.teamSet(),
      // v0.12.0: só os grupos que vão ao Copiloto (de mentorado e não excluídos à mão)
      groupAllowed: (jid: string) => !!gb && gb.chat(jid) !== null && !gb.isCollective(jid)
    }
    for (const s of parsed.items) {
      if (this.searchOut.has(s.id) || this.searchAnswered.has(s.id)) continue
      const body = runCopilotoSearch(this.repo, s, ctx)
      this.searchOut.set(s.id, { body: JSON.stringify(body), attempts: 0, nextAt: now })
      fresh++
      found += body.results.length
    }
    if (fresh || cancelled) this.diag('copiloto_search', `pedidos=${parsed.items.length} novos=${fresh} resultados=${found} cancelados=${cancelled}`)
  }

  /**
   * `{action: "search_result"}`. 200: confirmado (`stored` conta como respondida; `expired` e `invalid` também acabam).
   * 400: recusado de vez. 401: para tudo. 429, 5xx, rede: espera crescente (1 → 30 min) até o Copiloto confirmar.
   */
  private async postSearchResult(url: string, code: string, id: string): Promise<void> {
    const out = this.searchOut.get(id)
    if (!out) return
    const r = await this.post(url, code, out.body)
    const now = this.deps.clock.now()
    this.nextRequestAt = now + COPILOTO_LIMITS.gapMs
    if (r.kind === 'http' && r.status === 401) {
      this.authFailed('pesquisas')
      return
    }
    if (r.kind === 'http' && (r.status === 200 || r.status === 400)) {
      const st = r.status === 200 ? (r.body as { status?: unknown } | null)?.status : 'invalid'
      const status = typeof st === 'string' ? st.slice(0, 16) : 'sem_status'
      this.searchOut.delete(id)
      this.searchAnswered.set(id, now)
      if (status === 'stored') this.countSearch(now)
      this.diag('copiloto_search', `resultado status=${r.status} ${status}`)
      return
    }
    out.attempts++
    const delay = this.backoff(out.attempts)
    out.nextAt = now + delay
    const st = r.kind === 'network' ? 'network' : String(r.status)
    this.repo.logEvent('copiloto_error', `pesquisas: resultado status=${st} tentativa=${out.attempts} nova tentativa em ${Math.round(delay / 60_000)} min`)
  }

  // --- follow-up do Copiloto (v0.7.0, contrato v1.1) ---

  /**
   * Os relatórios de follow-up: confere os que estão saindo e manda os estados finais ainda não confirmados (no máximo
   * um pedido). `undefined` = nada a relatar agora (segue para os eventos e a busca).
   */
  private async followupReports(url: string, code: string, now: number, wait: number): Promise<number | null | undefined> {
    this.reconcileFollowups()
    const reports = this.repo.followups.dueReports(now, FOLLOWUP_LIMITS.updatesMax)
    // v0.10.0: os relatórios das conversas (running, responded, finais) vão num pedido à parte, na ordem
    const convo = reports.length === 0 ? this.repo.convos.dueReports(now, FOLLOWUP_LIMITS.updatesMax) : []
    if (reports.length === 0 && convo.length === 0) return undefined
    if (wait > 0) return wait
    if (reports.length) await this.sendFollowupUpdates(url, code, reports)
    else await this.sendConvoUpdates(url, code, convo)
    if (this.repo.getSetting(K.authFailed) === '1') return null
    return Math.max(this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
  }

  private followupsChanged(): void {
    try {
      this.deps.onFollowups?.()
    } catch {
      // avisar a interface nunca quebra a fila
    }
  }

  private backoff(failures: number): number {
    return Math.min(COPILOTO_LIMITS.retryMaxMs, COPILOTO_LIMITS.retryMinMs * 2 ** (failures - 1))
  }

  /** O telefone normalizado de uma conversa individual (o JID, ou o telefone conhecido de um @lid). */
  private phoneOf(jid: string): string | null {
    return resolvePhone(jid, this.deps.pnForLid)
  }

  /** v0.12.0: as conversas que podem ser alvo de follow-up: as individuais e os grupos que vão ao Copiloto. */
  private followupChats(): Array<{ jid: string; isGroup: boolean; lastTs: number | null }> {
    const roster = this.rosterSet()
    const b = roster ? this.builder(roster) : null
    const excluded = this.excludedGroups()
    return this.repo
      .listContacts({ includeHidden: true })
      // v0.16.0: grupo coletivo nunca é alvo de follow-up (não é grupo de mentorado)
      .filter((c) => !c.isGroup || (!excluded.has(c.jid) && (!b || (b.chat(c.jid) !== null && !b.isCollective(c.jid)))))
      .map((c) => ({ jid: c.jid, isGroup: c.isGroup, lastTs: c.lastTs }))
  }

  /**
   * v0.17.0 (Adendo v3.1, contrato v1.7): o alvo de grupo é um grupo coletivo? Devolve o grupo e o motivo para não
   * enviar (null = aceita resposta: Grupo de Avisos e os grupos da equipe). A exclusão à mão vale primeiro
   * (`grupo_excluido`); as comunidades e o SOS Tráfego são só de leitura (`grupo_somente_leitura`). null = não é coletivo.
   */
  collectiveTarget(chatKeyHex: string): { jid: string; refusal: string | null } | null {
    for (const [jid, key] of this.collectiveMap()) {
      if (chatKey(jid) !== chatKeyHex) continue
      return { jid, refusal: this.collectiveRefusal(jid, key) }
    }
    return null
  }

  private collectiveRefusal(jid: string, key: string): string | null {
    if (this.excludedGroups().has(jid)) return FOLLOWUP_REASON.excluded
    return collectiveAcceptsReply(key) ? null : FOLLOWUP_REASON.readOnly
  }

  /**
   * v0.17.0: conferido de novo antes de abrir ou enviar uma resposta: o grupo coletivo ficou só de leitura ou foi tirado
   * do Copiloto depois que a resposta chegou? O motivo (`grupo_somente_leitura`/`grupo_excluido`), ou null.
   */
  collectiveSendRefusal(jid: string): string | null {
    const key = this.collectiveMap().get(jid)
    return key ? this.collectiveRefusal(jid, key) : null
  }

  /** `{action: "followups_pending"}`: guarda os novos (dedupe pelo id), já com a conversa local. */
  private async pollFollowups(url: string, code: string): Promise<void> {
    const r = await this.post(url, code, PENDING_REQUEST)
    const now = this.deps.clock.now()
    this.nextRequestAt = now + COPILOTO_LIMITS.gapMs
    this.lastFollowupPollAt = now
    if (r.kind === 'http' && r.status === 401) {
      this.authFailed('follow-ups')
      return
    }
    const parsed = r.kind === 'http' && r.status === 200 ? parsePending(r.body) : null
    if (!parsed) {
      this.followupFailures++
      const delay = this.backoff(this.followupFailures)
      this.followupPollAt = now + delay
      const st = r.kind === 'network' ? 'network' : String(r.status)
      this.repo.logEvent('copiloto_error', `follow-ups: status=${st} tentativa=${this.followupFailures} nova busca em ${Math.round(delay / 60_000)} min`)
      return
    }
    this.followupFailures = 0
    // v0.16.0: a cada 30 s (o modo de teste, que pedia 60 s, já fica dentro disso)
    this.followupPollAt = now + (this.followupTestOn() ? Math.min(TEST_POLL_MS, FOLLOWUP_LIMITS.pollEveryMs) : FOLLOWUP_LIMITS.pollEveryMs)
    this.storePending(parsed)
  }

  /** Guarda o que uma resposta do `followups_pending` trouxe: os cancelados saem, os novos entram. */
  private storePending(parsed: ParsedPending): void {
    const cancelled = this.applyCancelled(parsed.cancelledIds)
    const fresh = parsed.items.filter((f) => !this.repo.followups.has(f.id))
    let added = 0
    let notFound = 0
    let chatsCache: Array<{ jid: string; isGroup: boolean; lastTs: number | null }> | null = null
    // v0.12.0: grupo só da equipe ou tirado do Copiloto à mão nunca é alvo de follow-up (fica "conversa não encontrada")
    const chats = () => (chatsCache ??= this.followupChats())
    // v0.10.0 (contrato v2): onboarding e sumido viram conversas (nova, ou o objetivo atualizado)
    if (this.convos && parsed.convos.length > 0) {
      let fresh2 = 0
      let updated = 0
      let auto = 0
      for (const c of parsed.convos) {
        if (this.repo.followups.has(c.id) || parsed.cancelledIds.includes(c.id)) continue
        if (c.goal.sendMode === 'auto') auto++
        const known = this.repo.convos.has(c.id)
        // v0.17.0 (Adendo v3.1): num grupo coletivo só vale o avulso (onboarding/sumido voltam como `failed`)
        const coll = known ? null : this.collectiveTarget(c.target.chat_key)
        const r = coll
          ? this.convos.deliver(c, null, coll.refusal === FOLLOWUP_REASON.excluded ? FOLLOWUP_REASON.excluded : FOLLOWUP_REASON.collectiveOnlyAvulso)
          : this.convos.deliver(c, known ? null : resolveTarget(c.target, chats(), (j) => this.phoneOf(j)))
        if (r === 'new') fresh2++
        else if (r === 'updated') updated++
      }
      // send_mode "auto" é para depois: por enquanto cada mensagem espera a confirmação (só a contagem fica no registro)
      if (fresh2 || updated || auto) this.diag('copiloto_convos', `recebidas=${parsed.convos.length} novas=${fresh2} atualizadas=${updated} auto_como_confirmacao=${auto}`)
      if (fresh2 || updated) this.followupsChanged()
    }
    // v0.14.0 (Adendo v2.2): campanhas no privado (só a conversa individual; nunca começa uma conversa nova)
    if (this.campaigns && parsed.campaigns.length > 0) {
      let fresh3 = 0
      let failed = 0
      let refreshed = 0
      // v0.15.1: janelas que vieram fora do contrato (ou com outro fuso) e foram ignoradas (vale o ritmo da v0.15.0)
      const badWindow = parsed.campaigns.filter((c) => c.windowIgnored === 'invalid').length
      const badTz = parsed.campaigns.filter((c) => c.windowIgnored === 'timezone').length
      for (const c of parsed.campaigns) {
        if (parsed.cancelledIds.includes(c.id)) continue
        if (this.repo.campaigns.has(c.id)) {
          // v0.15.1: o Copiloto manda de novo os já entregues, com a janela de agora: a guardada é atualizada
          if (this.campaigns.refresh?.(c) === 'updated') refreshed++
          continue
        }
        if (this.repo.followups.has(c.id) || this.repo.convos.has(c.id)) continue
        const jid = resolveTarget(c.target, chats(), (j) => this.phoneOf(j))
        if (this.campaigns.deliver(c, jid) === 'new') {
          fresh3++
          if (this.repo.campaigns.get(c.id)?.status === 'failed') failed++
        }
      }
      if (fresh3 || refreshed) {
        this.diag(
          'copiloto_campaigns',
          `recebidas=${parsed.campaigns.length} novas=${fresh3} sem_conversa_ou_historico=${failed} janela_atualizada=${refreshed} janela_ignorada=${badWindow} fuso_diferente=${badTz}`
        )
        this.followupsChanged()
      } else if ((badWindow || badTz) && this.lastBadWindowLog !== `${badWindow}/${badTz}`) {
        this.diag('copiloto_campaigns', `janela_ignorada=${badWindow} fuso_diferente=${badTz}`)
      }
      this.lastBadWindowLog = `${badWindow}/${badTz}`
    }
    let collective = 0
    let collectiveRefused = 0
    if (fresh.length > 0) {
      for (const f of fresh) {
        // v0.17.0 (Adendo v3.1, contrato v1.7): resposta do Copiloto num grupo coletivo (sem mentorado ligado)
        const coll = f.target.kind === 'group' ? this.collectiveTarget(f.target.chat_key) : null
        if (coll) {
          if (coll.refusal) {
            // nunca sai: vai ao Copiloto como `failed` (o anexo nem é baixado)
            if (this.repo.followups.insert({ ...f, media: null }, null, 'failed', { reason: coll.refusal })) {
              added++
              collectiveRefused++
            }
          } else if (this.storeFollowup(f, coll.jid)) {
            added++
            collective++
          }
          continue
        }
        const jid = resolveTarget(f.target, chats(), (j) => this.phoneOf(j))
        if (this.storeFollowup(f, jid)) {
          added++
          if (!jid) notFound++
        }
      }
    }
    if (added || parsed.invalid || cancelled)
      this.diag(
        'copiloto_followups',
        `recebidos=${parsed.items.length} novos=${added} sem_conversa=${notFound} invalidos=${parsed.invalid} cancelados=${cancelled}${collective || collectiveRefused ? ` coletivos=${collective} coletivos_recusados=${collectiveRefused}` : ''}`
      )
    if (added || cancelled) this.followupsChanged()
  }

  /**
   * v1.2.1: os cancelados no Copiloto saem daqui (cartão ou envio automático agendado), sem relatório (o Copiloto já
   * sabe). Um que está só na fila de envio tem o envio cancelado antes; um que já saiu, está saindo ou ficou de estado
   * desconhecido fica como está (o relatório de sempre conta o que aconteceu). Quantos saíram.
   */
  private applyCancelled(ids: ReadonlyArray<string>): number {
    let n = 0
    for (const id of ids) {
      // v0.14.0: `stopped` de uma campanha: não sai; o cartão fecha
      if (this.repo.campaigns.has(id)) {
        if (this.campaigns?.stop(id)) n++
        continue
      }
      // v0.10.0: `stopped` de uma conversa de follow-up: para já
      if (this.repo.convos.has(id)) {
        if (this.convos?.stop(id, 'cancelled')) n++
        continue
      }
      const f = this.repo.followups.get(id)
      if (!f) continue
      if (f.status === 'sending' && f.sendId !== null) {
        const s = this.repo.sends.get(f.sendId)
        if (!s || s.status !== 'queued' || !this.repo.sends.transition(s.id, s.attempt, ['queued'], 'canceled', { error: 'cancelado no Copiloto' })) continue
        this.diag('send_canceled', `send #${s.id} cancelado no Copiloto`)
        this.deps.onSendChanged?.(s.jid)
      }
      if (this.repo.followups.transition(id, ['waiting', 'sending'], 'cancelled', { sendId: null })) n++
    }
    return n
  }

  /**
   * v1.2.1: logo antes de um envio automático, uma consulta nova do `followups_pending` (na mesma fila de uma
   * requisição por vez, respeitando o intervalo entre pedidos). `cancelled` = o Copiloto cancelou este id (já tirado
   * daqui); `unavailable` = sem resposta válida (rede, 5xx, 401, integração desligada): não enviar no escuro.
   */
  checkCancelled(id: string): Promise<'ok' | 'cancelled' | 'unavailable'> {
    return this.exclusive(async () => {
      const url = this.url()
      const code = this.code()
      if (!this.enabled() || !url || !code || this.repo.getSetting(K.authFailed) === '1') return 'unavailable'
      const wait = Math.min(this.nextRequestAt - this.deps.clock.now(), COPILOTO_LIMITS.gapMs)
      if (wait > 0) await new Promise((r) => setTimeout(r, wait))
      const r = await this.post(url, code, PENDING_REQUEST)
      this.nextRequestAt = this.deps.clock.now() + COPILOTO_LIMITS.gapMs
      if (r.kind === 'http' && r.status === 401) {
        this.authFailed('follow-ups')
        return 'unavailable'
      }
      const parsed = r.kind === 'http' && r.status === 200 ? parsePending(r.body) : null
      if (!parsed) {
        this.diag('copiloto_followups', `conferência antes do envio automático: status=${r.kind === 'network' ? 'network' : r.status}`)
        return 'unavailable'
      }
      this.storePending(parsed)
      return parsed.cancelledIds.includes(id) ? 'cancelled' : 'ok'
    })
  }

  /**
   * Guarda um follow-up novo. Sem conversa: já nasce "não dá para enviar" (vai ao Copiloto). Um que já tem envio deste
   * computador (a integração foi desligada e ligada de novo, e o Copiloto mandou de novo): continua de onde parou,
   * nunca volta a ser oferecido para enviar.
   */
  private storeFollowup(f: PendingFollowup, jid: string | null): boolean {
    if (!jid) return this.repo.followups.insert(f, null, 'failed', { reason: FOLLOWUP_REASON.notFound })
    // v0.16.0 (Adendo v3.0): anexo fora do contrato (tipo não aceito, endereço inválido): volta como "anexo_indisponivel"
    if (f.mediaInvalid) {
      if (!this.repo.followups.insert({ ...f, media: null }, jid, 'waiting')) return false
      this.finishFollowup(f.id, 'failed', FOLLOWUP_REASON.attachment)
      return true
    }
    const sends = this.repo.followups.sendIdsOf(f.id, jid).map((id) => this.repo.sends.get(id)!)
    const done = sends.find((s) => s.status === 'sent' || s.status === 'unknown' || SEND_ACTIVE.has(s.status))
    if (!this.repo.followups.insert(f, jid, done ? 'sending' : 'waiting')) return false
    if (done) {
      this.repo.followups.transition(f.id, ['sending'], 'sending', { sendId: done.id })
      this.reconcileFollowups()
    }
    return true
  }

  /**
   * Confere os follow-ups que estão saindo, pelo envio (a mensagem avulsa de mesmo rascunho): enviado com o eco (ou
   * depois de 2 min sem ele) → `sent`, com o texto que saiu; o envio não saiu (falhou, expirou, cancelado) → volta a
   * esperar o mentor, com o motivo. Desconhecido ou na fila: espera. `true` se algum mudou. Público: o serviço chama
   * quando um envio muda.
   */
  reconcileFollowups(): boolean {
    let changed = false
    const now = this.deps.clock.now()
    for (const f of this.repo.followups.listByStatus('sending')) {
      if (!f.jid) continue
      const sends = this.repo.followups.sendIdsOf(f.id, f.jid).map((id) => this.repo.sends.get(id)!)
      const sent = sends.find((s) => s.status === 'sent')
      if (sent) {
        const echo = findSentEcho(sent.msgIds, (id) => this.repo.getMessage(id))
        const sentAt = echo?.ts ?? (now - (sent.sentAt ?? now) >= COPILOTO_LIMITS.echoWaitMs ? sent.sentAt : null)
        if (sentAt === null) continue
        const finalText = [...sent.text].slice(0, COPILOTO_LIMITS.finalTextMax).join('')
        if (this.repo.followups.transition(f.id, ['sending'], 'sent', { sendId: sent.id, finalText, sentAt, sendError: null, report: true })) {
          this.diag('copiloto_followup', `send #${sent.id} enviado`)
          changed = true
        }
        continue
      }
      if (sends.some((s) => s.status === 'unknown' || SEND_ACTIVE.has(s.status))) continue
      const last = sends[0]
      // v0.16.0: o arquivo do anexo sumiu antes de enviar: volta ao Copiloto como "anexo_indisponivel"
      if (last?.error === FOLLOWUP_REASON.attachment) {
        if (this.repo.followups.transition(f.id, ['sending'], 'failed', { sendId: null, reason: FOLLOWUP_REASON.attachment, report: true })) changed = true
        continue
      }
      if (this.repo.followups.transition(f.id, ['sending'], 'waiting', { sendId: null, sendError: last?.error ?? 'não chegou a enviar' })) changed = true
    }
    if (changed) {
      this.followupsChanged()
      if (this.enabled()) this.kick()
    }
    return changed
  }

  /** Um estado final novo (recusado, não dá para enviar): o relatório sai na próxima volta. */
  finishFollowup(id: string, to: Extract<FollowupStatus, 'declined' | 'failed'>, reason: string): boolean {
    const ok = this.repo.followups.transition(id, ['waiting'], to, { reason: shortReason(reason), report: true })
    if (ok) {
      this.diag('copiloto_followup', to === 'declined' ? 'recusado' : `sem envio: ${reason.startsWith('fora_') || reason.startsWith('conversa_') || reason.startsWith('grupo_') ? reason : 'outro'}`)
      this.followupsChanged()
      if (this.enabled()) this.kick()
    }
    return ok
  }

  private toUpdate(f: FollowupRow): FollowupUpdate {
    const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString())
    if (f.status === 'sent') {
      return { id: f.id, status: 'sent', final_text: f.finalText === null ? null : [...f.finalText].slice(0, COPILOTO_LIMITS.finalTextMax).join(''), sent_at: iso(f.sentAt), reason: null }
    }
    return { id: f.id, status: f.status === 'declined' ? 'declined' : 'failed', final_text: null, sent_at: null, reason: shortReason(f.reason) }
  }

  /**
   * `{action: "followup_update"}`. 200: cada um está feito (`updated`, `duplicate`, `invalid` e qualquer outro);
   * `cancelled` tira o aviso de um que não saiu (um já enviado fica enviado: o Copiloto guarda o envio mesmo assim).
   * 400: o lote todo fica feito como inválido (nunca volta em laço). 429, 5xx, rede: espera crescente.
   */
  private async sendFollowupUpdates(url: string, code: string, rows: FollowupRow[]): Promise<void> {
    const body = JSON.stringify({ version: 1, action: 'followup_update', updates: rows.map((f) => this.toUpdate(f)) })
    const r = await this.post(url, code, body)
    const now = this.deps.clock.now()
    this.nextRequestAt = now + COPILOTO_LIMITS.gapMs
    if (r.kind === 'http' && r.status === 401) {
      this.authFailed('follow-ups')
      return
    }
    if (r.kind === 'http' && (r.status === 200 || r.status === 400)) {
      const results = new Map<string, string>()
      const list = r.status === 200 ? (r.body as { results?: unknown } | null)?.results : null
      if (Array.isArray(list)) {
        for (const x of list) {
          const o = x as { id?: unknown; status?: unknown }
          if (typeof o?.id === 'string' && typeof o.status === 'string') results.set(o.id, o.status.slice(0, 32))
        }
      }
      const counts = new Map<string, number>()
      let changed = false
      for (const f of rows) {
        const res = r.status === 400 ? 'invalid' : (results.get(f.id) ?? 'sem_status')
        counts.set(res, (counts.get(res) ?? 0) + 1)
        this.repo.followups.markReported(f.id, f.status, res)
        if (res === 'cancelled' && f.status !== 'sent' && this.repo.followups.transition(f.id, [f.status], 'cancelled')) changed = true
      }
      this.reportFailures = 0
      this.diag('copiloto_followups', `relatorio status=${r.status} itens=${rows.length} ${[...counts].map(([k, n]) => `${k}=${n}`).join(' ')}`)
      if (r.status === 400) this.repo.logEvent('copiloto_error', `follow-ups: status=400 relatórios=${rows.length} marcados como inválidos`)
      if (changed) this.followupsChanged()
      return
    }
    this.reportFailures++
    const delay = this.backoff(this.reportFailures)
    const st = r.kind === 'network' ? 'network' : String(r.status)
    this.repo.followups.retryReports(
      rows.map((f) => f.id),
      now + delay,
      st
    )
    this.repo.logEvent('copiloto_error', `follow-ups: status=${st} relatórios=${rows.length} tentativa=${this.reportFailures} nova tentativa em ${Math.round(delay / 60_000)} min`)
  }

  /**
   * v0.10.0: `{action: "followup_update"}` das conversas (contrato v2). 200: cada item está feito; `cancelled` e
   * `duplicate` param a conversa (a equipe parou, ou o Copiloto já tem um final); `invalid` não volta. 400: o lote fica
   * feito como inválido. 429, 5xx, rede: espera crescente (os mesmos itens, na mesma ordem).
   */
  private async sendConvoUpdates(url: string, code: string, rows: ReturnType<Repo['convos']['dueReports']>): Promise<void> {
    const body = JSON.stringify({ version: 1, action: 'followup_update', updates: rows.map((r) => r.payload) })
    const r = await this.post(url, code, body)
    const now = this.deps.clock.now()
    this.nextRequestAt = now + COPILOTO_LIMITS.gapMs
    if (r.kind === 'http' && r.status === 401) {
      this.authFailed('follow-ups')
      return
    }
    if (r.kind === 'http' && (r.status === 200 || r.status === 400)) {
      // vários relatórios da mesma conversa no lote: o Copiloto responde um por item, na ordem
      const results: Array<{ id: string; status: string }> = []
      const list = r.status === 200 ? (r.body as { results?: unknown } | null)?.results : null
      if (Array.isArray(list)) {
        for (const x of list) {
          const o = x as { id?: unknown; status?: unknown }
          if (typeof o?.id === 'string' && typeof o.status === 'string') results.push({ id: o.id, status: o.status.slice(0, 32) })
        }
      }
      const counts = new Map<string, number>()
      const stop = new Map<string, string>()
      for (const row of rows) {
        let res = 'invalid'
        if (r.status === 200) {
          const i = results.findIndex((x) => x.id === row.convoId)
          res = i >= 0 ? results.splice(i, 1)[0].status : 'sem_status'
        }
        counts.set(res, (counts.get(res) ?? 0) + 1)
        this.repo.convos.markReportDone(row.seq, res)
        if (res === 'cancelled' || res === 'duplicate') stop.set(row.convoId, res)
      }
      this.convoReportFailures = 0
      this.diag('copiloto_convos', `relatorio status=${r.status} itens=${rows.length} ${[...counts].map(([k, n]) => `${k}=${n}`).join(' ')}`)
      if (r.status === 400) this.repo.logEvent('copiloto_error', `follow-ups de conversa: status=400 relatórios=${rows.length} marcados como inválidos`)
      // v0.14.0: os relatórios das campanhas vão na mesma fila
      for (const [id, res] of stop) {
        if (this.repo.campaigns.has(id)) this.campaigns?.onReportResult(id, res)
        else this.convos?.onReportResult(id, res)
      }
      if (stop.size) this.followupsChanged()
      return
    }
    this.convoReportFailures++
    const delay = this.backoff(this.convoReportFailures)
    const st = r.kind === 'network' ? 'network' : String(r.status)
    this.repo.convos.retryReports(
      rows.map((x) => x.seq),
      now + delay,
      st
    )
    this.repo.logEvent('copiloto_error', `follow-ups de conversa: status=${st} relatórios=${rows.length} tentativa=${this.convoReportFailures} nova tentativa em ${Math.round(delay / 60_000)} min`)
  }
}
