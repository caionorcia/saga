import type { DatabaseSync } from 'node:sqlite'
import { systemClock, type Clock } from '../clock'
import type { CampaignOutcome, CampaignStatus } from '../../shared/copiloto'
import type { PendingCampaign } from '../copiloto/followups'

type Row = Record<string, any>

/** Uma campanha no privado no banco (`copiloto_campaigns`, v0.14.0). */
export interface CampaignRow {
  id: string
  targetJson: string
  author: string | null
  createdAt: number
  receivedAt: number
  jid: string | null
  text: string
  sendAfter: number
  endDay: number | null
  guidelines: string | null
  status: CampaignStatus
  reason: string | null
  finalText: string | null
  plannedAt: number | null
  dispatchedAt: number | null
  sendId: number | null
  sendError: string | null
  sentAt: number | null
  repliedAt: number | null
  handledTs: number
  outcome: CampaignOutcome | null
  summary: string | null
  updatedAt: number
  /** v0.15.0: o `send_mode` como veio (null nas de antes) */
  sendMode: string | null
  /** v0.15.0: quando o envio automático sai (epoch ms) */
  autoAt: number | null
  /** v0.15.0: o automático acabou para este item (volta ao cartão) */
  autoOff: boolean
  autoAttempts: number
  /** v0.15.0: o envio atual foi posto na fila pelo envio automático */
  autoSent: boolean
  /** v0.15.0: adotada no envio automático ao ligar a opção ("Sim" no diálogo), epoch ms; null = não */
  autoAdoptedAt: number | null
}

function toRow(r: Row): CampaignRow {
  return {
    id: r.id,
    targetJson: r.target_json,
    author: r.author ?? null,
    createdAt: r.created_at,
    receivedAt: r.received_at,
    jid: r.jid ?? null,
    text: r.text,
    sendAfter: r.send_after,
    endDay: r.end_day ?? null,
    guidelines: r.guidelines ?? null,
    status: r.status,
    reason: r.reason ?? null,
    finalText: r.final_text ?? null,
    plannedAt: r.planned_at ?? null,
    dispatchedAt: r.dispatched_at ?? null,
    sendId: r.send_id ?? null,
    sendError: r.send_error ?? null,
    sentAt: r.sent_at ?? null,
    repliedAt: r.replied_at ?? null,
    handledTs: r.handled_ts ?? 0,
    outcome: r.outcome ?? null,
    summary: r.summary ?? null,
    updatedAt: r.updated_at,
    sendMode: r.send_mode ?? null,
    autoAt: r.auto_at ?? null,
    autoOff: r.auto_off === 1,
    autoAttempts: r.auto_attempts ?? 0,
    autoSent: r.auto_sent === 1,
    autoAdoptedAt: r.auto_adopted_at ?? null
  }
}

export type CampaignPatch = Partial<Pick<CampaignRow, 'jid' | 'status' | 'reason' | 'finalText' | 'plannedAt' | 'dispatchedAt' | 'sendId' | 'sendError' | 'sentAt' | 'repliedAt' | 'handledTs' | 'outcome' | 'summary' | 'autoAt' | 'autoOff' | 'autoAttempts' | 'autoSent'>>

const COLUMN: Record<keyof CampaignPatch, string> = {
  jid: 'jid',
  status: 'status',
  reason: 'reason',
  finalText: 'final_text',
  plannedAt: 'planned_at',
  dispatchedAt: 'dispatched_at',
  sendId: 'send_id',
  sendError: 'send_error',
  sentAt: 'sent_at',
  repliedAt: 'replied_at',
  handledTs: 'handled_ts',
  outcome: 'outcome',
  summary: 'summary',
  autoAt: 'auto_at',
  autoOff: 'auto_off',
  autoAttempts: 'auto_attempts',
  autoSent: 'auto_sent'
}

/**
 * Campanhas no privado. Mudanças condicionais ao estado atual (`from`): uma campanha encerrada nunca volta a andar, e
 * um envio que já foi para a fila nunca é trocado por outro.
 */
export class CampaignRepo {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: Clock = systemClock
  ) {}

  /** Guarda uma campanha nova (dedupe pelo id). `true` se entrou. */
  insert(c: PendingCampaign, jid: string | null, status: CampaignStatus, reason: string | null = null): boolean {
    const now = this.clock.now()
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO copiloto_campaigns(id, target_json, author, created_at, received_at, jid, text, send_after, end_day, guidelines, status, reason, updated_at, send_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(c.id, JSON.stringify(c.target), c.author, c.createdAt, now, jid, c.text, c.sendAfter, c.endDay, c.guidelines, status, reason, now, c.sendModeRaw)
    return Number(res.changes) > 0
  }

  get(id: string): CampaignRow | null {
    const r = this.db.prepare('SELECT * FROM copiloto_campaigns WHERE id = ?').get(id) as Row | undefined
    return r ? toRow(r) : null
  }

  has(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM copiloto_campaigns WHERE id = ?').get(id)
  }

  /**
   * As que ainda andam (com conversa local): as que não saíram e as que saíram há menos de `trackMs` (respostas novas
   * ainda são relatadas). Mais antigas primeiro.
   */
  listActive(trackMs: number): Array<CampaignRow & { jid: string }> {
    const since = this.clock.now() - trackMs
    return (
      this.db
        .prepare(
          `SELECT * FROM copiloto_campaigns WHERE jid IS NOT NULL AND (status IN ('waiting', 'approved', 'sending', 'sent') OR (status = 'responded' AND sent_at >= ?))
           ORDER BY send_after, created_at, id`
        )
        .all(since) as Row[]
    ).map((r) => toRow(r) as CampaignRow & { jid: string })
  }

  /** O que a interface mostra: as que andam e, por `recentMs`, as encerradas (menos as paradas pela equipe). */
  listVisible(trackMs: number, recentMs: number): Array<CampaignRow & { jid: string }> {
    const now = this.clock.now()
    return (
      this.db
        .prepare(
          `SELECT * FROM copiloto_campaigns WHERE jid IS NOT NULL AND (status IN ('waiting', 'approved', 'sending', 'sent') OR (status = 'responded' AND sent_at >= ?)
             OR (status <> 'cancelled' AND updated_at >= ?))
           ORDER BY send_after, created_at, id`
        )
        .all(now - trackMs, now - recentMs) as Row[]
    ).map((r) => toRow(r) as CampaignRow & { jid: string })
  }

  /** Quantas ainda não saíram e o próximo envio já confirmado. */
  queueStats(): { queued: number; nextAt: number | null } {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n, MIN(CASE WHEN status = 'approved' THEN planned_at END) AS next
         FROM copiloto_campaigns WHERE jid IS NOT NULL AND status IN ('waiting', 'approved', 'sending')`
      )
      .get() as Row
    return { queued: r.n, nextAt: typeof r.next === 'number' ? r.next : null }
  }

  /** O último envio de campanha posto na fila do WhatsApp (o ritmo de 5 min conta daqui); null = nenhum. */
  lastDispatchAt(): number | null {
    const r = this.db.prepare('SELECT MAX(dispatched_at) AS t FROM copiloto_campaigns').get() as Row
    return typeof r.t === 'number' ? r.t : null
  }

  /** v0.15.0: o último envio AUTOMÁTICO de campanha posto na fila; null = nenhum. */
  lastAutoDispatchAt(): number | null {
    const r = this.db.prepare('SELECT MAX(dispatched_at) AS t FROM copiloto_campaigns WHERE auto_sent = 1').get() as Row
    return typeof r.t === 'number' ? r.t : null
  }

  /**
   * O horário mais tarde já reservado por uma campanha confirmada ou (v0.15.0) por um envio automático agendado (menos
   * `exceptId`); null = nenhum.
   */
  lastPlannedAt(exceptId: string | null = null): number | null {
    const r = this.db
      .prepare(
        `SELECT MAX(t) AS t FROM (
           SELECT planned_at AS t FROM copiloto_campaigns WHERE status = 'approved' AND id <> ?1
           UNION ALL SELECT auto_at AS t FROM copiloto_campaigns WHERE status = 'waiting' AND auto_off = 0 AND auto_at IS NOT NULL AND id <> ?1)`
      )
      .get(exceptId ?? '') as Row
    return typeof r.t === 'number' ? r.t : null
  }

  /** v0.15.0: a opção desligada (ou o freio): os horários automáticos escolhidos são esquecidos (ligada de novo, refaz). */
  clearAutoSchedule(): void {
    this.db.prepare("UPDATE copiloto_campaigns SET auto_at = NULL WHERE status = 'waiting' AND auto_at IS NOT NULL").run()
  }

  /**
   * v0.15.0: as campanhas que esperam o mentor sem terem sido tocadas (send_mode "auto", nunca editadas, confirmadas,
   * recusadas nem tentadas): as que o "Sim" do diálogo ao ligar a opção adota.
   */
  private static readonly UNTOUCHED = `status = 'waiting' AND jid IS NOT NULL AND send_mode = 'auto' AND auto_off = 0 AND auto_attempts = 0 AND final_text IS NULL AND send_error IS NULL AND send_id IS NULL`

  countAdoptable(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM copiloto_campaigns WHERE ${CampaignRepo.UNTOUCHED}`).get() as Row).n
  }

  /** Adota (marca a hora) as não tocadas; quantas. */
  adoptWaiting(at: number): number {
    return Number(this.db.prepare(`UPDATE copiloto_campaigns SET auto_adopted_at = ?, auto_at = NULL, updated_at = ? WHERE ${CampaignRepo.UNTOUCHED}`).run(at, at).changes)
  }

  /** v0.15.0: as campanhas saindo por envio automático (para cancelar o que só está na fila). */
  listAutoSending(): Array<CampaignRow & { jid: string }> {
    return (this.db.prepare("SELECT * FROM copiloto_campaigns WHERE status = 'sending' AND auto_sent = 1 AND jid IS NOT NULL").all() as Row[]).map(
      (r) => toRow(r) as CampaignRow & { jid: string }
    )
  }

  /** A campanha que leva este envio (pelo `send_id`), ou null. */
  bySendId(sendId: number): CampaignRow | null {
    const r = this.db.prepare('SELECT * FROM copiloto_campaigns WHERE send_id = ? LIMIT 1').get(sendId) as Row | undefined
    return r ? toRow(r) : null
  }

  /** Muda campos; com `from`, só se o estado atual for um deles. `true` se mudou. */
  patch(id: string, p: CampaignPatch, from?: ReadonlyArray<CampaignStatus>): boolean {
    const set: string[] = ['updated_at = ?']
    const args: Array<string | number | null> = [this.clock.now()]
    for (const [k, v] of Object.entries(p) as Array<[keyof CampaignPatch, unknown]>) {
      if (v === undefined) continue
      set.push(`${COLUMN[k]} = ?`)
      args.push(v === null ? null : typeof v === 'boolean' ? (v ? 1 : 0) : (v as string | number))
    }
    const where = from ? ' AND status IN (SELECT value FROM json_each(?))' : ''
    const res = this.db.prepare(`UPDATE copiloto_campaigns SET ${set.join(', ')} WHERE id = ?${where}`).run(...args, id, ...(from ? [JSON.stringify(from)] : []))
    return Number(res.changes) > 0
  }

  clearAll(): void {
    this.db.exec('DELETE FROM copiloto_campaigns')
  }

  /** Esquece as encerradas (e as que saíram e já não são acompanhadas) há mais de `before`. */
  prune(before: number): void {
    this.db.prepare(`DELETE FROM copiloto_campaigns WHERE status NOT IN ('waiting', 'approved', 'sending', 'sent') AND updated_at < ?`).run(before)
  }
}
