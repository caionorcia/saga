import type { DatabaseSync } from 'node:sqlite'
import { systemClock, type Clock } from '../clock'
import type { AttachmentView, FollowupStatus, FollowupView } from '../../shared/copiloto'
import type { PendingFollowup, PendingMedia } from '../copiloto/followups'

type Row = Record<string, any>

/** Um follow-up do Copiloto no banco (`copiloto_followups`, v0.7.0). */
export interface FollowupRow {
  id: string
  targetJson: string
  text: string
  author: string | null
  createdAt: number
  receivedAt: number
  /** a conversa local (null: não encontrada) */
  jid: string | null
  status: FollowupStatus
  sendId: number | null
  finalText: string | null
  sentAt: number | null
  reason: string | null
  sendError: string | null
  reported: boolean
  reportAttempts: number
  nextReportAt: number
  lastResult: string | null
  updatedAt: number
  /** v0.8.0 (contrato v1.2): o Copiloto marcou para envio automático */
  autoSend: boolean
  /** o horário escolhido para o envio automático (epoch ms; gravado: reiniciar não sorteia de novo); null = ainda não */
  autoAt: number | null
  /** o envio automático deste item acabou (desconhecido, falhou, tentativas demais): segue como na v1.1 */
  autoOff: boolean
  autoAttempts: number
  /** v0.15.2: o Copiloto mandou `auto_send` explícito que não liga (cartão; nunca adotado) */
  autoSendOff: boolean
  /** v0.15.2: adotado no envio automático ("Sim" no diálogo ou o botão das Configurações), epoch ms; null = não */
  autoAdoptedAt: number | null
  /** v0.16.0 (Adendo v3.0): o anexo do avulso (só local), o estado do download e o arquivo baixado */
  media: PendingMedia | null
  mediaState: 'pending' | 'ready' | 'failed' | null
  mediaPath: string | null
  mediaAttempts: number
  mediaNextAt: number
}

function parseMediaJson(raw: unknown): PendingMedia | null {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const v = JSON.parse(raw) as PendingMedia
    return v && typeof v.url === 'string' && typeof v.mime === 'string' && typeof v.kind === 'string' ? v : null
  } catch {
    return null
  }
}

/** v0.16.0: o anexo de um follow-up para a interface (nunca o endereço nem o caminho). */
export function attachmentViewOf(f: Pick<FollowupRow, 'media' | 'mediaState'>): AttachmentView | null {
  if (!f.media) return null
  return { kind: f.media.kind, fileName: f.media.fileName, ptt: f.media.ptt, ready: f.mediaState === 'ready' }
}

/**
 * v0.15.2: a "chegada" para a regra "só os recebidos depois de ligar": a hora em que chegou ou, se o mentor adotou os
 * que esperavam, a hora da adoção (a espera de 24 h depois de vincular de novo continua valendo sobre ela).
 */
export function followupArrivedAt(f: Pick<FollowupRow, 'receivedAt' | 'autoAdoptedAt'>): number {
  return Math.max(f.receivedAt, f.autoAdoptedAt ?? -Infinity)
}

/**
 * v0.15.2: os avulsos que esperam o mentor sem terem sido tocados (nunca enviados, tentados, recusados nem com erro de
 * envio; sem `auto_send` explícito desligado) e que ainda não estão no envio automático: os que o "Sim" adota. `?1` =
 * desde quando valem os automáticos (Infinity/MAX = a opção desligada: nenhum está no envio automático).
 */
const ADOPTABLE = `local_status = 'waiting' AND jid IS NOT NULL AND auto_send_off = 0 AND auto_off = 0 AND auto_attempts = 0
  AND final_text IS NULL AND send_error IS NULL AND send_id IS NULL
  AND NOT (auto_send = 1 AND MAX(received_at, COALESCE(auto_adopted_at, received_at)) >= ?)
  AND NOT EXISTS (SELECT 1 FROM sends s WHERE s.kind = 'avulsa' AND s.jid = copiloto_followups.jid AND s.idem_key LIKE 'avulsa:' || copiloto_followups.jid || ':' || copiloto_followups.id || ':%')`

const sinceArg = (since: number) => (Number.isFinite(since) ? since : Number.MAX_SAFE_INTEGER)

function toRow(r: Row): FollowupRow {
  return {
    id: r.id,
    targetJson: r.target_json,
    text: r.text,
    author: r.author ?? null,
    createdAt: r.created_at,
    receivedAt: r.received_at,
    jid: r.jid ?? null,
    status: r.local_status,
    sendId: r.send_id ?? null,
    finalText: r.final_text ?? null,
    sentAt: r.sent_at ?? null,
    reason: r.reason ?? null,
    sendError: r.send_error ?? null,
    reported: r.reported === 1,
    reportAttempts: r.report_attempts,
    nextReportAt: r.next_report_at,
    lastResult: r.last_result ?? null,
    updatedAt: r.updated_at,
    autoSend: r.auto_send === 1,
    autoAt: r.auto_at ?? null,
    autoOff: r.auto_off === 1,
    autoAttempts: r.auto_attempts ?? 0,
    autoSendOff: r.auto_send_off === 1,
    autoAdoptedAt: r.auto_adopted_at ?? null,
    media: parseMediaJson(r.media_json),
    mediaState: r.media_state ?? null,
    mediaPath: r.media_path ?? null,
    mediaAttempts: r.media_attempts ?? 0,
    mediaNextAt: r.media_next_at ?? 0
  }
}

export function followupView(f: FollowupRow & { jid: string }): FollowupView {
  return {
    id: f.id,
    jid: f.jid,
    text: f.text,
    author: f.author,
    createdAt: f.createdAt,
    status: f.status,
    sendId: f.sendId,
    finalText: f.finalText,
    sentAt: f.sentAt,
    reason: f.reason,
    sendError: f.sendError,
    auto: null,
    media: attachmentViewOf(f)
  }
}

export interface FollowupChange {
  sendId?: number | null
  finalText?: string | null
  sentAt?: number | null
  reason?: string | null
  sendError?: string | null
  /** volta a precisar de relatório ao Copiloto (estado final novo) */
  report?: boolean
}

/**
 * Follow-ups do Copiloto. Toda mudança de estado é condicional ao estado atual (`from`): um relatório atrasado nunca
 * desfaz um envio, e o mesmo follow-up nunca volta a "esperando" depois de enviado.
 */
export class FollowupRepo {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: Clock = systemClock
  ) {}

  /** Guarda um follow-up novo (dedupe pelo id: um que já existe, em qualquer estado, fica como está). `true` se entrou. */
  insert(f: PendingFollowup, jid: string | null, status: FollowupStatus, extra: { reason?: string | null } = {}): boolean {
    const now = this.clock.now()
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO copiloto_followups(id, target_json, text, author, created_at, received_at, jid, local_status, reason, updated_at, auto_send, auto_send_off, media_json, media_state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        f.id,
        JSON.stringify(f.target),
        f.text,
        f.author,
        f.createdAt,
        now,
        jid,
        status,
        extra.reason ?? null,
        now,
        f.autoSend ? 1 : 0,
        f.autoSendOff ? 1 : 0,
        f.media ? JSON.stringify(f.media) : null,
        f.media ? 'pending' : null
      )
    return Number(res.changes) > 0
  }

  get(id: string): FollowupRow | null {
    const r = this.db.prepare('SELECT * FROM copiloto_followups WHERE id = ?').get(id) as Row | undefined
    return r ? toRow(r) : null
  }

  has(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM copiloto_followups WHERE id = ?').get(id)
  }

  /**
   * O que a interface mostra: os que esperam o mentor ou estão saindo, e (por `recentMs`) os enviados e os que não dão
   * para enviar, para o aviso dizer o que aconteceu. Mais antigos primeiro.
   */
  listVisible(recentMs: number): Array<FollowupRow & { jid: string }> {
    const since = this.clock.now() - recentMs
    return (
      this.db
        .prepare(
          `SELECT * FROM copiloto_followups
            WHERE jid IS NOT NULL
              AND (local_status IN ('waiting', 'sending') OR (local_status IN ('sent', 'failed') AND updated_at >= ?))
            ORDER BY created_at, id`
        )
        .all(since) as Row[]
    ).map((r) => toRow(r) as FollowupRow & { jid: string })
  }

  listByStatus(status: FollowupStatus): FollowupRow[] {
    return (this.db.prepare('SELECT * FROM copiloto_followups WHERE local_status = ? ORDER BY created_at, id').all(status) as Row[]).map(toRow)
  }

  waitingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM copiloto_followups WHERE local_status = 'waiting' AND jid IS NOT NULL").get() as Row).n
  }

  /** Muda o estado só se o atual for um dos `from`. `true` se mudou. */
  transition(id: string, from: FollowupStatus[], to: FollowupStatus, c: FollowupChange = {}): boolean {
    const set: string[] = ['local_status = ?', 'updated_at = ?']
    const args: Array<string | number | null> = [to, this.clock.now()]
    const put = (col: string, v: string | number | null | undefined) => {
      if (v === undefined) return
      set.push(`${col} = ?`)
      args.push(v)
    }
    put('send_id', c.sendId)
    put('final_text', c.finalText)
    put('sent_at', c.sentAt)
    put('reason', c.reason)
    put('send_error', c.sendError)
    if (c.report) set.push('reported = 0', 'report_attempts = 0', 'next_report_at = 0', 'last_result = NULL')
    const res = this.db
      .prepare(`UPDATE copiloto_followups SET ${set.join(', ')} WHERE id = ? AND local_status IN (SELECT value FROM json_each(?))`)
      .run(...args, id, JSON.stringify(from))
    return Number(res.changes) > 0
  }

  /** Os estados finais que o Copiloto ainda não confirmou e já podem ir, mais antigos primeiro. */
  dueReports(now: number, limit: number): FollowupRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM copiloto_followups
            WHERE reported = 0 AND local_status IN ('sent', 'declined', 'failed') AND next_report_at <= ?
            ORDER BY updated_at, id LIMIT ?`
        )
        .all(now, limit) as Row[]
    ).map(toRow)
  }

  /** Quando sai o próximo relatório (epoch ms), ou null. */
  nextReportAt(): number | null {
    const r = this.db
      .prepare("SELECT MIN(next_report_at) AS t FROM copiloto_followups WHERE reported = 0 AND local_status IN ('sent', 'declined', 'failed')")
      .get() as Row
    return typeof r.t === 'number' ? r.t : null
  }

  pendingReports(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM copiloto_followups WHERE reported = 0 AND local_status IN ('sent', 'declined', 'failed')").get() as Row).n
  }

  /** O Copiloto respondeu: este relatório está feito (só se o estado ainda é o que foi enviado). */
  markReported(id: string, status: FollowupStatus, result: string): boolean {
    const res = this.db
      .prepare('UPDATE copiloto_followups SET reported = 1, last_result = ?, updated_at = ? WHERE id = ? AND local_status = ? AND reported = 0')
      .run(result, this.clock.now(), id, status)
    return Number(res.changes) > 0
  }

  /** 429, 5xx, rede: tenta de novo em `at`. */
  retryReports(ids: ReadonlyArray<string>, at: number, result: string): void {
    const st = this.db.prepare('UPDATE copiloto_followups SET report_attempts = report_attempts + 1, next_report_at = ?, last_result = ? WHERE id = ? AND reported = 0')
    this.tx(() => {
      for (const id of ids) st.run(at, result, id)
    })
  }

  // --- v0.8.0: envio automático (contrato v1.2) ---

  /**
   * Os que esperam e estão marcados para envio automático (ainda valendo), recebidos (ou adotados, v0.15.2) a partir de
   * `since` (quando a opção foi ligada), mais antigos primeiro.
   */
  listAutoWaiting(since: number): Array<FollowupRow & { jid: string }> {
    return (
      this.db
        .prepare(
          `SELECT * FROM copiloto_followups
            WHERE local_status = 'waiting' AND jid IS NOT NULL AND auto_send = 1 AND auto_off = 0
              AND COALESCE(media_state, 'ready') = 'ready'
              AND MAX(received_at, COALESCE(auto_adopted_at, received_at)) >= ?
            ORDER BY created_at, id`
        )
        .all(sinceArg(since)) as Row[]
    ).map((r) => toRow(r) as FollowupRow & { jid: string })
  }

  /** v0.15.2: quantos avulsos não tocados esperam o mentor fora do envio automático (o "N" do diálogo). */
  countAdoptable(since: number): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM copiloto_followups WHERE ${ADOPTABLE}`).get(sinceArg(since)) as Row).n
  }

  /** v0.15.2: adota (marca automático e a hora) os não tocados; quantos. */
  adoptWaiting(at: number, since: number): number {
    return Number(
      this.db
        .prepare(`UPDATE copiloto_followups SET auto_send = 1, auto_adopted_at = ?, auto_at = NULL, updated_at = ? WHERE ${ADOPTABLE}`)
        .run(at, at, sinceArg(since)).changes
    )
  }

  /** Grava o horário escolhido para o envio automático (null = escolher de novo na próxima volta). */
  setAutoAt(id: string, at: number | null): boolean {
    const res = this.db.prepare('UPDATE copiloto_followups SET auto_at = ? WHERE id = ?').run(at, id)
    return Number(res.changes) > 0
  }

  /** Mais uma tentativa automática posta na fila. */
  addAutoAttempt(id: string): void {
    this.db.prepare('UPDATE copiloto_followups SET auto_attempts = auto_attempts + 1 WHERE id = ?').run(id)
  }

  /** O envio automático deste item acabou: daqui em diante é o cartão da v1.1 (o mentor confirma). `true` se mudou. */
  setAutoOff(id: string): boolean {
    const res = this.db.prepare('UPDATE copiloto_followups SET auto_off = 1, auto_at = NULL, updated_at = ? WHERE id = ? AND auto_off = 0').run(this.clock.now(), id)
    return Number(res.changes) > 0
  }

  /** A opção foi desligada: os horários escolhidos deixam de valer (ligada de novo, escolhe outros). */
  clearAutoSchedule(): void {
    this.db.exec("UPDATE copiloto_followups SET auto_at = NULL WHERE local_status = 'waiting' AND auto_at IS NOT NULL")
  }

  // --- v0.16.0 (Adendo v3.0): o anexo do avulso ---

  /** O próximo avulso esperando com o anexo para baixar (já pode tentar), ou null. */
  mediaDue(now: number): FollowupRow | null {
    const r = this.db
      .prepare("SELECT * FROM copiloto_followups WHERE media_state = 'pending' AND local_status = 'waiting' AND media_next_at <= ? ORDER BY created_at, id LIMIT 1")
      .get(now) as Row | undefined
    return r ? toRow(r) : null
  }

  /** Quando o próximo anexo de avulso pode ser baixado (epoch ms), ou null. */
  mediaNextAt(): number | null {
    const r = this.db.prepare("SELECT MIN(media_next_at) AS t FROM copiloto_followups WHERE media_state = 'pending' AND local_status = 'waiting'").get() as Row
    return typeof r.t === 'number' ? r.t : null
  }

  /** O anexo baixou (`ready`, com o arquivo), falhou de vez (`failed`) ou tenta de novo em `nextAt`. */
  setMedia(id: string, c: { state?: 'ready' | 'failed'; path?: string | null; attempts?: number; nextAt?: number }): boolean {
    const set: string[] = []
    const args: Array<string | number | null> = []
    const put = (col: string, v: string | number | null | undefined) => {
      if (v === undefined) return
      set.push(`${col} = ?`)
      args.push(v)
    }
    put('media_state', c.state)
    put('media_path', c.path)
    put('media_attempts', c.attempts)
    put('media_next_at', c.nextAt)
    if (set.length === 0) return false
    return Number(this.db.prepare(`UPDATE copiloto_followups SET ${set.join(', ')} WHERE id = ? AND media_state = 'pending'`).run(...args, id).changes) > 0
  }

  /** O follow-up que um envio leva (pelo `send_id` gravado), ou null. */
  bySendId(sendId: number): FollowupRow | null {
    const r = this.db.prepare('SELECT * FROM copiloto_followups WHERE send_id = ? ORDER BY updated_at DESC LIMIT 1').get(sendId) as Row | undefined
    return r ? toRow(r) : null
  }

  /** Os envios (mensagem avulsa) deste follow-up: o id dele é o id do rascunho, dentro da chave de idempotência. */
  sendIdsOf(id: string, jid: string): number[] {
    return (
      this.db.prepare('SELECT id FROM sends WHERE kind = ? AND jid = ? AND idem_key LIKE ? ORDER BY id DESC').all('avulsa', jid, `avulsa:${jid}:${id}:%`) as Row[]
    ).map((r) => r.id as number)
  }

  /** Desligar a integração: esquece os follow-ups (os sem status voltam na próxima busca, se ligar de novo). */
  clearAll(): void {
    this.db.exec('DELETE FROM copiloto_followups')
  }

  /** Esquece os já confirmados pelo Copiloto há mais de `before`. */
  prune(before: number): void {
    this.db.prepare("DELETE FROM copiloto_followups WHERE (reported = 1 OR local_status = 'cancelled') AND updated_at < ?").run(before)
  }

  private tx(fn: () => void): void {
    if (this.db.isTransaction) {
      fn()
      return
    }
    this.db.exec('BEGIN')
    try {
      fn()
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
}
