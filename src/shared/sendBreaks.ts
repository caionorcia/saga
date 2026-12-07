/**
 * v0.18.0: "Pausas maiores" da fila de envio do WhatsApp e o limite diário dos follow-ups automáticos do Copiloto.
 * Compartilhado pelo processo principal (validação e fila) e pela interface (Configurações › Envio de mensagens).
 */

/** Depois de N envios seguidos (N sorteado entre `everyMin` e `everyMax`), uma pausa sorteada entre `pauseMinMin` e `pauseMaxMin` minutos. */
export interface SendBreaks {
  enabled: boolean
  /** a cada quantos envios seguidos (mínimo e máximo do sorteio) */
  everyMin: number
  everyMax: number
  /** duração da pausa, em minutos (mínimo e máximo do sorteio) */
  pauseMinMin: number
  pauseMaxMin: number
}

export const DEFAULT_SEND_BREAKS: Readonly<SendBreaks> = Object.freeze({ enabled: true, everyMin: 10, everyMax: 15, pauseMinMin: 3, pauseMaxMin: 6 })

/** Faixas permitidas (inclusive). */
export const SEND_BREAK_LIMITS = {
  every: { min: 5, max: 50 },
  pauseMin: { min: 1, max: 30 }
} as const

const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi

/** Válido: só os cinco campos, inteiros nas faixas e mínimo ≤ máximo. */
export function isValidSendBreaks(v: unknown): v is SendBreaks {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
  if (keys.length !== 5 || !keys.every((k) => k in DEFAULT_SEND_BREAKS)) return false
  if (typeof o.enabled !== 'boolean') return false
  const { every, pauseMin } = SEND_BREAK_LIMITS
  if (!isInt(o.everyMin, every.min, every.max) || !isInt(o.everyMax, every.min, every.max) || o.everyMin > o.everyMax) return false
  if (!isInt(o.pauseMinMin, pauseMin.min, pauseMin.max) || !isInt(o.pauseMaxMin, pauseMin.min, pauseMin.max) || o.pauseMinMin > o.pauseMaxMin) return false
  return true
}

export function cloneSendBreaks(v: SendBreaks): SendBreaks {
  return { enabled: v.enabled, everyMin: v.everyMin, everyMax: v.everyMax, pauseMinMin: v.pauseMinMin, pauseMaxMin: v.pauseMaxMin }
}

/** Limite diário dos follow-ups automáticos do Copiloto: padrão 30, de 1 a 100; acima de 50, um aviso de risco. */
export const AUTO_FOLLOWUPS_PER_DAY = { default: 30, min: 1, max: 100, warnAbove: 50 } as const

export function isValidAutoPerDay(v: unknown): v is number {
  return isInt(v, AUTO_FOLLOWUPS_PER_DAY.min, AUTO_FOLLOWUPS_PER_DAY.max)
}
