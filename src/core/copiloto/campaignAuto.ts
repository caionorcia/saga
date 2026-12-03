/**
 * Campanha com envio automático (v0.15.0). Duas chaves: a campanha veio com `goal.send_mode: "auto"` E a opção
 * "Enviar campanhas automaticamente" (Configurações › Copiloto da Saga, desligada por padrão) está ligada. Sem as duas,
 * o cartão de confirmação de sempre. Só o que chegou DEPOIS de ligar a opção sai sozinho (o que já estava aqui continua
 * como cartão); depois de vincular de novo por QR (ou de um histórico importado), o que chegar nas próximas 24 h
 * também fica para a confirmação (como os follow-ups automáticos).
 *
 * - **Ritmo (o mesmo das confirmadas).** Nunca antes de `send_after`; no máximo 1 envio de campanha a cada 5 min no
 *   computador todo (confirmadas e automáticas juntas); só das 08:00 às 20:00 em Brasília; depois das 20:00, o dia
 *   seguinte às 08:00 + 1..10 min. O horário é escolhido uma vez e gravado (reiniciar não sorteia de novo).
 *   v0.15.1: com a `send_window` da campanha, os dias e o horário dela (limitados a 06:00–22:00), no máximo
 *   `max_per_day` envios dela por dia e o espaçamento dela (ver `findCampaignSlot`); as adotadas pelo "Sim" também.
 * - **Teto diário próprio:** 40 envios automáticos de campanha por dia de Brasília (contados no banco); o excedente
 *   fica para o dia seguinte. As confirmadas pelo mentor continuam contando nos tetos de sempre do WhatsApp.
 * - **Conferência antes de cada envio** (como os follow-ups automáticos): uma consulta nova do `followups_pending` antes
 *   de pôr na fila, sem gastar vaga do limitador; parada pela equipe → não sai; sem resposta válida → nada sai e todas
 *   esperam 5 → 10 → 20 → 30 min. Nunca envia no escuro. A opção, a integração, o freio e o item são conferidos de
 *   novo logo antes do "digitando…" e logo antes de enviar (`guard`).
 * - **Freio:** um sinal do WhatsApp de excesso de envios ou de restrição (429/rate-overlimit, 463, forbidden, conta
 *   restrita, conexão substituída/desconectada logo depois de um envio automático) ou 2 falhas seguidas de envios
 *   automáticos de campanha PAUSAM todas as campanhas automáticas até o mentor clicar em "Liberar". O registro guarda
 *   só o código e as contagens.
 * - **Nunca reenvia no escuro:** estado desconhecido ou falha encerra o automático daquele item (volta ao cartão); um
 *   que não chegou a sair (expirou antes do envio) tenta de novo no máximo 3 vezes, com as mesmas regras.
 */
import type { Clock } from '../clock'
import type { Repo } from '../db/repo'
import type { CampaignRow } from '../db/campaignRepo'
import type { CampaignDispatch } from './campaign'
import { spAt, spDayKey } from './campaign'
import { CAMPAIGN_AUTO, CAMPAIGN_LIMITS, FOLLOWUP_AUTO, type CampaignAuto, type CampaignAutoWait, type CampaignBrake } from '../../shared/copiloto'

export { spDayKey }

/** O próximo dia de Brasília, na abertura da janela das campanhas + 1..10 min sorteados. */
export function nextSpDayAt(now: number, rng: () => number): number {
  return spAt(now, CAMPAIGN_LIMITS.windowStartMin, 1) + jitterMs(rng)
}

function jitterMs(rng: () => number): number {
  const r = Math.max(0, Math.min(1, rng()))
  return CAMPAIGN_LIMITS.jitterMinMs + Math.round(r * (CAMPAIGN_LIMITS.jitterMaxMs - CAMPAIGN_LIMITS.jitterMinMs))
}

/**
 * A "chegada" para a regra "só as recebidas depois de ligar": a hora em que chegou ou, se o mentor disse "Sim" ao ligar
 * a opção, a hora da adoção (a espera de 24 h depois de vincular de novo continua valendo sobre ela).
 */
export function arrivedAt(c: Pick<CampaignRow, 'receivedAt' | 'autoAdoptedAt'>): number {
  return Math.max(c.receivedAt, c.autoAdoptedAt ?? -Infinity)
}

export interface CampaignAutoDeps {
  repo: Repo
  clock: Clock
  rng: () => number
  /** a opção ligada, a integração ligada e saudável e o envio direto ligado */
  active(): boolean
  /** só os recebidos a partir daqui saem sozinhos (quando a opção foi ligada; depois de vincular de novo, +24 h) */
  enabledAt(): number
  /** WhatsApp conectado e estável, sem "Pausar tudo" nem parada guardada */
  ready(): boolean
  /** algum envio na fila ou saindo */
  busy(): boolean
  /** quando o limitador do WhatsApp libera o próximo envio */
  limiterAt(now: number): number
  /** consulta nova ao Copiloto (as paradas pela equipe já saem daqui) */
  checkCancelled(id: string): Promise<'ok' | 'cancelled' | 'unavailable'>
  /** a confirmação interna e a fila da mensagem avulsa (o mesmo caminho das campanhas confirmadas) */
  dispatch(c: CampaignRow & { jid: string }, text: string): CampaignDispatch
  /** o próximo horário livre na fila das campanhas (confirmadas e automáticas; v0.15.1: na janela e no limite da campanha) */
  slotFor(id: string, base: number): number
  /** v0.15.1: na hora de pôr na fila: a janela, o limite por dia e o espaçamento da campanha (ver `CampaignEngine.gate`) */
  gate(c: CampaignRow, now: number): 'ok' | 'reschedule' | 'wait'
  /** v0.15.1: dentro da janela da campanha agora? */
  inWindow(c: CampaignRow, now: number): boolean
  cancelSend(sendId: number): boolean
  /** um valor guardado (configurações do app, no banco) */
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
  diag(kind: string, detail: string): void
  changed(): void
}

export const CAMPAIGN_AUTO_KEYS = {
  /** a espera crescente da conferência antes do envio automático (gravada: reiniciar não zera) */
  pollFailures: 'copiloto.campaignPollFailures',
  pollUntil: 'copiloto.campaignPollUntil',
  /** quantos envios automáticos de campanha no dia de Brasília: JSON `{day, n}` */
  dayCount: 'copiloto.campaignAutoDay',
  /** o freio: JSON `{at, code}` (só o código); ausente = livre */
  brake: 'copiloto.campaignBrake',
  /** falhas seguidas e os envios já contados: JSON `{n, seen}` */
  fails: 'copiloto.campaignAutoFails'
} as const

const K = CAMPAIGN_AUTO_KEYS

/** Recusas em que o automático espera (tenta de novo na próxima volta, com as mesmas regras). */
const WAIT_CODES: ReadonlySet<string> = new Set(['offline', 'disabled', 'in_flight', 'outside_hours'])

function readJson<T>(v: string | null): T | null {
  try {
    return v ? (JSON.parse(v) as T) : null
  } catch {
    return null
  }
}

export class CampaignAutoSender {
  private running = false

  constructor(private readonly deps: CampaignAutoDeps) {}

  // --- estado gravado ---

  brake(): CampaignBrake | null {
    const b = readJson<CampaignBrake>(this.deps.getSetting(K.brake))
    return b && typeof b.at === 'number' && typeof b.code === 'string' ? b : null
  }

  /** Aciona o freio (o primeiro sinal fica; os seguintes só contam no registro). `true` se acionou agora. */
  setBrake(code: string): boolean {
    const safe = code.replace(/[^a-z0-9_]/gi, '').slice(0, 40) || 'sinal'
    if (this.brake()) {
      this.deps.diag('campaign_brake', `sinal=${safe} (já pausadas)`)
      return false
    }
    this.deps.setSetting(K.brake, JSON.stringify({ at: this.deps.clock.now(), code: safe }))
    this.deps.diag('campaign_brake', `campanhas automáticas pausadas sinal=${safe}`)
    this.cancelQueued('freio das campanhas automáticas')
    this.deps.repo.campaigns.clearAutoSchedule()
    this.deps.changed()
    return true
  }

  /** "Liberar": as campanhas automáticas voltam a andar (com horários novos e as mesmas regras). */
  releaseBrake(): boolean {
    if (!this.brake()) return false
    this.deps.setSetting(K.brake, '')
    this.deps.setSetting(K.fails, JSON.stringify({ n: 0, seen: this.failState().seen }))
    this.deps.diag('campaign_brake', 'liberadas pelo mentor')
    this.deps.changed()
    return true
  }

  private failState(): { n: number; seen: number[] } {
    const f = readJson<{ n?: unknown; seen?: unknown }>(this.deps.getSetting(K.fails))
    return {
      n: typeof f?.n === 'number' ? f.n : 0,
      seen: Array.isArray(f?.seen) ? (f!.seen as unknown[]).filter((x): x is number => typeof x === 'number') : []
    }
  }

  /**
   * O resultado de um envio automático de campanha (cada envio conta uma vez): saiu → zera as falhas seguidas; falhou
   * ou ficou desconhecido → +1; 2 seguidas → freio.
   */
  noteOutcome(sendId: number, ok: boolean): void {
    const st = this.failState()
    if (st.seen.includes(sendId)) return
    const seen = [...st.seen, sendId].slice(-30)
    const n = ok ? 0 : st.n + 1
    this.deps.setSetting(K.fails, JSON.stringify({ n, seen }))
    if (!ok) this.deps.diag('campaign_auto', `envio automático sem sucesso (seguidas=${n})`)
    if (n >= CAMPAIGN_AUTO.brakeFailures) this.setBrake('falhas_seguidas')
  }

  dayCount(now: number): number {
    const d = readJson<{ day?: unknown; n?: unknown }>(this.deps.getSetting(K.dayCount))
    return d && d.day === spDayKey(now) && typeof d.n === 'number' ? d.n : 0
  }

  private addDayCount(now: number): void {
    this.deps.setSetting(K.dayCount, JSON.stringify({ day: spDayKey(now), n: this.dayCount(now) + 1 }))
  }

  private getBackoff(): { failures: number; until: number } {
    return { failures: Number(this.deps.getSetting(K.pollFailures) ?? 0) || 0, until: Number(this.deps.getSetting(K.pollUntil) ?? 0) || 0 }
  }

  private setBackoff(b: { failures: number; until: number }): void {
    this.deps.setSetting(K.pollFailures, String(b.failures))
    this.deps.setSetting(K.pollUntil, String(b.until))
  }

  // --- regras ---

  /** As duas chaves e o resto: este item sai sozinho (se estiver esperando)? */
  isAuto(c: CampaignRow): boolean {
    return c.sendMode === 'auto' && !c.autoOff && arrivedAt(c) >= this.deps.enabledAt() && c.autoAttempts < CAMPAIGN_AUTO.maxAttempts
  }

  /** O automático pode andar agora (opção, integração, envio direto, sem freio)? */
  private on(): boolean {
    return this.deps.active() && !this.brake()
  }

  /**
   * Conferido pelo `executeSend` antes do "digitando…" e logo antes de enviar: um envio automático de campanha só sai
   * com a opção, a integração e o envio direto ligados, sem freio, e com a campanha ainda saindo por envio automático.
   */
  guard(c: CampaignRow): string | null {
    if (!this.deps.active()) return 'envio automático das campanhas desligado'
    if (this.brake()) return 'campanhas automáticas pausadas'
    if (c.status !== 'sending' || !c.autoSent || c.sendMode !== 'auto' || c.autoOff || arrivedAt(c) < this.deps.enabledAt()) return 'a campanha não está mais para envio automático'
    return null
  }

  /** A opção desligada, a integração desligada ou o freio: o que só está na fila não sai (volta a esperar). */
  cancelQueued(why: string): number {
    const { repo } = this.deps
    let n = 0
    for (const c of repo.campaigns.listAutoSending()) {
      const s = c.sendId !== null ? repo.sends.get(c.sendId) : null
      if (!s || s.status !== 'queued' || !this.deps.cancelSend(s.id)) continue
      if (repo.campaigns.patch(c.id, { status: 'waiting', sendId: null, autoAt: null, autoSent: false, plannedAt: null }, ['sending'])) n++
    }
    if (n) {
      this.deps.diag('campaign_auto', `${n} envio(s) automático(s) na fila cancelado(s): ${why}`)
      this.deps.changed()
    }
    return n
  }

  /** O último envio de campanha (confirmada ou automática) foi há menos de 5 min? */
  private gapOk(now: number): boolean {
    const last = this.deps.repo.campaigns.lastDispatchAt()
    return last === null || now >= last + CAMPAIGN_LIMITS.gapMs
  }

  private canDispatch(now: number): boolean {
    return this.deps.ready() && !this.deps.busy() && this.deps.limiterAt(now) <= now && now >= this.getBackoff().until && this.gapOk(now)
  }

  /** Um envio automático de campanha saiu para a fila há pouco (ou ainda está saindo)? (freio por desconexão) */
  recentlyDispatched(now: number): boolean {
    const { repo } = this.deps
    if (repo.campaigns.listAutoSending().length > 0) return true
    const last = repo.campaigns.lastAutoDispatchAt()
    return last !== null && now - last <= CAMPAIGN_AUTO.stopAfterSendMs
  }

  // --- a volta ---

  /** Escolhe horários e, se uma pode sair, consulta o Copiloto e põe no máximo uma na fila. Uma volta por vez. */
  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const candidate = this.plan()
      if (!candidate) return
      const r = await this.deps.checkCancelled(candidate.id)
      if (r === 'unavailable') {
        const failures = this.getBackoff().failures + 1
        const wait = Math.min(FOLLOWUP_AUTO.pollBackoffMaxMs, FOLLOWUP_AUTO.pollBackoffMinMs * 2 ** (failures - 1))
        this.setBackoff({ failures, until: this.deps.clock.now() + wait })
        this.deps.diag('campaign_auto', `Copiloto sem resposta: campanhas automáticas esperam ${Math.round(wait / 60_000)} min`)
        this.deps.changed()
        return
      }
      if (this.getBackoff().failures > 0) this.setBackoff({ failures: 0, until: 0 })
      if (r === 'cancelled') {
        this.deps.changed()
        return
      }
      // a consulta levou tempo: tudo conferido de novo antes de pôr na fila
      const { repo, clock } = this.deps
      const now = clock.now()
      const c = repo.campaigns.get(candidate.id)
      if (!c?.jid || c.status !== 'waiting' || !this.on() || !this.isAuto(c) || !this.due(c, now) || !this.canDispatch(now)) return
      const d = this.deps.dispatch(c as CampaignRow & { jid: string }, c.text)
      if (d.ok) {
        if (repo.campaigns.patch(c.id, { status: 'sending', sendId: d.sendId, dispatchedAt: now, finalText: c.text, sendError: null, plannedAt: null, autoSent: true, autoAttempts: c.autoAttempts + 1 }, ['waiting'])) {
          this.addDayCount(now)
          this.deps.diag('campaign_auto', `send #${d.sendId} posto na fila (hoje=${this.dayCount(now)})`)
        } else this.deps.cancelSend(d.sendId)
      } else if (d.code === 'outside_hours') repo.campaigns.patch(c.id, { autoAt: null }, ['waiting'])
      else if (!WAIT_CODES.has(d.code)) {
        repo.campaigns.patch(c.id, { autoOff: true, autoAt: null, sendError: d.message }, ['waiting'])
        this.deps.diag('campaign_auto', `recusado (${d.code}): volta para a confirmação`)
      }
      this.deps.changed()
    } finally {
      this.running = false
    }
  }

  /** O horário chegou, dentro da janela e do limite da campanha, depois do `send_after` e dentro do teto do dia? */
  private due(c: CampaignRow, now: number): boolean {
    return c.autoAt !== null && c.autoAt <= now && now >= c.sendAfter && this.deps.gate(c, now) === 'ok' && this.dayCount(now) < CAMPAIGN_AUTO.perDay
  }

  /** A parte sem rede: escolhe e refaz horários; devolve a que pode sair agora (se pode), ou null. */
  private plan(): (CampaignRow & { jid: string }) | null {
    const { repo, clock, rng } = this.deps
    if (!this.deps.active()) return null
    const now = clock.now()
    const braked = this.brake() !== null
    let changed = false
    let candidate: (CampaignRow & { jid: string }) | null = null
    const today = this.dayCount(now)
    for (const c of repo.campaigns.listActive(CAMPAIGN_LIMITS.trackMs)) {
      if (c.status !== 'waiting' || c.sendMode !== 'auto') continue
      if (!this.isAuto(c)) {
        // deixou de ser automática (tentativas, vínculo novo): o horário reservado é liberado
        if (c.autoAt !== null && repo.campaigns.patch(c.id, { autoAt: null }, ['waiting'])) changed = true
        if (!c.autoOff && c.autoAttempts >= CAMPAIGN_AUTO.maxAttempts && repo.campaigns.patch(c.id, { autoOff: true }, ['waiting'])) {
          this.deps.diag('campaign_auto', `tentativas=${c.autoAttempts}: volta para a confirmação`)
          changed = true
        }
        continue
      }
      if (braked) continue
      if (c.autoAt === null) {
        repo.campaigns.patch(c.id, { autoAt: this.deps.slotFor(c.id, Math.max(now, c.sendAfter)) }, ['waiting'])
        changed = true
        continue
      }
      if (c.autoAt > now) continue
      const g = this.deps.gate(c, now)
      if (now < c.sendAfter || g === 'reschedule') {
        // a janela fechou com ela esperando, o limite da campanha no dia acabou (ou o send_after mudou): o próximo
        // horário livre
        repo.campaigns.patch(c.id, { autoAt: this.deps.slotFor(c.id, Math.max(now, c.sendAfter)) }, ['waiting'])
        changed = true
        continue
      }
      // o espaçamento da campanha desde o último envio dela ainda não passou (o anterior saiu atrasado): espera
      if (g === 'wait') continue
      if (today >= CAMPAIGN_AUTO.perDay) {
        // o teto do dia acabou: o excedente fica para o próximo dia (08:00 + 1..10 min, na fila das outras)
        repo.campaigns.patch(c.id, { autoAt: this.deps.slotFor(c.id, nextSpDayAt(now, rng)) }, ['waiting'])
        this.deps.diag('campaign_auto', `limite de ${CAMPAIGN_AUTO.perDay} por dia: fica para amanhã`)
        changed = true
        continue
      }
      candidate ??= c
    }
    if (changed) this.deps.changed()
    return candidate && this.canDispatch(now) ? candidate : null
  }

  // --- interface ---

  /** O envio automático de uma campanha para a interface; null = o cartão de confirmação. */
  view(c: CampaignRow): CampaignAuto | null {
    if (!this.deps.active() || c.sendMode !== 'auto') return null
    const now = this.deps.clock.now()
    if (c.status === 'waiting') {
      if (!this.isAuto(c)) return null
      let wait: CampaignAutoWait = null
      const due = c.autoAt === null || c.autoAt <= now
      if (this.brake()) wait = 'brake'
      else if (due && !this.deps.ready()) wait = 'connection'
      else if (due && now < this.getBackoff().until) wait = 'copiloto'
      else if (due && this.deps.busy()) wait = 'busy'
      else if (due && this.deps.inWindow(c, now) && this.dayCount(now) >= CAMPAIGN_AUTO.perDay) wait = 'daily_cap'
      return { state: 'scheduled', at: c.autoAt, wait, canCancel: true }
    }
    if (c.status === 'sending' && c.autoSent) {
      const s = c.sendId !== null ? this.deps.repo.sends.get(c.sendId) : null
      if (!s || s.status === 'unknown') return null
      return { state: 'sending', at: null, wait: null, canCancel: s.status === 'queued' }
    }
    return null
  }
}
