import { useEffect, useState } from 'react'
import type { AppState } from '../../../shared/api'
import { SYNC_TEXT, syncLine, syncTooltip, type SyncInfo } from '../../../shared/sync'

/** O estado do app (a mesma assinatura da barra de status), só a parte de "Mensagens em dia". */
function useSyncInfo(): SyncInfo | null {
  const [sync, setSync] = useState<SyncInfo | null>(null)
  useEffect(() => {
    let alive = true
    const take = (s: AppState) => alive && setSync(s.sync ?? null)
    const off = window.saga.onState(take)
    window.saga.getState().then(take).catch(() => {})
    return () => {
      alive = false
      off()
    }
  }, [])
  return sync
}

/**
 * v0.20.0: "Mensagens em dia" no alto da lista de conversas: se a base do computador está atualizada em relação ao
 * WhatsApp, até quando (se a conexão caiu) e o botão "Atualizar mensagens" (refaz a conexão; o WhatsApp entrega o que
 * ficou pendente).
 */
export function SyncStatus() {
  const sync = useSyncInfo()
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 8_000)
    return () => clearTimeout(t)
  }, [msg])
  if (!sync) return null
  const line = syncLine(sync, now)

  const refresh = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.saga.refreshMessages()
      if (!r.ok) setMsg(r.message)
    } catch {
      setMsg('Não foi possível atualizar agora. Tente de novo.')
    } finally {
      setBusy(false)
      setNow(Date.now())
    }
  }

  const working = busy || sync.state === 'catching_up'
  return (
    <div className={`sync-line sync-${line.tone}`} data-testid="sync-status" title={syncTooltip(sync, now)}>
      <span className={`dot dot-${line.tone === 'ok' ? 'ok' : line.tone === 'busy' ? 'warn' : 'bad'}`} aria-hidden="true" />
      <strong className="sync-title" aria-live="polite">
        {line.title}
      </strong>
      <span className="sync-detail">{line.detail}</span>
      <button
        type="button"
        className={`btn btn-small sync-btn${sync.state === 'offline' ? ' btn-primary' : ''}`}
        disabled={working}
        onClick={() => void refresh()}
        title="Reconecta ao WhatsApp para ele entregar as mensagens que ficaram pendentes"
      >
        {working ? SYNC_TEXT.refreshing : sync.state === 'offline' ? SYNC_TEXT.refresh : 'Atualizar'}
      </button>
      {msg && <span className="sync-msg" role="alert">{msg}</span>}
    </div>
  )
}
