// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Suggestions } from '../../src/renderer/src/components/Suggestions'
import { campaignAtText, campaignAutoText, campaignLimitText, campaignStatusText } from '../../src/renderer/src/components/Followups'
import { createFakeSaga, type FakeControl, type FakeOptions } from '../../src/renderer/src/dev/fakeSaga'
import type { CampaignView } from '../../src/shared/copiloto'

const JID = '5547999998888@s.whatsapp.net'
const ID = '3b2a1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d'

function install(o: FakeOptions = {}): FakeControl {
  try {
    localStorage.clear()
  } catch {
    // sem armazenamento
  }
  const ctl = createFakeSaga({ sendAutoAdvance: false, followups: false, ...o })
  window.saga = ctl.api
  return ctl
}
const calls = (ctl: FakeControl, m: string) => ctl.calls.filter((c) => c.method === m)

afterEach(cleanup)

describe('Campanha no privado (v0.14.0)', () => {
  it('cartão "Campanha — mensagem pronta": texto editável; nada sai sozinho; "Enviar" manda o editado e mostra "sai às"', async () => {
    const ctl = install({ campaign: true })
    render(<Suggestions jid={JID} />)
    const card = await screen.findByRole('group', { name: 'Campanha — mensagem pronta' })
    expect(within(card).getByText(/por Equipe Saga · Marina/)).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Recusar' })).toBeTruthy()
    expect(calls(ctl, 'campaignAction')).toHaveLength(0)
    const box = within(card).getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'Oi! Bora marcar?' } })
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Enviar' }))
    })
    expect(calls(ctl, 'campaignAction')[0].args).toEqual([ID, { kind: 'send', text: 'Oi! Bora marcar?' }])
    expect(await within(card).findByText(/Na fila ✓ Sai às \d\d:\d\d/)).toBeTruthy()
    expect(within(card).getByRole('button', { name: 'Cancelar envio' })).toBeTruthy()
  })

  it('"Recusar" vai ao Copiloto e o cartão vira uma linha', async () => {
    const ctl = install({ campaign: true })
    render(<Suggestions jid={JID} />)
    const card = await screen.findByRole('group', { name: 'Campanha — mensagem pronta' })
    await act(async () => {
      fireEvent.click(within(card).getByRole('button', { name: 'Recusar' }))
    })
    expect(calls(ctl, 'campaignAction')[0].args).toEqual([ID, { kind: 'decline' }])
    expect((await screen.findByRole('status', { name: 'Campanha' })).textContent).toMatch(/recusada por você/)
  })

  it('a linha de situação: pendente até, na fila, enviada, respondeu com o resultado, sem resposta', () => {
    const now = new Date(2026, 11, 2, 12, 0).getTime()
    const base = { status: 'waiting', sendAfter: now + 2 * 3_600_000, plannedAt: null, sentAt: null, repliedAt: null, outcome: null, noReplyAt: null, unknown: false, reason: null } as unknown as CampaignView
    expect(campaignStatusText(base, now)).toBe('pendente até hoje às 14:00')
    expect(campaignStatusText({ ...base, status: 'approved', plannedAt: now + 5 * 60_000 }, now)).toBe('na fila, sai hoje às 12:05')
    expect(campaignStatusText({ ...base, status: 'sent', sentAt: now - 60_000, noReplyAt: now + 86_400_000 }, now)).toBe('enviada hoje às 11:59 · aguardando resposta até amanhã às 12:00')
    expect(campaignStatusText({ ...base, status: 'responded', repliedAt: now - 60_000, outcome: 'accepted' }, now)).toBe('respondeu hoje às 11:59 · topou')
    expect(campaignStatusText({ ...base, status: 'responded', repliedAt: now, outcome: 'unclear' }, now)).toMatch(/não deu para saber/)
    expect(campaignStatusText({ ...base, status: 'no_reply' }, now)).toBe('sem resposta')
  })
})

describe('Campanha com envio automático (v0.15.0)', () => {
  it('a linha "📣 Campanha: envio automático às HH:MM" com "Não enviar" (vai ao Copiloto como recusada)', async () => {
    const ctl = install({ campaign: 'auto' })
    render(<Suggestions jid={JID} />)
    const line = await screen.findByRole('status', { name: 'Campanha' })
    expect(line.textContent).toMatch(/📣 Campanha: envio automático (às|amanhã às) 14:35/)
    expect(screen.queryByRole('group', { name: 'Campanha — mensagem pronta' })).toBeNull()
    await act(async () => {
      fireEvent.click(within(line).getByRole('button', { name: 'Não enviar' }))
    })
    expect(calls(ctl, 'campaignAction')[0].args).toEqual([ID, { kind: 'decline' }])
    expect((await screen.findByRole('status', { name: 'Campanha' })).textContent).toMatch(/recusada por você/)
  })

  it('o texto da linha conforme a espera', () => {
    const now = new Date(2026, 11, 2, 12, 0).getTime()
    const a = { state: 'scheduled', at: now + 35 * 60_000, wait: null, canCancel: true } as const
    expect(campaignAutoText(a, now)).toBe('envio automático às 12:35')
    expect(campaignAutoText({ ...a, wait: 'brake' }, now)).toBe('envio automático pausado (o WhatsApp sinalizou excesso de envios)')
    expect(campaignAutoText({ ...a, wait: 'daily_cap' }, now)).toBe('envio automático amanhã (limite de 40 por dia)')
    expect(campaignAutoText({ ...a, state: 'sending', canCancel: false }, now)).toBe('enviando…')
  })
})

describe('Ligar "Enviar campanhas automaticamente" com campanhas esperando (v0.15.0)', () => {
  it('pergunta "Enviar automaticamente também as N campanhas que já estão esperando?"; "Sim" adota, "Só as novas" não', async () => {
    const { CopilotoSection: Copiloto } = await import('../../src/renderer/src/components/Copiloto')
    for (const [button, expected] of [
      ['Sim', { autoCampaigns: true, adoptWaitingCampaigns: true }],
      ['Só as novas', { autoCampaigns: true }]
    ] as const) {
      const ctl = install({ campaign: true })
      render(<Copiloto />)
      const box = (await screen.findByRole('checkbox', { name: 'Enviar campanhas automaticamente' })) as HTMLInputElement
      await act(async () => {
        fireEvent.click(box)
      })
      const dialog = await screen.findByRole('dialog', { name: 'Enviar automaticamente também a campanha que já está esperando?' })
      expect(calls(ctl, 'copilotoSave')).toHaveLength(0)
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: button }))
      })
      expect(calls(ctl, 'copilotoSave')[0].args).toEqual([expected])
      expect(screen.queryByRole('dialog')).toBeNull()
      cleanup()
    }
  })

  it('sem campanhas esperando: liga direto, sem diálogo', async () => {
    const { CopilotoSection: Copiloto } = await import('../../src/renderer/src/components/Copiloto')
    const ctl = install({ campaign: 'auto' })
    render(<Copiloto />)
    const box = (await screen.findByRole('checkbox', { name: 'Enviar campanhas automaticamente' })) as HTMLInputElement
    await act(async () => {
      fireEvent.click(box)
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls(ctl, 'copilotoSave')[0].args).toEqual([{ autoCampaigns: false }])
  })
})

describe('Janela de envio da campanha (v0.15.1)', () => {
  it('"sai às HH:MM" hoje, "sai DD/MM às HH:MM" em outro dia; "Limite da campanha: X/Y hoje"', () => {
    const now = new Date(2026, 11, 2, 12, 0).getTime()
    expect(campaignAtText(new Date(2026, 11, 2, 16, 5).getTime(), now)).toBe('às 16:05')
    expect(campaignAtText(new Date(2026, 11, 3, 9, 1).getTime(), now)).toBe('03/12 às 09:01')
    expect(campaignLimitText({ limit: { today: 3, max: 10 } })).toBe('Limite da campanha: 3/10 hoje')
    expect(campaignLimitText({ limit: null })).toBeNull()
  })
})
