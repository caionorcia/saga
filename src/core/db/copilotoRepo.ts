import type { DatabaseSync } from 'node:sqlite'
import { systemClock, type Clock } from '../clock'
import { formatPhone } from './repo'

type Row = Record<string, any>

/** Um evento na fila de saída do Copiloto. */
export interface OutboxRow {
  eventId: string
  jid: string
  payloadJson: string
  payloadHash: string
  attempts: number
}

/** Uma referência local do que mudou (`copiloto_dirty`). */
export interface DirtyRef {
  ref: string
  jid: string
}

/** O básico da conversa para o `chat` do evento. */
export interface ChatBasic {
  jid: string
  isGroup: boolean
  /** nome personalizado, da agenda/perfil, ou (individual) o número formatado; grupo sem nome: null */
  name: string | null
}

/** Alerta com a avaliação do mentor (👍/👎 do alerta, ou, no "esperando", o "Para responder" ligado a ele). */
export interface AlertFull {
  id: number
  jid: string
  kind: string
  detail: string
  msgId: string | null
  source: 'ai' | 'rule' | 'user'
  createdAt: number
  dismissedAt: number | null
  feedback: { verdict: 'up' | 'down'; reasonCode: string | null; reasonText: string | null; correctKind: string | null } | null
}

/** Tabelas da integração com o Copiloto da Saga (v0.5.0) e as leituras que montam os eventos. */
export class CopilotoRepo {
  constructor(
    private readonly db: DatabaseSync,
    private readonly clock: Clock = systemClock
  ) {}

  // --- fila de saída ---

  /**
   * Põe (ou troca) o evento na fila. Mesmo id com o mesmo conteúdo já aceito ou na fila: nada muda (`false`).
   * Conteúdo novo: volta a pendente, com as tentativas zeradas. `force` (v0.8.1, reenvio dos grupos): volta a pendente
   * mesmo com o mesmo conteúdo já aceito (o servidor faz upsert pelo id; a fila continua com uma linha por id).
   */
  upsert(eventId: string, jid: string, payloadJson: string, payloadHash: string, force = false): boolean {
    const res = this.db
      .prepare(
        `INSERT INTO copiloto_outbox(event_id, jid, payload_json, payload_hash, status, attempts, next_attempt_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'pending', 0, 0, ?5)
         ON CONFLICT(event_id) DO UPDATE SET
           jid = excluded.jid, payload_json = excluded.payload_json, payload_hash = excluded.payload_hash,
           status = 'pending', attempts = 0, next_attempt_at = 0, last_status = NULL, updated_at = excluded.updated_at
         WHERE copiloto_outbox.payload_hash <> excluded.payload_hash OR (?6 = 1 AND copiloto_outbox.status <> 'pending')`
      )
      .run(eventId, jid, payloadJson, payloadHash, this.clock.now(), force ? 1 : 0)
    return Number(res.changes) > 0
  }

  /** Os pendentes que já podem sair, mais antigos primeiro. */
  due(now: number, limit: number): OutboxRow[] {
    return (
      this.db
        .prepare(
          `SELECT event_id, jid, payload_json, payload_hash, attempts FROM copiloto_outbox
            WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY updated_at, rowid LIMIT ?`
        )
        .all(now, limit) as Row[]
    ).map((r) => ({ eventId: r.event_id, jid: r.jid, payloadJson: r.payload_json, payloadHash: r.payload_hash, attempts: r.attempts }))
  }

  /** Quando sai o próximo pendente (epoch ms), ou null sem pendentes. */
  nextDueAt(): number | null {
    const r = this.db.prepare("SELECT MIN(next_attempt_at) AS t FROM copiloto_outbox WHERE status = 'pending'").get() as Row
    return typeof r.t === 'number' ? r.t : null
  }

  /**
   * Fecha os eventos de um lote respondido (`done`) ou recusado (`invalid`). Só fecha se o conteúdo ainda é o que foi
   * enviado: uma versão mais nova que chegou durante o pedido continua pendente. O texto sai da fila.
   */
  finish(rows: ReadonlyArray<Pick<OutboxRow, 'eventId' | 'payloadHash'>>, status: 'done' | 'invalid', lastStatus: (id: string) => string): void {
    const st = this.db.prepare(
      `UPDATE copiloto_outbox SET status = ?1, payload_json = '', last_status = ?2, updated_at = ?3
        WHERE event_id = ?4 AND payload_hash = ?5 AND status = 'pending'`
    )
    this.tx(() => {
      for (const r of rows) st.run(status, lastStatus(r.eventId), this.clock.now(), r.eventId, r.payloadHash)
    })
  }

  /** Lote que falhou (429, 5xx, rede): tenta de novo em `nextAt`. */
  retryLater(rows: ReadonlyArray<Pick<OutboxRow, 'eventId' | 'payloadHash'>>, nextAt: number, lastStatus: string): void {
    const st = this.db.prepare(
      `UPDATE copiloto_outbox SET attempts = attempts + 1, next_attempt_at = ?1, last_status = ?2
        WHERE event_id = ?3 AND payload_hash = ?4 AND status = 'pending'`
    )
    this.tx(() => {
      for (const r of rows) st.run(nextAt, lastStatus, r.eventId, r.payloadHash)
    })
  }

  pendingCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM copiloto_outbox WHERE status = 'pending'").get() as Row).n
  }

  /** Tira da fila os pendentes de conversas que deixaram de ser de mentorados. Devolve quantos. */
  dropPendingExcept(jids: ReadonlySet<string>): number {
    const res = this.db
      .prepare("DELETE FROM copiloto_outbox WHERE status = 'pending' AND jid NOT IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify([...jids]))
    return Number(res.changes)
  }

  /** v0.12.0: tira da fila os pendentes desta conversa (grupo excluído à mão). Devolve quantos. */
  dropPendingOf(jid: string): number {
    return Number(this.db.prepare("DELETE FROM copiloto_outbox WHERE status = 'pending' AND jid = ?").run(jid).changes)
  }

  /** Esquece os eventos já aceitos há mais de `before` (só a impressão deles fica aqui). */
  pruneDone(before: number): void {
    this.db.prepare("DELETE FROM copiloto_outbox WHERE status <> 'pending' AND updated_at < ?").run(before)
  }

  /** Desligar: apaga a fila, as mudanças anotadas e a carga inicial feita. */
  clearAll(): void {
    this.db.exec('DELETE FROM copiloto_outbox; DELETE FROM copiloto_dirty; DELETE FROM copiloto_chats; DELETE FROM copiloto_media;')
  }

  // --- o que mudou ---

  takeDirty(limit: number): DirtyRef[] {
    return (this.db.prepare('SELECT ref, jid FROM copiloto_dirty ORDER BY rowid LIMIT ?').all(limit) as Row[]).map((r) => ({ ref: r.ref, jid: r.jid }))
  }

  dirtyCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM copiloto_dirty').get() as Row).n
  }

  removeDirty(refs: ReadonlyArray<string>): void {
    const st = this.db.prepare('DELETE FROM copiloto_dirty WHERE ref = ?')
    this.tx(() => {
      for (const r of refs) st.run(r)
    })
  }

  addDirty(refs: ReadonlyArray<DirtyRef>): void {
    const st = this.db.prepare('INSERT OR IGNORE INTO copiloto_dirty(ref, jid) VALUES (?, ?)')
    this.tx(() => {
      for (const r of refs) st.run(r.ref, r.jid)
    })
  }

  // --- carga inicial ---

  isBackfilled(jid: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM copiloto_chats WHERE jid = ?').get(jid)
  }

  /**
   * Carga inicial de uma conversa de mentorado: anota tudo dos últimos dias (mensagens, alertas, envios, o "Para
   * responder" e o resumo) para virar evento, e marca a conversa como feita. Devolve quantas mensagens anotou.
   */
  backfill(jid: string, since: number): number {
    let n = 0
    this.tx(() => {
      const ins = this.db.prepare('INSERT OR IGNORE INTO copiloto_dirty(ref, jid) VALUES (?, ?)')
      for (const id of this.backfillMessageIds(jid, since)) {
        ins.run(`m:${id}`, jid)
        n++
      }
      const extras = this.backfillExtras(jid, since)
      for (const id of extras.alerts) ins.run(`a:${id}`, jid)
      for (const id of extras.sends) ins.run(`x:${id}`, jid)
      ins.run(`r:${jid}`, jid)
      ins.run(`s:${jid}`, jid)
      this.markBackfilled(jid)
    })
    return n
  }

  /**
   * As mensagens da carga: as dos últimos dias. Grupo sem nenhuma nesse tempo leva a mais recente guardada (de quando for),
   * para o Copiloto saber que o grupo existe (exceção mantida no contrato v1.3); o resto mais antigo nunca vai.
   */
  backfillMessageIds(jid: string, since: number): string[] {
    const ids = (this.db.prepare('SELECT id FROM messages WHERE jid = ? AND ts >= ? ORDER BY ts, rowid').all(jid, since) as Row[]).map((r) => r.id as string)
    if (ids.length > 0 || !jid.endsWith('@g.us')) return ids
    const last = this.latestMessageId(jid)
    return last ? [last] : []
  }

  /** A mensagem mais recente guardada da conversa (id), ou null. */
  latestMessageId(jid: string): string | null {
    const r = this.db.prepare('SELECT id FROM messages WHERE jid = ? ORDER BY ts DESC, rowid DESC LIMIT 1').get(jid) as Row | undefined
    return r ? (r.id as string) : null
  }

  /** Os alertas e os envios diretos da carga (os mesmos de `backfill`). */
  backfillExtras(jid: string, since: number): { alerts: number[]; sends: number[] } {
    return {
      alerts: (this.db.prepare('SELECT id FROM alerts WHERE jid = ?1 AND (created_at >= ?2 OR dismissed_at IS NULL)').all(jid, since) as Row[]).map((r) => r.id as number),
      sends: (this.db.prepare("SELECT id FROM sends WHERE jid = ? AND status = 'sent' AND sent_at >= ?").all(jid, since) as Row[]).map((r) => r.id as number)
    }
  }

  markBackfilled(jid: string): void {
    this.db.prepare('INSERT OR REPLACE INTO copiloto_chats(jid, backfilled_at) VALUES (?, ?)').run(jid, this.clock.now())
  }

  /** Esquece a carga desta conversa (v0.8.1: ela deixou de casar; quando casar de novo, a carga é refeita). */
  forgetChat(jid: string): void {
    this.db.prepare('DELETE FROM copiloto_chats WHERE jid = ?').run(jid)
  }

  /** Os grupos ainda sem carga feita (candidatos a casar com o roster). */
  groupsNotBackfilled(): string[] {
    return (
      this.db.prepare("SELECT jid FROM contacts WHERE is_group = 1 AND jid NOT IN (SELECT jid FROM copiloto_chats) ORDER BY jid").all() as Row[]
    ).map((r) => r.jid as string)
  }

  /** Todos os grupos deste computador: os com conversa e os conhecidos só pela consulta de participantes. */
  groupJids(): string[] {
    return (
      this.db
        .prepare("SELECT jid FROM contacts WHERE is_group = 1 UNION SELECT group_jid FROM group_sizes WHERE group_jid LIKE '%@g.us' ORDER BY 1")
        .all() as Row[]
    ).map((r) => r.jid as string)
  }

  /**
   * v0.8.3: as mensagens de grupo na fila de saída: aceitas pelo Copiloto (`done`, com quantos grupos) e ainda pendentes.
   * Só contagens (a impressão dos aceitos fica 45 dias).
   */
  groupMessageCounts(): { groups: number; messages: number; pending: number } {
    const r = this.db
      .prepare(
        `SELECT COUNT(DISTINCT CASE WHEN status = 'done' THEN jid END) AS g,
                SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS m,
                SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS p
           FROM copiloto_outbox WHERE jid LIKE '%@g.us' AND event_id LIKE 'sz1:m:%'`
      )
      .get() as Row
    return { groups: r.g ?? 0, messages: r.m ?? 0, pending: r.p ?? 0 }
  }

  /** v0.8.3: os grupos com mensagem aceita pelo Copiloto e os ids (de evento) dessas mensagens. */
  doneGroupMessageIds(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>()
    for (const r of this.db
      .prepare("SELECT jid, event_id FROM copiloto_outbox WHERE status = 'done' AND jid LIKE '%@g.us' AND event_id LIKE 'sz1:m:%'")
      .all() as Row[]) {
      let set = out.get(r.jid)
      if (!set) out.set(r.jid, (set = new Set()))
      set.add(r.event_id)
    }
    return out
  }

  /** As mensagens de uma conversa (id e horário), da mais antiga para a mais nova. */
  messageIdsAsc(jid: string): Array<{ id: string; ts: number }> {
    return (this.db.prepare('SELECT id, ts FROM messages WHERE jid = ? ORDER BY ts, rowid').all(jid) as Row[]).map((r) => ({ id: r.id, ts: r.ts }))
  }

  chatCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM copiloto_chats').get() as Row).n
  }

  /** Esquece a carga das conversas que não são mais de mentorados (se voltarem, a carga é feita de novo). */
  forgetChatsExcept(jids: ReadonlySet<string>): void {
    this.db.prepare('DELETE FROM copiloto_chats WHERE jid NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify([...jids]))
  }

  // --- leituras para montar os eventos ---

  /** Todas as conversas (individuais e grupos). */
  listChats(): ChatBasic[] {
    return (this.db.prepare('SELECT jid, is_group, custom_name, push_name FROM contacts ORDER BY jid').all() as Row[]).map(toChat)
  }

  /** v0.9.0: o nome guardado do contato ou grupo (personalizado, agenda/perfil), sem cair no número; null se não houver. */
  rawName(jid: string): string | null {
    const r = this.db.prepare('SELECT custom_name, push_name FROM contacts WHERE jid = ?').get(jid) as Row | undefined
    return r ? (r.custom_name ?? r.push_name ?? null) : null
  }

  chat(jid: string): ChatBasic | null {
    const r = this.db.prepare('SELECT jid, is_group, custom_name, push_name FROM contacts WHERE jid = ?').get(jid) as Row | undefined
    return r ? toChat(r) : null
  }

  /** Quem participa do grupo: pela consulta de participantes e quem já mandou mensagem lá (telefone e/ou @lid). */
  groupParticipants(groupJid: string): string[] {
    return (
      this.db
        .prepare(
          `SELECT member_jid AS j FROM group_members WHERE group_jid = ?1
           UNION SELECT DISTINCT sender_jid FROM messages WHERE jid = ?1 AND sender_jid IS NOT NULL
           UNION SELECT DISTINCT sender_pn FROM messages WHERE jid = ?1 AND sender_pn IS NOT NULL`
        )
        .all(groupJid) as Row[]
    ).map((r) => r.j as string)
  }

  /** Os grupos de que esta pessoa participa (por qualquer forma do JID). */
  groupsOf(memberJids: ReadonlyArray<string>): string[] {
    return (
      this.db
        .prepare(
          `SELECT group_jid AS g FROM group_members WHERE member_jid IN (SELECT value FROM json_each(?1))
           UNION SELECT DISTINCT jid FROM messages WHERE sender_jid IN (SELECT value FROM json_each(?1)) AND jid LIKE '%@g.us'
           UNION SELECT DISTINCT jid FROM messages WHERE sender_pn IN (SELECT value FROM json_each(?1)) AND jid LIKE '%@g.us'`
        )
        .all(JSON.stringify(memberJids)) as Row[]
    ).map((r) => r.g as string)
  }

  getAlert(id: number): AlertFull | null {
    const r = this.db
      .prepare(
        `SELECT a.*, f.verdict AS f_verdict, f.reason_code AS f_code, f.reason_text AS f_text, f.correct_kind AS f_kind,
                rf.verdict AS r_verdict, rf.reason_code AS r_code, rf.reason_text AS r_text
           FROM alerts a
           LEFT JOIN alert_feedback f ON f.alert_id = a.id AND f.verdict IN ('up', 'down')
           LEFT JOIN reply_feedback rf ON rf.alert_id = a.id
          WHERE a.id = ?`
      )
      .get(id) as Row | undefined
    if (!r) return null
    let feedback: AlertFull['feedback'] = null
    if (r.f_verdict) feedback = { verdict: r.f_verdict, reasonCode: r.f_code ?? null, reasonText: r.f_text ?? null, correctKind: r.f_kind ?? null }
    else if (r.r_verdict) {
      feedback = { verdict: r.r_verdict === 'reply_not_needed' ? 'down' : 'up', reasonCode: r.r_code ?? null, reasonText: r.r_text ?? null, correctKind: null }
    }
    return {
      id: r.id,
      jid: r.jid,
      kind: r.kind,
      detail: r.detail,
      msgId: r.msg_id ?? null,
      source: r.source ?? 'ai',
      createdAt: r.created_at,
      dismissedAt: r.dismissed_at ?? null,
      feedback
    }
  }

  /** A mensagem mais nova do contato (não do mentor; v0.12.0: num grupo, nem da equipe da Saga) na conversa. */
  lastInbound(jid: string): { id: string; ts: number } | null {
    const r = this.db
      .prepare(
        `SELECT id, ts FROM messages WHERE jid = ?1 AND from_me = 0
            AND NOT (jid LIKE '%@g.us' AND (IFNULL(sender_jid, '') IN (SELECT jid FROM team_jids) OR IFNULL(sender_pn, '') IN (SELECT jid FROM team_jids)))
          ORDER BY ts DESC, rowid DESC LIMIT 1`
      )
      .get(jid) as Row | undefined
    return r ? { id: r.id, ts: r.ts } : null
  }

  /**
   * v0.12.1 (contrato v1.6): as mensagens mais novas do contato num grupo (não do mentor nem da equipe), da mais nova
   * para a mais antiga, com quem mandou e se mencionam o mentor (null = não se sabe).
   */
  recentInbound(jid: string, limit: number): Array<{ id: string; ts: number; senderJid: string | null; senderPn: string | null; mentionsOwner: boolean | null }> {
    const rows = this.db
      .prepare(
        `SELECT id, ts, sender_jid, sender_pn, mentions_owner FROM messages WHERE jid = ?1 AND from_me = 0
            AND NOT (jid LIKE '%@g.us' AND (IFNULL(sender_jid, '') IN (SELECT jid FROM team_jids) OR IFNULL(sender_pn, '') IN (SELECT jid FROM team_jids)))
          ORDER BY ts DESC, rowid DESC LIMIT ?2`
      )
      .all(jid, limit) as Row[]
    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      senderJid: r.sender_jid ?? null,
      senderPn: r.sender_pn ?? null,
      mentionsOwner: r.mentions_owner === 1 ? true : r.mentions_owner === 0 ? false : null
    }))
  }

  /** Quando a decisão do "Para responder" mudou por último (decisão guardada e avaliação do mentor). */
  replyUpdatedAt(jid: string): number | null {
    const r = this.db
      .prepare(
        `SELECT MAX(COALESCE((SELECT updated_at FROM reply_checks WHERE jid = ?1), 0),
                    COALESCE((SELECT MAX(created_at) FROM reply_feedback WHERE jid = ?1), 0)) AS t`
      )
      .get(jid) as Row
    return r.t > 0 ? r.t : null
  }

  /** O motivo que o mentor deu para "Não precisa responder" nesta mensagem, ou null. */
  replyReasonCode(jid: string, msgId: string): string | null {
    const r = this.db
      .prepare("SELECT reason_code FROM reply_feedback WHERE jid = ? AND msg_id = ? AND verdict = 'reply_not_needed'")
      .get(jid, msgId) as Row | undefined
    return r?.reason_code ?? null
  }

  /** Esta mensagem minha saiu pelo envio direto do SagaZap (confirmado pelo mentor)? */
  sentViaApp(jid: string, msgId: string): boolean {
    return !!this.db
      .prepare(
        `SELECT 1 FROM sends WHERE jid = ?1 AND status = 'sent'
            AND (wa_msg_id = ?2 OR EXISTS (SELECT 1 FROM json_each(sends.msg_ids_json) WHERE value = ?2)) LIMIT 1`
      )
      .get(jid, msgId)
  }

  // --- v0.16.0 (Adendo v3.0): anexos que vão ao Copiloto ---

  mediaGet(msgId: string): MediaRow | null {
    const r = this.db.prepare('SELECT * FROM copiloto_media WHERE msg_id = ?').get(msgId) as Row | undefined
    return r ? toMedia(r) : null
  }

  /** Anota um anexo novo (um que já existe fica como está). `true` se entrou. */
  mediaInsert(m: Omit<MediaRow, 'attempts' | 'nextAt' | 'lastStatus' | 'createdAt' | 'updatedAt' | 'uploadedAt' | 'remotePath' | 'sha256'> & { sha256?: string | null }): boolean {
    const now = this.clock.now()
    const res = this.db
      .prepare(
        `INSERT INTO copiloto_media(msg_id, jid, kind, status, local_path, mime, size, sha256, file_name, duration_sec, caption, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(msg_id) DO NOTHING`
      )
      .run(m.msgId, m.jid, m.kind, m.status, m.localPath, m.mime, m.size, m.sha256 ?? null, m.fileName, m.durationSec, m.caption, now, now)
    return Number(res.changes) > 0
  }

  /** Muda campos de um anexo (só os informados), opcionalmente só se o estado atual for um dos `from`. */
  mediaUpdate(msgId: string, c: Partial<Pick<MediaRow, 'status' | 'localPath' | 'mime' | 'size' | 'sha256' | 'remotePath' | 'attempts' | 'nextAt' | 'lastStatus' | 'uploadedAt'>>, from?: MediaStatus[]): boolean {
    const cols: Record<string, string> = {
      status: 'status',
      localPath: 'local_path',
      mime: 'mime',
      size: 'size',
      sha256: 'sha256',
      remotePath: 'remote_path',
      attempts: 'attempts',
      nextAt: 'next_at',
      lastStatus: 'last_status',
      uploadedAt: 'uploaded_at'
    }
    const set = ['updated_at = ?']
    const args: Array<string | number | null> = [this.clock.now()]
    for (const [k, col] of Object.entries(cols)) {
      const v = (c as Record<string, string | number | null | undefined>)[k]
      if (v === undefined) continue
      set.push(`${col} = ?`)
      args.push(v)
    }
    const where = from ? ' AND status IN (SELECT value FROM json_each(?))' : ''
    const res = this.db.prepare(`UPDATE copiloto_media SET ${set.join(', ')} WHERE msg_id = ?${where}`).run(...args, msgId, ...(from ? [JSON.stringify(from)] : []))
    return Number(res.changes) > 0
  }

  /** O próximo anexo baixado que já pode subir (mais antigo primeiro), ou null. */
  mediaDueUpload(now: number): MediaRow | null {
    const r = this.db.prepare("SELECT * FROM copiloto_media WHERE status = 'downloaded' AND next_at <= ? ORDER BY next_at, created_at LIMIT 1").get(now) as Row | undefined
    return r ? toMedia(r) : null
  }

  /** Quando o próximo anexo baixado pode subir (epoch ms), ou null. */
  mediaNextUploadAt(): number | null {
    const r = this.db.prepare("SELECT MIN(next_at) AS t FROM copiloto_media WHERE status = 'downloaded'").get() as Row
    return typeof r.t === 'number' ? r.t : null
  }

  /** v0.16.0 (diagnóstico): anexos que subiram desde `since` e quantos esperam (download ou subida). */
  mediaCounts(since: number): { uploadedToday: number; queued: number } {
    const r = this.db
      .prepare(
        `SELECT SUM(CASE WHEN status = 'uploaded' AND uploaded_at >= ? THEN 1 ELSE 0 END) AS u,
                SUM(CASE WHEN status IN ('queued', 'downloaded') THEN 1 ELSE 0 END) AS q FROM copiloto_media`
      )
      .get(since) as Row
    return { uploadedToday: r.u ?? 0, queued: r.q ?? 0 }
  }

  /** Os anexos esperando o download (para pôr de novo na fila do WhatsApp ao abrir). */
  mediaQueued(limit: number): Array<{ msgId: string; ts: number }> {
    return (
      this.db
        .prepare("SELECT c.msg_id, COALESCE(m.ts, 0) AS ts FROM copiloto_media c LEFT JOIN messages m ON m.id = c.msg_id WHERE c.status = 'queued' ORDER BY c.created_at LIMIT ?")
        .all(limit) as Row[]
    ).map((r) => ({ msgId: r.msg_id, ts: r.ts }))
  }

  /** v0.16.0: quantas mensagens dos grupos coletivos o Copiloto já aceitou (só contagem). */
  doneMessagesIn(jids: ReadonlyArray<string>): number {
    if (jids.length === 0) return 0
    return (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM copiloto_outbox WHERE status = 'done' AND event_id LIKE 'sz1:m:%' AND jid IN (SELECT value FROM json_each(?))")
        .get(JSON.stringify(jids)) as Row
    ).n
  }

  // --- histórico importado (v0.19.0, Adendo v3.2) ---

  /**
   * As mensagens da conversa com horário em [from, to), em ordem (horário, ordem de chegada), depois do cursor (a última
   * já enviada). Só ids, horários e a posição: o evento é montado pela mensagem inteira.
   */
  historyPage(jid: string, from: number, to: number, after: { ts: number; row: number } | null, limit: number): Array<{ id: string; ts: number; row: number }> {
    const a = after ?? { ts: -Infinity, row: -1 }
    return (
      this.db
        .prepare(
          `SELECT id, ts, rowid AS row FROM messages
            WHERE jid = ?1 AND ts >= ?2 AND ts < ?3 AND (ts > ?4 OR (ts = ?4 AND rowid > ?5))
            ORDER BY ts, rowid LIMIT ?6`
        )
        .all(jid, from, to, Number.isFinite(a.ts) ? a.ts : -1e15, a.row, limit) as Row[]
    ).map((r) => ({ id: r.id as string, ts: r.ts as number, row: r.row as number }))
  }

  /** A mensagem mais recente (epoch ms) de cada conversa da lista (sem mensagem: fora do mapa). */
  lastTsOf(jids: ReadonlyArray<string>): Map<string, number> {
    if (jids.length === 0) return new Map()
    const rows = this.db
      .prepare('SELECT jid, MAX(ts) AS t FROM messages WHERE jid IN (SELECT value FROM json_each(?)) GROUP BY jid')
      .all(JSON.stringify(jids)) as Row[]
    return new Map(rows.map((r) => [r.jid as string, r.t as number]))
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

export type MediaStatus = 'queued' | 'downloaded' | 'uploaded' | 'unavailable' | 'too_large' | 'failed'

/** v0.16.0: um anexo de mensagem que vai ao Copiloto (`copiloto_media`). */
export interface MediaRow {
  msgId: string
  jid: string
  kind: 'image' | 'audio' | 'video' | 'document' | 'sticker'
  status: MediaStatus
  localPath: string | null
  mime: string | null
  size: number | null
  sha256: string | null
  fileName: string | null
  durationSec: number | null
  caption: string | null
  remotePath: string | null
  attempts: number
  nextAt: number
  lastStatus: string | null
  createdAt: number
  updatedAt: number
  uploadedAt: number | null
}

function toMedia(r: Row): MediaRow {
  return {
    msgId: r.msg_id,
    jid: r.jid,
    kind: r.kind,
    status: r.status,
    localPath: r.local_path ?? null,
    mime: r.mime ?? null,
    size: r.size ?? null,
    sha256: r.sha256 ?? null,
    fileName: r.file_name ?? null,
    durationSec: r.duration_sec ?? null,
    caption: r.caption ?? null,
    remotePath: r.remote_path ?? null,
    attempts: r.attempts ?? 0,
    nextAt: r.next_at ?? 0,
    lastStatus: r.last_status ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    uploadedAt: r.uploaded_at ?? null
  }
}

function toChat(r: Row): ChatBasic {
  const isGroup = r.is_group === 1
  // v0.12.5: conversa individual pelo @lid sem nome: sem nome aqui (o número do @lid nunca vira nome)
  return { jid: r.jid, isGroup, name: r.custom_name ?? r.push_name ?? (isGroup || r.jid.endsWith('@lid') ? null : formatPhone(r.jid)) }
}
