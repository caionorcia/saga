/**
 * v0.12.4: os gatilhos do Copiloto gravavam em `copiloto_dirty` com `INSERT OR IGNORE`. Quando quem dispara o gatilho é
 * um UPSERT (`INSERT ... ON CONFLICT DO UPDATE`), o SQLite usa o tratamento de conflito do comando de fora e o
 * `OR IGNORE` de dentro deixa de valer: "UNIQUE constraint failed: copiloto_dirty.ref" quando a referência já estava na
 * fila (o classify falhava e o "Não precisa responder" não salvava). Números e nomes fictícios.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { openDb } from '../../../src/core/db/db'
import { Repo } from '../../../src/core/db/repo'
import { FakeClock } from '../../../src/core/clock'
import { setNeedsReply } from '../../../src/core/ai/needsReply'
import { FEEDBACK_ERROR_TEXT, codedMessage, feedbackErrorCode, feedbackErrorText, isDbError } from '../../../src/shared/feedbackErrors'

const NOW = 1_764_000_000_000
const G = '120363025555555555@g.us'
const ANA = '5547999998888@s.whatsapp.net'

let db: DatabaseSync
let repo: Repo
const dirty = () => (db.prepare('SELECT ref FROM copiloto_dirty ORDER BY ref').all() as Array<{ ref: string }>).map((r) => r.ref)

beforeEach(() => {
  db = openDb(':memory:')
  repo = new Repo(db, new FakeClock(NOW))
  repo.setSetting('copiloto.enabled', '1')
  repo.upsertContact({ jid: G, pushName: 'Mentoria Ana', isGroup: true })
  repo.insertMessage({
    id: 'm1',
    jid: G,
    fromMe: false,
    kind: 'text',
    text: 'bom dia, pessoal',
    mediaKeyJson: null,
    durationSec: null,
    isGroup: true,
    senderJid: ANA,
    ts: NOW - 60_000
  })
})

describe('gatilhos do Copiloto sob UPSERT', () => {
  it('nenhum gatilho usa INSERT OR IGNORE (não ignora sob UPSERT/OR REPLACE)', () => {
    const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{ name: string; sql: string }>
    expect(rows.length).toBeGreaterThan(10)
    expect(rows.filter((r) => /\bOR\s+IGNORE\b/i.test(r.sql)).map((r) => r.name)).toEqual([])
  })

  it('UPSERT em reply_checks duas vezes com a referência já na fila: não dá erro', () => {
    expect(dirty()).toContain(`r:${G}`)
    expect(() => repo.setAppReply({ jid: G, msgId: 'm1', needs: true, reason: 'pergunta', source: 'ai' })).not.toThrow()
    expect(() => repo.setAppReply({ jid: G, msgId: 'm1', needs: false, reason: 'grupo', source: 'ai' })).not.toThrow()
    expect(() => repo.setUserReply(G, 'm1', true)).not.toThrow()
    expect(dirty().filter((r) => r === `r:${G}`)).toHaveLength(1)
  })

  it('UPSERT/OR REPLACE nas outras tabelas com gatilho: não dá erro com a referência na fila', () => {
    for (let i = 0; i < 2; i++) {
      expect(() => repo.upsertAlert({ jid: G, kind: 'urgente', detail: `d${i}`, msgId: 'm1' })).not.toThrow()
      expect(() => repo.upsertContact({ jid: G, pushName: `Mentoria Ana ${i}`, isGroup: true })).not.toThrow()
      expect(() =>
        db
          .prepare(
            `INSERT OR REPLACE INTO analyses(jid, last_msg_id, provider, summary, suggestions_json, created_at)
             VALUES (?, 'm1', 'openai', ?, '[]', 1)`
          )
          .run(G, `resumo ${i}`)
      ).not.toThrow()
      expect(() =>
        db
          .prepare(
            `INSERT INTO messages(id, jid, from_me, ts, kind, text) VALUES ('m1', ?, 0, 1, 'text', ?)
             ON CONFLICT(id) DO UPDATE SET text = excluded.text`
          )
          .run(G, `editada ${i}`)
      ).not.toThrow()
    }
    expect(dirty()).toEqual(expect.arrayContaining(['m:m1', `n:${G}`, `r:${G}`, `s:${G}`]))
  })

  it('o caso do dono: classify grava a decisão e "Não precisa responder" (grupo_nao_comigo) num grupo salva', () => {
    repo.setAppReply({ jid: G, msgId: 'm1', needs: true, reason: 'pergunta', source: 'ai' })
    repo.setAppReply({ jid: G, msgId: 'm1', needs: true, reason: 'pergunta de novo', source: 'rule' })
    expect(() => setNeedsReply(repo, G, false, { code: 'grupo_nao_comigo' })).not.toThrow()
    expect(() => setNeedsReply(repo, G, false, { code: 'grupo_nao_comigo' })).not.toThrow()
    expect(repo.getReplyCheck(G)).toMatchObject({ msgId: 'm1', userNeeds: false })
    expect(repo.listReplyFeedback()[0]).toMatchObject({ verdict: 'reply_not_needed', reasonCode: 'grupo_nao_comigo' })
  })
})

describe('migração v28 (banco criado antes da v0.12.4)', () => {
  it('reescreve os gatilhos antigos com OR IGNORE e o UPSERT volta a funcionar', () => {
    const dir = mkdtempSync(join(tmpdir(), 'saga-v28-'))
    try {
      const file = join(dir, 'saga.db')
      let old = openDb(file)
      // volta os gatilhos à forma antiga (a que os bancos da v0.12.3 têm) e o user_version a 27
      const trig = old.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%ON CONFLICT DO NOTHING%'").all() as Array<{ name: string; sql: string }>
      expect(trig.length).toBeGreaterThan(10)
      for (const t of trig) {
        old.exec(`DROP TRIGGER ${t.name}`)
        old.exec(t.sql.replace(/INSERT INTO copiloto_dirty/g, 'INSERT OR IGNORE INTO copiloto_dirty').replace(/ ON CONFLICT DO NOTHING;/g, ';'))
      }
      old.exec('PRAGMA user_version = 27')
      const r0 = new Repo(old, new FakeClock(NOW))
      r0.setSetting('copiloto.enabled', '1')
      r0.upsertContact({ jid: G, pushName: 'Mentoria Ana', isGroup: true })
      r0.setAppReply({ jid: G, msgId: 'm1', needs: true, reason: 'x', source: 'ai' })
      expect(() => r0.setAppReply({ jid: G, msgId: 'm1', needs: false, reason: 'y', source: 'ai' })).toThrow(/UNIQUE constraint failed: copiloto_dirty\.ref/)
      old.close()

      old = openDb(file)
      expect((old.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(34)
      const left = old.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%OR IGNORE%'").all()
      expect(left).toEqual([])
      const r1 = new Repo(old, new FakeClock(NOW))
      expect(() => r1.setAppReply({ jid: G, msgId: 'm1', needs: false, reason: 'y', source: 'ai' })).not.toThrow()
      expect(() => r1.setUserReply(G, 'm1', true)).not.toThrow()
      old.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 30_000) // cria e migra um banco inteiro: lento na máquina Windows do GitHub
})

describe('erro do banco na tela', () => {
  it('erro do SQLite vira o código db com um texto de verdade', () => {
    const sqlite = Object.assign(new Error('UNIQUE constraint failed: copiloto_dirty.ref'), { code: 'ERR_SQLITE_ERROR' })
    expect(isDbError(sqlite)).toBe(true)
    expect(isDbError(new Error('outra coisa'))).toBe(false)
    const ipc = new Error(`Error invoking remote method 'saga:setNeedsReply': Error: ${codedMessage('db', sqlite.message)}`)
    expect(feedbackErrorCode(ipc)).toBe('db')
    expect(feedbackErrorText(ipc)).toBe('Erro interno ao salvar (banco). Tente de novo; se repetir, mande o diagnóstico.')
    expect(FEEDBACK_ERROR_TEXT.db).toBe(feedbackErrorText(ipc))
  })
})
