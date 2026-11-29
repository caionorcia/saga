import { useEffect, useMemo, useState } from 'react'
import type { CopilotoExcludedGroup, CopilotoStatus } from '../../../shared/copiloto'
import type { MembershipGroupOption } from '../../../shared/membership'
import { Info } from './SettingsParts'
import { messageOf, stripIpcPrefix } from '../../../shared/feedbackErrors'

/** sem acento e minúsculas, para procurar pelo nome */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

/**
 * v0.12.0 (contrato v1.5): "Não enviar este grupo ao Copiloto". Uma trava à mão, além da regra automática (grupo só com
 * gente da equipe não vai): o grupo escolhido nunca manda nada ao Copiloto até o mentor desfazer aqui.
 */
export function ExcludedGroups({ excluded, enabled, onStatus }: { excluded: CopilotoExcludedGroup[]; enabled: boolean; onStatus: (s: CopilotoStatus) => void }) {
  const [groups, setGroups] = useState<MembershipGroupOption[]>([])
  const [q, setQ] = useState('')
  const [pick, setPick] = useState('')
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    window.saga
      .copilotoMembershipGroups()
      .then((g) => alive && setGroups(g.filter((x) => x.kind !== 'community')))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const out = useMemo(() => new Set(excluded.map((g) => g.jid)), [excluded])
  const shown = useMemo(() => {
    const f = fold(q.trim())
    return groups.filter((g) => !out.has(g.jid) && (!f || fold(g.name).includes(f)))
  }, [groups, q, out])

  const set = async (jid: string, exclude: boolean) => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.saga.copilotoSave({ excludeGroup: { jid, excluded: exclude } })
      if (r.ok) {
        onStatus(r.status)
        setPick('')
        setMsg({ text: exclude ? 'Grupo tirado do Copiloto ✓' : 'O grupo volta a ser enviado ✓', bad: false })
      } else setMsg({ text: r.message, bad: true })
    } catch (err) {
      // o motivo de verdade (sem o prefixo do Electron), nunca só "não foi possível"
      const detail = stripIpcPrefix(messageOf(err)).slice(0, 160)
      setMsg({ text: detail ? `Não foi possível salvar (motivo: ${detail}).` : 'Não foi possível salvar. Tente de novo.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="s-card" aria-labelledby="copiloto-excluded-title" data-testid="copiloto-excluded">
      <h3 id="copiloto-excluded-title">Grupos que não vão ao Copiloto</h3>
      <p className="help">
        Grupo só da equipe já não vai sozinho. Se algum grupo ainda assim não deve ir (um grupo interno, por exemplo), tire
        ele aqui: nada dele sai mais deste computador.
      </p>
      <div className="mgroup">
        <label htmlFor="copiloto-exclude-pick" className="mgroup-label">
          Grupo
        </label>
        <div className="mgroup-pick">
          <input type="search" placeholder="Procurar…" aria-label="Procurar grupo para não enviar" value={q} onChange={(e) => setQ(e.target.value)} />
          <select id="copiloto-exclude-pick" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Escolha um grupo</option>
            {shown.map((g) => (
              <option key={g.jid} value={g.jid}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="export-row">
        <button type="button" className="btn" disabled={busy || !enabled || !pick} onClick={() => void set(pick, true)}>
          Não enviar este grupo ao Copiloto
        </button>
      </div>
      {excluded.length === 0 ? (
        <p className="help" data-testid="copiloto-excluded-empty">
          Nenhum grupo tirado à mão.
        </p>
      ) : (
        <ul className="excluded-list" data-testid="copiloto-excluded-list">
          {excluded.map((g) => (
            <li key={g.jid}>
              <span>{g.name}</span>
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => void set(g.jid, false)}>
                Voltar a enviar
              </button>
            </li>
          ))}
        </ul>
      )}
      <Info summary="O que acontece com o grupo tirado?">
        Nenhuma mensagem, alerta, resumo ou "Para responder" dele vai mais ao Copiloto, e ele não recebe follow-up nem entra
        nas pesquisas do Copiloto. O que já tinha ido continua lá. Em "Voltar a enviar", o que ficou de fora (dos últimos 30
        dias) vai, sem duplicar nada.
      </Info>
      <p className={`s-msg ${msg?.bad ? 'field-error small' : 'ok-text small'}`} role="status" aria-live="polite">
        {msg?.text ?? ' '}
      </p>
    </section>
  )
}
