// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CopilotoSection } from '../../src/renderer/src/components/Copiloto'
import { createFakeSaga } from '../../src/renderer/src/dev/fakeSaga'

/** v0.19.0 (Adendo v3.2): o botão "Importar histórico (12 meses)" em Configurações › Copiloto da Saga. */

afterEach(() => cleanup())

const mount = (historyImport?: 'running' | 'paused' | 'server' | 'done') => {
  const ctl = createFakeSaga(historyImport ? { historyImport } : { oldHistory: true })
  window.saga = ctl.api
  render(<CopilotoSection />)
  return ctl
}

describe('Importar histórico (12 meses)', () => {
  it('nunca rodou: o botão e a explicação; clicar começa e mostra o progresso com "Pausar"', async () => {
    const ctl = mount()
    const panel = await screen.findByTestId('history-import')
    expect(within(panel).getByText('O que é importado?')).toBeTruthy()
    expect(within(panel).getByText(/últimos 12 meses/)).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'Importar só o que já está no computador' })).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: 'Importar histórico (12 meses)' }))
    await within(panel).findByRole('button', { name: 'Pausar' })
    expect(within(panel).getByTestId('history-import-line').textContent).toMatch(/^Importando 1 de 242 conversas/)
    expect(ctl.calls.filter((c) => c.method === 'copilotoHistoryImport').map((c) => c.args)).toEqual([['start']])
  })

  it('importando: "Importando 37 de 242 conversas" e "Pausar" → pausada com "Continuar" → importando de novo', async () => {
    const ctl = mount('running')
    const panel = await screen.findByTestId('history-import')
    expect(within(panel).getByTestId('history-import-line').textContent).toMatch(/^Importando 37 de 242 conversas · 8412 mensagens enviadas/)
    fireEvent.click(within(panel).getByRole('button', { name: 'Pausar' }))
    await within(panel).findByRole('button', { name: 'Continuar só com o que está no computador' })
    expect(within(panel).getByRole('button', { name: 'Continuar pedindo ao celular' })).toBeTruthy()
    expect(within(panel).getByTestId('history-import-line').textContent).toMatch(/^Importação pausada em 36 de 242 conversas/)
    fireEvent.click(within(panel).getByRole('button', { name: 'Continuar só com o que está no computador' }))
    await within(panel).findByRole('button', { name: 'Pausar' })
    expect(within(panel).getByTestId('history-import-line').textContent).toMatch(/só o que está no computador/)
    expect(ctl.calls.filter((c) => c.method === 'copilotoHistoryImport').map((c) => c.args[0])).toEqual(['pause', 'resume_local'])
  })

  it('o Copiloto ainda não aceita: o aviso em português simples e "Continuar"', async () => {
    mount('server')
    const panel = await screen.findByTestId('history-import')
    expect(within(panel).getByTestId('history-import-line').textContent).toMatch(/^O Copiloto ainda não aceita o histórico — tente de novo depois/)
    expect(within(panel).getByRole('button', { name: 'Continuar pedindo ao celular' })).toBeTruthy()
  })

  it('terminou: o resumo; "Importar de novo" pede confirmação (Cancelar não faz nada)', async () => {
    const ctl = mount('done')
    const panel = await screen.findByTestId('history-import')
    expect(within(panel).getByTestId('history-import-line').textContent).toMatch(/^Histórico importado: 242 conversas, 51873 mensagens, a mais antiga de \d{2}\/\d{2}\/\d{4}$/)
    fireEvent.click(within(panel).getByRole('button', { name: 'Importar de novo' }))
    expect(within(panel).getByText(/O Copiloto não duplica nada/)).toBeTruthy()
    fireEvent.click(within(panel).getByRole('button', { name: 'Cancelar' }))
    expect(ctl.calls.some((c) => c.method === 'copilotoHistoryImport')).toBe(false)
    fireEvent.click(within(panel).getByRole('button', { name: 'Importar de novo' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Sim, importar de novo' }))
    await within(panel).findByRole('button', { name: 'Pausar' })
    expect(ctl.calls.filter((c) => c.method === 'copilotoHistoryImport').map((c) => c.args)).toEqual([['restart']])
  })

  it('com o Copiloto desligado não aparece', async () => {
    window.saga = createFakeSaga().api
    render(<CopilotoSection />)
    await screen.findByLabelText('Enviar para o Copiloto da Saga')
    await waitFor(() => expect(screen.queryByTestId('history-import')).toBeNull())
  })
})
