/**
 * Campanha no privado (v0.14.0, Adendo v2.2; o dono do Copiloto chama de "v1.5"). A equipe manda uma mensagem pronta
 * para a conversa INDIVIDUAL de um mentorado (ex.: um convite para uma reunião); o mentor confirma (ou edita) e recusa
 * no cartão "Campanha — mensagem pronta". v0.15.0: com as duas chaves (`send_mode: "auto"` no item E a opção "Enviar
 * campanhas automaticamente" ligada), sai sozinha pelo mesmo ritmo, ver `campaignAuto.ts`; senão, nada sai sozinho.
 *
 * - **Conversa.** A individual cujo telefone (as duas formas do 9º dígito, também por @lid com telefone conhecido) bate
 *   com `phone_hashes`. Não achou → `failed` `conversa_nao_encontrada`; achou sem nenhuma mensagem guardada (nem dele
 *   nem do mentor) → `failed` `sem_historico`. Nunca começa uma conversa nova.
 * - **Sem a regra dos 30 dias** (a conversa pode estar parada há meses), só para o envio desta campanha, numa conversa
 *   individual daqui com histórico. Todas as outras travas do envio continuam (nunca duas vezes, desconhecido nunca
 *   reenviado, "digitando…", marcar como lida, ritmo e tetos por hora/dia do WhatsApp, conexão estável, "Pausar tudo").
 *   O horário de envio do app é trocado pela janela das campanhas (conferida também no "digitando…" e logo antes de
 *   enviar).
 * - **Ritmo próprio (contra bloqueio).** Nunca antes de `send_after`. No máximo 1 envio de campanha a cada 5 min (no
 *   computador todo), só das 08:00 às 20:00 de Brasília (fuso fixo, independente do horário de envio do app); depois das
 *   20:00, o dia seguinte às 08:00 + 1..10 min. "Enviar" escolhe o horário na hora (a fila de campanhas confirmadas é
 *   respeitada) e o cartão mostra "sai às HH:MM". Teto do WhatsApp, fila ocupada ou conexão fora: espera.
 * - **Depois do envio.** Resposta = mensagem da pessoa na conversa depois do envio. A cada resposta nova (depois de 1 min
 *   de silêncio), a IA diz se topou/recusou/não dá para saber e resume (sem IA: `unclear`, sem resumo) → `responded`,
 *   de novo a cada resposta nova (até 30 dias depois do envio). Nunca escreve resposta (sem diretrizes, a conversa fica
 *   com o mentor, no "Para responder" de sempre). `end_day` dias sem resposta → `no_reply`.
 * - **Parada pela equipe** (`stopped`/`cancelled_ids`, ou relatório `cancelled`): não sai; o cartão fecha.
 * - Registro: só contagens e estados. Nunca o texto, nomes ou números.
 */
import type { Clock } from '../clock'
import type { MessageRow, Repo } from '../db/repo'
import { windowJson, type CampaignRow, type CampaignSlotRef } from '../db/campaignRepo'
import type { PendingCampaign, SendWindow } from './followups'
import { findSentEcho } from '../send/logic'
import { SEND_ACTIVE } from '../../shared/send'
import { OUTSIDE_HOURS_REASON } from '../../shared/sendHours'
import {
  CAMPAIGN_FINAL,
  CAMPAIGN_LIMITS,
  CAMPAIGN_WINDOW,
  CAMPAIGN_REASON,
  CAMPAIGN_UNSENT,
  type CampaignAction,
  type CampaignActionResult,
  type CampaignOutcome,
  type CampaignStatus,
  type CampaignView
} from '../../shared/copiloto'

const DAY = 86_400_000
/** enviado sem o eco: espera ele até 2 min para a hora do envio (como no avulso) */
const ECHO_WAIT_MS = 2 * 60_000
/** os envios já postos na fila que contam para o limite e o espaçamento (o dia de hoje e a véspera) */
const REF_SINCE_MS = 2 * DAY
const CONTENT_KINDS: ReadonlySet<MessageRow['kind']> = new Set(['text', 'audio', 'other'])

// --- horário de Brasília (fuso fixo) ---

const SP_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: CAMPAIGN_LIMITS.timeZone,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
})

/** A data e a hora de parede em Brasília. */
export function spParts(t: number): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const p: Record<string, number> = {}
  for (const x of SP_FMT.formatToParts(new Date(t))) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return { y: p.year, mo: p.month, d: p.day, h: p.hour % 24, mi: p.minute, s: p.second }
}

/** Quanto Brasília está à frente do UTC em `t` (negativo: −3 h). */
function spOffset(t: number): number {
  const p = spParts(t)
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000
}

/** Minuto do dia (0..1439) em Brasília. */
export function spMinuteOfDay(t: number): number {
  const p = spParts(t)
  return p.h * 60 + p.mi
}

/** O instante do dia de `t` em Brasília (+ `addDays`) às `minute` horas de parede. */
export function spAt(t: number, minute: number, addDays = 0): number {
  const p = spParts(t)
  const wall = Date.UTC(p.y, p.mo - 1, p.d + addDays, 0, minute)
  const guess = wall - spOffset(t)
  // se o fuso mudou entre os dois dias (horário de verão, se um dia voltar), acerta pelo do dia escolhido
  return wall - spOffset(guess)
}

const jitter = (rng: () => number, min: number, max: number) => min + Math.round(Math.max(0, Math.min(1, rng())) * (max - min))

/** O dia de Brasília de `t` ("2025-11-24"). */
export function spDayKey(t: number): string {
  const p = spParts(t)
  return `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`
}

/** O dia da semana ISO de `t` em Brasília (1 = segunda … 7 = domingo). */
export function spWeekday(t: number): number {
  const p = spParts(t)
  const d = new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()
  return d === 0 ? 7 : d
}

/**
 * v0.15.1: a janela que vale para uma campanha. Sem `send_window` (ou com uma que não cabe em 06:00–22:00): a da v0.15.0
 * (todo dia, 08:00–20:00, sem limite próprio). Com ela: os dias e o horário dela (limitados a 06:00–22:00), no máximo
 * `maxPerDay` envios por dia daquela campanha e `(fim − início) / maxPerDay` (pelo menos 5 min) entre eles.
 */
export interface CampaignWindow {
  /** null = todo dia */
  days: ReadonlySet<number> | null
  startMin: number
  endMin: number
  /** null = sem limite próprio da campanha */
  maxPerDay: number | null
  /** espaçamento entre envios da mesma campanha (0 = só o mínimo global de 5 min) */
  spacingMs: number
  /** veio do Copiloto (`send_window`) */
  own: boolean
}

export const DEFAULT_CAMPAIGN_WINDOW: CampaignWindow = {
  days: null,
  startMin: CAMPAIGN_LIMITS.windowStartMin,
  endMin: CAMPAIGN_LIMITS.windowEndMin,
  maxPerDay: null,
  spacingMs: 0,
  own: false
}

export function effectiveWindow(w: SendWindow | null): CampaignWindow {
  if (!w || w.days.length === 0) return DEFAULT_CAMPAIGN_WINDOW
  const startMin = Math.max(w.startMin, CAMPAIGN_WINDOW.clampStartMin)
  const endMin = Math.min(w.endMin, CAMPAIGN_WINDOW.clampEndMin)
  if (startMin >= endMin || w.maxPerDay < 1) return DEFAULT_CAMPAIGN_WINDOW
  const spacingMs = Math.max(CAMPAIGN_WINDOW.minSpacingMs, Math.floor(((endMin - startMin) * 60_000) / w.maxPerDay))
  return { days: new Set(w.days), startMin, endMin, maxPerDay: w.maxPerDay, spacingMs, own: true }
}

/** Dentro da janela (dia e horário em Brasília) em `t`? */
export function inWindow(w: CampaignWindow, t: number): boolean {
  const m = spMinuteOfDay(t)
  return m >= w.startMin && m < w.endMin && (w.days === null || w.days.has(spWeekday(t)))
}

/** `t` se estiver dentro da janela; senão a próxima abertura (o próximo dia da janela, no início) + 1..10 min. */
export function windowAt(w: CampaignWindow, t: number, rng: () => number): number {
  if (inWindow(w, t)) return t
  const { jitterMinMs, jitterMaxMs } = CAMPAIGN_LIMITS
  const dayOk = (x: number) => w.days === null || w.days.has(spWeekday(x))
  if (spMinuteOfDay(t) < w.startMin && dayOk(t)) return spAt(t, w.startMin, 0) + jitter(rng, jitterMinMs, jitterMaxMs)
  for (let k = 1; k <= 8; k++) {
    const open = spAt(t, w.startMin, k)
    if (dayOk(open)) return open + jitter(rng, jitterMinMs, jitterMaxMs)
  }
  return spAt(t, w.startMin, 1) + jitter(rng, jitterMinMs, jitterMaxMs)
}

/** `t` se estiver dentro da janela das campanhas (08:00–20:00 em Brasília); senão a próxima abertura + 1..10 min. */
export function campaignWindowAt(t: number, rng: () => number): number {
  return windowAt(DEFAULT_CAMPAIGN_WINDOW, t, rng)
}

/** Dentro da janela das campanhas (08:00–20:00 em Brasília) agora? */
export function inCampaignWindow(t: number): boolean {
  return inWindow(DEFAULT_CAMPAIGN_WINDOW, t)
}

/**
 * O horário de uma campanha confirmada: a partir de `base` (agora, nunca antes do `send_after`), pelo menos 5 min (+ até
 * 1 min sorteado) depois do último já reservado ou posto na fila (`lastRef`), dentro da janela.
 */
export function nextCampaignSlot(base: number, lastRef: number | null, rng: () => number): number {
  const t = lastRef === null ? base : Math.max(base, lastRef + CAMPAIGN_LIMITS.gapMs + jitter(rng, 0, CAMPAIGN_LIMITS.gapJitterMs))
  return campaignWindowAt(t, rng)
}

/**
 * v0.15.1: o primeiro horário livre a partir de `base` para um envio da campanha `key`: dentro da janela dela; no
 * máximo `maxPerDay` (reservados + já postos na fila) dela no dia de Brasília; pelo menos o espaçamento dela entre os
 * envios dela; e pelo menos 5 min (+ até 1 min sorteado) de qualquer outro envio de campanha, reservado ou já na fila.
 * Um horário vago entre dois reservados serve (duas campanhas se intercalam).
 */
export function findCampaignSlot(base: number, w: CampaignWindow, key: string, refs: ReadonlyArray<CampaignSlotRef>, rng: () => number): number {
  const { gapMs, gapJitterMs } = CAMPAIGN_LIMITS
  const dayOf = new Map<number, string>()
  const day = (t: number) => {
    let d = dayOf.get(t)
    if (d === undefined) dayOf.set(t, (d = spDayKey(t)))
    return d
  }
  const mine = refs.filter((r) => r.key === key)
  let t = windowAt(w, base, rng)
  for (let i = 0; i < 20_000; i++) {
    if (!inWindow(w, t)) {
      t = windowAt(w, t, rng)
      continue
    }
    if (w.maxPerDay !== null) {
      const d = day(t)
      if (mine.filter((r) => day(r.t) === d).length >= w.maxPerDay) {
        // o limite da campanha neste dia acabou: o próximo dia da janela
        t = windowAt(w, spAt(t, 0, 1), rng)
        continue
      }
    }
    let next: number | null = null
    for (const r of refs) {
      const need = r.key === key ? Math.max(gapMs, w.spacingMs) : gapMs
      if (Math.abs(t - r.t) < need && (next === null || r.t + need > next)) next = r.t + need
    }
    if (next === null) return t
    t = next + jitter(rng, 0, gapJitterMs)
  }
  return t
}

/** Os dias sem resposta até `no_reply`. */
export const endDaysOf = (c: Pick<CampaignRow, 'endDay'>): number => c.endDay ?? CAMPAIGN_LIMITS.defaultEndDays

/** O item do `followup_update` (só o que o contrato pede). */
export function campaignReport(
  c: CampaignRow,
  status: 'sent' | 'declined' | 'failed' | 'responded' | 'no_reply',
  extra: { finalText?: string | null; sentAt?: number | null; reason?: string | null } = {}
): Record<string, unknown> {
  const iso = (ms: number | null | undefined) => (typeof ms === 'number' ? new Date(ms).toISOString() : null)
  const base = { id: c.id, status, final_text: extra.finalText ?? null, sent_at: iso(extra.sentAt), reason: extra.reason ?? null }
  if (status !== 'responded') return base
  return {
    ...base,
    replied_at: iso(c.repliedAt),
    summary: c.summary ? [...c.summary].slice(0, CAMPAIGN_LIMITS.summaryChars).join('') : null,
    outcome: c.outcome ?? 'unclear'
  }
}

export type CampaignDispatch = { ok: true; sendId: number } | { ok: false; code: string; message: string }

export interface CampaignEngineDeps {
  repo: Repo
  clock: Clock
  rng: () => number
  /** a integração ligada, sem código recusado */
  active(): boolean
  /** conversa individual daqui com pelo menos uma mensagem guardada (a regra dos 30 dias não vale para ela) */
  eligible(jid: string): { ok: true } | { ok: false; reason: string }
  /** WhatsApp conectado e estável, sem "Pausar tudo" */
  ready(): boolean
  /** algum envio na fila ou saindo */
  busy(): boolean
  /** quando o limitador do WhatsApp (ritmo e tetos por hora/dia) libera o próximo envio */
  limiterAt(now: number): number
  /** a confirmação e a fila da mensagem avulsa (o serviço) */
  dispatch(c: CampaignRow & { jid: string }, text: string): CampaignDispatch
  cancelSend(sendId: number): boolean
  /** a IA (corrente, limitador e teto das sugestões); lança se não deu */
  classify(invite: string, replies: string[]): Promise<{ outcome: CampaignOutcome; summary: string | null }>
  diag(kind: string, detail: string): void
  /** os cartões mudaram */
  changed(): void
  /** há relatório novo: a fila do Copiloto roda */
  kick(): void
  /** v0.15.0: o resultado de um envio automático (saiu / falhou ou desconhecido), para o freio */
  autoOutcome?(sendId: number, ok: boolean): void
}

export class CampaignEngine {
  /** uma classificação por vez */
  private classifying = false
  /** v0.15.0: o envio automático da campanha para a interface (null = o cartão de confirmação) */
  autoView: ((c: CampaignRow) => CampaignView['auto']) | null = null

  constructor(private readonly deps: CampaignEngineDeps) {}

  // --- entrega (followups_pending v2) ---

  /** Guarda uma campanha nova (dedupe pelo id). Sem conversa ou sem histórico: `failed` na hora. */
  deliver(p: PendingCampaign, jid: string | null): 'new' | null {
    const { repo } = this.deps
    if (repo.campaigns.has(p.id)) return null
    if (!jid) return this.failNew(p, null, CAMPAIGN_REASON.notFound)
    const el = this.deps.eligible(jid)
    if (!el.ok) return this.failNew(p, jid, el.reason)
    if (!repo.campaigns.insert(p, jid, 'waiting')) return null
    const mode = p.sendModeRaw === null || p.sendModeRaw === 'confirm' ? '' : p.sendModeRaw === 'auto' ? ' modo_auto' : ' modo_como_confirmacao'
    this.deps.diag('copiloto_campaign', `nova${p.sendAfter > this.deps.clock.now() ? ' com_horario' : ''}${mode}`)
    return 'new'
  }

  /**
   * v0.15.1: o Copiloto manda o item de novo (a cada busca, também os já entregues) com o `campaign_id` e a
   * `send_window` de agora: a campanha guardada passa a usar os novos. Um horário já escolhido é refeito com a janela
   * nova (o automático escolhe de novo na próxima volta; a confirmada, agora). Um envio que já foi para a fila nunca é
   * mexido: a próxima entrega atualiza depois.
   */
  refresh(p: PendingCampaign): 'updated' | null {
    const { repo, clock } = this.deps
    const c = repo.campaigns.get(p.id)
    if (!c || !CAMPAIGN_UNSENT.has(c.status) || c.status === 'sending') return null
    const json = windowJson(p.sendWindow)
    if (c.campaignId === p.campaignId && windowJson(c.sendWindow) === json) return null
    if (!repo.campaigns.patch(p.id, { campaignId: p.campaignId, sendWindowJson: json, ...(c.status === 'waiting' && c.autoAt !== null ? { autoAt: null } : {}) }, ['waiting', 'approved'])) return null
    if (c.status === 'approved') {
      repo.campaigns.patch(p.id, { plannedAt: this.slotFor(p.id, Math.max(clock.now(), c.sendAfter)) }, ['approved'])
    }
    return 'updated'
  }

  private failNew(p: PendingCampaign, jid: string | null, reason: string): 'new' | null {
    if (!this.deps.repo.campaigns.insert(p, jid, 'failed', reason)) return null
    this.report(this.deps.repo.campaigns.get(p.id)!, 'failed', { reason })
    this.deps.diag('copiloto_campaign', `falhou ${reason}`)
    return 'new'
  }

  /**
   * A equipe parou no Copiloto (`stopped`, `cancelled_ids`, relatório `cancelled`): não sai; o cartão fecha. Um envio
   * que só está na fila é cancelado; um que já começou (digitando/enviando/desconhecido) segue e o relatório conta.
   * Depois de enviada, para de acompanhar as respostas.
   */
  stop(id: string): boolean {
    const { repo } = this.deps
    const c = repo.campaigns.get(id)
    if (!c || CAMPAIGN_FINAL.has(c.status)) return false
    if (c.status === 'sending') {
      const s = c.sendId !== null ? repo.sends.get(c.sendId) : null
      // já começou (ou terminou e ainda não foi conferido): o relatório conta o que aconteceu; a próxima parada fecha
      if (s && (s.status !== 'queued' || !this.deps.cancelSend(s.id))) return false
    }
    const ok = repo.campaigns.patch(id, { status: 'cancelled', reason: 'parado_pela_equipe', plannedAt: null }, [c.status])
    if (ok) {
      this.deps.diag('copiloto_campaign', `parada pela equipe (estava ${c.status})`)
      this.deps.changed()
    }
    return ok
  }

  /** O Copiloto respondeu a um relatório: `cancelled` para; `duplicate` antes do envio também (lá já é final). */
  onReportResult(id: string, result: string): void {
    const c = this.deps.repo.campaigns.get(id)
    if (!c) return
    if (result === 'cancelled' || (result === 'duplicate' && CAMPAIGN_UNSENT.has(c.status))) this.stop(id)
  }

  // --- a volta (a cada 15 s, mensagem nova, envio que mudou) ---

  async tick(): Promise<void> {
    if (!this.deps.active()) return
    const job = this.advance()
    this.dispatchApproved()
    if (!job || this.classifying) return
    this.classifying = true
    try {
      await this.runClassify(job.c, job.replies)
    } finally {
      this.classifying = false
    }
  }

  /** As respostas da pessoa depois do envio (só conteúdo; na conversa individual, só ela escreve além do mentor). */
  private repliesOf(c: CampaignRow & { jid: string }): MessageRow[] {
    if (c.sentAt === null) return []
    const sentAt = c.sentAt
    return this.deps.repo.listMessages(c.jid, 300).filter((m) => !m.fromMe && CONTENT_KINDS.has(m.kind) && m.ts > sentAt)
  }

  /** A parte sem rede: confere envios, respostas e prazos; devolve a campanha cuja resposta nova vai à IA (se há). */
  private advance(): { c: CampaignRow & { jid: string }; replies: MessageRow[] } | null {
    const { repo, clock } = this.deps
    let job: { c: CampaignRow & { jid: string }; replies: MessageRow[] } | null = null
    let changed = false
    for (const c0 of repo.campaigns.listActive(CAMPAIGN_LIMITS.trackMs)) {
      let c: (CampaignRow & { jid: string }) | null = c0
      if (c.status === 'sending') {
        if (!this.reconcileSend(c)) continue
        changed = true
        c = repo.campaigns.get(c.id) as (CampaignRow & { jid: string }) | null
        if (!c || c.status !== 'sent') continue
      }
      if (c.status !== 'sent' && c.status !== 'responded') continue
      const now = clock.now()
      const replies = this.repliesOf(c)
      const newest = replies[replies.length - 1] ?? null
      if (newest && newest.ts > c.handledTs) {
        // respostas seguidas: 1 min de silêncio antes de resumir (uma chamada só)
        if (now - newest.ts < CAMPAIGN_LIMITS.replyDebounceMs || job || this.classifying) continue
        job = { c, replies }
        continue
      }
      if (c.status === 'sent' && !newest && c.sentAt !== null && now >= c.sentAt + endDaysOf(c) * DAY) {
        if (repo.campaigns.patch(c.id, { status: 'no_reply' }, ['sent'])) {
          this.report(repo.campaigns.get(c.id)!, 'no_reply')
          this.deps.diag('copiloto_campaign', `sem resposta em ${endDaysOf(c)} dia(s)`)
          changed = true
        }
      }
    }
    if (changed) this.deps.changed()
    return job
  }

  /** Confere o envio: saiu (eco ou 2 min) → `sent` e relatório; não saiu → o cartão volta a esperar o mentor. */
  private reconcileSend(c: CampaignRow & { jid: string }): boolean {
    const { repo, clock } = this.deps
    if (c.sendId === null) return repo.campaigns.patch(c.id, { status: 'waiting', sendError: 'não chegou a enviar', plannedAt: null }, ['sending'])
    const s = repo.sends.get(c.sendId)
    if (!s) return repo.campaigns.patch(c.id, { status: 'waiting', sendId: null, sendError: 'não chegou a enviar', plannedAt: null }, ['sending'])
    if (c.autoSent && (s.status === 'sent' || s.status === 'unknown' || s.status === 'failed')) this.deps.autoOutcome?.(s.id, s.status === 'sent')
    if (s.status === 'sent') {
      const now = clock.now()
      const echo = findSentEcho(s.msgIds, (id) => repo.getMessage(id))
      const sentAt = echo?.ts ?? (now - (s.sentAt ?? now) >= ECHO_WAIT_MS ? s.sentAt : null)
      if (sentAt === null) return false
      // o texto que saiu (o do envio; o mentor pode ter editado)
      if (!repo.campaigns.patch(c.id, { status: 'sent', sentAt, finalText: s.text, plannedAt: null, sendError: null, handledTs: sentAt }, ['sending'])) return false
      this.report(repo.campaigns.get(c.id)!, 'sent', { finalText: s.text, sentAt })
      this.deps.diag('copiloto_campaign', `send #${s.id} enviada`)
      return true
    }
    if (s.status === 'unknown' || SEND_ACTIVE.has(s.status)) return false
    if (c.autoSent) {
      // v0.15.0: automático que não saiu. Falhou → o cartão (nunca de novo sozinho); não chegou a sair (expirou, foi
      // cancelado) → volta a esperar, com um horário novo (no máximo 3 tentativas)
      const failed = s.status === 'failed'
      return repo.campaigns.patch(
        c.id,
        { status: 'waiting', sendId: null, plannedAt: null, autoAt: null, autoSent: false, ...(failed ? { autoOff: true, sendError: s.error ?? 'não chegou a enviar' } : {}) },
        ['sending']
      )
    }
    // a janela fechou no meio do "digitando…" (nada saiu): continua confirmada, para a próxima abertura
    if (s.status === 'expired' && s.error === OUTSIDE_HOURS_REASON) {
      return repo.campaigns.patch(c.id, { status: 'approved', sendId: null, plannedAt: this.slotFor(c.id, clock.now()) }, ['sending'])
    }
    return repo.campaigns.patch(c.id, { status: 'waiting', sendId: null, plannedAt: null, sendError: s.error ?? 'não chegou a enviar' }, ['sending'])
  }

  /**
   * As confirmadas cujo horário chegou: no máximo uma por volta e uma a cada 5 min (no computador todo), só dentro da
   * janela das campanhas e com o WhatsApp livre (conexão, fila, ritmo e tetos); senão esperam (o horário é refeito se a
   * janela fechou).
   */
  private dispatchApproved(): void {
    const { repo, clock } = this.deps
    let changed = false
    const approved = repo.campaigns
      .listActive(CAMPAIGN_LIMITS.trackMs)
      .filter((c) => c.status === 'approved')
      .sort((a, b) => (a.plannedAt ?? 0) - (b.plannedAt ?? 0))
    let sent = false
    for (const c of approved) {
      const now = clock.now()
      if (c.plannedAt === null || !c.finalText) {
        repo.campaigns.patch(c.id, { plannedAt: this.slotFor(c.id, Math.max(now, c.sendAfter)) }, ['approved'])
        changed = true
        continue
      }
      if (c.plannedAt > now || now < c.sendAfter) continue
      const g = this.gate(c, now)
      if (g === 'reschedule') {
        // a janela fechou com ela esperando (ou o limite da campanha no dia acabou): o próximo horário livre
        repo.campaigns.patch(c.id, { plannedAt: this.slotFor(c.id, now) }, ['approved'])
        this.deps.diag('copiloto_campaign', 'fora da janela ou do limite da campanha: fica para a próxima')
        changed = true
        continue
      }
      if (g === 'wait') continue
      const last = repo.campaigns.lastDispatchAt()
      if (sent || (last !== null && now < last + CAMPAIGN_LIMITS.gapMs)) continue
      if (!this.deps.ready() || this.deps.busy() || this.deps.limiterAt(now) > now) continue
      const r = this.deps.dispatch(c, c.finalText)
      if (r.ok) {
        repo.campaigns.patch(c.id, { status: 'sending', sendId: r.sendId, dispatchedAt: now, sendError: null, autoSent: false }, ['approved'])
        sent = true
      } else if (r.code === 'outside_hours') {
        // a janela fechou entre a conferência e a confirmação: a próxima abertura, na fila das outras
        repo.campaigns.patch(c.id, { plannedAt: this.slotFor(c.id, now) }, ['approved'])
      } else if (r.code !== 'offline' && r.code !== 'in_flight' && r.code !== 'disabled') {
        repo.campaigns.patch(c.id, { status: 'waiting', plannedAt: null, sendError: r.message }, ['approved'])
        this.deps.diag('copiloto_campaign', `envio recusado (${r.code}): volta para a confirmação`)
      }
      changed = true
    }
    if (changed) this.deps.changed()
  }

  /**
   * O próximo horário livre na fila das campanhas (confirmadas e automáticas), a partir de `base`: na janela da
   * campanha (v0.15.1: a do Copiloto, ou 08:00–20:00), dentro do limite por dia e do espaçamento dela, e a pelo menos
   * 5 min de qualquer outro envio de campanha.
   */
  slotFor(id: string, base: number): number {
    const { repo, rng } = this.deps
    const c = repo.campaigns.get(id)
    const refs = repo.campaigns.slotRefs(this.deps.clock.now() - REF_SINCE_MS, id)
    return findCampaignSlot(base, this.windowOf(c), c?.campaignId ?? id, refs, rng)
  }

  /** v0.15.1: a janela que vale para esta campanha (a do Copiloto, limitada a 06:00–22:00, ou a da v0.15.0). */
  windowOf(c: Pick<CampaignRow, 'sendWindow'> | null): CampaignWindow {
    return effectiveWindow(c?.sendWindow ?? null)
  }

  /** v0.15.1: os envios desta campanha já postos na fila (menos o próprio item), desde ontem. */
  private dispatchesOf(c: Pick<CampaignRow, 'id' | 'campaignId'>, now: number): number[] {
    const key = c.campaignId ?? c.id
    return this.deps.repo.campaigns
      .slotRefs(now - REF_SINCE_MS, c.id)
      .filter((r) => r.dispatched && r.key === key && r.id !== c.id)
      .map((r) => r.t)
  }

  /** v0.15.1: quantos envios desta campanha já foram para a fila hoje (dia de Brasília) e o limite; null = sem janela. */
  limitToday(c: CampaignRow, now: number): { today: number; max: number } | null {
    const w = this.windowOf(c)
    if (w.maxPerDay === null) return null
    const day = spDayKey(now)
    return { today: this.dispatchesOf(c, now).filter((t) => spDayKey(t) === day).length, max: w.maxPerDay }
  }

  /**
   * v0.15.1: na hora de pôr na fila. `reschedule`: fora da janela da campanha ou o limite dela no dia acabou (um
   * horário novo); `wait`: ainda dentro do espaçamento desde o último envio dela (espera); `ok`: pode.
   */
  gate(c: CampaignRow, now: number): 'ok' | 'reschedule' | 'wait' {
    const w = this.windowOf(c)
    if (!inWindow(w, now)) return 'reschedule'
    if (!w.own) return 'ok'
    const mine = this.dispatchesOf(c, now)
    const day = spDayKey(now)
    if (w.maxPerDay !== null && mine.filter((t) => spDayKey(t) === day).length >= w.maxPerDay) return 'reschedule'
    if (mine.length && now < Math.max(...mine) + w.spacingMs) return 'wait'
    return 'ok'
  }

  /** v0.15.1: o envio desta campanha está dentro da janela dela agora? (conferido no "digitando…" e antes de enviar) */
  inWindowNow(c: Pick<CampaignRow, 'sendWindow'>, now: number): boolean {
    return inWindow(this.windowOf(c), now)
  }

  private async runClassify(c: CampaignRow & { jid: string }, replies: MessageRow[]): Promise<void> {
    const { repo } = this.deps
    const newest = replies[replies.length - 1]
    const texts = replies.map((m) => (m.kind === 'text' ? m.text : m.kind === 'audio' && m.transcriptStatus === 'done' ? m.transcript : null) ?? (m.kind === 'audio' ? '[áudio]' : '[mídia]'))
    let outcome: CampaignOutcome = 'unclear'
    let summary: string | null = null
    try {
      const out = await this.deps.classify(c.finalText ?? c.text, texts)
      outcome = out.outcome
      summary = out.summary
    } catch (e) {
      // sem IA (sem chave, teto, erro): relata mesmo assim, sem inventar nada
      this.deps.diag('copiloto_campaign', `IA indisponível (${e instanceof Error ? e.name : 'erro'}): resultado incerto`)
    }
    const cur = repo.campaigns.get(c.id)
    // mudou enquanto a IA pensava (parada pela equipe, outra resposta já tratada): descarta
    if (!cur || (cur.status !== 'sent' && cur.status !== 'responded') || cur.handledTs >= newest.ts) return
    if (!repo.campaigns.patch(c.id, { status: 'responded', repliedAt: newest.ts, handledTs: newest.ts, outcome, summary }, ['sent', 'responded'])) return
    this.report(repo.campaigns.get(c.id)!, 'responded')
    this.deps.diag('copiloto_campaign', `respondeu resultado=${outcome} respostas=${replies.length}`)
    this.deps.changed()
  }

  private report(c: CampaignRow, status: 'sent' | 'declined' | 'failed' | 'responded' | 'no_reply', extra: { finalText?: string | null; sentAt?: number | null; reason?: string | null } = {}): void {
    this.deps.repo.convos.addReport(c.id, status, campaignReport(c, status, extra))
    this.deps.kick()
  }

  // --- botões do cartão ---

  action(id: string, a: CampaignAction): CampaignActionResult {
    const r = this.applyAction(id, a)
    if (typeof r === 'string') return { ok: false, message: r }
    this.deps.changed()
    const v = this.view(id)
    return v ? { ok: true, campaign: v } : { ok: false, message: 'Campanha não encontrada.' }
  }

  private applyAction(id: string, a: CampaignAction): true | string {
    const { repo, clock } = this.deps
    const c = repo.campaigns.get(id)
    if (!c || !c.jid) return 'Campanha não encontrada.'
    if (!CAMPAIGN_UNSENT.has(c.status)) return 'Esta campanha já foi enviada ou encerrada.'
    switch (a.kind) {
      case 'send': {
        if (c.status !== 'waiting') return 'Esta campanha já está na fila.'
        const text = a.text.trim()
        if (!text) return 'Escreva a mensagem antes de enviar.'
        if ([...text].length > CAMPAIGN_LIMITS.textChars) return 'Mensagem longa demais.'
        // nunca antes do send_after; a fila das campanhas (1 a cada 5 min, na janela e no limite da campanha) escolhe o horário
        const at = this.slotFor(id, Math.max(clock.now(), c.sendAfter))
        if (!repo.campaigns.patch(id, { status: 'approved', finalText: text, plannedAt: at, sendError: null }, ['waiting'])) return 'Esta campanha mudou. Confira o cartão de novo.'
        this.deps.diag('copiloto_campaign', `confirmada pelo mentor${text === c.text ? '' : ' (editada)'}`)
        return true
      }
      case 'cancel_send': {
        if (c.status === 'approved') return repo.campaigns.patch(id, { status: 'waiting', plannedAt: null }, ['approved']) || 'Não dá mais para cancelar.'
        if (c.status === 'sending' && c.sendId !== null && this.deps.cancelSend(c.sendId)) {
          return repo.campaigns.patch(id, { status: 'waiting', sendId: null, plannedAt: null }, ['sending']) || 'Não dá mais para cancelar.'
        }
        return 'Não dá mais para cancelar: o envio já começou.'
      }
      case 'decline': {
        if (c.status === 'sending') {
          const s = c.sendId !== null ? repo.sends.get(c.sendId) : null
          if (s && (s.status !== 'queued' || !this.deps.cancelSend(s.id))) return 'Não dá mais para recusar: o envio já começou.'
        }
        if (!repo.campaigns.patch(id, { status: 'declined', reason: CAMPAIGN_REASON.declined, plannedAt: null }, [c.status])) return 'Esta campanha mudou. Confira o cartão de novo.'
        this.report(repo.campaigns.get(id)!, 'declined', { reason: CAMPAIGN_REASON.declined })
        this.deps.diag('copiloto_campaign', 'recusada pelo mentor')
        return true
      }
    }
  }

  // --- interface ---

  view(id: string): CampaignView | null {
    const c = this.deps.repo.campaigns.get(id)
    return c?.jid ? this.toView(c as CampaignRow & { jid: string }) : null
  }

  list(recentMs: number): CampaignView[] {
    return this.deps.repo.campaigns.listVisible(CAMPAIGN_LIMITS.trackMs, recentMs).map((c) => this.toView(c))
  }

  private toView(c: CampaignRow & { jid: string }): CampaignView {
    const s = c.status === 'sending' && c.sendId !== null ? this.deps.repo.sends.get(c.sendId) : null
    const status: CampaignStatus = c.status
    return {
      id: c.id,
      jid: c.jid,
      author: c.author,
      createdAt: c.createdAt,
      status,
      text: c.text,
      finalText: c.finalText,
      sendAfter: c.sendAfter,
      plannedAt: c.status === 'approved' ? c.plannedAt : null,
      unknown: s?.status === 'unknown',
      sentAt: c.sentAt,
      repliedAt: c.repliedAt,
      outcome: c.outcome,
      summary: c.summary,
      reason: c.reason,
      sendError: c.status === 'waiting' ? c.sendError : null,
      noReplyAt: c.status === 'sent' && c.sentAt !== null ? c.sentAt + endDaysOf(c) * DAY : null,
      auto: this.autoView?.(c) ?? null,
      limit: CAMPAIGN_UNSENT.has(c.status) ? this.limitToday(c, this.deps.clock.now()) : null
    }
  }

  /** Este envio é o de uma campanha saindo? (a regra dos 30 dias não vale para ele, se a conversa tem histórico) */
  isCampaignSend(sendId: number): boolean {
    const c = this.deps.repo.campaigns.bySendId(sendId)
    return !!c && c.status === 'sending'
  }
}
