import { DatabaseSync } from 'node:sqlite'
import schemaV1 from './schema.sql?raw'
import schemaV2 from './schema-v2.sql?raw'
import schemaV3 from './schema-v3.sql?raw'
import schemaV4 from './schema-v4.sql?raw'
import schemaV5 from './schema-v5.sql?raw'
import schemaV6 from './schema-v6.sql?raw'
import schemaV7 from './schema-v7.sql?raw'
import schemaV8 from './schema-v8.sql?raw'
import schemaV9 from './schema-v9.sql?raw'
import schemaV10 from './schema-v10.sql?raw'
import schemaV11 from './schema-v11.sql?raw'
import schemaV12 from './schema-v12.sql?raw'
import schemaV13 from './schema-v13.sql?raw'
import schemaV14 from './schema-v14.sql?raw'
import schemaV15 from './schema-v15.sql?raw'
import schemaV16 from './schema-v16.sql?raw'
import schemaV17 from './schema-v17.sql?raw'
import schemaV18 from './schema-v18.sql?raw'
import schemaV19 from './schema-v19.sql?raw'
import schemaV20 from './schema-v20.sql?raw'
import schemaV21 from './schema-v21.sql?raw'
import schemaV22 from './schema-v22.sql?raw'
import schemaV23 from './schema-v23.sql?raw'
import schemaV24 from './schema-v24.sql?raw'
import schemaV25 from './schema-v25.sql?raw'
import schemaV26 from './schema-v26.sql?raw'
import schemaV27 from './schema-v27.sql?raw'
import schemaV29 from './schema-v29.sql?raw'
import schemaV30 from './schema-v30.sql?raw'
import schemaV31 from './schema-v31.sql?raw'
import schemaV32 from './schema-v32.sql?raw'
import schemaV33 from './schema-v33.sql?raw'
import schemaV34 from './schema-v34.sql?raw'

/**
 * v19 (v0.8.0), v23 (v0.10.1), v24 (v0.11.2), v26 (v0.12.1), v27 (v0.12.3), v29 (v0.13.0), v31 (v0.15.0), v32 (v0.15.1), v33 (v0.15.2), v34 (v0.16.0): colunas novas com `ALTER TABLE ... ADD COLUMN`, que o SQLite não aceita duas vezes. Cada
 * linha do arquivo só roda se a coluna ainda não existe (um banco que voltou o `user_version` migra de novo sem erro).
 */
function idempotentAlters(sql: string): (db: DatabaseSync) => void {
  return (db) => {
    for (const raw of splitStatements(sql)) {
      const stmt = raw.trim()
      if (!stmt) continue
      const m = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(stmt)
      if (m) {
        const cols = db.prepare(`PRAGMA table_info(${m[1]})`).all() as Array<{ name: string }>
        if (cols.some((c) => c.name === m[2])) continue
      }
      db.exec(stmt)
    }
  }
}

/** Divide em comandos pelo `;`, sem cortar o corpo de um gatilho (`BEGIN ... END;`). Comentários `--` saem. */
function splitStatements(sql: string): string[] {
  const out: string[] = []
  let cur = ''
  for (const part of sql.replace(/^\s*--.*$/gm, '').split(';')) {
    cur += `${part};`
    if (/\bBEGIN\b/i.test(cur) && !/\bEND\s*;$/i.test(cur.trim())) continue
    out.push(cur.slice(0, -1))
    cur = ''
  }
  if (cur.trim()) out.push(cur.slice(0, -1))
  return out
}

const migrateV19 = idempotentAlters(schemaV19)
const migrateV23 = idempotentAlters(schemaV23)
const migrateV24 = idempotentAlters(schemaV24)
const migrateV26 = idempotentAlters(schemaV26)
const migrateV27 = idempotentAlters(schemaV27)
const migrateV29 = idempotentAlters(schemaV29)
const migrateV31 = idempotentAlters(schemaV31)
const migrateV32 = idempotentAlters(schemaV32)
const migrateV33 = idempotentAlters(schemaV33)
const migrateV34 = idempotentAlters(schemaV34)

/**
 * v28 (v0.12.4): os gatilhos que gravavam com `INSERT OR IGNORE` (a fila do Copiloto, `copiloto_dirty`) passam a usar
 * `INSERT ... ON CONFLICT DO NOTHING`. Quando o comando que dispara o gatilho é um UPSERT (`INSERT ... ON CONFLICT DO
 * UPDATE`) ou um `INSERT OR REPLACE`, o SQLite aplica o tratamento de conflito do comando de fora e o `OR IGNORE` de
 * dentro deixa de ignorar: "UNIQUE constraint failed: copiloto_dirty.ref" quando a referência já estava na fila. Lê cada
 * gatilho de `sqlite_master` que ainda tem `OR IGNORE`, apaga e recria com o mesmo corpo na forma nova (os .sql antigos
 * já estão na forma nova; isto conserta os bancos criados antes).
 */
export function rewriteIgnoreTriggers(db: DatabaseSync): void {
  const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%OR IGNORE%'").all() as Array<{
    name: string
    sql: string
  }>
  for (const { name, sql } of rows) {
    const fixed = sql.replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b([^;]*);/gi, (_m, rest: string) => {
      // INSERT ... SELECT sem WHERE: o SQLite pede um WHERE antes do ON CONFLICT
      const body = /\bSELECT\b/i.test(rest) && !/\bWHERE\b/i.test(rest) ? `${rest.trimEnd()} WHERE true` : rest.trimEnd()
      return `INSERT INTO${body} ON CONFLICT DO NOTHING;`
    })
    if (/\bOR\s+IGNORE\b/i.test(fixed)) throw new Error(`gatilho ${name}: OR IGNORE não reescrito`)
    db.exec(`DROP TRIGGER IF EXISTS "${name.replace(/"/g, '""')}"`)
    db.exec(fixed)
  }
}

/** Migrações em ordem; o índice + 1 é o `user_version` resultante. */
const MIGRATIONS: Array<string | ((db: DatabaseSync) => void)> = [schemaV1, schemaV2, schemaV3, schemaV4, schemaV5, schemaV6, schemaV7, schemaV8, schemaV9, schemaV10, schemaV11, schemaV12, schemaV13, schemaV14, schemaV15, schemaV16, schemaV17, schemaV18, migrateV19, schemaV20, schemaV21, schemaV22, migrateV23, migrateV24, schemaV25, migrateV26, migrateV27, rewriteIgnoreTriggers, migrateV29, schemaV30, migrateV31, migrateV32, migrateV33, migrateV34]

export function openDb(file: string | ':memory:'): DatabaseSync {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  migrate(db)
  return db
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN')
    try {
      const step = MIGRATIONS[v]
      if (typeof step === 'string') db.exec(step)
      else step(db)
      db.exec(`PRAGMA user_version = ${v + 1}`)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
}
