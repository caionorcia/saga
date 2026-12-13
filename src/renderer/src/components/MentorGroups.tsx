import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { MEMBERSHIP_TEXT, TEAM_TEXT, membershipLine, type MembershipGroupOption, type MembershipSlotView, type MembershipView, type TeamGroupsView, type TeamKey } from '../../../shared/membership'
import type { CopilotoStatus } from '../../../shared/copiloto'
import { Info } from './SettingsParts'

const KIND_SUFFIX: Record<MembershipGroupOption['kind'], string> = { community: ' (comunidade)', announce: '', group: '' }

/** sem acento e minúsculas, para procurar pelo nome */
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

interface PickerProps {
  /** prefixo dos ids e `data-testid` (`mgroup` na mentoria, `tgroup` na equipe) */
  prefix: string
  slotKey: string
  label: string
  jid: string | null
  name: string | null
  groups: MembershipGroupOption[]
  noneLabel: string
  onPick: (jid: string | null) => void
  children?: ReactNode
}

function SlotPicker({ prefix, slotKey, label, jid, name, groups, noneLabel, onPick, children }: PickerProps) {
  const [q, setQ] = useState('')
  const id = `${prefix}-${slotKey}`
  const shown = useMemo(() => {
    const f = fold(q.trim())
    const list = f ? groups.filter((g) => fold(g.name).includes(f)) : groups
    // o escolhido fica na lista mesmo fora da busca (ou se a conta não estiver mais nele)
    if (jid && !list.some((g) => g.jid === jid)) {
      const cur = groups.find((g) => g.jid === jid)
      return [cur ?? { jid, name: name ?? 'grupo escolhido (sem nome aqui)', kind: 'group' as const }, ...list]
    }
    return list
  }, [q, groups, jid, name])
  return (
    <div className="mgroup" data-testid={`${prefix}-${slotKey}`}>
      <label htmlFor={id} className="mgroup-label">
        {label}
      </label>
      <div className="mgroup-pick">
        <input type="search" placeholder="Procurar…" aria-label={`Procurar grupo para ${label}`} value={q} onChange={(e) => setQ(e.target.value)} />
        <select id={id} value={jid ?? ''} onChange={(e) => onPick(e.target.value || null)}>
          <option value="">{noneLabel}</option>
          {shown.map((g) => (
            <option key={g.jid} value={g.jid}>
              {g.name}
              {KIND_SUFFIX[g.kind]}
            </option>
          ))}
        </select>
      </div>
      {children}
    </div>
  )
}

/** Os grupos e comunidades de que a conta participa (para as listas). */
function useGroupOptions(): MembershipGroupOption[] {
  const [groups, setGroups] = useState<MembershipGroupOption[]>([])
  useEffect(() => {
    let alive = true
    window.saga
      .copilotoMembershipGroups()
      .then((g) => alive && setGroups(g))
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])
  return groups
}

/**
 * v0.11.0 (Adendo v1.4): "Grupos da mentoria". O mentor escolhe qual grupo (ou comunidade) do WhatsApp é cada marca do
 * perfil no Copiloto; o SagaZap confere uma vez por dia e quando entra alguém. Só os mentorados do roster vão, em hash.
 */
export function MentorGroups({ view, enabled, onView }: { view: MembershipView; enabled: boolean; onView: (v: MembershipView) => void }) {
  const groups = useGroupOptions()
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  const pick = async (key: MembershipSlotView['key'], jid: string | null) => {
    setMsg(null)
    try {
      onView(await window.saga.copilotoSetMembershipGroup(key, jid))
      setMsg({ text: 'Salvo ✓', bad: false })
    } catch {
      setMsg({ text: 'Não foi possível salvar. Tente de novo.', bad: true })
    }
  }

  const check = async () => {
    setBusy(true)
    setMsg(null)
    try {
      const r = await window.saga.copilotoCheckMembership()
      if (r.ok) {
        onView(r.view)
        setMsg({ text: MEMBERSHIP_TEXT.queued, bad: false })
      } else setMsg({ text: r.message, bad: true })
    } catch {
      setMsg({ text: 'Não foi possível conferir agora. Tente de novo.', bad: true })
    } finally {
      setBusy(false)
    }
  }

  const anyChosen = view.slots.some((s) => s.jid)
  const waiting = view.manualAvailableAt !== null && view.manualAvailableAt > Date.now()

  return (
    <section className="s-card" aria-labelledby="copiloto-mgroups-title" data-testid="copiloto-mgroups">
      <h3 id="copiloto-mgroups-title">Grupos da mentoria</h3>
      <p className="help">
        Escolha qual grupo (ou comunidade) do WhatsApp é cada um. O SagaZap confere quem participa uma vez por dia, no começo
        do horário de envio, e quando alguém entra; o Copiloto marca no perfil do mentorado.
      </p>
      <div className="mgroups">
        {view.slots.map((s) => (
          <SlotPicker key={s.key} prefix="mgroup" slotKey={s.key} label={s.label} jid={s.jid} name={s.name} groups={groups} noneLabel="Não conferir" onPick={(jid) => void pick(s.key, jid)}>
            <p className="help mgroup-last" data-testid={`mgroup-last-${s.key}`}>
              {s.jid ? (s.last ? membershipLine(s.last) : 'Ainda não conferido') : 'Não conferido'}
            </p>
          </SlotPicker>
        ))}
      </div>
      <div className="export-row">
        <button type="button" className="btn" disabled={busy || !enabled || !anyChosen || waiting} onClick={() => void check()}>
          Conferir agora
        </button>
      </div>
      <Info summary="O que vai para o Copiloto?">
        Só um código (hash) do telefone de quem já está na lista de mentorados do Copiloto. Ninguém mais sai do computador:
        nem nomes, nem a lista de participantes. Comunidade: vale quem está nela (o grupo de avisos dela). Quem saiu do grupo
        não é desmarcado.
      </Info>
      <p className={`s-msg ${msg?.bad ? 'field-error small' : 'ok-text small'}`} role="status" aria-live="polite">
        {msg?.text ?? (waiting ? 'Conferência pedida há pouco: dá para pedir de novo daqui a alguns minutos.' : ' ')}
      </p>
      {view.lastProblem && <p className="field-error small">{view.lastProblem}</p>}
    </section>
  )
}

/**
 * v0.17.0 (Adendo v3.1, contrato v1.7 do Copiloto): "Grupos da equipe". As mensagens destes grupos vão ao Copiloto (de
 * quem não é mentorado nem da equipe, só o nome) e o Copiloto pode responder neles. Fora da conferência dos mentorados;
 * sem alertas nem resumos.
 */
export function TeamGroups({ view, onStatus }: { view: TeamGroupsView; onStatus: (s: CopilotoStatus) => void }) {
  const groups = useGroupOptions()
  const [msg, setMsg] = useState<{ text: string; bad: boolean } | null>(null)
  /** v0.20.0: os "outros grupos da equipe" abertos agora com "Adicionar" (ainda sem grupo escolhido) */
  const [opened, setOpened] = useState<ReadonlySet<TeamKey>>(new Set())
  const shown = view.slots.filter((s) => !s.extra || s.jid !== null || opened.has(s.key))
  const nextExtra = view.slots.find((s) => s.extra && s.jid === null && !opened.has(s.key))
  const extraNumber = new Map(view.slots.filter((s) => s.extra && (s.jid !== null || opened.has(s.key))).map((s, i) => [s.key, i + 1]))

  const pick = async (key: TeamKey, jid: string | null) => {
    setMsg(null)
    try {
      const r = await window.saga.copilotoSave({ teamGroup: { key, jid } })
      if (r.ok) {
        onStatus(r.status)
        setMsg({ text: 'Salvo ✓', bad: false })
      } else setMsg({ text: r.message, bad: true })
    } catch {
      setMsg({ text: 'Não foi possível salvar. Tente de novo.', bad: true })
    }
  }

  return (
    <section className="s-card" aria-labelledby="copiloto-tgroups-title" data-testid="copiloto-tgroups">
      <h3 id="copiloto-tgroups-title">Grupos da equipe</h3>
      <p className="help">
        Escolha qual grupo do WhatsApp é cada um. As mensagens desses grupos vão para o Copiloto (de quem não é mentorado
        nem da equipe, vai só o nome) e o Copiloto pode responder neles. Não geram alertas nem resumos. Tem outro grupo
        interno? Use "Adicionar outro grupo da equipe": no Copiloto ele aparece com o nome do grupo no WhatsApp.
      </p>
      <div className="mgroups">
        {shown.map((s) => (
          <SlotPicker
            key={s.key}
            prefix="tgroup"
            slotKey={s.key}
            label={s.extra ? `Outro grupo da equipe ${extraNumber.get(s.key) ?? ''}`.trim() : s.label}
            jid={s.jid}
            name={s.name}
            groups={groups}
            noneLabel={s.extra ? 'Não usar (tira este grupo)' : 'Não usar'}
            onPick={(jid) => void pick(s.key, jid)}
          >
            {s.excluded && (
              <p className="field-error small" data-testid={`tgroup-excluded-${s.key}`}>
                {TEAM_TEXT.excluded}
              </p>
            )}
          </SlotPicker>
        ))}
      </div>
      <div className="tgroup-add-row">
        {nextExtra ? (
          <button
            type="button"
            className="btn btn-small"
            data-testid="tgroup-add"
            onClick={() => {
              setMsg(null)
              setOpened((o) => new Set([...o, nextExtra.key]))
            }}
          >
            {TEAM_TEXT.add}
          </button>
        ) : (
          <p className="muted small">{TEAM_TEXT.full}</p>
        )}
      </div>
      <Info summary="O que vai para o Copiloto?">
        As mensagens dos últimos 30 dias e as novas. De quem é mentorado ou da equipe, vai o telefone; das outras pessoas,
        só o nome. As respostas do Copiloto saem pelo seu WhatsApp com as mesmas travas de sempre (horário de envio, ritmo e
        limite por dia).
      </Info>
      <p className={`s-msg ${msg?.bad ? 'field-error small' : 'ok-text small'}`} role="status" aria-live="polite">
        {msg?.text ?? ' '}
      </p>
    </section>
  )
}
