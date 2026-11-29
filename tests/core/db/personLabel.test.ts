import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDb } from '../../../src/core/db/db'
import { NAME_RANK, Repo, formatPhone } from '../../../src/core/db/repo'
import { FakeClock } from '../../../src/core/clock'
import type { NormalizedMessage } from '../../../src/core/types'
import { render } from '../../../src/core/ai/prompt'
import { shownText } from '../../../src/shared/names'

/**
 * v0.12.5: "Ainda aparecem uma sequência de números ao invés do nome da pessoa nas conversas." O WhatsApp manda muita
 * gente como @lid (um número interno); o nome caía no número quando a mensagem vinha sem pushName (histórico) e o nome
 * da pessoa estava guardado em outra forma (o telefone, outra mensagem, a agenda). Números e nomes fictícios.
 */
const G = '120363000000000001@g.us'
const LID_A = '231782440005804@lid'
const PN_A = '5547999990001@s.whatsapp.net'
const LID_B = '231782440005805@lid'
const PN_B = '5547999990002@s.whatsapp.net'
const LID_C = '231782440005806@lid'
const PN_C = '5547999990003@s.whatsapp.net'
const LID_D = '231782440005807@lid'
const OWN_LID = '231782440009999@lid'

let seq = 0
function msg(over: Partial<NormalizedMessage> = {}): NormalizedMessage {
  seq++
  return {
    id: `m${seq}`,
    jid: G,
    fromMe: false,
    ts: 1_000 + seq,
    kind: 'text',
    text: 'oi',
    mediaKeyJson: null,
    durationSec: null,
    isGroup: true,
    ...over
  }
}

describe('nomes de pessoas (@lid)', () => {
  let db: DatabaseSync
  let repo: Repo

  beforeEach(() => {
    db = openDb(':memory:')
    repo = new Repo(db, new FakeClock(1_000_000))
    repo.upsertContact({ jid: G, pushName: 'Grupo Teste', isGroup: true })
  })

  const labelOf = (id: string) => repo.listMessages(G).find((m) => m.id === id)!.senderLabel

  it('@lid sem pushName nesta mensagem: o pushName de outra mensagem da mesma pessoa', () => {
    const a = msg({ senderJid: LID_A, senderName: 'Ana Souza' })
    const b = msg({ senderJid: LID_A, senderName: null })
    repo.insertMessage(a)
    repo.insertMessage(b)
    repo.savePersonName(LID_A, 'Ana Souza', NAME_RANK.push)
    expect(labelOf(b.id)).toBe('Ana Souza')
  })

  it('@lid com o nome da agenda guardado pelo telefone (par @lid ↔ telefone)', () => {
    repo.saveLidPn(LID_B, PN_B)
    repo.savePersonName(PN_B, 'Bruno da Agenda', NAME_RANK.addressBook)
    const m = msg({ senderJid: LID_B, senderName: 'bruno.push' })
    repo.insertMessage(m)
    expect(labelOf(m.id)).toBe('Bruno da Agenda')
  })

  it('@lid só com telefone conhecido: o telefone formatado', () => {
    repo.saveLidPn(LID_C, PN_C)
    const m = msg({ senderJid: LID_C })
    repo.insertMessage(m)
    expect(labelOf(m.id)).toBe('+55 47 99999-0003')
  })

  it('@lid sem nada: "Participante", nunca o número', () => {
    const m = msg({ senderJid: LID_D })
    repo.insertMessage(m)
    expect(labelOf(m.id)).toBe('Participante')
    expect(formatPhone(LID_D)).toBe('Participante')
    expect(repo.personLabel([LID_D])).toBe('Participante')
  })

  it('menções @<número> viram @Nome na tela e na IA; o texto original fica no banco', () => {
    repo.saveLidPn(LID_A, PN_A)
    repo.savePersonName(PN_A, 'Ana Souza', NAME_RANK.profile)
    repo.saveLidPn(LID_C, PN_C)
    repo.setOwnJids(['5547900000000:3@s.whatsapp.net', `${OWN_LID.split('@')[0]}:3@lid`])
    const raw = `@${LID_A.split('@')[0]} e @${LID_C.split('@')[0]}, vejam com @${LID_D.split('@')[0]} e @${OWN_LID.split('@')[0]}`
    const m = msg({ senderJid: LID_B, senderName: 'Bruno', text: raw, mentioned: [LID_A, PN_A, LID_C, LID_D, OWN_LID] })
    repo.insertMessage(m)
    const row = repo.getMessage(m.id)!
    expect(row.text).toBe(raw)
    expect(shownText(row)).toBe('@Ana Souza e @+55 47 99999-0003, vejam com @Participante e @você')
    expect(render(row, true)).toBe('Bruno: @Ana Souza e @+55 47 99999-0003, vejam com @Participante e @você')
    const stored = db.prepare('SELECT text FROM messages WHERE id = ?').get(m.id) as { text: string }
    expect(stored.text).toBe(raw)
  })

  it('menção sem a lista guardada (mensagem antiga): pelo @lid com esses dígitos', () => {
    repo.savePersonName(LID_A, 'Ana Souza', NAME_RANK.push)
    const m = msg({ senderJid: LID_B, text: `oi @${LID_A.split('@')[0]}` })
    repo.insertMessage(m)
    expect(shownText(repo.getMessage(m.id)!)).toBe('oi @Ana Souza')
  })

  it('conversa individual pelo @lid: o nome guardado da pessoa, senão o telefone, senão "Participante"', () => {
    repo.upsertContact({ jid: LID_A })
    repo.upsertContact({ jid: LID_C })
    repo.upsertContact({ jid: LID_D })
    repo.savePersonName(LID_A, 'Ana Souza', NAME_RANK.push)
    repo.saveLidPn(LID_C, PN_C)
    const names = new Map(repo.listContacts({ includeHidden: true }).map((c) => [c.jid, c.displayName]))
    expect(names.get(LID_A)).toBe('Ana Souza')
    expect(names.get(LID_C)).toBe('+55 47 99999-0003')
    expect(names.get(LID_D)).toBe('Participante')
  })

  it('o nome que o mentor deu à conversa individual (pelo telefone) vale para o @lid no grupo', () => {
    repo.upsertContact({ jid: PN_A, pushName: 'ana' })
    repo.renameContact(PN_A, 'Ana (mentorada)')
    repo.saveLidPn(LID_A, PN_A)
    const m = msg({ senderJid: LID_A, senderName: 'ana' })
    repo.insertMessage(m)
    expect(labelOf(m.id)).toBe('Ana (mentorada)')
  })

  it('o nome do Copiloto (personName) acha a pessoa pelo par @lid ↔ telefone e nunca é número', () => {
    repo.saveLidPn(LID_A, PN_A)
    repo.savePersonName(LID_A, 'Ana Souza', NAME_RANK.push)
    expect(repo.personName([PN_A])).toBe('Ana Souza')
    expect(repo.personName([LID_D])).toBeNull()
    expect(repo.savePersonName(LID_D, '231782440005807', NAME_RANK.push)).toBe(false)
  })
})
