import { useEffect, useState } from 'react'
import { Info } from './SettingsParts'
import {
  AUTO_FOLLOWUPS_PER_DAY,
  DEFAULT_SEND_BREAKS,
  SEND_BREAK_LIMITS,
  cloneSendBreaks,
  isValidAutoPerDay,
  isValidSendBreaks,
  type SendBreaks
} from '../../../shared/sendBreaks'

type Field = 'everyMin' | 'everyMax' | 'pauseMinMin' | 'pauseMaxMin'
type Draft = Record<Field, string>

const toDraft = (b: SendBreaks): Draft => ({
  everyMin: String(b.everyMin),
  everyMax: String(b.everyMax),
  pauseMinMin: String(b.pauseMinMin),
  pauseMaxMin: String(b.pauseMaxMin)
})

const int = (s: string): number => (/^\s*\d+\s*$/.test(s) ? Number(s) : NaN)

/** Os erros do rascunho (texto simples), por par de campos. */
export function sendBreaksErrors(d: Draft): { every: string | null; pause: string | null } {
  const { every, pauseMin } = SEND_BREAK_LIMITS
  const inRange = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi
  const e1 = int(d.everyMin)
  const e2 = int(d.everyMax)
  const p1 = int(d.pauseMinMin)
  const p2 = int(d.pauseMaxMin)
  let everyErr: string | null = null
  if (!inRange(e1, every.min, every.max) || !inRange(e2, every.min, every.max)) everyErr = `Use de ${every.min} a ${every.max} envios.`
  else if (e1 > e2) everyErr = 'O primeiro número de envios precisa ser menor ou igual ao segundo.'
  let pauseErr: string | null = null
  if (!inRange(p1, pauseMin.min, pauseMin.max) || !inRange(p2, pauseMin.min, pauseMin.max)) pauseErr = `Use de ${pauseMin.min} a ${pauseMin.max} minutos.`
  else if (p1 > p2) pauseErr = 'O primeiro número de minutos precisa ser menor ou igual ao segundo.'
  return { every: everyErr, pause: pauseErr }
}

/**
 * v0.18.0: Configurações › Envio de mensagens › "Pausas maiores e limites": as pausas maiores da fila (liga/desliga,
 * a cada quantos envios e por quantos minutos) e o limite diário dos follow-ups automáticos do Copiloto. Os tetos de
 * todos os envios (40 por hora, 200 por dia) só aparecem como informação.
 */
export function SendPacingSection({
  breaks,
  perDay,
  disabled,
  onSave
}: {
  breaks: SendBreaks
  perDay: number
  disabled: boolean
  onSave: (patch: { sendBreaks?: SendBreaks; autoFollowupsPerDay?: number }) => Promise<boolean>
}) {
  const savedBreaks = JSON.stringify(breaks)
  const [draft, setDraft] = useState<Draft>(() => toDraft(breaks))
  useEffect(() => setDraft(toDraft(JSON.parse(savedBreaks) as SendBreaks)), [savedBreaks])
  const [limit, setLimit] = useState(String(perDay))
  useEffect(() => setLimit(String(perDay)), [perDay])

  const errs = sendBreaksErrors(draft)
  const off = disabled || !breaks.enabled

  const commit = (next: SendBreaks) => {
    if (!isValidSendBreaks(next) || JSON.stringify(next) === savedBreaks) return
    void onSave({ sendBreaks: next })
  }
  const fromDraft = (d: Draft, enabled: boolean): SendBreaks => ({
    enabled,
    everyMin: int(d.everyMin),
    everyMax: int(d.everyMax),
    pauseMinMin: int(d.pauseMinMin),
    pauseMaxMin: int(d.pauseMaxMin)
  })
  const numberInput = (f: Field, label: string, range: { min: number; max: number }, bad: boolean) => (
    <input
      type="number"
      inputMode="numeric"
      className="pace-num"
      aria-label={label}
      aria-invalid={bad || undefined}
      min={range.min}
      max={range.max}
      step={1}
      value={draft[f]}
      disabled={off}
      onChange={(e) => setDraft({ ...draft, [f]: e.target.value })}
      onBlur={() => commit(fromDraft(draft, breaks.enabled))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(fromDraft(draft, breaks.enabled))
      }}
    />
  )

  const limitNum = int(limit)
  const limitOk = isValidAutoPerDay(limitNum)
  const commitLimit = () => {
    if (limitOk && limitNum !== perDay) void onSave({ autoFollowupsPerDay: limitNum })
  }
  const isDefault = savedBreaks === JSON.stringify(cloneSendBreaks(DEFAULT_SEND_BREAKS)) && perDay === AUTO_FOLLOWUPS_PER_DAY.default

  return (
    <section className="s-card send-pacing" id="send-pacing" tabIndex={-1} aria-labelledby="send-pacing-title">
      <h3 id="send-pacing-title">Pausas maiores e limites</h3>
      {disabled && <p className="help">Ligue o Envio direto para usar as pausas.</p>}
      <label className="check">
        <input
          type="checkbox"
          checked={breaks.enabled}
          disabled={disabled}
          onChange={(e) => void onSave({ sendBreaks: { ...cloneSendBreaks(breaks), enabled: e.target.checked } })}
        />
        Pausas maiores
      </label>
      <p className="help check-help">
        Depois de uma sequência de mensagens, o SagaZap para alguns minutos, como uma pessoa faria. Quem está na fila espera
        e sai depois da pausa.
      </p>
      <fieldset className="pace-fields" disabled={off}>
        <legend className="sr-only">Quando e por quanto tempo pausar</legend>
        <p className="pace-row">
          A cada {numberInput('everyMin', 'Mínimo de envios seguidos', SEND_BREAK_LIMITS.every, !!errs.every)} a{' '}
          {numberInput('everyMax', 'Máximo de envios seguidos', SEND_BREAK_LIMITS.every, !!errs.every)} envios
        </p>
        <p className="pace-row">
          pausa de {numberInput('pauseMinMin', 'Pausa mínima em minutos', SEND_BREAK_LIMITS.pauseMin, !!errs.pause)} a{' '}
          {numberInput('pauseMaxMin', 'Pausa máxima em minutos', SEND_BREAK_LIMITS.pauseMin, !!errs.pause)} minutos
        </p>
      </fieldset>
      {!off && (errs.every || errs.pause) && (
        <p className="field-error" role="alert">
          {[errs.every, errs.pause].filter(Boolean).join(' ')} Ainda não foi salvo.
        </p>
      )}
      <div className="help check-help">
        O número exato é sorteado a cada vez. Uma parada natural da fila (sem envios por alguns minutos) também conta como
        pausa.
        <Info summary="Vale para quais mensagens?">
          Para todas as que o SagaZap envia: as que você confirma, os follow-ups automáticos, as campanhas e as conversas do
          Copiloto. O intervalo normal entre uma mensagem e outra e o “digitando…” continuam iguais.
        </Info>
      </div>

      <label className="pace-limit">
        <span>Follow-ups automáticos do Copiloto por dia</span>
        <input
          type="number"
          inputMode="numeric"
          className="pace-num"
          aria-invalid={!limitOk || undefined}
          min={AUTO_FOLLOWUPS_PER_DAY.min}
          max={AUTO_FOLLOWUPS_PER_DAY.max}
          step={1}
          value={limit}
          disabled={disabled}
          onChange={(e) => setLimit(e.target.value)}
          onBlur={commitLimit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitLimit()
          }}
        />
      </label>
      {!limitOk ? (
        <p className="field-error" role="alert">
          Use de {AUTO_FOLLOWUPS_PER_DAY.min} a {AUTO_FOLLOWUPS_PER_DAY.max} por dia. Ainda não foi salvo.
        </p>
      ) : limitNum > AUTO_FOLLOWUPS_PER_DAY.warnAbove ? (
        <p className="help pace-warn" role="note">
          Atenção: acima de {AUTO_FOLLOWUPS_PER_DAY.warnAbove} por dia aumenta o risco de bloqueio do seu número.
        </p>
      ) : null}
      <p className="help">
        O que passar do limite fica para o dia seguinte. Fixos para todos os envios (não mudam): no máximo 40 por hora e 200
        por dia.
      </p>
      {!isDefault && (
        <button
          type="button"
          className="btn btn-small btn-link"
          disabled={disabled}
          onClick={() => void onSave({ sendBreaks: cloneSendBreaks(DEFAULT_SEND_BREAKS), autoFollowupsPerDay: AUTO_FOLLOWUPS_PER_DAY.default })}
        >
          Restaurar padrão
        </button>
      )}
    </section>
  )
}
