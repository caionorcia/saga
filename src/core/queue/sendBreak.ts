import type { Clock } from '../clock'
import type { Repo } from '../db/repo'
import type { SendBreaks } from '../../shared/sendBreaks'

const MIN = 60_000

/**
 * Uma pausa natural (fila parada) só zera a sequência se for maior que o maior intervalo normal entre dois envios (90 s,
 * o dobro no aquecimento) com folga: senão um intervalo comum zeraria a conta e a pausa maior nunca chegaria.
 */
export const BREAK_IDLE_FLOOR_MS = 3 * MIN + 15_000

/** O estado gravado (reiniciar o app não zera a sequência nem a pausa em andamento). Epoch ms. */
export interface SendBreakState {
  /** envios seguidos desde a última pausa (maior ou natural) */
  streak: number
  /** a pausa vem quando `streak` chegar a este número (sorteado entre o mínimo e o máximo) */
  target: number
  /** fim do último envio (ou início, enquanto ele não termina); null = nenhum ainda */
  lastAt: number | null
  /** a pausa (a atual ou a última): início e fim; null = nenhuma */
  pauseFrom: number | null
  pauseUntil: number | null
  /** a pausa começou neste envio, que ainda não terminou: o fim conta a partir do fim do envio */
  pending: boolean
}

const EMPTY: SendBreakState = { streak: 0, target: 0, lastAt: null, pauseFrom: null, pauseUntil: null, pending: false }

/**
 * v0.18.0: "Pausas maiores" da fila de envio do WhatsApp. Ligada ao limitador `wa_send`: vale para TODOS os envios
 * (confirmados, follow-ups automáticos, campanhas, conversas). Depois de N envios seguidos (N sorteado entre o mínimo e
 * o máximo), a fila para por uma duração sorteada; a sequência volta a zero na pausa e quando a fila fica parada pelo
 * menos o mínimo da pausa (nunca menos que `BREAK_IDLE_FLOOR_MS`). Não mexe nos intervalos normais nem no "digitando…".
 */
export class SendBreak {
  private s: SendBreakState

  constructor(
    private readonly cfg: () => SendBreaks,
    private readonly clock: Clock,
    private readonly rng: () => number = Math.random,
    private readonly persist?: { repo: Repo; key: string },
    /** a pausa começou (para a interface e o registro: só contagens) */
    private readonly onPause?: (info: { streak: number; until: number }) => void
  ) {
    this.s = this.load()
  }

  private draw(lo: number, hi: number): number {
    const r = Math.max(0, Math.min(0.999999, this.rng()))
    return lo + Math.floor(r * (hi - lo + 1))
  }

  private idleMs(c: SendBreaks): number {
    return Math.max(c.pauseMinMin * MIN, BREAK_IDLE_FLOOR_MS)
  }

  /** Um envio vai sair agora (antes do handler): conta na sequência e, se ela chegou ao sorteado, começa a pausa. */
  onRecord(): void {
    const c = this.cfg()
    const now = this.clock.now()
    if (!c.enabled) {
      if (this.s.streak !== 0 || this.s.pending || (this.s.pauseUntil !== null && this.s.pauseUntil > now)) {
        this.s = { ...EMPTY }
        this.save()
      }
      return
    }
    // fila parada tempo bastante (pausa natural): a sequência recomeça
    if (this.s.lastAt !== null && now - this.s.lastAt >= this.idleMs(c)) this.s.streak = 0
    if (this.s.streak === 0 || this.s.target < c.everyMin || this.s.target > c.everyMax) this.s.target = this.draw(c.everyMin, c.everyMax)
    this.s.streak++
    this.s.lastAt = now
    this.s.pending = false
    if (this.s.streak >= this.s.target) {
      const streak = this.s.streak
      const dur = this.draw(c.pauseMinMin * 60, c.pauseMaxMin * 60) * 1000
      this.s.pauseFrom = now
      this.s.pauseUntil = now + dur
      this.s.pending = true
      this.s.streak = 0
      this.s.target = this.draw(c.everyMin, c.everyMax)
      this.save()
      try {
        this.onPause?.({ streak, until: this.s.pauseUntil })
      } catch {
        // avisar nunca trava a fila
      }
      return
    }
    this.save()
  }

  /** O envio terminou: a fila parada conta daqui; uma pausa que começou nele conta a partir do fim dele. */
  onFinished(): void {
    const now = this.clock.now()
    this.s.lastAt = now
    if (this.s.pending && this.s.pauseFrom !== null && this.s.pauseUntil !== null) {
      const dur = this.s.pauseUntil - this.s.pauseFrom
      this.s.pauseUntil = now + dur
      this.s.pauseFrom = now
    }
    this.s.pending = false
    this.save()
  }

  /** Até quando a fila está em pausa maior (epoch ms); null = sem pausa agora (ou desligada). */
  pauseUntil(now: number = this.clock.now()): number | null {
    const c = this.cfg()
    const { pauseFrom, pauseUntil } = this.s
    if (!c.enabled || pauseFrom === null || pauseUntil === null) return null
    // relógio que voltou, ou a duração máxima diminuiu nas Configurações: nunca mais que o máximo a partir de agora
    const until = Math.min(pauseUntil, pauseFrom + c.pauseMaxMin * MIN, now + c.pauseMaxMin * MIN)
    return until > now ? until : null
  }

  /** Epoch ms a partir do qual a fila pode enviar (para o limitador); <= now = sem pausa. */
  blockedUntil(now: number): number {
    return this.pauseUntil(now) ?? now
  }

  /**
   * Quanto da pausa maior caiu enquanto um envio esperava na fila (desde `queuedAt`): esse tempo não conta nos 10 min
   * máximos de fila (a pausa nunca derruba um envio).
   */
  graceMs(queuedAt: number, now: number = this.clock.now()): number {
    const { pauseFrom, pauseUntil } = this.s
    if (pauseFrom === null || pauseUntil === null) return 0
    const end = Math.min(pauseUntil, now)
    return Math.max(0, end - Math.max(pauseFrom, queuedAt))
  }

  /** Só para testes e diagnóstico. */
  state(): SendBreakState {
    return { ...this.s }
  }

  private load(): SendBreakState {
    if (!this.persist) return { ...EMPTY }
    try {
      const raw = this.persist.repo.getSetting(this.persist.key)
      const v = raw ? (JSON.parse(raw) as Partial<SendBreakState>) : null
      if (!v || typeof v !== 'object') return { ...EMPTY }
      const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null)
      const now = this.clock.now()
      // registros "do futuro" (relógio voltou) viram "agora"
      const lastAt = num(v.lastAt)
      return {
        streak: Math.max(0, Math.floor(num(v.streak) ?? 0)),
        target: Math.max(0, Math.floor(num(v.target) ?? 0)),
        lastAt: lastAt === null ? null : Math.min(lastAt, now),
        pauseFrom: num(v.pauseFrom) === null ? null : Math.min(num(v.pauseFrom)!, now),
        pauseUntil: num(v.pauseUntil),
        // o app fechou no meio do envio que começou a pausa: ela conta a partir de quando ele começou
        pending: false
      }
    } catch {
      return { ...EMPTY }
    }
  }

  private save(): void {
    if (!this.persist) return
    try {
      this.persist.repo.setSetting(this.persist.key, JSON.stringify(this.s))
    } catch {
      // banco fechado: o estado na memória continua valendo
    }
  }
}
