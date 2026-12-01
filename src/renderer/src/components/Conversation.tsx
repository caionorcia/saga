import { hideRawMentions, shownName } from '../../../shared/names'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Alert, AlertKind, Analysis, Contact, FeedbackResult, MessageView, ReplyDecision, ReplyReason, ResolvedAlert } from '../../../shared/api'
import { RESOLVED_REASON_LABEL } from '../../../shared/triage'
import { feedbackErrorText } from '../../../shared/feedbackErrors'
import { alertChipLabel, formatDay, formatDayHeading, formatDuration, formatTime, initials, sameDay } from '../format'
import { AlertIcon } from './Alerts'
import { MissedAlertDialog, NoReplyDialog, NoReplyIcon, RateDownDialog, THANKS, Toast } from './AlertFeedback'
import { GroupIcon } from './GroupIcon'
import { ForceSendToggle } from './ForceSendToggle'
import { clearForceSend } from '../forceSend'

interface Props {
  contact: Contact
  analysis: Analysis | null
  /** alertas ativos desta conversa (mais graves primeiro) */
  alerts?: Alert[]
  /** v0.13.0: alertas já resolvidos desta conversa (histórico), mais novos primeiro */
  resolvedAlerts?: ResolvedAlert[]
  /** "Resolver" */
  onDismissAlert?: (kind: AlertKind) => void
  /** abrir outra conversa (ex.: o grupo onde o mentor respondeu) */
  onOpenChat?: (jid: string) => void
  /** a conversa não precisa de resposta e a IA não foi chamada (sem resumo) */
  summarySkipped?: boolean
  /** v0.3.1 (busca geral): rolar até esta mensagem e destacá-la; `seq` novo = novo pedido */
  focusMessage?: { id: string; seq: number } | null
  /** v0.4.1: envio direto com horário de envio ligado: mostra "Forçar envio" no cabeçalho */
  forceSendToggle?: boolean
}

const HIGHLIGHT_MS = 2_500
/** v0.9.0: mensagens por página da conversa (o histórico completo pode ter milhares) */
export const PAGE = 200

export function Conversation({ contact, analysis, alerts = [], resolvedAlerts = [], onDismissAlert, onOpenChat, summarySkipped, focusMessage, forceSendToggle }: Props) {
  const [messages, setMessages] = useState<MessageView[] | null>(null)
  const [highlight, setHighlight] = useState<string | null>(null)
  /** avaliações feitas agora (antes de a lista de alertas voltar do processo principal) */
  const [rated, setRated] = useState<Map<number, 'up' | 'down'>>(new Map())
  /** 👎 aberto; `exact`: alerta do histórico (já resolvido) */
  const [downFor, setDownFor] = useState<(Alert & { exact?: boolean }) | null>(null)
  const [missedOpen, setMissedOpen] = useState(false)
  /** "Não precisa responder" aberto (do cabeçalho, ou do 👎 no "esperando": o id do alerta) */
  const [noReplyOpen, setNoReplyOpen] = useState<{ alertId: number | null } | null>(null)
  /** decisão do "Para responder" feita agora (antes de a lista voltar do processo principal); undefined = a do contato */
  const [replyLocal, setReplyLocal] = useState<ReplyDecision | null | undefined>(undefined)
  const [toast, setToast] = useState<{ text: string; seq: number } | null>(null)
  const threadRef = useRef<HTMLDivElement>(null)
  /** o mentor está lendo o fim da conversa: acompanhar mensagens novas e mudanças de altura */
  const pinned = useRef(true)
  const jid = contact.jid
  // fechou a conversa: o "Forçar envio" dela desliga
  useEffect(() => () => clearForceSend(jid), [jid])

  /** v0.9.0: quantas mensagens (as mais novas) estão carregadas e se há mais antigas */
  const [limit, setLimit] = useState(PAGE)
  const [hasMore, setHasMore] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const limitRef = useRef(PAGE)
  /** a mensagem que a busca pediu para mostrar: a página cresce até ela */
  const includeRef = useRef<string | null>(null)
  includeRef.current = focusMessage?.id ?? null
  const loadRef = useRef<(n: number) => Promise<void>>(async () => {})

  useEffect(() => {
    let alive = true
    setMessages(null)
    setHasMore(false)
    limitRef.current = PAGE
    setLimit(PAGE)
    const load = (n: number) =>
      window.saga
        .listMessagesPage(jid, n, includeRef.current)
        .then((p) => {
          if (!alive) return
          setMessages(p.messages)
          setHasMore(p.hasMore)
          // a página cresceu até a mensagem pedida: as próximas atualizações mantêm esse tamanho
          if (p.messages.length > limitRef.current) {
            limitRef.current = p.messages.length
            setLimit(p.messages.length)
          }
        })
        .catch(() => {
          if (alive) setMessages((old) => old ?? [])
        })
    loadRef.current = load
    void load(limitRef.current)
    const off = window.saga.onMessages(jid, () => void load(limitRef.current))
    return () => {
      alive = false
      off()
    }
  }, [jid])

  // um resultado da busca numa mensagem que ainda não está carregada: carrega até ela
  useEffect(() => {
    if (focusMessage && messages && !messages.some((m) => m.id === focusMessage.id)) void loadRef.current(limitRef.current)
  }, [focusMessage?.seq])

  /** "Carregar mensagens mais antigas": mais uma página, sem pular a posição da leitura */
  const loadOlder = async () => {
    const el = threadRef.current
    const before = el ? el.scrollHeight - el.scrollTop : 0
    setLoadingOlder(true)
    pinned.current = false
    const n = limitRef.current + PAGE
    limitRef.current = n
    setLimit(n)
    try {
      await loadRef.current(n)
    } finally {
      setLoadingOlder(false)
    }
    setTimeout(() => {
      if (el) el.scrollTop = el.scrollHeight - before
    }, 0)
  }

  const toBottom = () => {
    const el = threadRef.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }
  useLayoutEffect(toBottom, [messages, analysis])
  useEffect(() => {
    const el = threadRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    // o cartão de resumo cresce depois e encolhe a área das mensagens
    const ro = new ResizeObserver(toBottom)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // clicar num alerta: rola até a mensagem que o motivou e destaca por alguns segundos
  useEffect(() => {
    if (!highlight) return
    const t = setTimeout(() => {
      setHighlight(null)
      jumping.current = false
    }, HIGHLIGHT_MS)
    return () => clearTimeout(t)
  }, [highlight])
  /** indo até uma mensagem: a rolagem não "gruda" no fim enquanto o destaque estiver na tela */
  const jumping = useRef(false)
  const showMessage = (id: string) => {
    const find = () => [...(threadRef.current?.querySelectorAll<HTMLElement>('[data-msg-id]') ?? [])].find((e) => e.dataset.msgId === id)
    pinned.current = false
    jumping.current = true
    find()?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    // o resumo e os alertas podem mudar a altura logo depois: confere a posição de novo
    setTimeout(() => {
      if (jumping.current) find()?.scrollIntoView?.({ block: 'center' })
    }, 450)
    setHighlight(id)
  }

  // resultado da busca: quando as mensagens chegarem, rola até a mensagem e destaca (uma vez por pedido)
  const focused = useRef<number | null>(null)
  useEffect(() => {
    if (!focusMessage || !messages || focused.current === focusMessage.seq) return
    if (!messages.some((m) => m.id === focusMessage.id)) return
    focused.current = focusMessage.seq
    showMessage(focusMessage.id)
  }, [focusMessage?.seq, messages])

  const thank = (text = THANKS) => setToast((t) => ({ text, seq: (t?.seq ?? 0) + 1 }))
  /** v0.12.2: o motivo de verdade (o processo principal manda um código; a tela já é atualizada por ele) */
  const failed = (e: unknown) => thank(feedbackErrorText(e))
  /** salvo, mas a tela estava desatualizada (ex.: "Essa conversa já foi respondida"): o aviso no lugar do obrigado */
  const saved = (r: FeedbackResult | void) => {
    if (r?.note) thank(r.note)
  }
  const mark = (id: number, v: 'up' | 'down' | null) =>
    setRated((m) => {
      const n = new Map(m)
      if (v) n.set(id, v)
      else n.delete(id)
      return n
    })
  const rateUp = (a: Alert, exact = false) => {
    mark(a.id, 'up')
    thank()
    ;(exact ? window.saga.rateAlert(a.id, 'up', undefined, true) : window.saga.rateAlert(a.id, 'up'))
      .then(saved)
      .catch((e: unknown) => {
        mark(a.id, null)
        failed(e)
      })
  }
  // a lista voltou do processo principal: vale a decisão de lá
  const decisionKey = JSON.stringify([contact.lastTs, contact.replyDecision])
  useEffect(() => setReplyLocal(undefined), [decisionKey])
  const decision = replyLocal !== undefined ? replyLocal : contact.replyDecision
  const needsReply = contact.awaitingReply && (decision?.needed ?? true)

  const saveNoReply = (reason: ReplyReason, alertId: number | null) => {
    setNoReplyOpen(null)
    const prev = replyLocal
    setReplyLocal({ needed: false, by: 'user', reason: null })
    if (alertId !== null) mark(alertId, 'down')
    thank()
    window.saga
      .setNeedsReply(jid, false, reason)
      .then(saved)
      .catch((e: unknown) => {
        setReplyLocal(prev)
        if (alertId !== null) mark(alertId, null)
        failed(e)
      })
  }
  const restoreReply = () => {
    const prev = replyLocal
    setReplyLocal({ needed: true, by: 'user', reason: null })
    thank()
    window.saga
      .setNeedsReply(jid, true)
      .then(saved)
      .catch((e: unknown) => {
        setReplyLocal(prev)
        failed(e)
      })
  }
  const confirmNoReply = () => {
    const prev = replyLocal
    setReplyLocal({ needed: false, by: 'user', reason: null })
    thank()
    window.saga
      .confirmNoReply(jid)
      .then(saved)
      .catch((e: unknown) => {
        setReplyLocal(prev)
        failed(e)
      })
  }

  const shownAlerts = alerts
    .filter((a) => rated.get(a.id) !== 'down')
    .map((a) => (rated.has(a.id) ? { ...a, rating: rated.get(a.id)! } : a))

  return (
    <section className="conversation" aria-label={`${contact.isGroup ? 'Grupo' : 'Conversa com'} ${contact.displayName}`}>
      <header className="conv-head">
        {contact.isGroup ? (
          <span className="avatar avatar-group" aria-hidden="true">
            <GroupIcon />
          </span>
        ) : (
          <span className="avatar" aria-hidden="true">
            {initials(shownName(contact.displayName))}
          </span>
        )}
        <div>
          <h2>{shownName(contact.displayName)}</h2>
          {contact.isGroup && <p className="muted small">Grupo</p>}
          {contact.notes && <p className="muted small conv-notes">{contact.notes}</p>}
        </div>
        <div className="conv-actions">
          {forceSendToggle && <ForceSendToggle jid={jid} />}
          {needsReply && !contact.hidden && (
            <button
              type="button"
              className="btn btn-small no-reply-head"
              title="Tira a conversa de &quot;Para responder&quot; até chegar outra mensagem"
              onClick={() => setNoReplyOpen({ alertId: null })}
            >
              <NoReplyIcon />
              Não precisa responder
            </button>
          )}
          <button
            type="button"
            className="link-btn missed-link"
            title="Avise o SagaZap de um sinal que ele deixou passar"
            onClick={() => setMissedOpen(true)}
          >
            Faltou um alerta?
          </button>
        </div>
      </header>

      {contact.awaitingReply && decision?.needed === false && (
        <ReplyNote decision={decision} onRestore={restoreReply} onConfirm={confirmNoReply} onOpenChat={onOpenChat} />
      )}

      {shownAlerts.length > 0 && (
        <AlertBar
          alerts={shownAlerts}
          waitingSince={contact.waitingSince}
          canRateWaiting={contact.awaitingReply}
          canShow={(id) => !!messages?.some((m) => m.id === id)}
          onShow={showMessage}
          onDismiss={onDismissAlert}
          onRateUp={rateUp}
          onRateDown={(a) => (a.kind === 'esperando' ? setNoReplyOpen({ alertId: a.id }) : setDownFor(a))}
        />
      )}
      {resolvedAlerts.length > 0 && (
        <ResolvedAlerts
          alerts={resolvedAlerts.map((a) => (rated.has(a.id) ? { ...a, rating: rated.get(a.id)! } : a))}
          canShow={(id) => !!messages?.some((m) => m.id === id)}
          onShow={showMessage}
          onRateUp={(a) => rateUp(a, true)}
          onRateDown={(a) => setDownFor({ ...a, exact: true })}
        />
      )}
      {toast && <Toast text={toast.text} seq={toast.seq} onDone={() => setToast(null)} />}
      {downFor && (
        <RateDownDialog
          alert={downFor}
          onClose={() => setDownFor(null)}
          onSave={(reason) => {
            const a = downFor
            setDownFor(null)
            mark(a.id, 'down')
            thank()
            ;(a.exact ? window.saga.rateAlert(a.id, 'down', reason, true) : window.saga.rateAlert(a.id, 'down', reason))
              .then(saved)
              .catch((e: unknown) => {
                mark(a.id, null)
                failed(e)
              })
          }}
        />
      )}
      {noReplyOpen && (
        <NoReplyDialog onClose={() => setNoReplyOpen(null)} onSave={(r) => saveNoReply(r, noReplyOpen.alertId)} />
      )}
      {missedOpen && (
        <MissedAlertDialog
          messages={messages ?? []}
          onClose={() => setMissedOpen(false)}
          onSave={(kind, msgId, text) => {
            setMissedOpen(false)
            thank()
            window.saga.reportMissedAlert(jid, kind, msgId, text).then(saved).catch(failed)
          }}
        />
      )}

      <div className="summary-card" aria-live="polite">
        <h3>{contact.isGroup ? 'O que pedem a você' : 'O que a pessoa quer'}</h3>
        <p>
          {analysis && analysis.jid === jid ? (
            analysis.summary
          ) : summarySkipped ? (
            <span className="muted">Esta conversa não precisa de resposta agora: o resumo não foi gerado.</span>
          ) : (
            <span className="muted">Resumo a caminho…</span>
          )}
        </p>
        {analysis && analysis.jid === jid && analysis.pendingAudios > 0 && (
          <p className="small pending-note">
            {analysis.pendingAudios === 1 ? '1 áudio ainda sendo transcrito' : `${analysis.pendingAudios} áudios ainda sendo transcritos`}
            {' '}— o resumo e as sugestões são refeitos quando a transcrição terminar.
          </p>
        )}
      </div>

      <div
        className="thread"
        ref={threadRef}
        tabIndex={0}
        aria-label="Mensagens"
        onScroll={(e) => {
          const el = e.currentTarget
          if (jumping.current) return
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {messages === null && <p className="empty">Carregando mensagens…</p>}
        {messages?.length === 0 && <p className="empty">Nenhuma mensagem guardada desta conversa.</p>}
        {hasMore && messages && messages.length > 0 && (
          <p className="load-older">
            <button type="button" className="btn btn-small" disabled={loadingOlder} data-limit={limit} onClick={() => void loadOlder()}>
              {loadingOlder ? 'Carregando…' : 'Carregar mensagens mais antigas'}
            </button>
          </p>
        )}
        {messages?.map((m, i) => {
          const prev = i > 0 ? messages[i - 1] : null
          const newDay = !prev || !sameDay(prev.ts, m.ts)
          // grupo: o nome aparece uma vez por sequência da mesma pessoa (de novo depois de outra pessoa ou de outro dia)
          const showSender =
            contact.isGroup && !m.fromMe && (newDay || !prev || prev.fromMe || senderKey(prev) !== senderKey(m))
          return (
            <Fragment key={m.id}>
              {newDay && (
                <div className="day-sep">
                  <span>{formatDayHeading(m.ts)}</span>
                </div>
              )}
              <Bubble
                m={m}
                sender={showSender ? shownName(m.senderName) : null}
                group={contact.isGroup}
                highlighted={highlight === m.id}
              />
            </Fragment>
          )
        })}
      </div>
    </section>
  )
}

const senderKey = (m: MessageView) => m.senderJid ?? m.senderName ?? ''

/** Quantas cores para o nome de quem mandou (`--sender-0`…`--sender-7` no CSS; contraste AA nos dois temas). */
const SENDER_COLORS = 8

/** A cor do nome de quem mandou, fixa por pessoa. */
function senderColor(key: string): string {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return `var(--sender-${h % SENDER_COLORS})`
}

/** Faixa fina sob o cabeçalho: cada alerta com o detalhe, "Ver mensagem" (quando há) e "Resolver". */
function AlertBar({
  alerts,
  waitingSince,
  canRateWaiting,
  canShow,
  onShow,
  onDismiss,
  onRateUp,
  onRateDown
}: {
  alerts: Alert[]
  waitingSince: number | null
  /** v0.12.2: a conversa espera resposta? Se não (você ou a equipe já respondeu), o "esperando" só tem "Resolver" */
  canRateWaiting: boolean
  canShow: (id: string) => boolean
  onShow: (id: string) => void
  onDismiss?: (kind: AlertKind) => void
  onRateUp: (a: Alert) => void
  onRateDown: (a: Alert) => void
}) {
  const now = Date.now()
  return (
    <section className="alert-bar" aria-label="Alertas desta conversa">
      <ul>
        {alerts.map((a) => {
          const label = alertChipLabel(a.kind, waitingSince, now)
          const detail = a.kind === 'esperando' ? 'Responda no WhatsApp e o alerta some sozinho.' : a.detail
          const linkable = a.msgId !== null && canShow(a.msgId)
          const body = (
            <>
              <span className={`alert-chip alert-${a.kind}`}>
                <AlertIcon kind={a.kind} />
                {label}
              </span>
              <span className="alert-detail">{detail}</span>
            </>
          )
          return (
            <li key={a.id} className="alert-item">
              {linkable ? (
                <button
                  type="button"
                  className="alert-main"
                  aria-label={`Ver mensagem: ${label} — ${detail}`}
                  title="Ver a mensagem na conversa"
                  onClick={() => onShow(a.msgId!)}
                >
                  {body}
                </button>
              ) : (
                <span className="alert-main">{body}</span>
              )}
              {(a.kind !== 'esperando' || canRateWaiting) && (
                <span className="alert-rate" role="group" aria-label={`Avaliar o alerta ${label}`}>
                  <button
                    type="button"
                    className={`rate-btn${a.rating === 'up' ? ' is-on' : ''}`}
                    aria-label="Alerta correto"
                    aria-pressed={a.rating === 'up'}
                    title={a.kind === 'esperando' ? 'Certo: precisa mesmo de resposta' : 'O alerta está certo'}
                    onClick={() => a.rating !== 'up' && onRateUp(a)}
                  >
                    <span aria-hidden="true">👍</span>
                  </button>
                  <button
                    type="button"
                    className="rate-btn"
                    aria-label="Alerta errado"
                    title={a.kind === 'esperando' ? 'Errado: esta conversa não precisa de resposta' : 'O alerta está errado: conte o porquê'}
                    onClick={() => onRateDown(a)}
                  >
                    <span aria-hidden="true">👎</span>
                  </button>
                </span>
              )}
              {a.source === 'user' && <span className="alert-by-you muted small">marcado por você</span>}
              {onDismiss && (
                <button
                  type="button"
                  className="btn btn-small"
                  aria-label={`Resolver alerta ${label}`}
                  title="Tirar este alerta da lista"
                  onClick={() => onDismiss(a.kind)}
                >
                  Resolver
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * v0.13.0: o histórico de alertas da conversa (fechado por padrão): cada alerta resolvido com "Resolvido (motivo)" e
 * 👍/👎 (a avaliação continua valendo para o aprendizado). O "esperando" resolvido não é avaliado.
 */
function ResolvedAlerts({
  alerts,
  canShow,
  onShow,
  onRateUp,
  onRateDown
}: {
  alerts: ResolvedAlert[]
  canShow: (id: string) => boolean
  onShow: (id: string) => void
  onRateUp: (a: ResolvedAlert) => void
  onRateDown: (a: ResolvedAlert) => void
}) {
  return (
    <details className="alert-history">
      <summary className="muted small">Alertas resolvidos ({alerts.length})</summary>
      <ul>
        {alerts.map((a) => {
          const label = alertChipLabel(a.kind, null, a.dismissedAt)
          const resolvedText = a.resolvedReason ? `Resolvido (${RESOLVED_REASON_LABEL[a.resolvedReason]})` : 'Resolvido'
          const linkable = a.msgId !== null && canShow(a.msgId)
          const body = (
            <>
              <span className={`alert-chip alert-${a.kind}`}>
                <AlertIcon kind={a.kind} />
                {label}
              </span>
              <span className="alert-detail">{a.kind === 'esperando' ? 'Sem resposta há mais de 2 dias.' : a.detail}</span>
            </>
          )
          return (
            <li key={a.id} className="alert-item is-resolved">
              {linkable ? (
                <button type="button" className="alert-main" title="Ver a mensagem na conversa" onClick={() => onShow(a.msgId!)}>
                  {body}
                </button>
              ) : (
                <span className="alert-main">{body}</span>
              )}
              <span className="resolved-label muted small">{resolvedText}</span>
              {a.kind !== 'esperando' && (
                <span className="alert-rate" role="group" aria-label={`Avaliar o alerta resolvido ${label}`}>
                  <button
                    type="button"
                    className={`rate-btn${a.rating === 'up' ? ' is-on' : ''}`}
                    aria-label="Alerta correto"
                    aria-pressed={a.rating === 'up'}
                    title="O alerta estava certo"
                    onClick={() => a.rating !== 'up' && onRateUp(a)}
                  >
                    <span aria-hidden="true">👍</span>
                  </button>
                  <button
                    type="button"
                    className={`rate-btn${a.rating === 'down' ? ' is-on' : ''}`}
                    aria-label="Alerta errado"
                    aria-pressed={a.rating === 'down'}
                    title="O alerta estava errado: conte o porquê"
                    onClick={() => onRateDown(a)}
                  >
                    <span aria-hidden="true">👎</span>
                  </button>
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </details>
  )
}

/**
 * Aviso discreto quando a conversa saiu de "Para responder": por quê, 👍 (o SagaZap acertou) e "Precisa sim".
 * Respondido no grupo do contato: o nome do grupo (abre a conversa do grupo) e a hora.
 */
function ReplyNote({
  decision,
  onRestore,
  onConfirm,
  onOpenChat
}: {
  decision: ReplyDecision
  onRestore: () => void
  onConfirm: () => void
  onOpenChat?: (jid: string) => void
}) {
  const bySaga = decision.by !== 'user'
  const g = decision.by === 'group' ? decision.group : undefined
  return (
    <section className="reply-note" aria-label="Para responder">
      <NoReplyIcon />
      <p>
        {g ? (
          <>
            Respondido no grupo{' '}
            {onOpenChat ? (
              <button type="button" className="link-btn reply-group-link" title="Abrir a conversa do grupo" onClick={() => onOpenChat(g.jid)}>
                {g.name}
              </button>
            ) : (
              <strong>{g.name}</strong>
            )}{' '}
            às {formatTime(g.ts)}
            {sameDay(g.ts, Date.now()) ? '' : ` (${formatDay(g.ts)})`}.
          </>
        ) : bySaga ? (
          <>
            O SagaZap acha que esta conversa não precisa de resposta{decision.reason ? ': ' : '.'}
            {decision.reason && <span className="reply-reason">{decision.reason}</span>}
          </>
        ) : (
          'Você marcou que esta conversa não precisa de resposta.'
        )}
      </p>
      {bySaga && (
        <button type="button" className="rate-btn" aria-label="O SagaZap acertou" title="Certo: não precisa de resposta" onClick={onConfirm}>
          <span aria-hidden="true">👍</span>
        </button>
      )}
      <button type="button" className="btn btn-small" title="Volta para &quot;Para responder&quot;" onClick={onRestore}>
        Precisa sim
      </button>
    </section>
  )
}

function Bubble({ m, sender, group, highlighted }: { m: MessageView; sender: string | null; group: boolean; highlighted?: boolean }) {
  return (
    <div
      data-msg-id={m.id}
      className={`bubble ${m.fromMe ? 'bubble-me' : 'bubble-them'}${group && !m.fromMe && !sender ? ' bubble-cont' : ''}${highlighted ? ' bubble-highlight' : ''}`}
    >
      {sender && (
        <p className="bubble-sender" style={{ color: senderColor(senderKey(m)) }}>
          {sender}
        </p>
      )}
      {group && m.mentionsMe && <p className="bubble-mention">menciona você</p>}
      {m.kind === 'audio' ? <AudioBody m={m} /> : <p className="bubble-text">{(m.text !== null ? hideRawMentions(m.text) : null) ?? 'Mensagem sem texto (imagem, vídeo ou outro tipo).'}</p>}
      <time className="bubble-time">{formatTime(m.ts)}</time>
    </div>
  )
}

function AudioBody({ m }: { m: MessageView }) {
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState(false)
  const [retried, setRetried] = useState(false)
  /** v0.9.0: "Transcrever" clicado (até a conversa voltar com o áudio na fila) */
  const [asked, setAsked] = useState(false)
  // v0.12.3: a conversa voltou com o áudio fora da fila (falhou de novo e foi dispensado): o botão vale de novo
  useEffect(() => {
    if (m.transcriptStatus !== 'unavailable') return
    setAsked(false)
  }, [m.transcriptStatus, m.transcriptDismissed])
  const audio = useRef<HTMLAudioElement | null>(null)
  useEffect(
    () => () => {
      audio.current?.pause()
      audio.current = null
    },
    []
  )

  const toggle = async () => {
    setError(false)
    if (playing) {
      audio.current?.pause()
      setPlaying(false)
      return
    }
    try {
      if (!audio.current) {
        const url = await window.saga.audioUrl(m.id)
        if (!url) throw new Error('sem áudio')
        const a = new Audio(url)
        a.onended = () => setPlaying(false)
        a.onerror = () => {
          setPlaying(false)
          setError(true)
        }
        audio.current = a
      }
      await audio.current.play()
      setPlaying(true)
    } catch {
      setError(true)
    }
  }

  let body: React.ReactNode
  if ((m.onDemand || m.transcriptDismissed) && !asked) {
    body = (
      <p className="transcript muted on-demand">
        🎤 áudio{m.transcriptDismissed ? ' (transcrição dispensada)' : ''}{' '}
        <button
          type="button"
          className="btn btn-small"
          title={
            m.transcriptDismissed
              ? 'Você dispensou a transcrição deste áudio. Tenta baixar e transcrever de novo.'
              : 'Áudio com mais de 30 dias: não foi baixado sozinho. Baixa e transcreve só este.'
          }
          onClick={() => {
            setAsked(true)
            void window.saga
              .transcribeAudio(m.id)
              .then((ok) => !ok && setAsked(false))
              .catch(() => setAsked(false))
          }}
        >
          Transcrever
        </button>
      </p>
    )
  } else if (m.transcriptStatus === 'done') {
    body = m.transcript ? <p className="transcript">{m.transcript}</p> : <p className="transcript muted">Sem fala reconhecida.</p>
  } else if (m.transcriptStatus === 'unavailable' && !m.transcriptDismissed) {
    body = <p className="transcript muted">🎤 áudio indisponível</p>
  } else if (m.transcriptStatus === 'failed') {
    body = (
      <p className="transcript muted">
        Falhou —{' '}
        <button
          type="button"
          className="link-btn"
          disabled={retried}
          onClick={() => {
            setRetried(true)
            void window.saga.retryFailedJobs().catch(() => setRetried(false))
          }}
        >
          {retried ? 'tentando de novo…' : 'tentar de novo'}
        </button>
      </p>
    )
  } else {
    body = <p className="transcript muted">Transcrevendo…</p>
  }

  return (
    <div className="audio">
      <div className="audio-row">
        <button
          type="button"
          className="play"
          disabled={!m.hasAudio}
          aria-label={playing ? 'Pausar áudio' : 'Ouvir áudio'}
          title={m.hasAudio ? 'Ouvir o áudio original' : 'O áudio ainda não foi baixado'}
          onClick={() => void toggle()}
        >
          {playing ? '❚❚' : '▶'}
        </button>
        <span className="audio-wave" aria-hidden="true" />
        <span className="muted small">{formatDuration(m.durationSec)}</span>
      </div>
      {error && <p className="field-error">Não foi possível tocar este áudio.</p>}
      {body}
    </div>
  )
}
