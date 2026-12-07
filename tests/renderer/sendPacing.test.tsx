// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Settings } from '../../src/renderer/src/components/Settings'
import { StatusBar } from '../../src/renderer/src/components/StatusBar'
import { autoStatusText } from '../../src/renderer/src/components/Followups'
import { createFakeSaga, DEFAULT_STATE, type FakeControl, type FakeOptions } from '../../src/renderer/src/dev/fakeSaga'
import { formatTime, sendStatusText } from '../../src/renderer/src/format'
import { DEFAULT_SEND_BREAKS } from '../../src/shared/sendBreaks'

function install(o: FakeOptions = {}): FakeControl {
  const ctl = createFakeSaga({ sendAutoAdvance: false, ...o })
  window.saga = ctl.api
  return ctl
}
const saves = (ctl: FakeControl) => ctl.calls.filter((c) => c.method === 'saveSettings').map((c) => c.args[0] as Record<string, unknown>)

afterEach(cleanup)

async function section() {
  return screen.findByRole('region', { name: 'Pausas maiores e limites' })
}

const num = (card: HTMLElement, name: string) => within(card).getByRole('spinbutton', { name }) as HTMLInputElement
const type = (el: HTMLInputElement, v: string) => {
  fireEvent.change(el, { target: { value: v } })
  fireEvent.blur(el)
}

describe('Configurações › Envio de mensagens › Pausas maiores e limites (v0.18.0)', () => {
  it('padrões: ligadas, a cada 10 a 15 envios, pausa de 3 a 6 min, 30 automáticos por dia; tetos fixos como informação', async () => {
    install()
    render(<Settings />)
    const card = await section()
    expect((within(card).getByRole('checkbox', { name: 'Pausas maiores' }) as HTMLInputElement).checked).toBe(true)
    expect(num(card, 'Mínimo de envios seguidos').value).toBe('10')
    expect(num(card, 'Máximo de envios seguidos').value).toBe('15')
    expect(num(card, 'Pausa mínima em minutos').value).toBe('3')
    expect(num(card, 'Pausa máxima em minutos').value).toBe('6')
    expect(num(card, 'Follow-ups automáticos do Copiloto por dia').value).toBe('30')
    expect(card.textContent).toContain('no máximo 40 por hora e 200 por dia')
    expect(card.textContent).not.toMatch(/risco de bloqueio/)
    expect(within(card).queryByRole('button', { name: 'Restaurar padrão' })).toBeNull()
  })

  it('números válidos salvam ao sair do campo; inválidos (fora da faixa, mínimo > máximo) mostram o erro e não salvam', async () => {
    const ctl = install()
    render(<Settings />)
    const card = await section()
    type(num(card, 'Mínimo de envios seguidos'), '20')
    expect(within(card).getByRole('alert').textContent).toMatch(/menor ou igual ao segundo.*Ainda não foi salvo/)
    expect(saves(ctl)).toHaveLength(0)
    type(num(card, 'Máximo de envios seguidos'), '25')
    await waitFor(() => expect(saves(ctl)).toEqual([{ sendBreaks: { ...DEFAULT_SEND_BREAKS, everyMin: 20, everyMax: 25 } }]))
    expect(within(card).queryByRole('alert')).toBeNull()
    type(num(card, 'Mínimo de envios seguidos'), '4')
    expect(within(card).getByRole('alert').textContent).toMatch(/Use de 5 a 50 envios/)
    type(num(card, 'Mínimo de envios seguidos'), '20')
    type(num(card, 'Pausa máxima em minutos'), '31')
    expect(within(card).getByRole('alert').textContent).toMatch(/Use de 1 a 30 minutos/)
    type(num(card, 'Pausa máxima em minutos'), '2')
    expect(within(card).getByRole('alert').textContent).toMatch(/minutos precisa ser menor ou igual/)
    type(num(card, 'Pausa máxima em minutos'), '12')
    await waitFor(() => expect(saves(ctl).at(-1)).toEqual({ sendBreaks: { ...DEFAULT_SEND_BREAKS, everyMin: 20, everyMax: 25, pauseMaxMin: 12 } }))
    expect(saves(ctl)).toHaveLength(2)
    // "Restaurar padrão" volta tudo
    fireEvent.click(within(card).getByRole('button', { name: 'Restaurar padrão' }))
    await waitFor(() => expect(saves(ctl).at(-1)).toEqual({ sendBreaks: DEFAULT_SEND_BREAKS, autoFollowupsPerDay: 30 }))
    await waitFor(() => expect(num(card, 'Mínimo de envios seguidos').value).toBe('10'))
  })

  it('desligar "Pausas maiores" salva e trava os números', async () => {
    const ctl = install()
    render(<Settings />)
    const card = await section()
    fireEvent.click(within(card).getByRole('checkbox', { name: 'Pausas maiores' }))
    await waitFor(() => expect(saves(ctl)).toEqual([{ sendBreaks: { ...DEFAULT_SEND_BREAKS, enabled: false } }]))
    await waitFor(() => expect(num(card, 'Mínimo de envios seguidos').disabled).toBe(true))
  })

  it('limite diário: acima de 50 mostra o aviso de risco; fora de 1 a 100 não salva', async () => {
    const ctl = install()
    render(<Settings />)
    const card = await section()
    const limit = num(card, 'Follow-ups automáticos do Copiloto por dia')
    type(limit, '0')
    expect(within(card).getByRole('alert').textContent).toMatch(/Use de 1 a 100 por dia/)
    type(limit, '101')
    expect(saves(ctl)).toHaveLength(0)
    type(limit, '50')
    await waitFor(() => expect(saves(ctl)).toEqual([{ autoFollowupsPerDay: 50 }]))
    expect(card.textContent).not.toMatch(/risco de bloqueio/)
    type(limit, '60')
    expect(within(card).getByRole('note').textContent).toBe('Atenção: acima de 50 por dia aumenta o risco de bloqueio do seu número.')
    await waitFor(() => expect(saves(ctl).at(-1)).toEqual({ autoFollowupsPerDay: 60 }))
  })

  it('o texto do Copiloto usa o limite salvo (não o 30 fixo)', async () => {
    install({ autoFollowups: true, autoPerDay: 45 })
    render(<Settings />)
    const card = await section()
    expect(num(card, 'Follow-ups automáticos do Copiloto por dia').value).toBe('45')
    await waitFor(() => expect(document.body.textContent).toMatch(/até\s*45 por dia\)/))
    expect(document.body.textContent).not.toMatch(/até\s*30 por dia\)/)
  })
})

describe('textos com o limite e a pausa (v0.18.0)', () => {
  it('linha do automático: "limite de N por dia" com o número configurado; sem ele, 30', () => {
    expect(autoStatusText({ state: 'scheduled', at: null, wait: 'daily_cap', canCancel: true, perDay: 12 })).toBe('envio automático amanhã (limite de 12 por dia)')
    expect(autoStatusText({ state: 'scheduled', at: null, wait: 'daily_cap', canCancel: true })).toBe('envio automático amanhã (limite de 30 por dia)')
  })

  it('barra de status: "Pausa de segurança: volta às HH:MM" durante a pausa', () => {
    const until = new Date(2026, 11, 7, 14, 32).getTime()
    render(<StatusBar state={{ ...DEFAULT_STATE, sendBreakUntil: until }} settingsOpen={false} onOpenSettings={() => {}} />)
    expect(screen.getByText('Pausa de segurança: volta às 14:32')).toBeTruthy()
    cleanup()
    render(<StatusBar state={{ ...DEFAULT_STATE, sendBreakUntil: null }} settingsOpen={false} onOpenSettings={() => {}} />)
    expect(screen.queryByText(/Pausa de segurança/)).toBeNull()
  })

  it('cartão do envio na fila durante a pausa', () => {
    const now = Date.now()
    const base = { id: 1, jid: 'x', kind: 'avulsa' as const, replyId: null, text: 't', status: 'queued' as const, queuedAt: now, sentAt: null, error: null }
    expect(sendStatusText({ ...base, etaAt: now + 4 * 60_000, waitingFor: 'break' }, now)).toBe(`Na fila — pausa de segurança, volta às ${formatTime(now + 4 * 60_000)}`)
    expect(sendStatusText({ ...base, etaAt: null, waitingFor: 'break' }, now)).toBe('Na fila — pausa de segurança')
  })

  it('pré-visualização (?break=1): barra e envio na fila mostram a pausa', async () => {
    const ctl = install({ sendBreak: true })
    const st = await ctl.api.getState()
    expect(st.sendBreakUntil).toBeGreaterThan(Date.now())
  })
})
