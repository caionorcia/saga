// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { App } from '../../src/renderer/src/App'
import { CopilotoSection } from '../../src/renderer/src/components/Copiloto'
import { createFakeSaga, type FakeControl } from '../../src/renderer/src/dev/fakeSaga'

const URL_OK = 'https://exemplo.supabase.co/functions/v1/sagazap-webhook'
let ctl: FakeControl
beforeEach(() => {
  ctl = createFakeSaga()
  window.saga = ctl.api
})
afterEach(() => cleanup())

describe('Configurações › Copiloto da Saga', () => {
  it('vem desligado; ligar sem endereço e código pede para configurar', async () => {
    render(<CopilotoSection />)
    const toggle = (await screen.findByLabelText('Enviar para o Copiloto da Saga')) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    fireEvent.click(toggle)
    expect(await screen.findByText(/Preencha o endereço e gere o código/)).toBeTruthy()
  })

  it('endereço inválido não salva; código aparece uma vez com Copiar; depois só "código configurado"', async () => {
    render(<CopilotoSection />)
    const input = await screen.findByLabelText('Endereço do Copiloto')
    fireEvent.change(input, { target: { value: 'http://exemplo.supabase.co/x' } })
    expect(screen.getByText(/precisa começar com https/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Salvar endereço' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(input, { target: { value: URL_OK } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar endereço' }))
    await screen.findByText('Salvo ✓')
    fireEvent.click(screen.getByRole('button', { name: 'Gerar código' }))
    const code = await screen.findByLabelText('Código do Copiloto')
    expect(code.textContent).toMatch(/demo-codigo/)
    expect(screen.getByText('código configurado ✓')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Copiar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Pronto' }))
    expect(screen.queryByLabelText('Código do Copiloto')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Testar conexão' }))
    expect(await screen.findByText(/Conexão ok: 24 telefone\(s\).*5 conversa\(s\)/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Enviar para o Copiloto da Saga'))
    await waitFor(() => expect(screen.getByTestId('copiloto-status').textContent).toMatch(/Pendentes: 37/))
    expect(ctl.calls.filter((c) => c.method === 'copilotoSave').map((c) => c.args[0])).toEqual([{ url: URL_OK }, { enabled: true }])
  })
})

describe('Configurações › Copiloto: envio automático dos follow-ups (v0.8.0)', () => {
  it('vem desligado, com a explicação; ligar salva autoFollowups', async () => {
    render(<CopilotoSection />)
    const toggle = (await screen.findByLabelText('Enviar follow-ups do Copiloto automaticamente')) as HTMLInputElement
    expect(toggle.checked).toBe(false)
    expect(screen.getByText(/saem sozinhas, sem abrir a conversa/)).toBeTruthy()
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.checked).toBe(true))
    expect(ctl.calls.filter((c) => c.method === 'copilotoSave').map((c) => c.args[0])).toContainEqual({ autoFollowups: true })
  })
})

describe('Configurações › Copiloto: reenvio do histórico dos grupos (v0.8.1)', () => {
  it('só com a integração ligada; mostra a linha com as contagens', async () => {
    render(<CopilotoSection />)
    await screen.findByLabelText('Enviar para o Copiloto da Saga')
    expect(screen.queryByRole('button', { name: 'Reenviar histórico dos grupos' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Endereço do Copiloto'), { target: { value: URL_OK } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar endereço' }))
    await screen.findByText('Salvo ✓')
    fireEvent.click(screen.getByRole('button', { name: 'Gerar código' }))
    await screen.findByLabelText('Código do Copiloto')
    fireEvent.click(screen.getByLabelText('Enviar para o Copiloto da Saga'))
    fireEvent.click(await screen.findByRole('button', { name: 'Reenviar histórico dos grupos' }))
    expect(await screen.findByText('Histórico dos grupos colocado na fila ✓')).toBeTruthy()
    expect(screen.getByTestId('copiloto-group-repair').textContent).toBe(
      'Grupos: 4 grupo(s) e 212 mensagem(ns) colocados na fila para o Copiloto (1 grupo(s) sem nenhuma mensagem neste computador)'
    )
    expect(ctl.calls.some((c) => c.method === 'copilotoRepairGroups')).toBe(true)
  })
})

describe('Configurações › Copiloto: histórico dos grupos (v0.8.3)', () => {
  it('linha do histórico no Copiloto; "Buscar no celular" mostra o progresso e os grupos sem ponto de partida', async () => {
    render(<CopilotoSection />)
    await screen.findByLabelText('Enviar para o Copiloto da Saga')
    expect(screen.queryByRole('button', { name: 'Buscar no celular o histórico completo dos mentorados' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Endereço do Copiloto'), { target: { value: URL_OK } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar endereço' }))
    await screen.findByText('Salvo ✓')
    fireEvent.click(screen.getByRole('button', { name: 'Gerar código' }))
    await screen.findByLabelText('Código do Copiloto')
    fireEvent.click(screen.getByLabelText('Enviar para o Copiloto da Saga'))
    expect((await screen.findByTestId('copiloto-group-history')).textContent).toBe('Histórico dos grupos: nenhuma mensagem de grupo enviada ao Copiloto ainda')
    // v0.9.0: as pesquisas do Copiloto (só a contagem, nunca o texto procurado)
    expect(screen.getByTestId('copiloto-searches').textContent).toBe('Pesquisas do Copiloto: 0 respondidas hoje')
    fireEvent.click(screen.getByRole('button', { name: 'Buscar no celular o histórico completo dos mentorados' }))
    expect(await screen.findByText(/Busca no celular começou/)).toBeTruthy()
    expect(screen.getByTestId('copiloto-history-fetch').textContent).toBe(
      'Buscando no celular: 1 de 4 conversa(s) concluída(s) · 3 pedido(s) ao celular · 120 mensagem(ns) nova(s)'
    )
    expect(screen.getByTestId('copiloto-history-no-anchor').textContent).toBe('1 grupo(s) precisam reconectar o aparelho para trazer o histórico')
    // em andamento: o botão espera
    expect((screen.getByRole('button', { name: 'Buscar no celular o histórico completo dos mentorados' }) as HTMLButtonElement).disabled).toBe(true)
    expect(ctl.calls.some((c) => c.method === 'copilotoFetchGroupHistory')).toBe(true)
  })
})

describe('Configurações › Copiloto: mensagens do Copiloto que já esperavam (v0.15.2)', () => {
  const saves = () => ctl.calls.filter((c) => c.method === 'copilotoSave').map((c) => c.args[0])

  it('ligar com mensagens esperando pergunta "Enviar automaticamente também as N…?": "Sim" adota, "Só as novas" não', async () => {
    for (const [button, expected] of [
      ['Sim', { autoFollowups: true, adoptWaitingFollowups: true }],
      ['Só as novas', { autoFollowups: true }]
    ] as const) {
      ctl = createFakeSaga({ followups: true })
      window.saga = ctl.api
      render(<CopilotoSection />)
      const toggle = (await screen.findByLabelText('Enviar follow-ups do Copiloto automaticamente')) as HTMLInputElement
      fireEvent.click(toggle)
      const dialog = await screen.findByRole('dialog', { name: 'Enviar automaticamente também as 2 mensagens do Copiloto que estão esperando?' })
      expect(saves()).toHaveLength(0)
      fireEvent.click(within(dialog).getByRole('button', { name: button }))
      await waitFor(() => expect(saves()).toEqual([expected]))
      expect(screen.queryByRole('dialog')).toBeNull()
      cleanup()
    }
  })

  it('sem mensagens esperando: liga direto, sem diálogo', async () => {
    render(<CopilotoSection />)
    fireEvent.click(await screen.findByLabelText('Enviar follow-ups do Copiloto automaticamente'))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(saves()).toEqual([{ autoFollowups: true }]))
  })

  it('com a opção ligada e N > 0: botão "Enviar automaticamente as N pendentes do Copiloto"; some com N = 0', async () => {
    ctl = createFakeSaga({ followups: true, autoFollowups: true })
    window.saga = ctl.api
    render(<CopilotoSection />)
    const btn = await screen.findByRole('button', { name: 'Enviar automaticamente a pendente do Copiloto' })
    expect(screen.getByText(/1 mensagem do Copiloto esperando para sair sozinha: a próxima sai/)).toBeTruthy()
    fireEvent.click(btn)
    await waitFor(() => expect(saves()).toEqual([{ adoptWaitingFollowups: true }]))
    await waitFor(() => expect(screen.queryByRole('button', { name: /pendentes? do Copiloto/ })).toBeNull())
    expect(screen.getByText(/2 mensagens do Copiloto esperando para sair sozinhas/)).toBeTruthy()
  })
})

describe('App: primeira abertura da v0.15.2 com a opção já ligada (v0.15.2)', () => {
  for (const [button, value] of [
    ['Sim', true],
    ['Só as novas', false]
  ] as const) {
    it(`pergunta uma vez; "${button}" responde com adoptWaitingFollowups: ${value}`, async () => {
      ctl = createFakeSaga({ state: { followupsAdoptPrompt: 3 } })
      window.saga = ctl.api
      render(<App />)
      const dialog = await screen.findByRole('dialog', { name: 'Enviar automaticamente também as 3 mensagens do Copiloto que estão esperando?' })
      fireEvent.click(within(dialog).getByRole('button', { name: button }))
      await waitFor(() => expect(ctl.calls.filter((c) => c.method === 'copilotoSave').map((c) => c.args[0])).toEqual([{ adoptWaitingFollowups: value }]))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })
  }

  it('sem o pedido: nenhum diálogo', async () => {
    render(<App />)
    await screen.findByRole('button', { name: /Configurações/ })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
