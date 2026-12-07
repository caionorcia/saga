import { useEffect, useState } from 'react'
import type { CopilotoStatus } from '../../../shared/copiloto'
import { CAMPAIGN_AUTO, CAMPAIGN_BRAKE_TEXT, FOLLOWUP_AUTO, COPILOTO_TEXT, groupHistoryLine, groupRepairLine, historyFetchLine, isCopilotoUrl, noAnchorLine, campaignsLine, searchesLine, senderRepairLine, mediaLine, collectiveLine } from '../../../shared/copiloto'
import { formatDay, formatTime } from '../format'
import { Group, Info } from './SettingsParts'
import { MentorGroups, TeamGroups } from './MentorGroups'
import { ExcludedGroups } from './ExcludedGroups'
import { HistoryImportPanel } from './HistoryImport'

const when = (ts: number) => `${formatDay(ts)}, ${formatTime(ts)}`
const POLL_MS = 5_000

/**
 * "Copiloto da Saga" (v0.5.0): liga/desliga o envio ao Copiloto, o endereço, o código (aparece uma vez só) e o teste.
 * O código nunca volta para cá depois de gerado: a tela só sabe se ele está configurado.
 */
export function CopilotoSection() {
  const [st, setSt] = useState<CopilotoStatus | null>(null)
  const [url, setUrl] = useState('')
  const [code, setCode] = useState<string | null>(null)
  const [confirmNew, setConfirmNew] = useState(false)
  /** v0.15.0: ao ligar "Enviar campanhas automaticamente" com campanhas automáticas já esperando: quantas (o diálogo) */
  const [adoptAsk, setAdoptAsk] = useState<number | null>(null)
  /** v0.15.2: ao ligar "Enviar follow-ups do Copiloto automaticamente" com mensagens do Copiloto já esperando: quantas */
  const [adoptFuAsk, setAdoptFuAsk] = useState<number | null>(null)
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    const load = (first: boolean) =>
      window.saga
        .copilotoStatus()
        .then((s) => {
          if (!alive) return
          setSt(s)
          if (first) setUrl(s.url ?? '')
        })
        .catch(() => {})
    void load(true)
    const t = setInterval(() => void load(false), POLL_MS)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])

  if (!st) return null

  const save = async (patch: { enabled?: boolean; url?: string; autoFollowups?: boolean; followupTest?: boolean; autoCampaigns?: boolean; releaseCampaignBrake?: true; adoptWaitingCampaigns?: true; adoptWaitingFollowups?: boolean }) => {
    setMsg(null)
    try {
      const r = await window.saga.copilotoSave(patch)
      if (r.ok) {
        setSt(r.status)
        setMsg({ text: 'Salvo ✓', bad: false })
      } else setMsg({ text: r.message, bad: true })
    } catch {
      setMsg({ text: 'Não foi possível salvar. Tente de novo.', bad: true })
    }
  }

  const gen = async () => {
    setConfirmNew(false)
    setMsg(null)
    try {
      const r = await window.saga.copilotoGenerateCode()
      if (r.ok) {
        setCode(r.code)
        setSt(await window.saga.copilotoStatus())
      } else setMsg({ text: r.message, bad: true })
    } catch {
      setMsg({ text: 'Não foi possível gerar o código. Tente de novo.', bad: true })
    }
  }

  const test = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.saga.copilotoTest()
      setMsg(
        r.ok
          ? { text: `Conexão ok: ${r.phones} telefone(s) de mentorados no Copiloto; ${r.chats} conversa(s) neste computador.`, bad: false }
          : { text: r.message, bad: true }
      )
      setSt(await window.saga.copilotoStatus())
    } catch {
      setMsg({ text: COPILOTO_TEXT.network, bad: true })
    } finally {
      setBusy(false)
    }
  }

  // v0.8.1: reenvio do histórico dos grupos (e os nomes dos grupos de novo)
  const repair = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.saga.copilotoRepairGroups()
      if (r.ok) {
        setSt(r.status)
        setMsg({
          text: r.status.groupRepairPending ? 'Pedido feito: o reenvio começa assim que a lista de mentorados chegar.' : 'Histórico dos grupos colocado na fila ✓',
          bad: false
        })
      } else setMsg({ text: r.message, bad: true })
    } catch {
      setMsg({ text: 'Não foi possível reenviar. Tente de novo.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  // v0.8.3: pede ao celular, aos poucos, o histórico dos grupos dos mentorados (só leitura)
  const fetchHistory = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.saga.copilotoFetchGroupHistory()
      if (r.ok) {
        setSt(r.status)
        setMsg({ text: 'Busca no celular começou. Deixe o celular ligado e com internet ✓', bad: false })
      } else setMsg({ text: r.message, bad: true })
    } catch {
      setMsg({ text: 'Não foi possível começar a busca. Tente de novo.', bad: true })
    } finally {
      setBusy(false)
    }
  }
  const fetching = st.historyFetch?.state === 'running'

  const urlDirty = url.trim() !== (st.url ?? '')
  const urlBad = url.trim() !== '' && !isCopilotoUrl(url.trim())

  return (
    <Group
      id="copiloto"
      title="Copiloto da Saga"
      desc="Envia ao Copiloto só as conversas dos mentorados cadastrados lá (e os grupos com eles)."
      extra={
        <Info summary="O que vai e o que não vai">
          Vão as mensagens com os áudios transcritos, alertas, "Para responder", resumos e respostas enviadas. Não vão chaves,
          mídia nem outros contatos.
        </Info>
      }
    >
      <section className="s-card" aria-labelledby="copiloto-send-title">
        <h3 id="copiloto-send-title">Envio ao Copiloto</h3>
        <label className="check">
          <input type="checkbox" checked={st.enabled} onChange={(e) => void save({ enabled: e.target.checked })} />
          Enviar para o Copiloto da Saga
        </label>
        <p className="help check-help">Ao desligar, a fila deste computador é apagada. O que já foi enviado fica no Copiloto.</p>
        <label className="check">
          <input
            type="checkbox"
            checked={st.autoFollowups}
            onChange={(e) => {
              // ligar com mensagens do Copiloto já esperando: pergunta se elas também saem sozinhas
              if (e.target.checked && (st.followupsAdoptable ?? 0) > 0) setAdoptFuAsk(st.followupsAdoptable)
              else void save({ autoFollowups: e.target.checked })
            }}
          />
          Enviar follow-ups do Copiloto automaticamente
        </label>
        <p className="help check-help">
          As mensagens que você escreve no Copiloto saem sozinhas, sem abrir a conversa (só as que vierem marcadas para
          confirmação esperam você), no horário de envio e com as travas de sempre (30 dias, ritmo, até{' '}
          {st.autoFollowupsPerDay ?? FOLLOWUP_AUTO.perDay} por dia). Fora do horário de envio, saem na abertura do próximo horário.
        </p>
        {st.autoFollowups && st.autoFollowupsQueue && st.autoFollowupsQueue.count > 0 && (
          <p className="help" role="status">
            {autoFollowupsQueueLine(st.autoFollowupsQueue, st.campaignBrake !== null)}
          </p>
        )}
        {st.autoFollowups && (st.followupsAdoptable ?? 0) > 0 && (
          <p className="help">
            <button type="button" className="btn btn-small" onClick={() => void save({ adoptWaitingFollowups: true })}>
              {adoptButtonText(st.followupsAdoptable)}
            </button>
          </p>
        )}
        {adoptFuAsk !== null && (
          <AdoptFollowupsDialog
            n={adoptFuAsk}
            perDay={st.autoFollowupsPerDay ?? FOLLOWUP_AUTO.perDay}
            onClose={() => setAdoptFuAsk(null)}
            onChoose={(all) => {
              setAdoptFuAsk(null)
              void save(all ? { autoFollowups: true, adoptWaitingFollowups: true } : { autoFollowups: true })
            }}
          />
        )}
        <label className="check">
          <input type="checkbox" checked={st.followupTestUntil !== null} onChange={(e) => void save({ followupTest: e.target.checked })} />
          Modo de teste dos follow-ups: cadência acelerada (1 dia = 2 minutos)
        </label>
        <p className="help check-help">
          Para testar com um mentorado de teste. Vale para os follow-ups de onboarding e sumido recebidos com o modo ligado,
          desliga sozinho em 2 horas e mostra uma faixa de aviso. O horário de envio continua valendo (a não ser que você
          marque "Forçar envio" no cartão), e cada mensagem continua esperando o seu "Enviar".
          {st.followupTestUntil !== null &&
            ` Ligado até ${new Date(st.followupTestUntil).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`}
        </p>
        {st.convosActive > 0 && <p className="help">Follow-ups de conversa em andamento: {st.convosActive}</p>}
        {st.campaigns && <p className="help">{campaignsLine(st.campaigns)}</p>}
        <label className="check">
          <input
            type="checkbox"
            checked={st.autoCampaigns === true}
            onChange={(e) => {
              // ligar com campanhas automáticas já esperando: pergunta se elas também saem sozinhas
              if (e.target.checked && (st.campaignsAdoptable ?? 0) > 0) setAdoptAsk(st.campaignsAdoptable)
              else void save({ autoCampaigns: e.target.checked })
            }}
          />
          Enviar campanhas automaticamente
        </label>
        <p className="help check-help">
          As campanhas que a equipe marcar como automáticas e chegarem depois de ligar saem sem o “Enviar”: uma a cada 5
          minutos, das 08:00 às 20:00 (Brasília), até {CAMPAIGN_AUTO.perDay} por dia, e cada uma pode ser cancelada com
          “Não enviar” na conversa. As outras continuam esperando você. Se o WhatsApp der sinal de excesso de envios, todas
          param até você liberar.
        </p>
        {adoptAsk !== null && (
          <AdoptCampaignsDialog
            n={adoptAsk}
            onClose={() => setAdoptAsk(null)}
            onChoose={(all) => {
              setAdoptAsk(null)
              void save(all ? { autoCampaigns: true, adoptWaitingCampaigns: true } : { autoCampaigns: true })
            }}
          />
        )}
        {(st.autoCampaigns || st.autoFollowups) && st.campaignBrake && (
          <p className="campaign-brake" role="alert">
            {CAMPAIGN_BRAKE_TEXT}{' '}
            <button type="button" className="btn btn-small" onClick={() => void save({ releaseCampaignBrake: true })}>
              Liberar
            </button>
          </p>
        )}
      </section>

      <section className="s-card" aria-labelledby="copiloto-conn-title">
        <h3 id="copiloto-conn-title">Conexão</h3>
        <label htmlFor="copiloto-url">Endereço do Copiloto</label>
        <div className="inline-field url-field">
          <input
            id="copiloto-url"
            type="url"
            spellCheck={false}
            autoComplete="off"
            placeholder="https://…/functions/v1/sagazap-webhook"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button type="button" className="btn" disabled={!urlDirty || urlBad} onClick={() => void save({ url: url.trim() })}>
            Salvar endereço
          </button>
        </div>
        {urlBad && <p className="field-error small">{COPILOTO_TEXT.invalidUrl}</p>}

        <div className="key-row key-row-boxed">
          <div className="key-head">
            <strong className="key-name">Código</strong>
            {st.hasCode ? <span className="pill pill-ok">código configurado ✓</span> : <span className="pill pill-neutral">sem código</span>}
            <span className="key-actions">
              {!st.hasCode && (
                <button type="button" className="btn btn-small" onClick={() => void gen()}>
                  Gerar código
                </button>
              )}
              {st.hasCode && !confirmNew && (
                <button type="button" className="btn btn-small" onClick={() => setConfirmNew(true)}>
                  Gerar outro código
                </button>
              )}
              {confirmNew && (
                <span className="confirm">
                  O código atual para de funcionar.
                  <button type="button" className="btn btn-small btn-danger" onClick={() => void gen()}>
                    Gerar outro
                  </button>
                  <button type="button" className="btn btn-small" onClick={() => setConfirmNew(false)}>
                    Cancelar
                  </button>
                </span>
              )}
            </span>
          </div>
          {code && (
            <div className="key-edit">
              <p className="small">
                Cole este código no Lovable Cloud como o secret <code>SAGAZAP_WEBHOOK_SECRET</code>. Ele aparece só agora.
              </p>
              <div className="test-row">
                <code className="copiloto-code" aria-label="Código do Copiloto">
                  {code}
                </code>
                <button type="button" className="btn" onClick={() => void window.saga.copyToClipboard(code)}>
                  Copiar
                </button>
                <button type="button" className="btn" onClick={() => setCode(null)}>
                  Pronto
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="export-row">
          <button type="button" className="btn" disabled={busy || !st.url || !st.hasCode} onClick={() => void test()}>
            {busy ? 'Aguarde…' : 'Testar conexão'}
          </button>
          {st.enabled && (
            <button type="button" className="btn" disabled={busy} onClick={() => void repair()}>
              Reenviar histórico dos grupos
            </button>
          )}
          {st.enabled && (
            <button type="button" className="btn" disabled={busy || fetching} onClick={() => void fetchHistory()}>
              Buscar no celular o histórico completo dos mentorados
            </button>
          )}
        </div>
        {st.enabled && (
          <Info summary="O que faz o reenvio?">
            Põe de novo na fila os últimos 30 dias dos grupos dos mentorados e pede os nomes dos grupos ao WhatsApp. Nada é
            duplicado no Copiloto.
          </Info>
        )}
        {st.enabled && (
          <Info summary="E a busca no celular?">
            Para as conversas e os grupos dos mentorados que já têm alguma mensagem aqui, o SagaZap pede ao seu celular as
            mensagens anteriores, até o celular não ter mais: um pedido a cada 20 segundos, no máximo 60 por dia, só com o
            WhatsApp conectado. O celular precisa estar ligado e com internet. Nada é enviado a ninguém. O histórico antigo
            fica só neste computador (o Copiloto recebe só os últimos 30 dias e pode pesquisar o resto), a não ser que você use o
            "Importar histórico (12 meses)" logo abaixo. Vincular o aparelho
            de novo é o caminho mais rápido (veja o guia).
          </Info>
        )}
        {st.enabled && st.historyImport && <HistoryImportPanel view={st.historyImport} onStatus={setSt} />}
        <p className={`s-msg ${msg?.bad ? 'field-error small' : 'ok-text small'}`} role="status" aria-live="polite">
          {msg?.text ?? ' '}
        </p>
        {st.authFailed && <p className="field-error small">{COPILOTO_TEXT.invalidCode}. Gere outro código ou confira o secret no Copiloto.</p>}
        {st.enabled && (
          <p className="status-line" data-testid="copiloto-status">
            <span data-testid="copiloto-group-history">{groupHistoryLine(st.groupHistory)}</span>
            <br />
            {st.historyFetch && (
              <>
                <span data-testid="copiloto-history-fetch">{historyFetchLine(st.historyFetch)}</span>
                <br />
                {st.historyFetch.noAnchor > 0 && (
                  <>
                    <span data-testid="copiloto-history-no-anchor">{noAnchorLine(st.historyFetch.noAnchor)}</span>
                    <br />
                  </>
                )}
              </>
            )}
            {st.groupRepair && (
              <>
                <span data-testid="copiloto-group-repair">{groupRepairLine(st.groupRepair)}</span>
                <br />
              </>
            )}
            {st.senderRepair && (
              <>
                <span data-testid="copiloto-sender-repair">{senderRepairLine(st.senderRepair)}</span>
                <br />
              </>
            )}
            <span data-testid="copiloto-searches">{searchesLine(st.searches)}</span>
            <br />
            {st.media && (
              <>
                <span data-testid="copiloto-media">{mediaLine(st.media)}</span>
                <br />
              </>
            )}
            {st.collectiveMessages !== undefined && (
              <>
                <span data-testid="copiloto-collective">{collectiveLine(st.collectiveMessages)}</span>
                <br />
              </>
            )}
            Pendentes: {st.pending} · Último envio: {st.lastSentAt ? when(st.lastSentAt) : 'ainda não'}
            {st.lastError && !st.authFailed && (
              <>
                {' '}
                · Último erro: {st.lastError}
                {st.lastErrorAt ? ` (${when(st.lastErrorAt)})` : ''}
              </>
            )}
          </p>
        )}
      </section>

      <MentorGroups view={st.membership} enabled={st.enabled && !st.authFailed} onView={(membership) => setSt((cur) => (cur ? { ...cur, membership } : cur))} />
      {st.team && <TeamGroups view={st.team} onStatus={setSt} />}
      <ExcludedGroups excluded={st.excludedGroups} enabled={st.enabled} onStatus={setSt} />
    </Group>
  )
}

/** v0.15.0: "Enviar automaticamente também as N campanhas que já estão esperando?" (Sim / Só as novas). */
export function AdoptCampaignsDialog({ n, onClose, onChoose }: { n: number; onClose: () => void; onChoose: (all: boolean) => void }) {
  const question = n === 1 ? 'Enviar automaticamente também a campanha que já está esperando?' : `Enviar automaticamente também as ${n} campanhas que já estão esperando?`
  return (
    <div className="overlay" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="adopt-campaigns-title">
        <h2 id="adopt-campaigns-title">{question}</h2>
        <p className="muted small">
          São as que a equipe marcou como automáticas e que você ainda não editou, enviou nem recusou. Saem com o mesmo
          ritmo seguro: uma a cada 5 minutos, das 08:00 às 20:00 (Brasília), até {CAMPAIGN_AUTO.perDay} por dia, e cada
          uma pode ser cancelada com “Não enviar” na conversa.
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => onChoose(false)}>
            Só as novas
          </button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => onChoose(true)}>
            Sim
          </button>
        </div>
      </div>
    </div>
  )
}

/** v0.15.2: "Enviar automaticamente as N pendentes do Copiloto" (o botão das Configurações). */
export function adoptButtonText(n: number): string {
  return n === 1 ? 'Enviar automaticamente a pendente do Copiloto' : `Enviar automaticamente as ${n} pendentes do Copiloto`
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

/** v0.15.2: a linha de estado dos follow-ups automáticos esperando a hora (o horário de envio do app vale para eles). */
export function autoFollowupsQueueLine(q: { count: number; nextAt: number | null }, braked: boolean, now = Date.now()): string {
  const what = q.count === 1 ? '1 mensagem do Copiloto esperando para sair sozinha' : `${q.count} mensagens do Copiloto esperando para sair sozinhas`
  if (braked) return `${what} (pausadas pelo freio: clique em “Liberar”).`
  if (q.nextAt === null || q.nextAt <= now) return `${what}: a próxima sai em instantes.`
  const d = new Date(q.nextAt)
  const n = new Date(now)
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  const when = sameDay ? `às ${hhmm(q.nextAt)}` : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hhmm(q.nextAt)}`
  return `${what}: a próxima sai ${when} (horário de envio do app).`
}

/** v0.15.2: "Enviar automaticamente também as N mensagens do Copiloto que estão esperando?" (Sim / Só as novas). */
export function AdoptFollowupsDialog({ n, perDay, onClose, onChoose }: { n: number; perDay?: number; onClose: () => void; onChoose: (all: boolean) => void }) {
  // v0.18.0: o limite diário configurado (sem ele na chamada, lido das configurações)
  const [loaded, setLoaded] = useState<number | null>(null)
  useEffect(() => {
    if (perDay !== undefined) return
    let alive = true
    window.saga
      .getSettings()
      .then((s) => alive && typeof s.autoFollowupsPerDay === 'number' && setLoaded(s.autoFollowupsPerDay))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [perDay])
  const limit = perDay ?? loaded ?? FOLLOWUP_AUTO.perDay
  const question =
    n === 1 ? 'Enviar automaticamente também a mensagem do Copiloto que está esperando?' : `Enviar automaticamente também as ${n} mensagens do Copiloto que estão esperando?`
  return (
    <div className="overlay" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="adopt-followups-title">
        <h2 id="adopt-followups-title">{question}</h2>
        <p className="muted small">
          São as que você escreveu no Copiloto e que ainda não foram enviadas, recusadas nem tentadas aqui. Saem com as
          mesmas travas: no horário de envio, uma por vez com o intervalo normal, até {limit} por dia, e cada
          uma pode ser cancelada com “Não enviar” na conversa.
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={() => onChoose(false)}>
            Só as novas
          </button>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => onChoose(true)}>
            Sim
          </button>
        </div>
      </div>
    </div>
  )
}
