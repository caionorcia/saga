// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CopilotoSection } from '../../src/renderer/src/components/Copiloto'
import { createFakeSaga, type FakeControl } from '../../src/renderer/src/dev/fakeSaga'

/** v0.12.0 (contrato v1.5): Configurações › Copiloto da Saga › Grupos que não vão ao Copiloto. Nomes fictícios. */

let ctl: FakeControl
afterEach(() => cleanup())

function mount(excluded: boolean) {
  ctl = createFakeSaga({ excluded })
  window.saga = ctl.api
  render(<CopilotoSection />)
}

describe('Grupos que não vão ao Copiloto', () => {
  it('escolhe um grupo e tira do Copiloto pelo JID; aparece na lista e some das opções', async () => {
    mount(false)
    const card = await screen.findByTestId('copiloto-excluded')
    expect(within(card).getByTestId('copiloto-excluded-empty')).toBeTruthy()
    const btn = within(card).getByRole('button', { name: 'Não enviar este grupo ao Copiloto' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    const sel = within(card).getByLabelText('Grupo') as HTMLSelectElement
    await waitFor(() => expect(sel.options.length).toBeGreaterThan(2))
    // comunidades não são conversas: ficam de fora
    expect([...sel.options].some((o) => /Comunidade Avançada/.test(o.textContent ?? ''))).toBe(false)
    fireEvent.change(within(card).getByLabelText('Procurar grupo para não enviar'), { target: { value: 'trafego' } })
    expect([...sel.options].map((o) => o.textContent)).toEqual(['Escolha um grupo', 'Dúvidas de tráfego pago'])
    fireEvent.change(sel, { target: { value: '120363000000000104@g.us' } })
    // desligado: o botão espera a integração
    expect(btn.disabled).toBe(true)
  })

  it('com a integração ligada: tira, lista e desfaz ("Voltar a enviar")', async () => {
    mount(true)
    const card = await screen.findByTestId('copiloto-excluded')
    const list = await within(card).findByTestId('copiloto-excluded-list')
    expect(list.textContent).toContain('Equipe interna (exemplo)')
    const sel = within(card).getByLabelText('Grupo') as HTMLSelectElement
    await waitFor(() => expect(sel.options.length).toBeGreaterThan(2))
    expect([...sel.options].some((o) => o.value === '120363000000000107@g.us')).toBe(false)
    fireEvent.change(sel, { target: { value: '120363000000000104@g.us' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Não enviar este grupo ao Copiloto' }))
    await waitFor(() => expect(within(card).getByTestId('copiloto-excluded-list').textContent).toContain('Dúvidas de tráfego pago'))
    expect(ctl.calls.filter((c) => c.method === 'copilotoSave').at(-1)!.args[0]).toEqual({ excludeGroup: { jid: '120363000000000104@g.us', excluded: true } })
    const row = [...within(card).getByTestId('copiloto-excluded-list').querySelectorAll('li')].find((li) => li.textContent?.includes('Equipe interna'))!
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Voltar a enviar' }))
    await waitFor(() => expect(within(card).getByTestId('copiloto-excluded-list').textContent).not.toContain('Equipe interna'))
    expect(ctl.calls.filter((c) => c.method === 'copilotoSave').at(-1)!.args[0]).toEqual({ excludeGroup: { jid: '120363000000000107@g.us', excluded: false } })
  })
})
