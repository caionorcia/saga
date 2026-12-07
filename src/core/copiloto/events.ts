/**
 * Copiloto da Saga: os eventos do contrato v1 montados a partir das tabelas locais, só para conversas de mentorados.
 * - Individual: entra se o telefone da conversa está no roster.
 * - Grupo: entra se algum participante (consulta de participantes + quem já mandou mensagem) está no roster;
 *   `chat.phones` leva só esses telefones. Telefone de quem não é mentorado nunca entra num evento.
 * - @lid: vale o telefone que o app já conhece para ele (`pnForLid`); sem telefone, não casa.
 * - v0.12.0 (contrato v1.5): mentorado = telefone em `phones` e fora de `team_phones`. Grupo só com gente da equipe não
 *   casa; grupo excluído à mão ("Não enviar este grupo ao Copiloto") nunca vira evento. Quem manda no grupo: mentorado →
 *   telefone + nome; equipe → telefone + nome + `is_mentor: true`; qualquer outro → só o nome de WhatsApp.
 */
import { formatPhone, senderOf, type ContactRow, type MessageRow, type Repo } from '../db/repo'
import { isRealName, personJid, resolvePnJid } from '../wa/jid'
import { REPLY_REASON_LABELS, type ReplyReasonCode } from '../../shared/feedback'
import {
  alertEventId,
  chatKey,
  isMenteePhone,
  isTeamPhone,
  messageEventId,
  resolvePhone,
  replyStateEventId,
  sha256hex,
  summaryEventId
} from './identity'

export interface Chat {
  key: string
  kind: 'individual' | 'group'
  name: string | null
  phones: string[]
  /**
   * v0.16.0 (Adendo v3.0): grupo coletivo escolhido em "Grupos da mentoria" (a chave da marca, ex.: `comunidade_saga`).
   * `phones` vem vazio; o Copiloto liga cada mensagem ao mentorado pelo remetente. Sem reply_state, alertas nem resumos.
   */
  collective?: string
}

/** v0.16.0 (Adendo v3.0): o anexo que o Copiloto já tem (subido ao Storage dele). */
export interface MessageMedia {
  path: string
  mime: string
  size: number
  kind: 'image' | 'audio' | 'video' | 'document' | 'sticker'
  file_name: string | null
  duration_sec: number | null
  caption: string | null
}

export interface MessageEvent {
  type: 'message'
  id: string
  chat: Chat
  direction: 'inbound' | 'outbound'
  sender: { phone: string | null; name: string | null; is_mentor: boolean }
  message_type: 'text' | 'audio' | 'image' | 'video' | 'document' | 'other'
  sent_at: string
  text: string | null
  is_transcription: boolean
  /** v0.19.0 (Adendo v3.2): `skipped` só no histórico importado (áudio antigo sem transcrição guardada; não é transcrito) */
  transcription_status: 'done' | 'failed' | 'unavailable' | 'pending' | 'skipped' | null
  has_media: boolean
  sent_via_sagazap: boolean
  /** v0.16.0: só depois de o arquivo subir ao Copiloto (o mesmo id é reenviado com ele) */
  media?: MessageMedia
  /**
   * v0.19.0 (Adendo v3.2, contrato v1.8): mensagem do "Importar histórico (12 meses)", anterior à janela dos 30 dias. Só
   * nesses eventos (ausente nos de sempre). O Copiloto guarda sem criar alerta, pendência, resposta nem análise.
   */
  historical?: true
}

export interface AlertEvent {
  type: 'alert'
  id: string
  chat: Chat
  kind: 'urgente' | 'desanimo' | 'reuniao' | 'travado' | 'esperando'
  detail: string
  message_id: string | null
  source: 'ai' | 'rule' | 'user'
  created_at: string
  status: 'open' | 'dismissed'
  dismissed_at: string | null
  feedback: null | { verdict: 'up' | 'down'; reason_code: string | null; reason_text: string | null; correct_kind: string | null }
}

export interface ReplyStateEvent {
  type: 'reply_state'
  id: string
  chat: Chat
  last_inbound_message_id: string | null
  waiting_since: string | null
  needs_reply: boolean | null
  decided_by: 'rule' | 'ai' | 'mentor' | null
  reason: string | null
  resolution: null | 'replied' | 'replied_in_group' | 'not_needed'
  updated_at: string
  /**
   * v0.12.1 (contrato v1.6), só em grupo: a última mensagem do mentorado menciona o mentor com @ (o telefone ou o @lid
   * dele em `mentionedJid`). Ausente quando não se sabe (nunca false sem saber).
   */
  mentions_me?: boolean
}

export interface SummaryEvent {
  type: 'summary'
  id: string
  chat: Chat
  summary: string
  last_message_id: string | null
  generated_at: string
}

export type CopilotoEvent = MessageEvent | AlertEvent | ReplyStateEvent | SummaryEvent

/** Um evento pronto para a fila: o id, a conversa local (para filtrar depois) e o JSON. */
export interface BuiltEvent {
  id: string
  jid: string
  event: CopilotoEvent
}

const iso = (ms: number): string => new Date(ms).toISOString()

/** Rótulos que o SagaZap grava no texto de mídia sem legenda (`wa/normalize.ts`). */
export function messageType(m: MessageRow): MessageEvent['message_type'] {
  if (m.kind === 'text') return 'text'
  if (m.kind === 'audio') return 'audio'
  const t = m.text ?? ''
  if (t === '[imagem]') return 'image'
  if (t === '[vídeo]') return 'video'
  if (t.startsWith('[documento:')) return 'document'
  return 'other'
}

const NOT_MEDIA = new Set(['[localização]', '[contato]'])

/** v0.12.1: quantas mensagens do contato (as mais novas) o `mentions_me` olha para achar a última do mentorado */
export const MENTIONS_LOOKBACK = 50

export interface BuilderDeps {
  repo: Repo
  /** hashes do roster (`sha256hex("sagazap-v1:" + telefone)`) */
  roster: ReadonlySet<string>
  /** v0.12.0 (contrato v1.5): hashes da equipe (`team_phones`, mesmo formato); ausente = ninguém é da equipe */
  team?: ReadonlySet<string>
  /** v0.12.0: grupos que o mentor tirou do Copiloto ("Não enviar este grupo ao Copiloto"): nunca viram evento */
  excluded?: ReadonlySet<string>
  /** o telefone que o app conhece para um @lid (JID `@s.whatsapp.net`), ou null */
  pnForLid?: (lid: string) => string | null
  /**
   * v0.9.0 (contrato v1.3): mensagens (e envios) com horário antes disto (epoch ms; os últimos 30 dias) nunca viram
   * evento `message`, por nenhum caminho (captura, carga, reenvio, renome de grupo, transcrição nova).
   */
  minTs?: number
  /**
   * v0.16.0 (Adendo v3.0): os grupos coletivos (JID → chave da marca em "Grupos da mentoria", com o grupo de avisos da
   * comunidade). Vão sem exigir mentorado; a exclusão à mão continua valendo.
   */
  collective?: ReadonlyMap<string, string>
}

/**
 * Monta os eventos de uma volta. Guarda em cache as conversas e a lista de contatos (uma consulta por volta).
 * Toda função devolve null (ou vazio) para o que não é de mentorado.
 */
export class EventBuilder {
  private chats = new Map<string, Chat | null>()
  private contacts: Map<string, ContactRow> | null = null

  constructor(private readonly deps: BuilderDeps) {}

  /** O telefone normalizado de um JID de pessoa (telefone ou @lid já mapeado), ou null. */
  phoneOf(jid: string | null | undefined): string | null {
    return resolvePhone(jid, this.deps.pnForLid)
  }

  /**
   * v0.11.2: o nome que quem mandou usa no WhatsApp: o pushName da mensagem; senão o guardado para a pessoa (perfil/notify,
   * nome verificado, agenda), pelo telefone ou pelo @lid; senão null. Nunca número como nome.
   */
  senderName(m: MessageRow): string | null {
    if (isRealName(m.senderName)) return m.senderName.trim()
    const pn = resolvePnJid(senderOf(m), this.deps.pnForLid)
    try {
      return this.deps.repo.personName([m.senderPn, pn, personJid(m.senderJid)])
    } catch {
      return null
    }
  }

  private personNameOf(jid: string): string | null {
    try {
      return this.deps.repo.personName([jid, resolvePnJid(jid, this.deps.pnForLid)])
    } catch {
      return null
    }
  }

  /** O telefone (normalizado) se for de mentorado (no roster e fora da equipe), ou null. */
  private rosterPhone(jid: string | null | undefined): string | null {
    const p = this.phoneOf(jid)
    return p && isMenteePhone(p, this.deps.roster, this.deps.team) ? p : null
  }

  /** v0.12.0: o telefone (normalizado) se for de alguém da equipe da Saga, ou null. */
  teamPhone(jid: string | null | undefined): string | null {
    const p = this.phoneOf(jid)
    return p && isTeamPhone(p, this.deps.team) ? p : null
  }

  /** A conversa como vai no evento, ou null se não for de mentorado. */
  chat(jid: string): Chat | null {
    if (this.chats.has(jid)) return this.chats.get(jid)!
    const out = this.computeChat(jid)
    this.chats.set(jid, out)
    return out
  }

  /**
   * Os telefones (do roster) dos participantes do grupo, em ordem; vazio = não é grupo de mentorado. v0.12.0: só os de
   * mentorado (fora da equipe): um grupo só com gente da equipe dá vazio.
   */
  groupPhones(jid: string): string[] {
    const phones = new Set<string>()
    for (const p of this.deps.repo.copiloto.groupParticipants(jid)) {
      const ph = this.rosterPhone(p)
      if (ph) phones.add(ph)
    }
    return [...phones].sort()
  }

  /** v0.16.0: a conversa é um grupo coletivo (vai como `chat.collective`)? */
  isCollective(jid: string): boolean {
    return !!this.chat(jid)?.collective
  }

  private computeChat(jid: string): Chat | null {
    if (this.deps.excluded?.has(jid)) return null
    const c = this.deps.repo.copiloto.chat(jid)
    if (!c) return null
    // v0.16.0 (Adendo v3.0): grupo coletivo: sem exigir mentorado nem a regra "só da equipe"; telefones vazios
    const slot = c.isGroup ? this.deps.collective?.get(jid) : undefined
    if (slot) return { key: chatKey(jid), kind: 'group', name: c.name, phones: [], collective: slot }
    if (c.isGroup) {
      const phones = this.groupPhones(jid)
      if (phones.length === 0) return null
      return { key: chatKey(jid), kind: 'group', name: c.name, phones }
    }
    const phone = this.rosterPhone(jid)
    if (!phone) return null
    // v0.12.5: conversa pelo @lid sem nome guardado: o nome de WhatsApp da pessoa, senão o telefone (é mentorado)
    return { key: chatKey(jid), kind: 'individual', name: c.name ?? this.personNameOf(jid) ?? formatPhone(`${phone}@s.whatsapp.net`), phones: [phone] }
  }

  /** v0.9.0: a mensagem está dentro da janela que vai ao Copiloto (os últimos 30 dias). */
  inWindow(ts: number): boolean {
    return this.deps.minTs === undefined || ts >= this.deps.minTs
  }

  /**
   * Exceção pedida pelo mentor (follow-ups precisam do grupo no Copiloto): grupo de mentorado sem mensagem nos últimos 30
   * dias manda a mensagem mais recente guardada (de quando for). Só essa; o resto mais antigo fica só aqui.
   */
  private latestOfIdleGroup(m: MessageRow): boolean {
    // v0.16.0: grupo coletivo: só os últimos 30 dias e as novas
    if (!m.jid.endsWith('@g.us') || this.deps.collective?.has(m.jid)) return false
    const latest = this.deps.repo.copiloto.latestMessageId(m.jid)
    return latest === m.id
  }

  message(m: MessageRow): BuiltEvent | null {
    if (!this.inWindow(m.ts) && !this.latestOfIdleGroup(m)) return null
    const chat = this.chat(m.jid)
    if (!chat) return null
    return this.build(m, chat, false)
  }

  /**
   * v0.19.0 (Adendo v3.2): a mensagem como evento do histórico importado (`historical: true`): o mesmo id e os mesmos
   * campos (remetente pelas mesmas regras), sem `media` (o anexo antigo não é baixado) e, no áudio sem transcrição
   * guardada, `text: null` + `transcription_status: "skipped"` (áudio antigo não é transcrito). Quem chama escolhe o
   * período (antes da janela dos 30 dias); aqui só vale a regra das conversas (mentorado, coletivo, exclusão à mão).
   */
  historical(m: MessageRow): BuiltEvent | null {
    const chat = this.chat(m.jid)
    if (!chat) return null
    return this.build(m, chat, true)
  }

  private build(m: MessageRow, chat: Chat, historical: boolean): BuiltEvent {
    const repo = this.deps.repo
    let sender: MessageEvent['sender']
    if (m.fromMe) sender = { phone: null, name: null, is_mentor: true }
    else if (chat.kind === 'individual') sender = { phone: chat.phones[0], name: chat.name, is_mentor: false }
    else {
      // v0.10.1: o telefone de quem mandou (guardado na mensagem ou pelo par @lid → telefone); nunca o @lid. Só de
      // mentorado ou da equipe (o telefone de quem não está no roster não sai do computador)
      const who = senderOf(m)
      // v0.12.0 (contrato v1.5): equipe primeiro (um telefone nas duas listas é da equipe)
      const team = this.teamPhone(who)
      // v0.11.2: o nome de WhatsApp de quem mandou, de qualquer pessoa; nunca número, @lid ou telefone como nome
      if (team) sender = { phone: team, name: this.senderName(m), is_mentor: true }
      else sender = { phone: this.rosterPhone(who), name: this.senderName(m), is_mentor: false }
    }
    const isAudio = m.kind === 'audio'
    const transcribed = isAudio && m.transcriptStatus === 'done' && !!m.transcript
    const id = messageEventId(m.jid, m.id)
    const event: MessageEvent = {
      type: 'message',
      id,
      chat,
      direction: m.fromMe ? 'outbound' : 'inbound',
      sender,
      message_type: messageType(m),
      sent_at: iso(m.ts),
      text: isAudio ? (transcribed ? m.transcript : null) : m.text,
      is_transcription: transcribed,
      transcription_status: isAudio ? (historical && !transcribed ? 'skipped' : (m.transcriptStatus ?? 'pending')) : null,
      has_media: m.kind !== 'text' && !NOT_MEDIA.has(m.text ?? ''),
      sent_via_sagazap: m.fromMe && repo.copiloto.sentViaApp(m.jid, m.id)
    }
    if (historical) {
      event.historical = true
      return { id, jid: m.jid, event }
    }
    const media = event.has_media ? this.media(m.id) : null
    if (media) {
      event.media = media
      // com o anexo guardado, o tipo vem dele (uma foto com legenda também é imagem)
      if (media.kind === 'image' || media.kind === 'video' || media.kind === 'document' || media.kind === 'audio') event.message_type = media.kind
    }
    return { id, jid: m.jid, event }
  }

  /** v0.16.0: o anexo já subido ao Copiloto desta mensagem, ou null. */
  private media(msgId: string): MessageMedia | null {
    let r: ReturnType<Repo['copiloto']['mediaGet']>
    try {
      r = this.deps.repo.copiloto.mediaGet(msgId)
    } catch {
      return null
    }
    if (!r || r.status !== 'uploaded' || !r.remotePath || !r.mime || r.size === null) return null
    return { path: r.remotePath, mime: r.mime, size: r.size, kind: r.kind, file_name: r.fileName, duration_sec: r.durationSec, caption: r.caption }
  }

  /** Um envio direto confirmado: a mensagem do mentor (a da conversa, se o eco já chegou; senão a do envio). */
  send(sendId: number): BuiltEvent | null {
    const s = this.deps.repo.sends.get(sendId)
    if (!s || s.status !== 'sent' || !s.waMsgId) return null
    const echo = this.deps.repo.getMessage(s.waMsgId)
    if (echo && echo.jid === s.jid) return this.message(echo)
    if (!this.inWindow(s.sentAt ?? s.queuedAt)) return null
    const chat = this.chat(s.jid)
    if (!chat) return null
    const id = messageEventId(s.jid, s.waMsgId)
    const event: MessageEvent = {
      type: 'message',
      id,
      chat,
      direction: 'outbound',
      sender: { phone: null, name: null, is_mentor: true },
      message_type: 'text',
      sent_at: iso(s.sentAt ?? s.queuedAt),
      text: s.text,
      is_transcription: false,
      transcription_status: null,
      has_media: false,
      sent_via_sagazap: true
    }
    return { id, jid: s.jid, event }
  }

  alert(alertId: number): BuiltEvent | null {
    const a = this.deps.repo.copiloto.getAlert(alertId)
    if (!a) return null
    const chat = this.chat(a.jid)
    // v0.16.0: grupo coletivo nunca manda alerta, "Para responder" nem resumo
    if (!chat || chat.collective) return null
    const id = alertEventId(a.id)
    const event: AlertEvent = {
      type: 'alert',
      id,
      chat,
      kind: a.kind as AlertEvent['kind'],
      detail: a.detail,
      message_id: a.msgId ? messageEventId(a.jid, a.msgId) : null,
      source: a.source,
      created_at: iso(a.createdAt),
      status: a.dismissedAt === null ? 'open' : 'dismissed',
      dismissed_at: a.dismissedAt === null ? null : iso(a.dismissedAt),
      feedback: a.feedback
        ? { verdict: a.feedback.verdict, reason_code: a.feedback.reasonCode, reason_text: a.feedback.reasonText, correct_kind: a.feedback.correctKind }
        : null
    }
    return { id, jid: a.jid, event }
  }

  private contact(jid: string): ContactRow | null {
    this.contacts ??= new Map(this.deps.repo.listContacts({ includeHidden: true }).map((c) => [c.jid, c]))
    return this.contacts.get(jid) ?? null
  }

  /** O "Para responder" da conversa (um por conversa). Sem mensagens: null. */
  replyState(jid: string): BuiltEvent | null {
    const chat = this.chat(jid)
    if (!chat || chat.collective) return null
    const c = this.contact(jid)
    if (!c || c.lastTs === null) return null
    const repo = this.deps.repo.copiloto
    const lastIn = repo.lastInbound(jid)
    // v0.9.0: mensagem de fora da janela (mais de 30 dias) não foi ao Copiloto: o estado não aponta para ela
    const inbound = lastIn && this.inWindow(lastIn.ts) ? lastIn : null
    let needs: boolean | null = false
    let decidedBy: ReplyStateEvent['decided_by'] = null
    let reason: string | null = null
    let resolution: ReplyStateEvent['resolution'] = inbound ? 'replied' : null
    if (!c.awaitingReply && lastIn && c.lastTs === lastIn.ts) {
      // o contato falou por último, mas há mais de 30 dias: não fica em "Para responder"
      decidedBy = 'rule'
      reason = 'Sem mensagem nos últimos 30 dias'
      resolution = 'not_needed'
    }
    if (c.awaitingReply) {
      const d = c.replyDecision
      resolution = null
      needs = d ? d.needed : null
      if (d?.by === 'user') {
        decidedBy = 'mentor'
        if (!d.needed && inbound) {
          const code = repo.replyReasonCode(jid, inbound.id)
          resolution = code === 'respondi_grupo' ? 'replied_in_group' : 'not_needed'
          reason = code && code in REPLY_REASON_LABELS ? REPLY_REASON_LABELS[code as ReplyReasonCode] : null
        }
      } else if (d?.by === 'group') {
        decidedBy = 'rule'
        reason = d.reason
        resolution = 'replied_in_group'
      } else if (d) {
        decidedBy = d.by === 'rule' ? 'rule' : 'ai'
        reason = d.reason
        if (!d.needed) resolution = 'not_needed'
      }
    }
    const updated = Math.max(c.lastTs, repo.replyUpdatedAt(jid) ?? 0)
    const mentionsMe = chat.kind === 'group' ? this.menteeMentionsMe(jid) : null
    const id = replyStateEventId(jid)
    const event: ReplyStateEvent = {
      type: 'reply_state',
      id,
      chat,
      last_inbound_message_id: inbound ? messageEventId(jid, inbound.id) : null,
      waiting_since: c.waitingSince === null ? null : iso(c.waitingSince),
      needs_reply: needs,
      decided_by: decidedBy,
      reason,
      resolution,
      updated_at: iso(updated),
      ...(mentionsMe === null ? {} : { mentions_me: mentionsMe })
    }
    return { id, jid, event }
  }

  /**
   * v0.12.1 (contrato v1.6): a última mensagem do mentorado no grupo (quem mandou resolvido como mentorado pelo roster,
   * fora da equipe; v1.5) menciona o mentor? null = não se sabe: menção não guardada (mensagem de antes da v0.12.1),
   * remetente sem telefone conhecido antes de achar a do mentorado, ou nenhuma do mentorado nos últimos 30 dias.
   * A mensagem da equipe e a de quem não é mentorado não contam.
   */
  menteeMentionsMe(jid: string): boolean | null {
    for (const m of this.deps.repo.copiloto.recentInbound(jid, MENTIONS_LOOKBACK)) {
      if (!this.inWindow(m.ts)) return null
      const who = m.senderPn ?? m.senderJid
      if (this.teamPhone(who)) continue
      const phone = this.phoneOf(who)
      // quem mandou sem telefone conhecido pode ser o mentorado: não dá para saber qual é a última dele
      if (!phone) return null
      if (!this.rosterPhone(who)) continue
      return m.mentionsOwner
    }
    return null
  }

  /** O resumo mais recente da conversa (da última análise), ou null. */
  summary(jid: string): BuiltEvent | null {
    const chat = this.chat(jid)
    if (!chat || chat.collective) return null
    const a = this.deps.repo.getAnalysis(jid)
    if (!a || !a.summary.trim()) return null
    const id = summaryEventId(jid)
    const event: SummaryEvent = {
      type: 'summary',
      id,
      chat,
      summary: a.summary,
      last_message_id: a.lastMsgId ? messageEventId(jid, a.lastMsgId) : null,
      generated_at: iso(a.createdAt)
    }
    return { id, jid, event }
  }
}

/** JSON do evento e a impressão dele (o mesmo estado nunca entra duas vezes na fila). */
export function serialize(e: CopilotoEvent): { json: string; hash: string } {
  const json = JSON.stringify(e)
  return { json, hash: sha256hex(json) }
}
