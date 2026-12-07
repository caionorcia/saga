import { useState } from 'react'
import type { CopilotoStatus, HistoryImportAction, HistoryImportView } from '../../../shared/copiloto'
import { HISTORY_IMPORT_TEXT, dayMonthYear, historyImportLine, historyImportSummary } from '../../../shared/copiloto'
import { Info } from './SettingsParts'

/**
 * v0.19.0 (Adendo v3.2): "Importar histórico (12 meses)" em Configurações › Copiloto da Saga. Uma vez, a pedido: manda ao
 * Copiloto as mensagens de até 12 meses atrás das conversas que já vão para lá, uma conversa por vez, devagar. Os estados:
 * nunca rodou → "Importar histórico (12 meses)"; importando → "Importando 37 de 242 conversas" + "Pausar"; pausada →
 * "Continuar"; terminou → o resumo + "Importar de novo" (com confirmação).
 */
export function HistoryImportPanel({ view, onStatus }: { view: HistoryImportView; onStatus: (s: CopilotoStatus) => void }) {
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<'restart' | 'restart_local' | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const act = async (action: HistoryImportAction) => {
    setBusy(true)
    setMsg(null)
    setConfirm(null)
    try {
      const r = await window.saga.copilotoHistoryImport(action)
      if (r.ok) onStatus(r.status)
      else setMsg(r.message)
    } catch {
      setMsg('Não foi possível. Tente de novo.')
    } finally {
      setBusy(false)
    }
  }

  const line = historyImportLine(view)
  return (
    <div className="history-import" data-testid="history-import">
      <div className="export-row">
        {view.state === 'idle' && (
          <>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act('start_local')}>
              {HISTORY_IMPORT_TEXT.startLocal}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void act('start')}>
              {HISTORY_IMPORT_TEXT.start}
            </button>
          </>
        )}
        {view.state === 'running' && (
          <button type="button" className="btn" disabled={busy} onClick={() => void act('pause')}>
            {HISTORY_IMPORT_TEXT.pause}
          </button>
        )}
        {view.state === 'paused' && (
          <>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act('resume_local')}>
              {HISTORY_IMPORT_TEXT.resumeLocal}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void act('resume')}>
              {HISTORY_IMPORT_TEXT.resume}
            </button>
          </>
        )}
        {view.state === 'done' && !confirm && (
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirm('restart_local')}>
              {HISTORY_IMPORT_TEXT.restartLocal}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setConfirm('restart')}>
              {HISTORY_IMPORT_TEXT.restart}
            </button>
          </>
        )}
        {confirm && (
          <span className="confirm" role="group" aria-label="Confirmar importar de novo">
            {HISTORY_IMPORT_TEXT.confirmRestart}
            <button type="button" className="btn btn-small" disabled={busy} onClick={() => void act(confirm)}>
              Sim, importar de novo
            </button>
            <button type="button" className="btn btn-small" onClick={() => setConfirm(null)}>
              Cancelar
            </button>
          </span>
        )}
      </div>
      {line && (
        <p className="status-line" data-testid="history-import-line">
          {view.state === 'done' ? historyImportSummary(view) : line}
          {view.cutoff !== null && view.state !== 'done' && <> · desde {dayMonthYear(view.cutoff)}</>}
        </p>
      )}
      {msg && (
        <p className="field-error small" role="status">
          {msg}
        </p>
      )}
      <Info summary="O que é importado?">
        As conversas que já vão para o Copiloto (as dos mentorados, os grupos deles e os grupos da mentoria e da equipe), dos
        últimos 12 meses (ou desde o começo da conversa). Os grupos que você tirou do Copiloto ficam de fora. Uma conversa por
        vez: se o seu computador ainda não tem as mensagens mais antigas, o SagaZap pede ao seu celular (devagar, no mesmo
        ritmo da busca no celular, só com o WhatsApp conectado); depois manda ao Copiloto, em pacotes pequenos, com uma pausa
        entre uma conversa e outra. Pode levar alguns dias. Fotos, vídeos e documentos antigos não são baixados (o Copiloto
        só fica sabendo que havia um anexo) e áudios antigos não são transcritos. As mensagens novas continuam indo na
        hora, antes do histórico. Nada é enviado a ninguém no WhatsApp. Pode pausar e continuar quando quiser; se o
        computador desligar, continua de onde parou. Com "só o que já está no computador", nada é pedido ao celular: vai o
        que o SagaZap já guardou (mais rápido, sem risco nenhum com o WhatsApp); dá para buscar o resto no celular depois.
      </Info>
    </div>
  )
}
