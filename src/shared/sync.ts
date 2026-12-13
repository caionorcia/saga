/**
 * v0.20.0: "Mensagens em dia" — se a base do computador está atualizada em relação ao WhatsApp.
 *
 * Quando o aparelho conecta, o WhatsApp entrega primeiro tudo o que chegou enquanto ele estava desconectado e então
 * avisa que terminou (no Baileys, `receivedPendingNotifications`). A partir daí, com a conexão aberta, cada mensagem
 * nova chega na hora: a base está "em dia". Quando a conexão cai, a base ficou em dia até aquele momento.
 */

export type SyncState = 'live' | 'catching_up' | 'offline'

export interface SyncInfo {
  /**
   * `live`: conectado e o WhatsApp já entregou o que estava pendente (em tempo real);
   * `catching_up`: conectado (ou conectando) e ainda recebendo o que ficou pendente;
   * `offline`: sem conexão
   */
  state: SyncState
  /** epoch ms: a última vez que a base estava comprovadamente em dia (null = nunca). Em `live`, o começo do tempo real. */
  upToDateAt: number | null
  /** epoch ms da última mensagem recebida do WhatsApp (de qualquer conversa); null = nenhuma nesta instalação */
  lastMessageAt: number | null
  /** epoch ms: o "Atualizar mensagens" pode ser usado de novo a partir daqui (null = já pode) */
  refreshAvailableAt: number | null
}

export const SYNC_LIMITS = {
  /** "Atualizar mensagens": no máximo uma vez por minuto (reconectar demais chama atenção) */
  refreshEveryMs: 60_000,
  /** conectado há tanto tempo sem o aviso do WhatsApp de "pendentes entregues": considera em dia mesmo assim */
  catchUpFallbackMs: 3 * 60_000,
  /** com a base em dia, a hora guardada no disco é renovada a cada minuto (sobrevive a um desligamento brusco) */
  heartbeatMs: 60_000
} as const

export type RefreshResult =
  | { ok: true }
  | { ok: false; reason: 'too_soon' | 'sending' | 'needs_qr' | 'not_running'; message: string }

export const SYNC_TEXT = {
  live: 'Mensagens em dia',
  liveDetail: 'Recebendo em tempo real',
  catchingUp: 'Atualizando…',
  catchingUpDetail: 'Trazendo as mensagens que ficaram pendentes',
  offline: 'Sem conexão',
  never: 'Ainda não atualizou nenhuma vez',
  refresh: 'Atualizar mensagens',
  refreshing: 'Aguarde…',
  tooSoon: 'Atualizado há pouco. Dá para pedir de novo em 1 minuto.',
  sending: 'Há um envio saindo agora. Espere ele terminar e tente de novo.',
  needsQr: 'O WhatsApp pede para ler o QR Code de novo: siga o aviso no alto da tela.',
  notRunning: 'O SagaZap está parado. Use Reconectar no alto da tela.',
  hint:
    'Com "Mensagens em dia", tudo o que chega no WhatsApp entra aqui na hora. Se a conexão caiu, "Atualizar mensagens" ' +
    'reconecta e o WhatsApp entrega o que ficou pendente.'
} as const

const pad = (n: number) => String(n).padStart(2, '0')

/** "hoje às 14:03", "ontem às 14:03" ou "em 10/12 às 14:03", no fuso do computador. */
export function whenText(at: number, now: number): string {
  const d = new Date(at)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const day = (t: number) => {
    const x = new Date(t)
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  }
  const diff = Math.round((day(now) - day(at)) / 86_400_000)
  if (diff <= 0) return `hoje às ${hm}`
  if (diff === 1) return `ontem às ${hm}`
  return `em ${pad(d.getDate())}/${pad(d.getMonth() + 1)} às ${hm}`
}

/** A linha da lista de conversas: título curto, detalhe e o tom (para a cor). */
export function syncLine(info: SyncInfo, now: number): { title: string; detail: string; tone: 'ok' | 'busy' | 'warn' } {
  if (info.state === 'live') {
    const detail = info.lastMessageAt ? `Última mensagem ${whenText(info.lastMessageAt, now)}` : SYNC_TEXT.liveDetail
    return { title: SYNC_TEXT.live, detail, tone: 'ok' }
  }
  if (info.state === 'catching_up') return { title: SYNC_TEXT.catchingUp, detail: SYNC_TEXT.catchingUpDetail, tone: 'busy' }
  return {
    title: SYNC_TEXT.offline,
    detail: info.upToDateAt ? `Última atualização ${whenText(info.upToDateAt, now)}` : SYNC_TEXT.never,
    tone: 'warn'
  }
}

/** A dica (title) com a última mensagem recebida. */
export function syncTooltip(info: SyncInfo, now: number): string {
  const last = info.lastMessageAt ? `Última mensagem recebida ${whenText(info.lastMessageAt, now)}. ` : ''
  const since = info.state === 'live' && info.upToDateAt ? `Em tempo real desde ${whenText(info.upToDateAt, now)}. ` : ''
  return `${since}${last}${SYNC_TEXT.hint}`
}
