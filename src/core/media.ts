import { isAbsolute, join, relative, resolve } from 'node:path'

/** Protocolo registrado no main para ouvir os áudios originais (`saga-media://audio/<id>`). */
export const MEDIA_SCHEME = 'saga-media'

const SAFE_ID = /^[A-Za-z0-9_-]+$/

/** Id da mensagem → nome do arquivo em `media/` (sem extensão). */
export function audioFileId(messageId: string): string {
  return messageId.replace(/[^A-Za-z0-9_-]/g, '_')
}

export function audioUrlFor(fileId: string): string {
  return `${MEDIA_SCHEME}://audio/${fileId}`
}

/**
 * `saga-media://audio/<id>` → caminho de `<mediaDir>/<id>.ogg`, ou `null` se a URL não for
 * desse formato, o id tiver algo fora de `[A-Za-z0-9_-]` ou o caminho sair de `mediaDir`.
 */
export function resolveMediaPath(mediaDir: string, url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== `${MEDIA_SCHEME}:` || u.hostname !== 'audio' || u.search || u.hash) return null
  let id: string
  try {
    id = decodeURIComponent(u.pathname.replace(/^\//, ''))
  } catch {
    return null
  }
  if (!SAFE_ID.test(id)) return null
  const base = resolve(mediaDir)
  const file = join(base, `${id}.ogg`)
  const rel = relative(base, file)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null
  return file
}

/**
 * v0.12.3: erros de download de um áudio que nunca se resolvem tentando de novo (o SagaZap nunca pede ao celular do
 * remetente para reenviar a mídia): a mídia expirou ou foi apagada dos servidores do WhatsApp (403/404/410), a
 * mensagem não traz a chave/o endereço da mídia, ou a descriptografia falhou. O áudio fica "indisponível" (não conta
 * como falha). Queda de rede, 5xx, 429 e tempo esgotado continuam como falha passageira (nova tentativa pela fila).
 */
const PERMANENT_HTTP = new Set([400, 403, 404, 410])
const PERMANENT_TEXT =
  /media not found|empty media key|no valid media url|not a media message|no message present|invalid media type|bad decrypt|wrong final block length|unable to authenticate data|unsupported state|ERR_OSSL/i

export function isPermanentMediaError(e: unknown): boolean {
  const x = e as { output?: { statusCode?: unknown }; status?: unknown; statusCode?: unknown; message?: unknown; code?: unknown } | null
  const status = Number(x?.output?.statusCode ?? x?.status ?? x?.statusCode)
  if (PERMANENT_HTTP.has(status)) return true
  const text = `${typeof x?.message === 'string' ? x.message : ''} ${typeof x?.code === 'string' ? x.code : ''}`
  return PERMANENT_TEXT.test(text)
}
