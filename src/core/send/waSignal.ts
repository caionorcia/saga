/**
 * v0.15.0: sinais do WhatsApp de excesso de envios ou de restrição da conta, lidos dos erros do Baileys 7.0.0-rc14 (sem
 * importar o Baileys). Devolve só um código curto (nunca a mensagem do erro, que pode trazer números).
 *
 * Formas conferidas em `node_modules/@whiskeysockets/baileys/lib`:
 * - `assertNodeErrorFree`: `new Boom(text, { data: +code })` (o `output.statusCode` fica 500; o código do WhatsApp vai
 *   em `data`, o texto em `message`, ex.: 429 `rate-overlimit`, 403 `forbidden`);
 * - desconexões: `Boom` com `output.statusCode` = `DisconnectReason` (401 loggedOut, 403 forbidden, 440
 *   connectionReplaced);
 * - recibo de erro de uma mensagem enviada (`messages.update`, `status: ERROR`): `messageStubParameters` = [`'463'`]
 *   (conta restrita, sem o token de privacidade) ou [`'463'`, `'Your account has been restricted'`] (reachout
 *   timelock); 429 também chega assim;
 * - `connection.update` com `reachoutTimeLock.isActive` (a conta ficou temporariamente impedida de iniciar conversas).
 */
export type WaSignalCode = 'rate_limit' | 'account_restricted' | 'forbidden' | 'logged_out' | 'replaced'

const RESTRICTED_TEXT = /your account has been restricted|reachout|timelock|account.?restrict/i

function codesOf(e: unknown): number[] {
  const x = e as { data?: unknown; output?: { statusCode?: unknown; payload?: { statusCode?: unknown } }; status?: unknown; statusCode?: unknown } | null
  const out: number[] = []
  for (const v of [x?.data, x?.output?.statusCode, x?.output?.payload?.statusCode, x?.status, x?.statusCode]) {
    const n = typeof v === 'string' && /^\d{3}$/.test(v) ? Number(v) : v
    if (typeof n === 'number' && Number.isFinite(n)) out.push(n)
  }
  return out
}

/** O erro de um envio (ou do "digitando…") é um sinal de excesso de envios / restrição? `null` = erro comum. */
export function waSendSignal(e: unknown): WaSignalCode | null {
  if (e === null || e === undefined) return null
  const codes = codesOf(e)
  const msg = typeof (e as { message?: unknown }).message === 'string' ? ((e as { message: string }).message) : ''
  if (codes.includes(429) || /rate-?overlimit|too many/i.test(msg)) return 'rate_limit'
  if (codes.includes(463) || RESTRICTED_TEXT.test(msg)) return 'account_restricted'
  if (codes.includes(403) || /\bforbidden\b/i.test(msg)) return 'forbidden'
  if (codes.includes(401) || /logged ?out/i.test(msg)) return 'logged_out'
  if (codes.includes(440) || /connection ?replaced|\breplaced\b/i.test(msg)) return 'replaced'
  return null
}

/** O recibo de erro de uma mensagem enviada (`messageStubParameters`) é um sinal? */
export function waAckSignal(params: unknown): WaSignalCode | null {
  if (!Array.isArray(params)) return null
  const ps = params.map((p) => String(p ?? ''))
  if (ps.some((p) => p === '429' || /rate-?overlimit/i.test(p))) return 'rate_limit'
  if (ps.some((p) => p === '463' || RESTRICTED_TEXT.test(p))) return 'account_restricted'
  if (ps.some((p) => p === '403' || /\bforbidden\b/i.test(p))) return 'forbidden'
  return null
}
