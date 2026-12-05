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

// --- v0.16.0 (Adendo v3.0): anexos que vão ao Copiloto e anexos que vêm dele ---

/** Os tipos de anexo do contrato (`media.kind`). */
export type AttachmentKind = 'image' | 'audio' | 'video' | 'document' | 'sticker'

export const ATTACHMENT_LIMITS = {
  /** até 16 MB por arquivo (os dois sentidos); acima disso, só "tem anexo" */
  maxBytes: 16 * 1024 * 1024,
  /** downloads de anexos pela fila do WhatsApp (limitador próprio, gravado): por hora e por dia */
  perHour: 120,
  perDay: 1500
} as const

/** O que a mensagem guardada diz do anexo (sem baixar nada). */
export interface AttachmentInfo {
  kind: AttachmentKind
  mime: string
  /** tamanho anunciado pelo WhatsApp (bytes); null = não veio */
  size: number | null
  fileName: string | null
  caption: string | null
  durationSec: number | null
}

const MIME_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/

/** O tipo MIME sem parâmetros (`audio/ogg; codecs=opus` → `audio/ogg`), em minúsculas; inválido → null. */
export function baseMime(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const m = v.split(';')[0].trim().toLowerCase()
  return m.length <= 100 && MIME_RE.test(m) ? m : null
}

const DEFAULT_MIME: Record<AttachmentKind, string> = {
  image: 'image/jpeg',
  audio: 'audio/ogg',
  video: 'video/mp4',
  document: 'application/octet-stream',
  sticker: 'image/webp'
}

const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v)
  const o = v as { low?: unknown; high?: unknown } | null
  if (o && typeof o.low === 'number' && typeof o.high === 'number') return o.high * 2 ** 32 + (o.low >>> 0)
  return null
}

const text = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? [...t].slice(0, max).join('') : null
}

/** Desembrulha (efêmera, visualização única, documento com legenda) sem depender do Baileys. */
function unwrapContent(c: Record<string, any> | null | undefined): Record<string, any> | null {
  let cur = c ?? null
  for (let i = 0; i < 5 && cur; i++) {
    const inner =
      cur.ephemeralMessage?.message ??
      cur.viewOnceMessage?.message ??
      cur.viewOnceMessageV2?.message ??
      cur.viewOnceMessageV2Extension?.message ??
      cur.documentWithCaptionMessage?.message
    if (!inner) break
    cur = inner
  }
  return cur
}

/**
 * O anexo de uma mensagem guardada (`media_key_json`): tipo, MIME, tamanho anunciado, nome do arquivo, legenda e duração.
 * null = sem chave guardada ou sem mídia que vá ao Copiloto (localização, contato, figurinha).
 */
export function attachmentInfo(mediaKeyJson: string | null | undefined): AttachmentInfo | null {
  if (!mediaKeyJson) return null
  let raw: { message?: Record<string, any> } | null
  try {
    raw = JSON.parse(mediaKeyJson) as { message?: Record<string, any> }
  } catch {
    return null
  }
  const c = unwrapContent(raw?.message)
  if (!c) return null
  const pick = (kind: AttachmentKind, m: Record<string, any> | undefined): AttachmentInfo | null => {
    if (!m || typeof m !== 'object') return null
    const sec = num(m.seconds)
    return {
      kind,
      mime: baseMime(m.mimetype) ?? DEFAULT_MIME[kind],
      size: num(m.fileLength),
      fileName: kind === 'document' ? text(m.fileName ?? m.title, 200) : null,
      caption: kind === 'audio' ? null : text(m.caption, 1024),
      durationSec: (kind === 'audio' || kind === 'video') && sec !== null && sec >= 0 ? Math.round(sec) : null
    }
  }
  return pick('audio', c.audioMessage) ?? pick('image', c.imageMessage) ?? pick('video', c.videoMessage) ?? pick('document', c.documentMessage)
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/zip': 'zip',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx'
}

/** A extensão do arquivo local pelo tipo (desconhecido → `bin`). */
export function extForMime(mime: string): string {
  return EXT[mime] ?? 'bin'
}

/**
 * Anexos que o Copiloto pode mandar para o SagaZap enviar (`media` do avulso): só estes tipos, por tipo de anexo.
 * Qualquer outro tipo é recusado ("anexo_indisponivel").
 */
export const SEND_MIME_ALLOW: Record<'image' | 'audio' | 'video' | 'document', ReadonlySet<string>> = {
  image: new Set(['image/jpeg', 'image/png', 'image/webp']),
  audio: new Set(['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac']),
  video: new Set(['video/mp4', 'video/3gpp']),
  document: new Set([
    'application/pdf',
    'text/plain',
    'text/csv',
    'application/zip',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'image/jpeg',
    'image/png'
  ])
}

/** O nome do arquivo local de um anexo (só caracteres seguros; nunca o nome original). */
export function attachmentFileName(prefix: 'in' | 'out', id: string, mime: string): string {
  return `${prefix}_${id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)}.${extForMime(mime)}`
}
