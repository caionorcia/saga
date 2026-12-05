// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentLine } from '../../src/renderer/src/components/Suggestions'
import { SendStatus } from '../../src/renderer/src/components/SendDialog'
import { CopilotoSection } from '../../src/renderer/src/components/Copiloto'
import { createFakeSaga } from '../../src/renderer/src/dev/fakeSaga'
import { attachmentLabel, collectiveLine, mediaLine } from '../../src/shared/copiloto'
import type { SendView } from '../../src/shared/send'

/** v0.16.0 (Adendo v3.0): o anexo na tela e as linhas de diagnóstico. Nomes fictícios. */
afterEach(cleanup)

describe('anexos na tela (v0.16.0)', () => {
  it('nomes do tipo e linhas de contagem', () => {
    expect(attachmentLabel({ kind: 'document', fileName: 'contrato.pdf', ptt: false })).toBe('documento: contrato.pdf')
    expect(attachmentLabel({ kind: 'audio', fileName: null, ptt: true })).toBe('áudio de voz')
    expect(attachmentLabel({ kind: 'image', fileName: null, ptt: false })).toBe('imagem')
    expect(mediaLine({ uploadedToday: 1, queued: 3 })).toBe('Anexos: 1 enviado hoje, 3 na fila')
    expect(mediaLine({ uploadedToday: 5, queued: 0 })).toBe('Anexos: 5 enviados hoje, 0 na fila')
    expect(collectiveLine(12)).toBe('Grupos coletivos: 12 mensagens enviadas')
  })

  it('cartão do Copiloto mostra o anexo (e "baixando…" enquanto não chegou)', () => {
    render(<AttachmentLine media={{ kind: 'document', fileName: 'contrato.pdf', ptt: false, ready: false }} />)
    expect(screen.getByTestId('attachment-line').textContent).toBe('📎 Anexo: documento: contrato.pdf · baixando…')
  })

  it('o estado do envio na conversa mostra o anexo', () => {
    window.saga = createFakeSaga().api
    const send: SendView = { id: 1, jid: '5547999998888@s.whatsapp.net', kind: 'avulsa', replyId: null, text: '', status: 'queued', queuedAt: Date.now(), etaAt: Date.now() + 30_000, waitingFor: null, sentAt: null, error: null, media: { kind: 'image', fileName: null, ptt: false } }
    render(<SendStatus send={send} onResend={() => {}} />)
    expect(screen.getByTestId('send-status-attachment').textContent).toBe('📎 imagem')
  })

  it('Configurações › Copiloto: "Anexos: X enviados hoje, Y na fila" e "Grupos coletivos: N mensagens enviadas"', async () => {
    window.saga = createFakeSaga().api
    render(<CopilotoSection />)
    await screen.findByLabelText('Enviar para o Copiloto da Saga')
    fireEvent.change(screen.getByLabelText('Endereço do Copiloto'), { target: { value: 'https://exemplo.supabase.co/functions/v1/sagazap-webhook' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar endereço' }))
    await screen.findByText('Salvo ✓')
    fireEvent.click(screen.getByRole('button', { name: 'Gerar código' }))
    await screen.findByLabelText('Código do Copiloto')
    fireEvent.click(screen.getByLabelText('Enviar para o Copiloto da Saga'))
    expect((await screen.findByTestId('copiloto-media')).textContent).toBe('Anexos: 0 enviados hoje, 0 na fila')
    expect(screen.getByTestId('copiloto-collective').textContent).toBe('Grupos coletivos: 0 mensagens enviadas')
  })
})
