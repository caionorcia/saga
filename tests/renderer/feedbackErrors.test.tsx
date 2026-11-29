// @vitest-environment jsdom
/**
 * v0.12.2: "Não foi possível salvar a avaliação" sem motivo. A tela mostra o motivo de verdade (código vindo do
 * processo principal, sem o prefixo do Electron), o aviso quando a tela estava desatualizada, e não oferece 👍/👎 no
 * "esperando" de uma conversa que já foi respondida.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ContactList } from '../../src/renderer/src/components/ContactList'
import { Conversation } from '../../src/renderer/src/components/Conversation'
import { createFakeSaga, type FakeControl } from '../../src/renderer/src/dev/fakeSaga'
import type { Alert } from '../../src/shared/api'
import { ALERT_GONE_NOTE, ANSWERED_NOTE, FEEDBACK_ERROR_TEXT } from '../../src/shared/feedbackErrors'

const ANA = '5547999998888@s.whatsapp.net'
const VIEW_KEY = 'saga.contactView'
const GENERIC = /Não foi possível salvar a avaliação\. Tente de novo\./
const electron = (method: string, inner: string) => new Error(`Error invoking remote method 'saga:${method}': Error: ${inner}`)

function install(): FakeControl {
  const ctl = createFakeSaga()
  window.saga = ctl.api
  return ctl
}

beforeEach(() => {
  try {
    localStorage.clear()
  } catch {
    // ok
  }
})
afterEach(cleanup)

async function open(ctl: FakeControl, extra: Alert[] = [], over: Partial<Awaited<ReturnType<FakeControl['api']['listContacts']>>[number]> = {}) {
  const contact = { ...(await ctl.api.listContacts(true)).find((c) => c.jid === ANA)!, ...over }
  render(<Conversation contact={contact} analysis={null} alerts={[...(await ctl.api.listAlerts(ANA)), ...extra]} />)
}

const waiting = (id: number): Alert => ({ id, jid: ANA, kind: 'esperando', detail: 'Sem resposta há mais de 2 dias.', msgId: null, createdAt: Date.now(), source: 'ai', rating: null })
const urgent = (id: number): Alert => ({ id, jid: ANA, kind: 'urgente', detail: 'Pede ajuda urgente', msgId: null, createdAt: Date.now(), source: 'ai', rating: null })

function saveNoReply() {
  fireEvent.click(screen.getByRole('button', { name: 'Não precisa responder' }))
  const dlg = screen.getByRole('dialog', { name: 'Por que esta conversa não precisa de resposta?' })
  fireEvent.click(within(dlg).getByRole('radio', { name: 'Conversa encerrada' }))
  fireEvent.click(within(dlg).getByRole('button', { name: 'Salvar' }))
}

describe('Conversation: o motivo de verdade', () => {
  it('a decisão mudou entre a tela e o clique: mostra o motivo, sem o genérico nem o prefixo do Electron', async () => {
    const ctl = install()
    ctl.api.setNeedsReply = async () => {
      throw electron('setNeedsReply', '[reply_changed] o SagaZap não decidiu')
    }
    await open(ctl)
    saveNoReply()
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(FEEDBACK_ERROR_TEXT.reply_changed))
    expect(screen.getByRole('status').textContent).not.toMatch(GENERIC)
    // voltou ao que era: o botão está de novo no cabeçalho
    expect(screen.getByRole('button', { name: 'Não precisa responder' })).toBeTruthy()
  })

  it('argumentos recusados pelo IPC: diz que os dados não foram reconhecidos', async () => {
    const ctl = install()
    ctl.api.rateAlert = async () => {
      throw electron('rateAlert', '[invalid_args] argumentos inválidos para rateAlert')
    }
    await open(ctl, [urgent(901)])
    const item = screen.getByText('Pede ajuda urgente').closest('li')!
    fireEvent.click(within(item).getByRole('button', { name: 'Alerta correto' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(FEEDBACK_ERROR_TEXT.invalid_args))
  })

  it('erro sem código: mostra o detalhe (nunca o genérico quando há motivo)', async () => {
    const ctl = install()
    ctl.api.confirmNoReply = async () => {
      throw electron('confirmNoReply', 'database is locked')
    }
    ctl.api.setNeedsReply = async () => {
      throw electron('setNeedsReply', 'database is locked')
    }
    await open(ctl)
    saveNoReply()
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('database is locked'))
    expect(screen.getByRole('status').textContent).not.toContain('Error invoking remote method')
  })

  it('alerta da tela que já foi resolvido (varredura): salva sem erro e avisa', async () => {
    const ctl = install()
    await open(ctl, [urgent(9999)])
    const item = screen.getByText('Pede ajuda urgente').closest('li')!
    fireEvent.click(within(item).getByRole('button', { name: 'Alerta correto' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(ALERT_GONE_NOTE))
  })

  it('a conversa já foi respondida (você ou a equipe): "Não precisa responder" avisa, sem erro', async () => {
    const ctl = install()
    ctl.api.setNeedsReply = async () => ({ note: ANSWERED_NOTE })
    await open(ctl)
    saveNoReply()
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(ANSWERED_NOTE))
  })

  it('"esperando" numa conversa que não espera resposta: só "Resolver", sem 👍/👎 que não se aplicam', async () => {
    const ctl = install()
    await open(ctl, [waiting(902)], { awaitingReply: false, needsReply: false, replyDecision: null, waitingSince: null })
    const item = screen.getByText('Responda no WhatsApp e o alerta some sozinho.').closest('li')!
    expect(within(item).queryByRole('button', { name: 'Alerta correto' })).toBeNull()
    expect(within(item).queryByRole('button', { name: 'Alerta errado' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Não precisa responder' })).toBeNull()
  })
})

describe('ContactList: o motivo de verdade', () => {
  it('"Não precisa responder" na linha recusado: mostra o motivo e devolve a conversa', async () => {
    const ctl = install()
    ctl.api.setNeedsReply = async () => {
      throw electron('setNeedsReply', '[no_reason] falta o motivo')
    }
    localStorage.setItem(VIEW_KEY, 'awaiting')
    render(<ContactList selected={null} onSelect={() => {}} />)
    const row = await screen.findByText('Ana Paula Souza', { selector: '.contact-name' })
    fireEvent.click(within(row.closest('li')!).getByRole('button', { name: 'Não precisa responder: Ana Paula Souza' }))
    const dlg = screen.getByRole('dialog')
    fireEvent.click(within(dlg).getByRole('radio', { name: 'Conversa encerrada' }))
    fireEvent.click(within(dlg).getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(FEEDBACK_ERROR_TEXT.no_reason))
    expect(screen.getByText('Ana Paula Souza', { selector: '.contact-name' })).toBeTruthy()
  })
})
