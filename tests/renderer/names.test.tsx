// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Conversation } from '../../src/renderer/src/components/Conversation'
import type { Analysis, Contact, MessageView, SagaApi } from '../../src/shared/api'
import { shownName } from '../../src/shared/names'

/** v0.12.5: o número de um @lid nunca aparece como nome na conversa. Números e nomes fictícios. */
const G = '120363000000000001@g.us'
const LID = '231782440005804@lid'
const group: Contact = { jid: G, pushName: 'Grupo Teste', customName: null, hidden: false, notes: null, displayName: 'Grupo Teste', lastTs: 1, awaitingReply: true, isGroup: true, waitingSince: 1, alerts: [], needsReply: true, replyDecision: null }
const base: Analysis = { jid: G, lastMsgId: 'M1', provider: 'groq', summary: 'Resumo.', suggestions: ['a'], createdAt: 1, transcriptFp: '', pendingAudios: 0 }

const view = (i: number, o: Partial<MessageView> = {}): MessageView => ({
  id: `M${i}`,
  jid: G,
  fromMe: false,
  ts: 1_700_000_000_000 + i * 60_000,
  kind: 'text',
  text: `mensagem ${i}`,
  durationSec: null,
  hasAudio: false,
  transcript: null,
  transcriptStatus: null,
  senderJid: null,
  senderName: null,
  mentionsMe: false,
  ...o
})

function mount(messages: MessageView[], contact: Contact = group) {
  ;(window as unknown as { saga: Partial<SagaApi> }).saga = {
    listMessages: vi.fn(async () => messages),
    listMessagesPage: vi.fn(async () => ({ messages, hasMore: false })),
    onMessages: vi.fn(() => () => {})
  }
  render(<Conversation contact={contact} analysis={{ ...base, jid: contact.jid }} />)
}

afterEach(cleanup)

describe('nomes no lugar dos números (@lid)', () => {
  it('grupo: o nome de quem mandou, o telefone formatado ou "Participante"; nunca o número do @lid', async () => {
    mount([
      view(1, { senderJid: '231782440005801@lid', senderName: 'Ana Souza', text: 'oi @Bruno da Agenda' }),
      view(2, { senderJid: '231782440005802@lid', senderName: '+55 47 99999-0003', text: 'tudo certo' }),
      view(3, { senderJid: LID, senderName: '231782440005804', text: 'falou com @231782440005804?' })
    ])
    await screen.findByText('oi @Bruno da Agenda')
    expect(screen.getByText('Ana Souza')).toBeTruthy()
    expect(screen.getByText('+55 47 99999-0003')).toBeTruthy()
    expect(screen.getByText('Participante')).toBeTruthy()
    expect(screen.getByText('falou com @Participante?')).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/231782440005804/)
  })

  it('conversa individual pelo @lid: o título nunca é o número', async () => {
    const lidChat: Contact = { ...group, jid: LID, isGroup: false, pushName: null, displayName: '+231782440005804' }
    mount([view(1, { jid: LID })], lidChat)
    await screen.findByText('mensagem 1')
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Participante')
  })

  it('shownName: telefone formatado e nome passam; número comprido e JID não', () => {
    expect(shownName('Ana Souza')).toBe('Ana Souza')
    expect(shownName('+55 47 99999-0003')).toBe('+55 47 99999-0003')
    expect(shownName('231782440005804')).toBe('Participante')
    expect(shownName('+231782440005804')).toBe('Participante')
    expect(shownName(`${LID}`)).toBe('Participante')
    expect(shownName(null)).toBe('Participante')
  })
})
