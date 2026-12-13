/**
 * `window.saga` falso, em memória, com os dados de `tests/fixtures/wa/demo.json`.
 * Usado pelos testes e pela pré-visualização no navegador (`npm run preview:ui`); nunca no app real.
 */
import { DEFAULT_SEND_SCHEDULE, cloneSchedule, isWithinSendHours, outsideHoursText, sendHoursInfo } from '../../../shared/sendHours'
import { AUTO_FOLLOWUPS_PER_DAY, DEFAULT_SEND_BREAKS, cloneSendBreaks } from '../../../shared/sendBreaks'
import { loadDemo, loadDemoFeedback, loadDemoReplyFeedback, type DemoContact, type DemoFeedback, type DemoReplyFeedback } from '../../../core/demo'
import type { GroupAnswer, ReplyDecision } from '../../../shared/feedback'
import { GROUP_ANSWER_MAX_MEMBERS } from '../../../shared/triage'
import { ALERT_GONE_NOTE, ANSWERED_NOTE, codedMessage } from '../../../shared/feedbackErrors'
import { createFakeKb } from './fakeKb'
import { buildSnippet, isEmptyQuery, matchedPieces, parseQuery } from '../../../core/search/query'
import type { BackupCounts, BackupStatus } from '../../../shared/backup'
import { SEARCH_LIMITS, SEARCH_PERIOD_DAYS, type SearchFilters, type SearchGroup, type SearchResult } from '../../../shared/search'
import { AI_ALERT_KINDS, alertSeverity, type AlertKind } from '../../../shared/triage'
import type {
  Alert,
  AnalysisResult,
  AppState,
  Contact,
  MessageView,
  RecentEvent,
  ResolvedAlert,
  SagaApi,
  SendView,
  SettingsView
} from '../../../shared/api'
import { NOT_CONFIRMED_TEXT, SEND_LIMITS, SEND_REFUSAL_TEXT } from '../../../shared/send'
import { SYNC_LIMITS, SYNC_TEXT } from '../../../shared/sync'
import { MEMBERSHIP_LIMITS, MEMBERSHIP_SLOTS, MEMBERSHIP_TEXT, TEAM_SLOTS, type TeamGroupsView, type MembershipGroupOption, type MembershipSlotView } from '../../../shared/membership'
import { COPILOTO_TEXT, CONVO_TEST, FOLLOWUP_LIMITS, FOLLOWUP_REASON, FOLLOWUP_TEXT, HISTORY_IMPORT_TEXT, isCopilotoUrl, type CampaignView, type ConvoView, type CopilotoStatus, type FollowupView, type HistoryImportView } from '../../../shared/copiloto'

export const DEFAULT_STATE: AppState = {
  conn: 'open',
  qr: null,
  retryAt: null,
  queue: { pending: 0, running: 0, failed: 1, done: 340, paused: false, nextRunAt: null },
  failedAudios: 1,
  paused: false,
  diskLow: false,
  transcribePaused: false,
  transcribePausedReason: null,
  downloads: { remaining: 0, done: 0 },
  costTodayUsd: 0,
  setupDone: true,
  provider: 'groq',
  update: { status: 'none' },
  updateCheck: {
    enabled: true,
    currentVersion: '0.3.0',
    checking: false,
    lastCheckAt: null,
    lastResult: null,
    latestVersion: null,
    lastError: null
  },
  triage: { awaiting: 0, withAlerts: 0 }
}

export interface FakeControl {
  api: SagaApi
  setState(patch: Partial<AppState>): void
  /** o que a próxima exportação de avaliações devolve */
  setExportOutcome(o: 'saved' | 'canceled'): void
  /** muda um envio (pré-visualização e testes: "digitando…", enviada, não sei se foi) e avisa a conversa */
  setSend(id: number, patch: Partial<SendView>): void
  /** o último envio criado (ou null) */
  lastSend(): SendView | null
  calls: Array<{ method: string; args: unknown[] }>
}

export interface FakeOptions {
  now?: number
  state?: Partial<AppState>
  /** atraso artificial das respostas da IA (ms) */
  aiDelayMs?: number
  /** tema salvo (padrão: Automático) */
  theme?: SettingsView['theme']
  /** sem base de conhecimento de demonstração */
  emptyKb?: boolean
  /** "Envio direto" (padrão: ligado) */
  directSend?: boolean
  /**
   * envio simulado: em quanto tempo sai da fila (padrão 42 s) e se depois avança sozinho para "digitando…" e "enviada"
   * (padrão: sim; `false` deixa na fila até `setSend`)
   */
  sendEtaMs?: number
  sendAutoAdvance?: boolean
  /**
   * horário de envio: o relógio que a regra usa fica parado num sábado às 10:00 (fora do horário padrão; padrão: numa
   * quarta às 11:00, dentro dele), para a pré-visualização e os testes não dependerem da hora real
   */
  outsideHours?: boolean
  /** v0.7.0: dois follow-ups do Copiloto de exemplo (uma conversa individual e um grupo); padrão: nenhum */
  followups?: boolean
  /**
   * v0.8.0: Copiloto ligado com "Enviar follow-ups do Copiloto automaticamente" e o follow-up da conversa individual
   * marcado para envio automático (agendado para a próxima abertura do horário + alguns minutos); padrão: desligado
   */
  autoFollowups?: boolean
  /**
   * v0.9.0: a primeira conversa individual ganha histórico de 45 dias atrás (com um áudio antigo que espera o
   * "Transcrever") e o Copiloto aparece ligado com pesquisas respondidas hoje; padrão: desligado
   */
  oldHistory?: boolean
  /**
   * v0.19.0 (Adendo v3.2): "Importar histórico (12 meses)" com o Copiloto ligado: `running` = importando (37 de 242),
   * `paused` = pausada por você, `server` = o Copiloto ainda não aceita, `done` = o resumo do fim; padrão: nunca rodou
   */
  historyImport?: 'running' | 'paused' | 'server' | 'done'
  /**
   * v0.10.0: um follow-up de sumido no grupo de exemplo: `draft` = tentativa 2 de 4 com o rascunho e os botões;
   * `needs` = o mentorado respondeu pedindo algo que só o mentor decide ("Precisa de você"); padrão: nenhum
   */
  convo?: 'draft' | 'needs'
  /**
   * v0.14.0: uma campanha no privado esperando o "Enviar" na primeira conversa individual; padrão: nenhuma. v0.15.0:
   * `auto` = com o envio automático das campanhas ligado (a linha "envio automático às HH:MM"); `brake` = além disso,
   * pausadas pelo freio (aviso na barra e em Configurações)
   */
  campaign?: boolean | 'auto' | 'brake'
  /** v0.11.0: Copiloto ligado com três grupos da mentoria escolhidos e o resultado da conferência de hoje; padrão: nenhum */
  membership?: boolean
  /** v0.12.0: Copiloto ligado com um grupo tirado do Copiloto à mão; padrão: nenhum */
  excluded?: boolean
  /**
   * v0.18.0: a fila de envio numa "Pausa maior" (a barra mostra "Pausa de segurança: volta às HH:MM" e os envios na fila
   * esperam); padrão: sem pausa
   */
  sendBreak?: boolean
  /** v0.20.0: `?sync=offline|catching`: "Mensagens em dia" sem conexão (em dia até ontem) ou recebendo os pendentes */
  sync?: 'offline' | 'catching'
  /** v0.18.0: o limite diário dos follow-ups automáticos salvo (padrão 30; acima de 50 mostra o aviso) */
  autoPerDay?: number
}

const EXTRA_SUGGESTION = 'Combinado! Qualquer coisa me avisa por aqui.'

export function createFakeSaga(opts: FakeOptions = {}): FakeControl {
  const now = opts.now ?? Date.now()
  const demo: DemoContact[] = loadDemo(now)
  if (opts.oldHistory) {
    const c = demo.find((x) => !x.isGroup && x.messages.length > 0)
    if (c) {
      const base = c.messages[0]
      const ago = (d: number, min: number) => now - d * 86_400_000 - min * 60_000
      const mk = (id: string, ts: number, o: Partial<DemoContact['messages'][number]>): DemoContact['messages'][number] => ({
        ...base,
        id,
        ts,
        fromMe: false,
        kind: 'text',
        text: null,
        durationSec: null,
        hasAudio: false,
        transcript: null,
        transcriptStatus: null,
        ...o
      })
      c.messages.unshift(
        mk('OLD1', ago(45, 30), { text: 'Bom dia! Comecei hoje o plano de conteúdo que combinamos.' }),
        mk('OLD2', ago(45, 20), { kind: 'audio', durationSec: 37 }),
        mk('OLD3', ago(45, 5), { fromMe: true, text: 'Ótimo começo! Me conta na sexta como foi.' })
      )
    }
  }
  const state: AppState = { ...DEFAULT_STATE, ...opts.state }
  // v0.20.0: "Mensagens em dia"
  const syncNow = Date.now()
  state.sync = opts.sync === 'offline'
    ? { state: 'offline', upToDateAt: syncNow - 20 * 3_600_000, lastMessageAt: syncNow - 20 * 3_600_000 - 4 * 60_000, refreshAvailableAt: null }
    : opts.sync === 'catching'
      ? { state: 'catching_up', upToDateAt: syncNow - 3 * 3_600_000, lastMessageAt: syncNow - 3 * 3_600_000, refreshAvailableAt: null }
      : { state: 'live', upToDateAt: syncNow - 2 * 3_600_000, lastMessageAt: syncNow - 6 * 60_000, refreshAvailableAt: null }
  if (opts.sync === 'offline' && !opts.state?.conn) state.conn = 'waiting_retry'
  const kb = createFakeKb(now, { empty: opts.emptyKb })
  const hidden = new Set<string>()
  const names = new Map<string, string>()
  const notes = new Map<string, string>(demo.flatMap((c) => (c.notes ? [[c.jid, c.notes] as const] : [])))
  const analyses = new Map<string, { provider: string; summary: string; suggestions: string[] }>(
    demo.flatMap((c) => (c.analysis ? [[c.jid, c.analysis] as const] : []))
  )
  let alertSeq = 0
  /** v0.13.0: os alertas resolvidos (histórico da conversa), mais novos primeiro */
  const resolved = new Map<string, ResolvedAlert[]>()
  const resolve = (a: Alert, reason: ResolvedAlert['resolvedReason']) =>
    resolved.set(a.jid, [{ ...a, dismissedAt: Date.now(), resolvedReason: reason }, ...(resolved.get(a.jid) ?? [])])
  const alerts = new Map<string, Alert[]>(
    demo.map(
      (c) =>
        [
          c.jid,
          c.alerts.map(
            (a): Alert => ({
              id: ++alertSeq,
              jid: c.jid,
              ...a,
              createdAt: now - 10 * 60_000,
              source: a.kind === 'esperando' ? 'rule' : 'ai',
              rating: null
            })
          )
        ] as const
    )
  )
  const feedback: Array<DemoFeedback & { alertId?: number }> = loadDemoFeedback(now)
  const replyFeedback: Array<DemoReplyFeedback & { msgId?: string; alertId?: number }> = loadDemoReplyFeedback(now)
  /** "Para responder": a decisão vale para a última mensagem do contato (`msgId`) */
  const replies = new Map<string, { msgId: string; decision: ReplyDecision }>(
    demo.flatMap((c) => {
      const last = c.messages[c.messages.length - 1]
      return c.reply && last && !last.fromMe ? [[c.jid, { msgId: last.id, decision: c.reply }] as const] : []
    })
  )
  const lastOf = (c: DemoContact) => c.messages[c.messages.length - 1]
  /**
   * "Respondido no grupo": depois da espera, o mentor escreveu num grupo pequeno (participantes conhecidos, até
   * GROUP_ANSWER_MAX_MEMBERS) de que o contato participa, ou mencionou/citou o contato em qualquer grupo (o mais recente)
   */
  const groupAnswerOf = (c: DemoContact): GroupAnswer | null => {
    const since = c.isGroup ? null : waitingSince(c)
    if (since === null) return null
    let best: GroupAnswer | null = null
    for (const g of demo) {
      if (!g.isGroup) continue
      const member = g.members.includes(c.jid) || g.messages.some((m) => m.senderJid === c.jid)
      const small = g.members.length > 0 && g.members.length <= GROUP_ANSWER_MAX_MEMBERS
      for (const m of g.messages) {
        if (!m.fromMe || m.ts <= since || (best && m.ts <= best.ts)) continue
        if ((member && small) || m.targets?.includes(c.jid)) best = { jid: g.jid, name: displayName(g), ts: m.ts }
      }
    }
    return best
  }
  /** a decisão vigente (null = ninguém decidiu, ou o mentor falou por último): mentor > grupo > SagaZap */
  const decisionOf = (c: DemoContact): ReplyDecision | null => {
    const last = lastOf(c)
    if (!last || last.fromMe) return null
    const r = replies.get(c.jid)
    const cur = r && r.msgId === last.id ? r.decision : null
    if (cur?.by === 'user') return cur
    const g = groupAnswerOf(c)
    if (g) return { needed: false, by: 'group', reason: `Respondido no grupo ${g.name}`, group: g }
    return cur
  }
  const needsReplyOf = (c: DemoContact): boolean => !!lastOf(c) && !lastOf(c).fromMe && (decisionOf(c)?.needed ?? true)
  const saveReplyFeedback = (jid: string, f: Omit<DemoReplyFeedback, 'jid' | 'createdAt'> & { alertId?: number }) => {
    const msgId = lastOf(find(jid)!).id
    const prev = replyFeedback.findIndex((x) => x.jid === jid && x.msgId === msgId)
    if (prev >= 0) replyFeedback.splice(prev, 1)
    replyFeedback.push({ jid, msgId, createdAt: Date.now(), ...f })
  }
  /** a próxima exportação: 'saved' (padrão) ou 'canceled' (o usuário fechou o "Salvar como") */
  let exportOutcome: 'saved' | 'canceled' = 'saved'
  const activeAlerts = (jid: string): Alert[] =>
    [...(alerts.get(jid) ?? [])].sort((a, b) => alertSeverity(a.kind) - alertSeverity(b.kind))
  const settings: SettingsView = {
    provider: 'groq',
    transcriber: 'groq',
    dailyCapUsd: 1,
    startWithWindows: false,
    claudeModel: 'claude',
    groqModel: 'groq',
    theme: opts.theme ?? 'system',
    keys: { groq: true, claude: false, openai: false, gemini: false, mistral: false },
    directSend: opts.directSend ?? true,
    sendTyping: true,
    sendMarkRead: true,
    sendQuoteInGroups: true,
    sendSchedule: cloneSchedule(DEFAULT_SEND_SCHEDULE),
    sendBreaks: cloneSendBreaks(DEFAULT_SEND_BREAKS),
    autoFollowupsPerDay: opts.autoPerDay ?? AUTO_FOLLOWUPS_PER_DAY.default
  }
  /** v0.18.0: fim da pausa maior simulada (null = sem pausa) */
  const breakUntil = opts.sendBreak ? now + 4 * 60_000 + 30_000 : null
  /** o relógio do horário de envio (parado: ver `outsideHours`) */
  const hoursNow = (() => {
    const d = new Date(now)
    const target = opts.outsideHours ? 6 : 3
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + ((target - d.getDay() + 7) % 7), opts.outsideHours ? 10 : 11)
    return day.getTime()
  })()
  const outsideHoursNow = () => (isWithinSendHours(settings.sendSchedule, hoursNow) ? null : sendHoursInfo(settings.sendSchedule, hoursNow))
  const sendOptionsNow = () => ({
    enabled: settings.directSend,
    typing: settings.sendTyping,
    markRead: settings.sendMarkRead,
    quoteInGroups: settings.sendQuoteInGroups,
    schedule: cloneSchedule(settings.sendSchedule)
  })
  const stateListeners = new Set<(s: AppState) => void>()
  const contactListeners = new Set<() => void>()
  const calls: FakeControl['calls'] = []
  let replyId = 0
  let generation = 0
  /** escolha por contato (Copiar/Salvar), guardada com a análise atual; some quando se gera de novo */
  const chosen = new Map<string, { index: number; replyId: number }>()
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  /** envio direto simulado (nada sai daqui) */
  const sends = new Map<string, SendView[]>()
  const sendListeners = new Set<{ jid: string; cb: () => void }>()
  const sendTokens = new Map<string, { jid: string; text: string; expiresAt: number; forced: boolean; kind: 'reply' | 'avulsa' }>()
  let sendSeq = 0
  let tokenSeq = 0
  const notifySends = (jid: string) => sendListeners.forEach((l) => l.jid === jid && l.cb())
  const findSend = (id: number) => [...sends.values()].flat().find((x) => x.id === id) ?? null
  const patchSend = (id: number, patch: Partial<SendView>) => {
    const sv = findSend(id)
    if (!sv) return
    Object.assign(sv, patch)
    notifySends(sv.jid)
    // v0.7.0: o follow-up que este envio leva acompanha o estado dele
    const f = followups.find((x) => x.status === 'sending' && x.sendId === id)
    if (f) {
      if (sv.status === 'sent') Object.assign(f, { status: 'sent', finalText: sv.text, sentAt: sv.sentAt ?? Date.now(), sendError: null })
      else if (sv.status === 'failed' || sv.status === 'expired' || sv.status === 'canceled') Object.assign(f, { status: 'waiting', sendId: null, sendError: sv.error ?? 'não chegou a enviar' })
      else return
      notifyFollowups()
    }
  }
  /** v0.7.0: follow-ups do Copiloto de exemplo (textos e autores fictícios) */
  const followups: FollowupView[] = opts.followups
    ? [
        {
          id: '7d1e2c3b-4a5f-4e6d-8c7b-9a0b1c2d3e4f',
          jid: '5547999998888@s.whatsapp.net',
          text: 'Oi! Passando para saber como foi a primeira semana com o novo cardápio. Conseguiu testar a precificação que combinamos?',
          author: 'Equipe Saga · Marina',
          createdAt: now - 2 * 60 * 60_000,
          status: 'waiting',
          sendId: null,
          finalText: null,
          sentAt: null,
          reason: null,
          sendError: null,
          auto: null
        },
        {
          id: '8e2f3d4c-5b6a-4f7e-9d8c-0b1c2d3e4f5a',
          jid: '120363025555555555@g.us',
          text: 'Pessoal, lembrete: amanhã às 19h tem a revisão das metas do mês. Tragam os números da semana!',
          author: 'Equipe Saga · Rafael',
          createdAt: now - 26 * 60 * 60_000,
          status: 'waiting',
          sendId: null,
          finalText: null,
          sentAt: null,
          reason: null,
          sendError: null,
          auto: null
        }
      ]
    : []
  /** v0.8.0: quais follow-ups o Copiloto marcou para envio automático (na demonstração, só o da conversa individual) */
  const autoMarked = new Set<string>(opts.autoFollowups ? [followups[0]?.id].filter((x): x is string => !!x) : [])
  /** o horário de demonstração do envio automático: amanhã às 09:14 */
  const autoAt = (() => {
    const d = new Date(now)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9, 14).getTime()
  })()
  const applyAuto = () => {
    for (const f of followups) {
      f.auto = copiloto.autoFollowups && copiloto.enabled && autoMarked.has(f.id) && f.status === 'waiting' ? { state: 'scheduled', at: autoAt, wait: null, canCancel: true } : null
    }
    // v0.15.2: os que esperam a hora (Configurações) e os que esperam você (o "N" do diálogo e do botão)
    const scheduled = followups.filter((f) => f.auto?.state === 'scheduled').length
    copiloto.autoFollowupsQueue = { count: scheduled, nextAt: scheduled ? autoAt : null }
    copiloto.followupsAdoptable = followups.filter((f) => f.status === 'waiting' && !autoMarked.has(f.id) && f.sendId === null).length
  }
  /** v0.14.0: campanha no privado de exemplo (texto fictício) */
  const campaigns: CampaignView[] = opts.campaign
    ? [
        {
          id: '3b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d',
          jid: '5547999998888@s.whatsapp.net',
          author: 'Equipe Saga · Marina',
          createdAt: now - 2 * 3_600_000,
          status: 'waiting',
          text: 'Oi! Tudo bem? Estamos chamando quem está com o ciclo vencido para uma conversa rápida. Podemos marcar uma reunião para te mostrar as novidades?',
          finalText: null,
          sendAfter: now - 3_600_000,
          plannedAt: null,
          unknown: false,
          sentAt: null,
          repliedAt: null,
          outcome: null,
          summary: null,
          reason: null,
          sendError: null,
          noReplyAt: null,
          auto: null
        }
      ]
    : []
  /** v0.15.0: o horário de exemplo do envio automático da campanha (as próximas 14:35: hoje, ou amanhã se já passou) */
  const campaignAutoAt = (() => {
    const d = new Date(now)
    const today = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 14, 35).getTime()
    return today > now ? today : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 14, 35).getTime()
  })()
  /** "Sim" no diálogo ao ligar a opção: a campanha de exemplo (marcada como automática) entra no envio automático */
  let adoptedCampaigns = false
  const applyCampaignAuto = () => {
    for (const c of campaigns) {
      c.auto =
        copiloto.autoCampaigns && copiloto.enabled && (opts.campaign !== true || adoptedCampaigns) && c.status === 'waiting'
          ? { state: 'scheduled', at: campaignAutoAt, wait: copiloto.campaignBrake ? 'brake' : null, canCancel: true }
          : null
    }
  }
  /** v0.10.0: follow-up de conversa de exemplo (textos fictícios; o link é de exemplo) */
  const convos: ConvoView[] = []
  if (opts.convo) {
    const G = '120363025555555555@g.us'
    const needs = opts.convo === 'needs'
    convos.push({
      id: '9f3a4e5d-6c7b-4a8f-8e9d-1c2d3e4f5a6b',
      jid: G,
      type: 'sumido',
      author: 'Equipe Saga · Marina',
      createdAt: now - 3 * 86_400_000,
      status: needs ? 'responded' : 'active',
      goal: { pendingItems: [], schedulingLink: 'https://example.com/agenda', note: 'Está sem falar com a gente desde o mês passado.', cadenceDays: [0, 2, 5, 10], sendMode: 'confirm', guidelines: null, endDay: 12, meeting: { name: 'Reunião 1', mentor: 'Mentor de exemplo' }, meetings: [{ name: 'Reunião 1', mentor: 'Mentor de exemplo', link: 'https://example.com/agenda' }] },
      itemsDone: [],
      attemptsSent: needs ? 2 : 1,
      nextAttempt: needs ? 3 : 2,
      attemptTotal: 4,
      nextAttemptAt: now + 2 * 86_400_000,
      lastAttemptAt: now - (needs ? 3 : 48) * 60 * 60_000,
      repliedAt: needs ? now - 20 * 60_000 : null,
      draft: needs
        ? null
        : {
            id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
            kind: 'attempt',
            attempt: 2,
            text: 'Oi! Passando de novo por aqui 🙂 Sei que a rotina aperta. Que tal a gente marcar uma conversa rápida para ver como estão as coisas? Escolhe o melhor horário aqui: https://example.com/agenda',
            state: 'ready',
            at: null,
            sendError: null,
            forced: false
          },
      drafting: false,
      needsYou: needs ? 'O mentorado pediu para parcelar a próxima mensalidade.' : null,
      aiError: null,
      suggestScheduled: false,
      suggestItems: [],
      summary: null,
      reason: null,
      outsideHours: !!opts.outsideHours
    })
  }
  const followupListeners = new Set<() => void>()
  const notifyFollowups = () => {
    followupListeners.forEach((l) => l())
    contactListeners.forEach((l) => l())
  }
  /** grupo: a mensagem citada (a mais recente que menciona o mentor depois da última dele; senão a mais recente) */
  const quoteOf = (c: DemoContact) => {
    let i = c.messages.length
    while (i > 0 && !c.messages[i - 1].fromMe) i--
    const pending = c.messages.slice(i)
    return [...pending].reverse().find((m) => m.mentionsMe) ?? pending[pending.length - 1] ?? null
  }
  const sendRefusal = (jid: string, text: string) => {
    if (!settings.directSend) return 'disabled' as const
    if (!text.trim()) return 'empty' as const
    const c = find(jid)
    if (!c) return 'unknown_chat' as const
    if (!c.messages.some((m) => !m.fromMe && m.ts >= Date.now() - SEND_LIMITS.recentContactMs)) return 'no_recent_contact' as const
    return null
  }

  /** v0.6.0: rascunho + texto de cada envio avulso (o mesmo rascunho com o mesmo texto é o mesmo envio) */
  const avulsaKeys = new Map<number, string>()
  /** põe na fila (ou devolve o mesmo envio, se ainda vai sair ou já saiu) e simula "digitando…" e "enviada" */
  const queueFakeSend = (
    jid: string,
    text: string,
    same: SendView | undefined,
    k: { kind: 'reply'; replyId: number } | { kind: 'avulsa'; replyId: null }
  ): { ok: true; send: SendView } => {
    if (same && ['queued', 'typing', 'sending', 'sent'].includes(same.status)) return { ok: true, send: { ...same } }
    const list = sends.get(jid) ?? []
    const now = Date.now()
    const inBreak = breakUntil !== null && breakUntil > now && settings.sendBreaks.enabled
    const eta = inBreak ? breakUntil - now : (opts.sendEtaMs ?? 42_000)
    const waitingFor = inBreak ? ('break' as const) : null
    const sv: SendView = same ?? { id: ++sendSeq, jid, ...k, text, status: 'queued', queuedAt: now, etaAt: now + eta, waitingFor, sentAt: null, error: null }
    Object.assign(sv, { status: 'queued', queuedAt: now, etaAt: now + eta, waitingFor, sentAt: null, error: null })
    if (!same) sends.set(jid, [sv, ...list])
    if (opts.sendAutoAdvance !== false) {
      setTimeout(() => {
        if (sv.status !== 'queued') return
        patchSend(sv.id, { status: 'typing', etaAt: null })
        setTimeout(() => sv.status === 'typing' && patchSend(sv.id, { status: 'sent', sentAt: Date.now() }), 3_000)
      }, eta)
    }
    notifySends(jid)
    return { ok: true, send: { ...sv } }
  }

  const snapshot = (): AppState => {
    const visible = demo.filter((c) => !hidden.has(c.jid))
    const awaiting = visible.filter(needsReplyOf).length
    const withAlerts = visible.filter((c) => activeAlerts(c.jid).length > 0).length
    const pause = breakUntil !== null && breakUntil > Date.now() && settings.sendBreaks.enabled && settings.directSend ? breakUntil : null
    return { ...state, triage: { awaiting, withAlerts }, sendHours: settings.directSend ? outsideHoursNow() : null, sendBreakUntil: pause }
  }
  const emitState = () => stateListeners.forEach((l) => l(snapshot()))
  const record = <T>(method: string, args: unknown[], value: T): T => {
    calls.push({ method, args })
    return value
  }

  const displayName = (c: DemoContact) => names.get(c.jid) ?? c.customName ?? c.pushName
  const toContact = (c: DemoContact): Contact => {
    const last = c.messages[c.messages.length - 1]
    return {
      jid: c.jid,
      pushName: c.pushName,
      customName: names.get(c.jid) ?? c.customName,
      hidden: hidden.has(c.jid),
      notes: notes.get(c.jid) ?? null,
      displayName: displayName(c),
      lastTs: last?.ts ?? null,
      awaitingReply: !!last && !last.fromMe,
      isGroup: c.isGroup,
      waitingSince: waitingSince(c),
      alerts: activeAlerts(c.jid).map((a) => a.kind),
      needsReply: needsReplyOf(c),
      replyDecision: decisionOf(c)
    }
  }
  /** primeira mensagem do contato depois da última do mentor */
  function waitingSince(c: DemoContact): number | null {
    const last = c.messages[c.messages.length - 1]
    if (!last || last.fromMe) return null
    let i = c.messages.length - 1
    while (i > 0 && !c.messages[i - 1].fromMe) i--
    return c.messages[i].ts
  }
  /** v0.9.0: áudios antigos (mais de 30 dias) que esperam o "Transcrever" */
  const onDemand = new Set<string>()
  const toView = (m: DemoContact['messages'][number]): MessageView => ({
    ...(onDemand.has(m.id) ? { onDemand: true } : {}),
    id: m.id,
    jid: m.jid,
    fromMe: m.fromMe,
    ts: m.ts,
    kind: m.kind,
    text: m.text,
    durationSec: m.durationSec,
    hasAudio: m.hasAudio,
    transcript: m.transcript,
    transcriptStatus: m.transcriptStatus,
    senderJid: m.senderJid ?? null,
    senderName: m.senderName ?? null,
    mentionsMe: m.mentionsMe ?? false
  })
  const find = (jid: string) => demo.find((c) => c.jid === jid)

  /** para qual última mensagem já houve uma geração (o "cache" válido) */
  const generatedFor = new Map<string, string>()
  async function analysisFor(jid: string, fresh: boolean): Promise<AnalysisResult> {
    const c = find(jid)
    if (!c) return { ok: false, code: 'no_messages', message: 'Ainda não há mensagens deste contato.', provider: state.provider }
    if (opts.aiDelayMs) await wait(opts.aiDelayMs)
    const lastMsgId = c.messages[c.messages.length - 1].id
    generatedFor.set(jid, lastMsgId)
    const pendingAudios = c.messages.filter((m) => m.kind === 'audio' && m.transcriptStatus === null && !onDemand.has(m.id)).length
    let a = analyses.get(jid)
    if (!a || fresh) {
      if (fresh) chosen.delete(jid)
      generation++
      const base = a?.suggestions ?? ['Oi! Vi a sua mensagem e já te respondo com calma.', 'Obrigado por avisar. Vamos conversar sobre isso na nossa próxima sessão?']
      a = {
        // com a chave do Gemini salva, "Gerar novas" mostra a reserva gratuita respondendo ("Gerado por: Gemini")
        provider: fresh && state.provider === 'groq' && settings.keys.gemini ? 'gemini' : state.provider,
        summary: a?.summary ?? `${displayName(c)} mandou novas mensagens e espera a sua resposta.`,
        suggestions: fresh ? [...base.slice(1), generation % 2 ? EXTRA_SUGGESTION : base[0]] : base
      }
      analyses.set(jid, a)
    }
    // "Baseado em": as mensagens do contato desde a última do mentor
    let i = c.messages.length
    while (i > 0 && !c.messages[i - 1].fromMe) i--
    const asked = c.messages.slice(i).map((m) => m.text ?? m.transcript ?? '').join('\n')
    const sources = kb.sourcesFor(asked)
    return {
      ok: true,
      analysis: { jid, lastMsgId, provider: a.provider, summary: a.summary, suggestions: a.suggestions, createdAt: generation, transcriptFp: '', pendingAudios, sources, chosenIndex: chosen.get(jid)?.index ?? null, chosenReplyId: chosen.get(jid)?.replyId ?? null }
    }
  }

  /** busca geral em memória (mesmas regras do app: perguntas e palavras vazias saem; todas as palavras, senão qualquer uma) */
  function searchDemo(query: string, f: SearchFilters = {}): SearchResult & { ranked: Array<{ jid: string; name: string; text: string; ts: number }> } {
    const p = parseQuery(query.slice(0, SEARCH_LIMITS.queryChars))
    if (isEmptyQuery(p)) return { mode: 'empty', terms: [], total: 0, groups: [], tookMs: 0, ranked: [] }
    const days = SEARCH_PERIOD_DAYS[f.period ?? 'all']
    const since = days === null ? -Infinity : Date.now() - days * 86_400_000
    const pieces = p.prefixes.length + p.phrases.length
    const run = (need: number) => {
      const groups: SearchGroup[] = []
      for (const c of demo) {
        if (hidden.has(c.jid) || (f.kind === 'group' && !c.isGroup) || (f.kind === 'individual' && c.isGroup)) continue
        if (f.jid && f.jid !== c.jid) continue
        const hits = c.messages
          .filter((m) => m.ts >= since && (!f.audioOnly || m.kind === 'audio'))
          .map((m) => ({ m, body: [m.text, m.transcript].filter(Boolean).join(' ') }))
          .filter(({ body, m }) => matchedPieces(`${body} ${c.isGroup ? (m.senderName ?? '') : ''}`, p) >= need)
          .sort((a, b) => b.m.ts - a.m.ts)
          .map(({ m, body }) => ({
            id: m.id,
            jid: c.jid,
            ts: m.ts,
            fromMe: m.fromMe,
            kind: m.kind,
            senderName: c.isGroup && !m.fromMe ? (m.senderName ?? null) : null,
            snippet: buildSnippet(body || (m.senderName ?? ''), p)
          }))
        if (hits.length) groups.push({ jid: c.jid, name: displayName(c), isGroup: c.isGroup, count: hits.length, hits })
      }
      return groups.sort((a, b) => b.count - a.count || b.hits[0].ts - a.hits[0].ts)
    }
    let mode: 'and' | 'or' = 'and'
    let groups = run(pieces)
    if (!groups.length && pieces > 1) {
      mode = 'or'
      groups = run(1)
    }
    const ranked = groups.flatMap((g) => g.hits.map((h) => ({ jid: g.jid, name: g.name, text: h.snippet.text, ts: h.ts })))
    return { mode, terms: [...p.terms, ...p.phrases.map((x) => x.join(' '))], total: ranked.length, groups, tookMs: 3, ranked }
  }

  /** cópia de segurança de demonstração (nada é gravado) */
  const backup: BackupStatus = { lastAt: now - 3 * 86_400_000, auto: { enabled: true, folder: 'C:\\Users\\Mentor\\Google Drive\\SagaZap', hasPassword: true, lastAt: now - 3 * 86_400_000, lastError: null } }
  const backupCounts = (withMessages: boolean): BackupCounts => ({
    approvedReplies: 42,
    contacts: 9,
    alertFeedback: 17,
    replyFeedback: 11,
    kbPackages: 2,
    kbFiles: 9,
    settings: 5,
    messages: withMessages ? demo.reduce((n, c) => n + c.messages.length, 0) : 0
  })
  /** a cópia "aberta" para restaurar: o token, se tem senha (a senha certa é "senha123") */
  const opened = new Map<string, { encrypted: boolean; unlocked: boolean }>()
  let backupSeq = 0
  /** Copiloto da Saga: desligado, sem endereço nem código (o "código" de demonstração nunca é real) */
  const copiloto: CopilotoStatus = {
    enabled: false,
    url: null,
    hasCode: false,
    pending: 0,
    lastSentAt: null,
    lastError: null,
    lastErrorAt: null,
    authFailed: false,
    rosterSize: 0,
    teamSize: 0,
    rosterAt: null,
    excludedGroups: [],
    chats: 0,
    autoFollowups: false,
    autoCampaigns: false,
    campaignBrake: null,
    campaignsAdoptable: 0,
    followupsAdoptable: 0,
    autoFollowupsQueue: { count: 0, nextAt: null },
    autoFollowupsPerDay: opts.autoPerDay ?? AUTO_FOLLOWUPS_PER_DAY.default,
    groupRepair: null,
    groupRepairPending: false,
    senderRepair: null,
    groupHistory: { oldestTs: null, groups: 0, messages: 0, pending: 0 },
    historyFetch: null,
    searches: { today: 0, lastAt: null },
    media: { uploadedToday: 0, queued: 0 },
    collectiveMessages: 0,
    historyImport: { state: 'idle', pausedBy: null, wait: null, phase: null, startedAt: null, finishedAt: null, cutoff: null, total: 0, done: 0, messages: 0, oldestTs: null, localOnly: false },
    followupTestUntil: null,
    convosActive: 0,
    campaigns: { queued: 0, nextAt: null },
    membership: { slots: MEMBERSHIP_SLOTS.map((s) => ({ key: s.key, label: s.label, jid: null, name: null, last: null })), lastAttemptAt: null, lastProblem: null, manualAvailableAt: null },
    team: { slots: TEAM_SLOTS.map((s) => ({ key: s.key, label: s.label, extra: s.extra, jid: null, name: null, excluded: false })) }
  }
  /** v0.17.0: os grupos da equipe com a marca "excluído" de agora */
  const teamView = (): TeamGroupsView => {
    const out = new Set(copiloto.excludedGroups.map((g) => g.jid))
    return { slots: (copiloto.team?.slots ?? []).map((s) => ({ ...s, excluded: !!s.jid && out.has(s.jid) })) }
  }
  /** v0.11.0: grupos e comunidades de exemplo (nomes fictícios) para a conferência dos grupos da mentoria */
  const membershipGroups: MembershipGroupOption[] = [
    { jid: '120363000000000101@g.us', name: 'Comunidade da Mentoria', kind: 'community' },
    { jid: '120363000000000102@g.us', name: 'Comunidade da Mentoria › avisos', kind: 'announce' },
    { jid: '120363000000000103@g.us', name: 'Avisos da Turma', kind: 'group' },
    { jid: '120363000000000104@g.us', name: 'Dúvidas de tráfego pago', kind: 'group' },
    { jid: '120363000000000105@g.us', name: 'Turma de lançamento', kind: 'group' },
    { jid: '120363000000000106@g.us', name: 'Comunidade Avançada', kind: 'community' },
    { jid: '120363000000000107@g.us', name: 'Equipe interna (exemplo)', kind: 'group' }
  ]
  if (opts.membership) {
    Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, rosterAt: now, chats: 5, lastSentAt: now - 60_000 })
    const at = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), new Date(now).getDate(), 9, 7).getTime()
    const pick: Record<string, { jid: string; last: MembershipSlotView['last'] }> = {
      comunidade_saga: { jid: '120363000000000101@g.us', last: { at, received: 38, matched: 37, marked: 2, outsideRule: 1, capped: false } },
      grupo_avisos: { jid: '120363000000000103@g.us', last: { at, received: 41, matched: 40, marked: 0, outsideRule: 0, capped: false } },
      grupo_sos_trafego: { jid: '120363000000000104@g.us', last: { at, received: 12, matched: 12, marked: 1, outsideRule: 0, capped: false } }
    }
    for (const s of copiloto.membership.slots) {
      const p = pick[s.key]
      if (!p) continue
      Object.assign(s, { jid: p.jid, name: membershipGroups.find((g) => g.jid === p.jid)?.name ?? null, last: p.last })
    }
    copiloto.membership.lastAttemptAt = at
    // v0.17.0: um grupo da equipe de exemplo
    const op = copiloto.team?.slots.find((s) => s.key === 'grupo_operacoes')
    if (op) Object.assign(op, { jid: '120363000000000107@g.us', name: 'Equipe interna (exemplo)' })
  }
  if (opts.excluded) {
    Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, teamSize: 6, rosterAt: now, chats: 5, lastSentAt: now - 60_000 })
    copiloto.excludedGroups = [{ jid: '120363000000000107@g.us', name: 'Equipe interna (exemplo)' }]
  }
  if (opts.oldHistory) {
    for (const c of demo) for (const m of c.messages) if (m.kind === 'audio' && m.transcriptStatus === null && m.ts < now - 30 * 86_400_000) onDemand.add(m.id)
    Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, rosterAt: now, chats: 5, lastSentAt: now - 60_000, searches: { today: 3, lastAt: now - 12 * 60_000 } })
  }
  if (opts.convo) Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, rosterAt: now, chats: 5, convosActive: 1 })
  if (opts.campaign) Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, rosterAt: now, chats: 5, campaigns: { queued: 1, nextAt: null } })
  if (opts.campaign === 'auto' || opts.campaign === 'brake') copiloto.autoCampaigns = true
  // `?campaign=1`: a campanha de exemplo está marcada como automática e espera você (o diálogo ao ligar a opção)
  if (opts.campaign === true) copiloto.campaignsAdoptable = 1
  if (opts.campaign === 'brake') {
    copiloto.campaignBrake = { at: now - 20 * 60_000, code: 'rate_limit' }
    state.campaignBrake = copiloto.campaignBrake
  }
  if (opts.autoFollowups) Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, rosterAt: now, chats: 5, autoFollowups: true })
  // v0.19.0: o "Importar histórico (12 meses)" (números de exemplo)
  if (opts.historyImport) {
    Object.assign(copiloto, { enabled: true, url: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook', hasCode: true, rosterSize: 24, rosterAt: now, chats: 242, lastSentAt: now - 60_000 })
    const started = now - 5 * 3_600_000
    const cutoff = new Date(started)
    cutoff.setMonth(cutoff.getMonth() - 12)
    const base: HistoryImportView = { state: 'running', pausedBy: null, wait: null, phase: 'send', startedAt: started, finishedAt: null, cutoff: cutoff.getTime(), total: 242, done: 36, messages: 8412, oldestTs: cutoff.getTime() + 3 * 86_400_000, localOnly: false }
    if (opts.historyImport === 'paused') copiloto.historyImport = { ...base, state: 'paused', pausedBy: 'user', phase: null }
    else if (opts.historyImport === 'server') copiloto.historyImport = { ...base, state: 'paused', pausedBy: 'server', phase: null, done: 0, messages: 0, oldestTs: null }
    else if (opts.historyImport === 'done') copiloto.historyImport = { ...base, state: 'done', phase: null, finishedAt: now - 3_600_000, done: 242, messages: 51873 }
    else copiloto.historyImport = base
  }
  applyAuto()
  applyCampaignAuto()

  const api: SagaApi = {
    get initialTheme() {
      return settings.theme
    },
    getState: async () => snapshot(),
    onState: (cb) => {
      stateListeners.add(cb)
      return () => void stateListeners.delete(cb)
    },
    onContactsChanged: (cb) => {
      contactListeners.add(cb)
      return () => void contactListeners.delete(cb)
    },
    onMessages: () => () => {},
    onFollowupsChanged: (cb) => {
      followupListeners.add(cb)
      return () => void followupListeners.delete(cb)
    },
    onSends: (jid, cb) => {
      const l = { jid, cb }
      sendListeners.add(l)
      return () => void sendListeners.delete(l)
    },

    listContacts: async (includeHidden, kind = 'all') =>
      demo
        .map(toContact)
        .filter((c) => includeHidden || !c.hidden)
        .filter((c) => kind === 'all' || (kind === 'group') === c.isGroup)
        .sort((a, b) => (b.lastTs ?? 0) - (a.lastTs ?? 0)),
    listMessages: async (jid) => (find(jid)?.messages ?? []).map(toView),
    listMessagesPage: async (jid, limit, includeId) => {
      const all = (find(jid)?.messages ?? []).map(toView)
      let n = limit
      const at = includeId ? all.findIndex((m) => m.id === includeId) : -1
      if (at >= 0) n = Math.max(n, all.length - at + 20)
      return { messages: all.slice(Math.max(0, all.length - n)), hasMore: all.length > n }
    },
    transcribeAudio: async (id) => {
      record('transcribeAudio', [id], true)
      for (const c of demo) {
        const m = c.messages.find((x) => x.id === id)
        if (m && m.kind === 'audio' && m.transcriptStatus === null) {
          onDemand.delete(id)
          return true
        }
      }
      return false
    },
    listAlerts: async (jid) =>
      jid !== undefined
        ? activeAlerts(jid)
        : demo
            .filter((c) => !hidden.has(c.jid))
            .flatMap((c) => activeAlerts(c.jid))
            .sort((a, b) => alertSeverity(a.kind) - alertSeverity(b.kind)),
    listResolvedAlerts: async (jid) => [...(resolved.get(jid) ?? [])],
    dismissAlert: async (jid, kind: AlertKind) => {
      record('dismissAlert', [jid, kind], undefined)
      for (const a of alerts.get(jid) ?? []) if (a.kind === kind) resolve(a, 'manual')
      alerts.set(
        jid,
        (alerts.get(jid) ?? []).filter((a) => a.kind !== kind)
      )
      contactListeners.forEach((l) => l())
      emitState()
    },
    rateAlert: async (alertId, verdict, reason, exact) => {
      record('rateAlert', exact ? [alertId, verdict, reason, exact] : [alertId, verdict, reason], undefined)
      if (exact) {
        // v0.13.0: avaliação de um alerta do histórico (já resolvido)
        for (const list of resolved.values()) {
          const r = list.find((x) => x.id === alertId)
          if (r) {
            r.rating = verdict
            contactListeners.forEach((l) => l())
            return { note: null }
          }
        }
      }
      for (const [jid, list] of alerts) {
        const a = list.find((x) => x.id === alertId)
        if (!a) continue
        if (a.kind === 'esperando') {
          // 👍 = precisa responder mesmo; o 👎 do "esperando" é setNeedsReply(jid, false, motivo)
          if (verdict === 'down') throw new Error(codedMessage('esperando_down', 'use "Não precisa responder" para o alerta "esperando"'))
          if (lastOf(find(jid)!).fromMe) {
            alerts.set(jid, list.filter((x) => x.id !== alertId))
            contactListeners.forEach((l) => l())
            return { note: ANSWERED_NOTE }
          }
          const app = decisionOf(find(jid)!)
          saveReplyFeedback(jid, { verdict: 'reply_needed', appNeeds: app && app.by !== 'user' ? app.needed : null, reasonCode: null, alertId })
          replies.set(jid, { msgId: lastOf(find(jid)!).id, decision: { needed: true, by: 'user', reason: null } })
          a.rating = 'up'
          contactListeners.forEach((l) => l())
          emitState()
          return { note: null }
        }
        const prev = feedback.findIndex((f) => f.alertId === alertId)
        if (prev >= 0) feedback.splice(prev, 1)
        const correctKind = verdict === 'down' && reason?.code === 'tipo_errado' ? (reason.correctKind ?? null) : null
        feedback.push({ alertId, jid, kind: a.kind, verdict, reasonCode: reason?.code ?? null, correctKind, createdAt: Date.now() })
        if (verdict === 'up') a.rating = 'up'
        else {
          const rest = list.filter((x) => x.id !== alertId)
          resolve({ ...a, rating: 'down' }, 'manual')
          if (correctKind && !rest.some((x) => x.kind === correctKind)) {
            rest.push({ id: ++alertSeq, jid, kind: correctKind, detail: reason?.text?.trim() || 'Marcado por você', msgId: a.msgId, createdAt: Date.now(), source: 'user', rating: null })
          }
          alerts.set(jid, rest)
        }
        contactListeners.forEach((l) => l())
        emitState()
        return { note: null }
      }
      // v0.12.2: alerta que a tela ainda mostrava, mas já foi resolvido
      return { note: ALERT_GONE_NOTE }
    },
    reportMissedAlert: async (jid, kind, msgId, text) => {
      record('reportMissedAlert', [jid, kind, msgId, text], undefined)
      feedback.push({ jid, kind, verdict: 'missed', reasonCode: null, correctKind: null, createdAt: Date.now() })
      const list = alerts.get(jid) ?? []
      if (!list.some((a) => a.kind === kind)) {
        alerts.set(jid, [...list, { id: ++alertSeq, jid, kind, detail: text?.trim() || 'Marcado por você', msgId: msgId ?? null, createdAt: Date.now(), source: 'user', rating: null }])
      }
      contactListeners.forEach((l) => l())
      emitState()
      return { note: null }
    },
    setNeedsReply: async (jid, needed, reason) => {
      record('setNeedsReply', [jid, needed, reason], undefined)
      const c = find(jid)
      if (!needed && !reason) throw new Error(codedMessage('no_reason', 'falta o motivo'))
      if (!c || !lastOf(c)) throw new Error(codedMessage('not_waiting', 'a conversa não está esperando resposta'))
      if (lastOf(c).fromMe) {
        alerts.set(jid, (alerts.get(jid) ?? []).filter((a) => a.kind !== 'esperando'))
        contactListeners.forEach((l) => l())
        return { note: ANSWERED_NOTE }
      }
      const app = decisionOf(c)
      const appNeeds = app && app.by !== 'user' ? app.needed : null
      const waiting = (alerts.get(jid) ?? []).find((a) => a.kind === 'esperando')
      saveReplyFeedback(jid, {
        verdict: needed ? 'reply_needed' : 'reply_not_needed',
        appNeeds,
        reasonCode: needed ? null : reason!.code,
        ...(waiting && !needed ? { alertId: waiting.id } : {})
      })
      replies.set(jid, { msgId: lastOf(c).id, decision: { needed, by: 'user', reason: null } })
      if (!needed) alerts.set(jid, (alerts.get(jid) ?? []).filter((a) => a.kind !== 'esperando'))
      contactListeners.forEach((l) => l())
      emitState()
      return { note: null }
    },
    confirmNoReply: async (jid) => {
      record('confirmNoReply', [jid], undefined)
      const c = find(jid)
      if (c && lastOf(c)?.fromMe) return { note: ANSWERED_NOTE }
      const app = c ? decisionOf(c) : null
      if (c && app?.by === 'user' && !app.needed) return { note: null }
      if (!c || !app || app.by === 'user' || app.needed) throw new Error(codedMessage('reply_changed', 'o SagaZap não decidiu que esta conversa dispensa resposta'))
      saveReplyFeedback(jid, { verdict: 'reply_ok', appNeeds: false, reasonCode: null })
      replies.set(jid, { msgId: lastOf(c).id, decision: { needed: false, by: 'user', reason: null } })
      contactListeners.forEach((l) => l())
      emitState()
      return { note: null }
    },
    alertQuality: async () => {
      const since = Date.now() - 30 * 86_400_000
      const recent = feedback.filter((f) => f.createdAt >= since)
      const replyRecent = replyFeedback.filter((f) => f.createdAt >= since)
      const right = replyRecent.filter((f) =>
        f.verdict === 'reply_ok' ? true : f.verdict === 'reply_needed' ? f.appNeeds !== false : f.appNeeds === false
      ).length
      const n = (k: AlertKind, v: string) => recent.filter((f) => f.kind === k && f.verdict === v).length
      return {
        since,
        days: 30,
        kinds: AI_ALERT_KINDS.map((kind) => {
          const up = n(kind, 'up')
          const down = n(kind, 'down')
          return { kind, up, down, missed: n(kind, 'missed'), correctRate: up + down ? up / (up + down) : null }
        }),
        reply: {
          removed: replyRecent.filter((f) => f.verdict === 'reply_not_needed').length,
          restored: replyRecent.filter((f) => f.verdict === 'reply_needed' && f.appNeeds === false).length,
          confirmed: replyRecent.filter((f) => f.verdict === 'reply_ok' || (f.verdict === 'reply_needed' && f.appNeeds !== false)).length,
          correctRate: replyRecent.length ? right / replyRecent.length : null
        }
      }
    },
    exportAlertFeedback: async (o) => {
      record('exportAlertFeedback', [o], undefined)
      const rows = feedback.length + replyFeedback.length
      if (rows === 0) return { status: 'empty' }
      return exportOutcome === 'canceled' ? { status: 'canceled' } : { status: 'saved', rows }
    },
    getAnalysis: async (jid, o) => {
      record('getAnalysis', [jid, o], undefined)
      const c = find(jid)
      // v0.3.1: abrir uma conversa que não precisa de resposta não gera nada (só mostra o que já foi gerado para ela)
      if (o?.onlyIfNeeded && c && !needsReplyOf(c) && generatedFor.get(jid) !== lastOf(c)?.id) {
        return { ok: false, code: 'not_needed', message: 'Esta conversa não precisa de resposta agora.', provider: state.provider }
      }
      return analysisFor(jid, false)
    },
    regenerate: (jid) => analysisFor(jid, true),

    saveReply: async (input) => {
      const id = ++replyId
      if (input.chosenIndex !== undefined) chosen.set(input.jid, { index: input.chosenIndex, replyId: id })
      return record('saveReply', [input], id)
    },
    copyToClipboard: async (text) => {
      record('copyToClipboard', [text], undefined)
      try {
        await navigator.clipboard?.writeText(text)
      } catch {
        // sem permissão na pré-visualização: ignora
      }
    },

    prepareSend: async (input) => {
      record('prepareSend', [input], undefined)
      const text = input.text.trim()
      const forced = input.forced === true
      const kind: 'reply' | 'avulsa' = input.kind === 'avulsa' ? 'avulsa' : 'reply'
      const code = sendRefusal(input.jid, text)
      if (code) return { ok: false, code, message: SEND_REFUSAL_TEXT[code] }
      const c = find(input.jid)!
      // a mensagem avulsa nunca cita
      const q = kind === 'reply' && c.isGroup && settings.sendQuoteInGroups ? quoteOf(c) : null
      const body = q ? (q.text ?? q.transcript ?? '[áudio]') : ''
      const draft = {
        jid: input.jid,
        text,
        kind,
        recipient: { name: displayName(c), phone: c.isGroup ? null : formatDemoPhone(c.jid), isGroup: c.isGroup },
        quote: q ? { senderName: q.senderName ?? 'Participante', text: body.length > 140 ? `${body.slice(0, 139)}…` : body } : null,
        options: sendOptionsNow()
      }
      const outside = outsideHoursNow()
      if (outside && !forced) {
        return { ok: false, code: 'outside_hours', message: outsideHoursText(outside), nextAllowedAt: outside.nextAllowedAt, hours: outside, draft }
      }
      const token = `00000000-0000-4000-9000-${String(++tokenSeq).padStart(12, '0')}`
      const expiresAt = Date.now() + SEND_LIMITS.tokenTtlMs
      sendTokens.set(token, { jid: input.jid, text, expiresAt, forced, kind })
      return { ok: true, preview: { token, expiresAt, ...draft, forced, outsideHours: outside } }
    },
    sendReply: async (input) => {
      record('sendReply', [input], undefined)
      const t = sendTokens.get(input.token)
      sendTokens.delete(input.token)
      const text = input.text.trim()
      if (!t || t.expiresAt <= Date.now() || t.jid !== input.jid || t.text !== text || t.kind !== 'reply') return { ok: false, code: 'not_confirmed', message: NOT_CONFIRMED_TEXT }
      const code = sendRefusal(input.jid, text)
      if (code) return { ok: false, code, message: SEND_REFUSAL_TEXT[code] }
      const outside = outsideHoursNow()
      if (outside && !t.forced) return { ok: false, code: 'outside_hours', message: outsideHoursText(outside) }
      const rid = input.replyId ?? (await api.saveReply({ jid: input.jid, originalSuggestion: input.originalSuggestion ?? null, finalText: text, analysisLastMsgId: input.analysisLastMsgId, chosenIndex: input.chosenIndex }))
      const list = sends.get(input.jid) ?? []
      const same = list.find((x) => x.kind === 'reply' && x.replyId === rid && x.text === text)
      return queueFakeSend(input.jid, text, same, { kind: 'reply', replyId: rid })
    },
    sendAvulsa: async (input) => {
      record('sendAvulsa', [input], undefined)
      const t = sendTokens.get(input.token)
      sendTokens.delete(input.token)
      const text = input.text.trim()
      if (!t || t.expiresAt <= Date.now() || t.jid !== input.jid || t.text !== text || t.kind !== 'avulsa') return { ok: false, code: 'not_confirmed', message: NOT_CONFIRMED_TEXT }
      const code = sendRefusal(input.jid, text)
      if (code) return { ok: false, code, message: SEND_REFUSAL_TEXT[code] }
      const outside = outsideHoursNow()
      if (outside && !t.forced) return { ok: false, code: 'outside_hours', message: outsideHoursText(outside) }
      // v0.7.0: o rascunho de um follow-up tem o id dele; o mesmo follow-up nunca sai duas vezes
      const fu = followups.find((x) => x.id === input.draftId)
      if (fu && (fu.jid !== input.jid || fu.status !== 'waiting')) {
        return fu.status === 'sending' ? { ok: false, code: 'in_flight', message: SEND_REFUSAL_TEXT.in_flight } : { ok: false, code: 'followup_done', message: SEND_REFUSAL_TEXT.followup_done }
      }
      if (fu && [...text].length > FOLLOWUP_LIMITS.textChars) return { ok: false, code: 'too_long', message: SEND_REFUSAL_TEXT.too_long }
      // nada na memória: a avulsa não passa pelo saveReply; o mesmo rascunho com o mesmo texto é o mesmo envio
      const key = `${input.draftId}:${text}`
      const same = (sends.get(input.jid) ?? []).find((x) => x.kind === 'avulsa' && avulsaKeys.get(x.id) === key)
      const r = queueFakeSend(input.jid, text, same, { kind: 'avulsa', replyId: null })
      if (r.ok) avulsaKeys.set(r.send.id, key)
      if (r.ok && fu) {
        Object.assign(fu, { status: 'sending', sendId: r.send.id, sendError: null })
        notifyFollowups()
      }
      return r
    },
    cancelSend: async (id) => {
      record('cancelSend', [id], undefined)
      const sv = findSend(id)
      if (!sv || sv.status !== 'queued') return false
      patchSend(id, { status: 'canceled', etaAt: null })
      return true
    },
    listSends: async (jid) => (sends.get(jid) ?? []).map((x) => ({ ...x })),
    checkSend: async (id) => {
      record('checkSend', [id], undefined)
      const sv = findSend(id)
      return sv ? { ...sv } : null
    },

    renameContact: async (jid, name) => {
      if (name) names.set(jid, name)
      else names.delete(jid)
      contactListeners.forEach((l) => l())
    },
    setNotes: async (jid, text) => {
      notes.set(jid, text)
      contactListeners.forEach((l) => l())
    },

    pauseAll: async () => {
      state.paused = true
      emitState()
    },
    resumeAll: async () => {
      state.paused = false
      state.diskLow = false
      emitState()
    },
    manualReconnect: async () => {
      record('manualReconnect', [], undefined)
      state.conn = 'connecting'
      state.qr = null
      emitState()
    },
    downloadUpdate: async () => {
      if (state.update.status !== 'available') return
      state.update = { status: 'ready', version: state.update.version }
      emitState()
    },
    installUpdate: async () => {
      record('installUpdate', [], undefined)
    },
    checkForUpdates: async () => {
      record('checkForUpdates', [], undefined)
      const at = Date.now()
      const v = state.update.status !== 'none' ? state.update.version : null
      state.updateCheck = {
        ...state.updateCheck,
        checking: false,
        lastCheckAt: at,
        lastResult: v ? 'available' : 'up_to_date',
        latestVersion: v ?? state.updateCheck.currentVersion,
        lastError: null
      }
      emitState()
      return { ...state.updateCheck }
    },
    refreshMessages: async () => {
      const now = Date.now()
      if (state.sync?.refreshAvailableAt && state.sync.refreshAvailableAt > now) return { ok: false, reason: 'too_soon', message: SYNC_TEXT.tooSoon }
      const prev = state.sync ?? { state: 'offline', upToDateAt: null, lastMessageAt: null, refreshAvailableAt: null }
      state.conn = 'open'
      state.retryAt = null
      state.sync = { ...prev, state: 'catching_up', refreshAvailableAt: now + SYNC_LIMITS.refreshEveryMs }
      emitState()
      setTimeout(() => {
        state.sync = { ...state.sync!, state: 'live', upToDateAt: Date.now(), lastMessageAt: Date.now() }
        emitState()
      }, 2500)
      return { ok: true }
    },
    retryFailedJobs: async () => {
      const n = state.queue.failed
      state.queue = { ...state.queue, failed: 0 }
      state.failedAudios = 0
      emitState()
      return n
    },
    dismissFailedAudios: async () => {
      record('dismissFailedAudios', [], state.failedAudios ?? 0)
      const n = state.failedAudios ?? 0
      state.queue = { ...state.queue, failed: 0 }
      state.failedAudios = 0
      emitState()
      return n
    },

    getSettings: async () => ({ ...settings, keys: { ...settings.keys } }),
    saveSettings: async (patch) => {
      record('saveSettings', [patch], undefined)
      for (const [k, v] of Object.entries(patch)) {
        if (k.endsWith('Key')) settings.keys[k.replace('Key', '') as keyof SettingsView['keys']] = !!v
        else (settings as unknown as Record<string, unknown>)[k] = v
      }
      if (patch.sendSchedule !== undefined || patch.directSend !== undefined || patch.sendBreaks !== undefined) emitState()
      if (patch.autoFollowupsPerDay !== undefined) copiloto.autoFollowupsPerDay = patch.autoFollowupsPerDay
      return { ok: true, settings: { ...settings, keys: { ...settings.keys } } }
    },
    testKey: async (_kind, key) => key.trim().length >= 8,
    recentEvents: async (limit): Promise<RecentEvent[]> =>
      [
        { id: 3, ts: now - 5 * 60_000, kind: 'transcribe_failed', detail: 'o áudio J2 não pôde ser transcrito (3 tentativas)' },
        { id: 2, ts: now - 50 * 60_000, kind: 'reconnect', detail: 'WhatsApp reconectado' },
        { id: 1, ts: now - 26 * 3_600_000, kind: 'import_done', detail: '5 conversas importadas' }
      ].slice(0, limit),
    copyDiagnostics: async () => record('copyDiagnostics', [], 42),
    openLogsFolder: async () => record('openLogsFolder', [], undefined),
    audioUrl: async (id) => `saga-media://audio/${id}`,
    kbList: () => kb.kbList(),
    kbImport: async (kind) => record('kbImport', [kind], await kb.kbImport(kind)),
    kbAddFile: async () => record('kbAddFile', [], await kb.kbAddFile()),
    kbAddText: async (title, text) => record('kbAddText', [title, text], await kb.kbAddText(title, text)),
    kbUpdateFile: async (id, patch) => record('kbUpdateFile', [id, patch], await kb.kbUpdateFile(id, patch)),
    kbSetPackageEnabled: async (id, enabled) => record('kbSetPackageEnabled', [id, enabled], await kb.kbSetPackageEnabled(id, enabled)),
    kbRemovePackage: async (id) => record('kbRemovePackage', [id], await kb.kbRemovePackage(id)),
    kbGetChunk: (id) => kb.kbGetChunk(id),
    searchMessages: async (query, filters) => {
      const { ranked: _, ...r } = searchDemo(query, filters)
      return record('searchMessages', [query, filters], r)
    },
    backupStatus: async () => structuredClone(backup),
    exportBackup: async (o) => {
      record('exportBackup', [o], undefined)
      if (exportOutcome === 'canceled') return { status: 'canceled' }
      backup.lastAt = Date.now()
      return { status: 'saved', counts: backupCounts(o.includeMessages), bytes: o.includeMessages ? 2_400_000 : 380_000, encrypted: !!o.password }
    },
    restoreOpen: async () => {
      record('restoreOpen', [], undefined)
      if (exportOutcome === 'canceled') return { status: 'canceled' }
      const token = `00000000-0000-4000-8000-${String(++backupSeq).padStart(12, '0')}`
      opened.set(token, { encrypted: true, unlocked: false })
      return { status: 'needs_password', token, createdAt: now - 2 * 86_400_000 }
    },
    restoreUnlock: async (token, password) => {
      const o = opened.get(token)
      if (!o) return { status: 'error', code: 'expired', message: 'Escolha o arquivo da cópia de novo.' }
      if (password !== 'senha123') return { status: 'error', code: 'wrong_password', message: 'Senha incorreta. Confira e tente de novo.' }
      o.unlocked = true
      return { status: 'preview', token, preview: { createdAt: now - 2 * 86_400_000, appVersion: '0.3.1', encrypted: true, counts: backupCounts(false) } }
    },
    restoreApply: async (token, mode) => {
      record('restoreApply', [token, mode], undefined)
      const o = opened.get(token)
      if (!o || (o.encrypted && !o.unlocked)) return { status: 'error', code: 'expired', message: 'Escolha o arquivo da cópia de novo.' }
      opened.delete(token)
      const c = backupCounts(false)
      return { status: 'restored', mode, counts: mode === 'merge' ? { ...c, approvedReplies: 12, alertFeedback: 4, replyFeedback: 2, kbFiles: 3 } : c, uiPrefs: {} }
    },
    chooseBackupFolder: async () => {
      record('chooseBackupFolder', [], undefined)
      backup.auto.folder = 'C:\\Users\\Mentor\\OneDrive\\SagaZap'
      return structuredClone(backup)
    },
    setAutoBackup: async (patch) => {
      record('setAutoBackup', [patch], undefined)
      if (patch.enabled !== undefined) backup.auto.enabled = patch.enabled
      if (patch.password !== undefined) backup.auto.hasPassword = !!patch.password
      return structuredClone(backup)
    },
    copilotoStatus: async () => ({ ...copiloto, excludedGroups: copiloto.excludedGroups.map((g) => ({ ...g })), membership: structuredClone(copiloto.membership), team: teamView() }),
    copilotoSave: async (patch) => {
      record('copilotoSave', [patch], undefined)
      if (patch.url !== undefined) {
        const url = patch.url.trim()
        if (url && !isCopilotoUrl(url)) return { ok: false, message: COPILOTO_TEXT.invalidUrl }
        copiloto.url = url || null
      }
      if (patch.enabled === true && !copiloto.enabled) {
        if (!copiloto.url || !copiloto.hasCode) return { ok: false, message: COPILOTO_TEXT.needsSetup }
        Object.assign(copiloto, { enabled: true, rosterSize: 24, rosterAt: now, chats: 5, pending: 37, lastSentAt: now - 60_000 })
      } else if (patch.enabled === false) Object.assign(copiloto, { enabled: false, pending: 0, chats: 0, lastError: null, lastErrorAt: null })
      if (patch.autoFollowups !== undefined) copiloto.autoFollowups = patch.autoFollowups
      // v0.15.2: "Sim" (ou o botão das Configurações): as mensagens do Copiloto que esperavam entram no envio automático
      if (patch.adoptWaitingFollowups === true && copiloto.autoFollowups) for (const f of followups) if (f.status === 'waiting') autoMarked.add(f.id)
      if (patch.adoptWaitingFollowups !== undefined && state.followupsAdoptPrompt) {
        state.followupsAdoptPrompt = 0
        emitState()
      }
      if (patch.autoCampaigns !== undefined) copiloto.autoCampaigns = patch.autoCampaigns
      if (patch.autoCampaigns === true) {
        if (patch.adoptWaitingCampaigns) adoptedCampaigns = true
        copiloto.campaignsAdoptable = 0
      }
      if (patch.releaseCampaignBrake) {
        copiloto.campaignBrake = null
        state.campaignBrake = null
        emitState()
      }
      if (patch.excludeGroup) {
        const { jid, excluded } = patch.excludeGroup
        copiloto.excludedGroups = copiloto.excludedGroups.filter((g) => g.jid !== jid)
        if (excluded) copiloto.excludedGroups.push({ jid, name: membershipGroups.find((g) => g.jid === jid)?.name ?? 'Grupo sem nome' })
      }
      if (patch.teamGroup) {
        const { key, jid } = patch.teamGroup
        const t = copiloto.team?.slots.find((x) => x.key === key)
        if (t) Object.assign(t, { jid, name: jid ? (membershipGroups.find((g) => g.jid === jid)?.name ?? null) : null })
      }
      if (patch.followupTest !== undefined) copiloto.followupTestUntil = patch.followupTest ? Date.now() + CONVO_TEST.durationMs : null
      applyAuto()
      applyCampaignAuto()
      notifyFollowups()
      return { ok: true, status: { ...copiloto, team: teamView() } }
    },
    copilotoRepairGroups: async () => {
      record('copilotoRepairGroups', [], undefined)
      if (!copiloto.enabled) return { ok: false, message: COPILOTO_TEXT.repairOff }
      copiloto.groupRepair = { at: Date.now(), groups: 4, messages: 212, empty: 1 }
      copiloto.senderRepair = { at: Date.now(), messages: 180, unresolved: 3 }
      copiloto.pending += 212
      return { ok: true, status: { ...copiloto } }
    },
    copilotoFetchGroupHistory: async () => {
      record('copilotoFetchGroupHistory', [], undefined)
      if (!copiloto.enabled) return { ok: false, message: COPILOTO_TEXT.historyOff }
      copiloto.historyFetch = { state: 'running', startedAt: Date.now(), finishedAt: null, groups: 4, done: 1, requests: 3, received: 120, noAnchor: 1, capped: false }
      return { ok: true, status: { ...copiloto } }
    },
    copilotoHistoryImport: async (action) => {
      record('copilotoHistoryImport', [action], undefined)
      const h = copiloto.historyImport!
      if (action === 'pause') {
        if (h.state === 'running') copiloto.historyImport = { ...h, state: 'paused', pausedBy: 'user', phase: null, wait: null }
        return { ok: true, status: structuredClone(copiloto) }
      }
      if (!copiloto.enabled) return { ok: false, message: HISTORY_IMPORT_TEXT.off }
      const local = action.endsWith('_local')
      if (action === 'resume' || action === 'resume_local') {
        if (h.state === 'paused') copiloto.historyImport = { ...h, state: 'running', pausedBy: null, phase: 'send', localOnly: local }
      } else if (action === 'restart' || action === 'restart_local' || h.state === 'idle') {
        const cutoff = new Date(now)
        cutoff.setMonth(cutoff.getMonth() - 12)
        copiloto.historyImport = { state: 'running', pausedBy: null, wait: null, phase: local ? 'send' : 'phone', startedAt: Date.now(), finishedAt: null, cutoff: cutoff.getTime(), total: 242, done: 0, messages: 0, oldestTs: null, localOnly: local }
      }
      return { ok: true, status: structuredClone(copiloto) }
    },
    copilotoMembershipGroups: async () => membershipGroups.map((g) => ({ ...g })),
    copilotoSetMembershipGroup: async (key, jid) => {
      record('copilotoSetMembershipGroup', [key, jid], undefined)
      const s = copiloto.membership.slots.find((x) => x.key === key)
      if (s && s.jid !== jid) Object.assign(s, { jid, name: membershipGroups.find((g) => g.jid === jid)?.name ?? null, last: null })
      return structuredClone(copiloto.membership)
    },
    copilotoCheckMembership: async () => {
      record('copilotoCheckMembership', [], undefined)
      if (!copiloto.enabled) return { ok: false, message: MEMBERSHIP_TEXT.off }
      if (!copiloto.membership.slots.some((s) => s.jid)) return { ok: false, message: MEMBERSHIP_TEXT.none }
      const t = Date.now()
      if (copiloto.membership.manualAvailableAt && copiloto.membership.manualAvailableAt > t) {
        return { ok: false, message: MEMBERSHIP_TEXT.wait(Math.ceil((copiloto.membership.manualAvailableAt - t) / 60_000)) }
      }
      copiloto.membership.manualAvailableAt = t + MEMBERSHIP_LIMITS.manualEveryMs
      return { ok: true, view: structuredClone(copiloto.membership) }
    },
    copilotoGenerateCode: async () => {
      record('copilotoGenerateCode', [], undefined)
      copiloto.hasCode = true
      copiloto.authFailed = false
      return { ok: true, code: 'demo-codigo-de-exemplo-nao-e-real-0000000000' }
    },
    listConvos: async () => convos.map((c) => ({ ...c, draft: c.draft ? { ...c.draft } : null })),
    convoAction: async (id, a) => {
      record('convoAction', [id, a], undefined)
      const c = convos.find((x) => x.id === id)
      if (!c) return { ok: false, message: 'Follow-up não encontrado.' }
      if (a.kind === 'send' && c.draft) Object.assign(c.draft, { text: a.text, state: 'approved', forced: a.forced === true })
      else if (a.kind === 'cancel_send' && c.draft) c.draft.state = 'ready'
      else if (a.kind === 'skip') Object.assign(c, { draft: null, nextAttempt: (c.nextAttempt ?? 1) + 1 })
      else if (a.kind === 'decline') c.status = 'declined'
      else if (a.kind === 'scheduled') c.status = 'scheduled'
      else if (a.kind === 'dismiss_needs_you') c.needsYou = null
      else if (a.kind === 'dismiss_suggestion') Object.assign(c, { suggestScheduled: false, suggestItems: [] })
      else if (a.kind === 'item') c.itemsDone = a.done ? [...new Set([...c.itemsDone, a.item])] : c.itemsDone.filter((x) => x !== a.item)
      notifyFollowups()
      return { ok: true, convo: { ...c } }
    },
    listCampaigns: async () => campaigns.map((c) => ({ ...c })),
    campaignAction: async (id, a) => {
      record('campaignAction', [id, a], undefined)
      const c = campaigns.find((x) => x.id === id)
      if (!c) return { ok: false, message: 'Campanha não encontrada.' }
      if (a.kind === 'send' && c.status === 'waiting') {
        const at = Math.max(Date.now(), c.sendAfter) + 5 * 60_000
        Object.assign(c, { status: 'approved', finalText: a.text, plannedAt: at })
        copiloto.campaigns = { queued: 1, nextAt: at }
      } else if (a.kind === 'cancel_send' && c.status === 'approved') {
        Object.assign(c, { status: 'waiting', plannedAt: null })
        copiloto.campaigns = { queued: 1, nextAt: null }
      } else if (a.kind === 'decline') {
        Object.assign(c, { status: 'declined', reason: 'recusado_pelo_mentor', plannedAt: null, auto: null })
        copiloto.campaigns = { queued: 0, nextAt: null }
      } else return { ok: false, message: 'Esta campanha já foi enviada ou encerrada.' }
      notifyFollowups()
      return { ok: true, campaign: { ...c } }
    },
    listFollowups: async () => followups.filter((f) => f.status !== 'declined' && f.status !== 'cancelled').map((f) => ({ ...f })),
    followupOpen: async (id) => {
      record('followupOpen', [id], undefined)
      const f = followups.find((x) => x.id === id)
      if (!f) return { ok: false, code: 'not_found', message: FOLLOWUP_TEXT.notFound }
      if (f.status !== 'waiting') return { ok: false, code: 'done', message: FOLLOWUP_TEXT.done }
      if (!settings.directSend) return { ok: false, code: 'disabled', message: SEND_REFUSAL_TEXT.disabled }
      if (sendRefusal(f.jid, f.text) === 'no_recent_contact') {
        Object.assign(f, { status: 'failed', reason: FOLLOWUP_REASON.outside30 })
        notifyFollowups()
        return { ok: false, code: 'fora_30_dias', message: FOLLOWUP_TEXT.outside30 }
      }
      return { ok: true, followup: { ...f } }
    },
    followupSendNow: async (id) => {
      record('followupSendNow', [id], undefined)
      const f = followups.find((x) => x.id === id)
      if (!f || f.status !== 'waiting' || !f.auto || f.auto.state !== 'scheduled') return false
      autoMarked.delete(f.id)
      f.auto = null
      notifyFollowups()
      return true
    },
    followupDecline: async (id, reason) => {
      record('followupDecline', [id, reason], undefined)
      const f = followups.find((x) => x.id === id)
      if (!f || f.status !== 'waiting') return false
      Object.assign(f, { status: 'declined', reason: reason?.trim() ? reason.trim().slice(0, FOLLOWUP_LIMITS.reasonChars) : FOLLOWUP_REASON.declined, auto: null })
      notifyFollowups()
      return true
    },
    copilotoTest: async () => {
      record('copilotoTest', [], undefined)
      if (!copiloto.url || !copiloto.hasCode) return { ok: false, message: COPILOTO_TEXT.needsSetup }
      Object.assign(copiloto, { rosterSize: 24, rosterAt: now, authFailed: false })
      return { ok: true, phones: 24, chats: 5 }
    },
    summarizeSearch: async (query, filters) => {
      record('summarizeSearch', [query, filters], undefined)
      const r = searchDemo(query, filters)
      if (!r.ranked.length) return { ok: false, code: 'no_results', message: 'Nenhuma mensagem encontrada para resumir.' }
      if (opts.aiDelayMs) await wait(opts.aiDelayMs)
      const refs = r.groups.slice(0, 3).map((g) => ({ jid: g.jid, name: g.name }))
      const names = refs.map((x) => x.name)
      const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}` : names[0]
      return {
        ok: true,
        answer: `O assunto apareceu em ${list}. Em resumo: pedem ajuda para definir o preço do serviço sem perder clientes — vale levar o tema para a próxima aula.`,
        refs,
        used: Math.min(r.ranked.length, SEARCH_LIMITS.summarySnippets)
      }
    }
  }

  return {
    api,
    calls,
    setState(patch) {
      Object.assign(state, patch)
      emitState()
    },
    setExportOutcome(o) {
      exportOutcome = o
    },
    setSend(id, patch) {
      patchSend(id, patch)
    },
    lastSend() {
      const all = [...sends.values()].flat().sort((a, b) => b.id - a.id)
      return all[0] ? { ...all[0] } : null
    }
  }
}

/** `5547999998888@s.whatsapp.net` → `+55 47 99999-8888` (como no app) */
function formatDemoPhone(jid: string): string {
  const digits = jid.split('@')[0].replace(/\D/g, '')
  const m = /^55(\d{2})(\d{4,5})(\d{4})$/.exec(digits)
  return m ? `+55 ${m[1]} ${m[2]}-${m[3]}` : `+${digits}`
}

declare global {
  interface Window {
    __sagaFake?: FakeControl
  }
}

/**
 * Instala o falso em `window.saga`. Na pré-visualização, `?state={"conn":"waiting_retry"}` mexe no estado inicial,
 * `?setup=1` mostra o assistente com um QR Code, `?qr=1` mostra o QR na tela principal (vincular de novo) e
 * `?theme=dark|light|system` escolhe o tema salvo e `?hours=outside` põe o relógio do horário de envio fora dele.
 * `?auto=1` (v0.8.0) liga o envio automático dos follow-ups do Copiloto (o da conversa individual aparece agendado).
 * `?old=1` (v0.9.0) põe histórico antigo (com um áudio para "Transcrever") e o Copiloto ligado com pesquisas.
 * `?import=running|paused|server|done` (v0.19.0) mostra o "Importar histórico (12 meses)" importando, pausado, recusado
 * pelo Copiloto ou terminado (com o resumo).
 * `?campaign=1` (v0.14.0) põe uma campanha no privado esperando o "Enviar" na primeira conversa individual.
 * `?campaign=auto` (v0.15.0) a mesma campanha com o envio automático ligado; `?campaign=brake`, pausada pelo freio.
 * `?convo=draft|needs` (v0.10.0) põe um follow-up de sumido no grupo de exemplo (rascunho da tentativa 2, ou "Precisa de você").
 */
export async function installFakeSaga(): Promise<void> {
  const params = new URLSearchParams(location.search)
  let patch: Partial<AppState> = {}
  try {
    patch = JSON.parse(params.get('state') ?? '{}')
  } catch {
    // ignora estado inválido na URL
  }
  if (params.get('setup') || params.get('qr')) {
    const QRCode = (await import('qrcode')).default
    const qr = await QRCode.toDataURL('saga-demo-qr-nao-e-um-codigo-real', { margin: 1, width: 240 })
    patch = { setupDone: !params.get('setup'), conn: 'needs_qr', qr, ...patch }
  }
  if (patch.conn === 'waiting_retry' && patch.retryAt === undefined) patch.retryAt = Date.now() + 2 * 60_000
  const t = params.get('theme')
  const theme = t === 'light' || t === 'dark' || t === 'system' ? t : undefined
  const ctl = createFakeSaga({ state: patch, aiDelayMs: 600, theme, outsideHours: params.get('hours') === 'outside', followups: params.get('followups') !== '0', autoFollowups: params.get('auto') === '1', oldHistory: params.get('old') === '1', membership: params.get('membership') === '1', excluded: params.get('excluded') === '1', sendBreak: params.get('break') === '1', ...(params.get('sync') === 'offline' || params.get('sync') === 'catching' ? { sync: params.get('sync') as 'offline' | 'catching' } : {}), ...(params.get('perday') ? { autoPerDay: Number(params.get('perday')) } : {}), ...(['running', 'paused', 'server', 'done'].includes(params.get('import') ?? '') ? { historyImport: params.get('import') as 'running' | 'paused' | 'server' | 'done' } : {}), campaign: params.get('campaign') === 'auto' || params.get('campaign') === 'brake' ? (params.get('campaign') as 'auto' | 'brake') : params.get('campaign') === '1', ...(params.get('convo') === 'draft' || params.get('convo') === 'needs' ? { convo: params.get('convo') as 'draft' | 'needs' } : {}) })
  window.saga = ctl.api
  window.__sagaFake = ctl
}
