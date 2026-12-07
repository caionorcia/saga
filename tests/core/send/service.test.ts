import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeClock } from '../../../src/core/clock'
import { openDb } from '../../../src/core/db/db'
import { Repo } from '../../../src/core/db/repo'
import { sendJobKey } from '../../../src/core/db/sendRepo'
import { WhatsAppClient } from '../../../src/core/wa/client'
import { useAtomicAuthState } from '../../../src/core/wa/authState'
import type { LlmProvider } from '../../../src/core/ai/llm'
import { SettingsStore, type Cipher } from '../../../src/core/settings'
import { SagaService } from '../../../src/core/service'
import { DEFAULT_SEND_SCHEDULE, cloneSchedule } from '../../../src/shared/sendHours'
import { chatHash } from '../../../src/core/send/logic'

const NOW = 1_764_000_000_000
const DAY = 86_400_000
const JID = '5547999998888@s.whatsapp.net'
const OLD = '5511988887777@s.whatsapp.net'
const OWN = '5547900000000:3@s.whatsapp.net'
const GOOD = JSON.stringify({ resumo: 'Quer saber o preço', sugestoes: ['Oi! Custa R$ 100.', 'Claro, te explico.'] })

/** tudo o que escreve no WhatsApp: só o caminho de envio pode chamar os três primeiros */
const WRITE_METHODS = ['sendMessage', 'sendPresenceUpdate', 'readMessages', 'sendReceipt', 'sendReceipts', 'chatModify', 'updateMediaMessage', 'logout'] as const

const cipher: Cipher = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(s, 'utf8').reverse(),
  decrypt: (b) => Buffer.from(b).reverse().toString('utf8')
}

class FakeSocket {
  ev = new EventEmitter()
  end = vi.fn()
  spies: Record<string, ReturnType<typeof vi.fn>> = {}
  constructor(public config: any) {
    for (const name of WRITE_METHODS) {
      this.spies[name] = vi.fn(async () => (name === 'sendMessage' ? { key: { id: 'OUT' } } : undefined))
      ;(this as any)[name] = this.spies[name]
    }
  }
  emit(event: string, data: unknown): void {
    this.ev.emit(event, data)
  }
}

function wamsg(o: { id: string; jid?: string; fromMe?: boolean; ts: number; text?: string }): any {
  return {
    key: { remoteJid: o.jid ?? JID, fromMe: o.fromMe ?? false, id: o.id },
    messageTimestamp: Math.floor(o.ts / 1000),
    pushName: o.fromMe ? undefined : 'Ana',
    message: { conversation: o.text ?? 'oi' }
  }
}

describe('envio direto no serviço', () => {
  let tmp: string
  let clock: FakeClock
  let repo: Repo
  let settings: SettingsStore
  let sockets: FakeSocket[]
  let service: SagaService
  let diag: Array<[string, string]>

  const last = () => sockets[sockets.length - 1]
  const client = () => (service as any).wa as WhatsAppClient
  const writes = (names: readonly string[] = WRITE_METHODS) => sockets.reduce((n, s) => n + names.reduce((m, k) => m + s.spies[k].mock.calls.length, 0), 0)
  const emit = async (event: string, data: unknown) => {
    last().emit(event, data)
    await client().whenIdle()
  }
  /** deixa a fila rodar (o "digitando…" leva até 8,5 s) */
  const drain = async (ms = 30_000) => {
    clock.advance(ms)
    await vi.advanceTimersByTimeAsync(ms)
    await client().whenIdle()
  }

  function make(): SagaService {
    const llm: LlmProvider = { name: 'groq', complete: async () => ({ text: GOOD, inputTokens: 1, outputTokens: 1 }) } as any
    return new SagaService({
      repo,
      settings,
      clock,
      rng: () => 0,
      paths: { authDir: join(tmp, 'auth'), backupDir: join(tmp, 'auth-backup'), mediaDir: join(tmp, 'media') },
      hasFreeSpace: async () => true,
      diag: (k, d) => diag.push([k, d]),
      waClientFactory: (deps) =>
        new WhatsAppClient({
          ...deps,
          socketFactory: (cfg) => {
            const s = new FakeSocket(cfg)
            sockets.push(s)
            return s as any
          },
          authStateFactory: async (dir, backup) => {
            const a = await useAtomicAuthState(dir, backup)
            a.state.creds.me = { id: OWN, name: 'Mentor' }
            return a
          }
        }),
      llmFactory: () => llm,
      transcriberFactory: () => ({ transcribe: async () => 'x' }) as any,
      fetchWaVersion: async () => ({ version: [2, 3000, 1_100_000_001], isLatest: true })
    })
  }

  async function startOpen(): Promise<void> {
    await service.start()
    await emit('connection.update', { connection: 'open' })
    await emit('messaging-history.set', {
      chats: [],
      contacts: [],
      messages: [
        wamsg({ id: 'a1', ts: NOW - 3_600_000, text: 'Quanto custa a mentoria?' }),
        wamsg({ id: 'o1', jid: OLD, ts: NOW - 29 * DAY, text: 'oi, faz tempo' })
      ]
    })
  }

  const prepare = async (jid: string, text: string) => {
    const r = await service.prepareSend({ jid, text })
    if (!r.ok) throw new Error(r.code)
    return r.preview
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    tmp = mkdtempSync(join(tmpdir(), 'saga-send-'))
    clock = new FakeClock(NOW)
    repo = new Repo(openDb(':memory:'), clock)
    settings = new SettingsStore(repo, cipher)
    settings.save({ groqKey: 'gsk_x' })
    sockets = []
    diag = []
    service = make()
  })

  afterEach(async () => {
    await service.stop()
    // nenhum método de escrita fora do caminho de envio, nunca
    for (const s of sockets) for (const k of WRITE_METHODS.slice(3)) expect(s.spies[k], k).not.toHaveBeenCalled()
    // registro de diagnóstico do envio: nunca o texto nem o número
    for (const [k, d] of diag) if (k.startsWith('send_')) expect(d).not.toMatch(/5547999998888|5511988887777|custa|Combinado/i)
    vi.useRealTimers()
    rmSync(tmp, { recursive: true, force: true })
  })

  describe('confirmação obrigatória', () => {
    it('sem token, token de outro texto/conversa, vencido ou já usado: nada vai para a fila, nada é escrito', async () => {
      await startOpen()
      const bad = async (input: Parameters<SagaService['sendReply']>[0]) => {
        const r = await service.sendReply(input)
        expect(r).toMatchObject({ ok: false, code: 'not_confirmed' })
      }
      await bad({ token: '00000000-0000-4000-8000-000000000000', jid: JID, text: 'Oi!' })
      const p1 = await prepare(JID, 'Oi!')
      await bad({ token: p1.token, jid: JID, text: 'Oi! (editado depois)' })
      const p2 = await prepare(JID, 'Oi!')
      await bad({ token: p2.token, jid: OLD, text: 'Oi!' })
      const p3 = await prepare(JID, 'Oi!')
      clock.advance(5 * 60_000)
      await bad({ token: p3.token, jid: JID, text: 'Oi!' })
      await drain()
      expect(repo.jobCounts('send_message')).toMatchObject({ pending: 0, running: 0, done: 0, failed: 0 })
      expect(repo.sends.counts().queued).toBe(0)
      expect(writes()).toBe(0)
      expect(diag.filter(([k]) => k === 'send_refused')).toHaveLength(4)

      const ok = await prepare(JID, 'Oi!')
      expect((await service.sendReply({ token: ok.token, jid: JID, text: 'Oi!' })).ok).toBe(true)
      // o mesmo token não serve de novo
      await bad({ token: ok.token, jid: JID, text: 'Oi!' })
    })

    it('prepareSend: para quem vai e as opções; recusa envio desligado, conversa sem mensagem recente e conversa desconhecida', async () => {
      await startOpen()
      const p = await prepare(JID, '  Oi!  ')
      expect(p).toMatchObject({ jid: JID, text: 'Oi!', recipient: { name: 'Ana', phone: '+55 47 99999-8888', isGroup: false }, quote: null })
      expect(p.options).toEqual({ enabled: true, typing: true, markRead: true, quoteInGroups: true, schedule: DEFAULT_SEND_SCHEDULE })
      expect(p).toMatchObject({ forced: false, outsideHours: null })
      clock.advance(2 * DAY)
      expect(await service.prepareSend({ jid: OLD, text: 'Oi' })).toMatchObject({ ok: false, code: 'no_recent_contact' })
      expect(await service.prepareSend({ jid: 'x@s.whatsapp.net', text: 'Oi' })).toMatchObject({ ok: false, code: 'unknown_chat' })
      expect(await service.prepareSend({ jid: JID, text: '   ' })).toMatchObject({ ok: false, code: 'empty' })
      await service.saveSettings({ directSend: false })
      expect(await service.prepareSend({ jid: JID, text: 'Oi' })).toMatchObject({ ok: false, code: 'disabled' })
      expect(writes()).toBe(0)
    })

    it('token válido mas o envio foi desligado no meio: recusado', async () => {
      await startOpen()
      const p = await prepare(JID, 'Oi!')
      await service.saveSettings({ directSend: false })
      expect(await service.sendReply({ token: p.token, jid: JID, text: 'Oi!' })).toMatchObject({ ok: false, code: 'disabled' })
    })
  })

  describe('horário de envio (v0.4.1)', () => {
    /** hora local de hoje (NOW é segunda 13:00 em Brasília; o vitest.config fixa o fuso) */
    const todayAt = (h: number, mi = 0, sec = 0) => {
      const d = new Date(NOW)
      return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, mi, sec).getTime()
    }
    const goTo = (ts: number) => clock.advance(ts - clock.now())

    it('fora do horário, sem forçar: recusado com outside_hours, o próximo horário e o rascunho; sem token', async () => {
      await startOpen()
      goTo(todayAt(18))
      const r = await service.prepareSend({ jid: JID, text: 'Oi!' })
      expect(r).toMatchObject({
        ok: false,
        code: 'outside_hours',
        message: 'Fora do horário de envio (Seg–Sex, 09:00–18:00). Próximo horário: amanhã 09:00.',
        nextAllowedAt: todayAt(9) + DAY,
        hours: { summary: 'Seg–Sex, 09:00–18:00', next: 'amanhã 09:00' },
        draft: { jid: JID, text: 'Oi!', recipient: { name: 'Ana', isGroup: false } }
      })
      expect(r).not.toHaveProperty('token')
      expect((r as any).draft).not.toHaveProperty('token')
      expect(diag.some(([k]) => k === 'send_outside_hours')).toBe(true)
      expect(writes()).toBe(0)
    })

    it('"Forçar envio": confirmação forçada sai fora do horário, seguindo as outras regras; registra send_forced', async () => {
      await startOpen()
      goTo(todayAt(20, 15))
      const r = await service.prepareSend({ jid: JID, text: 'Combinado!', forced: true })
      if (!r.ok) throw new Error(r.code)
      expect(r.preview).toMatchObject({ forced: true, outsideHours: { next: 'amanhã 09:00' } })
      const q = await service.sendReply({ token: r.preview.token, jid: JID, text: 'Combinado!' })
      if (!q.ok) throw new Error(q.code)
      expect(repo.sends.get(q.send.id)!.forced).toBe(true)
      await drain()
      expect(repo.sends.get(q.send.id)!.status).toBe('sent')
      expect(last().spies.sendPresenceUpdate).toHaveBeenCalledWith('composing', JID)
      expect(diag.map(([k]) => k)).toContain('send_forced')
    })

    it('token sem forçar emitido dentro do horário não vale depois do fim', async () => {
      await startOpen()
      goTo(todayAt(17, 58))
      const p = await prepare(JID, 'Oi!')
      expect(p.forced).toBe(false)
      goTo(todayAt(18, 0, 30))
      expect(await service.sendReply({ token: p.token, jid: JID, text: 'Oi!' })).toMatchObject({ ok: false, code: 'outside_hours' })
      expect(repo.sends.counts().queued).toBe(0)
      expect(repo.jobCounts('send_message').pending).toBe(0)
    })

    it('na fila quando o horário acaba: expira com "fora do horário de envio" (nunca espera para sair depois)', async () => {
      await startOpen()
      goTo(todayAt(17, 59, 40))
      const p = await prepare(JID, 'Oi!')
      const r = await service.sendReply({ token: p.token, jid: JID, text: 'Oi!' })
      if (!r.ok) throw new Error(r.code)
      await service.pauseAll()
      await drain(40_000)
      expect(repo.sends.get(r.send.id)).toMatchObject({ status: 'expired', error: 'fora do horário de envio' })
      await service.resumeAll()
      goTo(todayAt(9) + DAY)
      await drain(60_000)
      expect(repo.sends.get(r.send.id)!.status).toBe('expired')
      expect(last().spies.sendMessage).not.toHaveBeenCalled()
    })

    it('horário desligado: pode sempre; horário salvo inválido é recusado', async () => {
      await startOpen()
      const off = cloneSchedule(DEFAULT_SEND_SCHEDULE)
      off.enabled = false
      expect((await service.saveSettings({ sendSchedule: off })).ok).toBe(true)
      goTo(todayAt(23, 30))
      const p = await prepare(JID, 'Oi!')
      expect(p.outsideHours).toBeNull()
      const bad = cloneSchedule(DEFAULT_SEND_SCHEDULE)
      bad.days[1].end = '08:00'
      expect(await service.saveSettings({ sendSchedule: bad })).toMatchObject({ ok: false, code: 'invalid' })
    })

    it('estado: sendHours só fora do horário e com envio direto ligado; a varredura avisa quando o horário fecha', async () => {
      await startOpen()
      expect(service.state().sendHours).toBeNull()
      const states: Array<unknown> = []
      service.onState((st) => states.push(st.sendHours))
      goTo(todayAt(17, 59, 50))
      await drain(30_000)
      expect(service.state().sendHours).toMatchObject({ summary: 'Seg–Sex, 09:00–18:00', next: 'amanhã 09:00' })
      expect(states.some((h) => h !== null && h !== undefined)).toBe(true)
      await service.saveSettings({ directSend: false })
      expect(service.state().sendHours).toBeNull()
    })
  })

  describe('mensagem avulsa (v0.6.0)', () => {
    const DRAFT = '6a0c1e2f-3b4d-4e5f-8a9b-0c1d2e3f4a5b'
    const prepareAvulsa = async (jid: string, text: string, forced = false) => {
      const r = await service.prepareSend({ jid, text, kind: 'avulsa', forced })
      if (!r.ok) throw new Error(r.code)
      return r.preview
    }

    it('token preso a tipo + jid + texto: o de resposta não vale para a avulsa (nem o contrário); rascunho inválido recusado', async () => {
      await startOpen()
      const p = await prepareAvulsa(JID, '  Bom dia!  ')
      expect(p).toMatchObject({ kind: 'avulsa', jid: JID, text: 'Bom dia!', quote: null, recipient: { name: 'Ana', isGroup: false } })
      // o token da avulsa não serve no sendReply (e é gasto)
      expect(await service.sendReply({ token: p.token, jid: JID, text: 'Bom dia!' })).toMatchObject({ ok: false, code: 'not_confirmed' })
      expect(await service.sendAvulsa({ token: p.token, jid: JID, text: 'Bom dia!', draftId: DRAFT })).toMatchObject({ ok: false, code: 'not_confirmed' })
      // o de resposta não serve na avulsa
      const r = await prepare(JID, 'Bom dia!')
      expect(r.kind).toBe('reply')
      expect(await service.sendAvulsa({ token: r.token, jid: JID, text: 'Bom dia!', draftId: DRAFT })).toMatchObject({ ok: false, code: 'not_confirmed' })
      // outro texto, outra conversa, vencido
      const a1 = await prepareAvulsa(JID, 'Bom dia!')
      expect(await service.sendAvulsa({ token: a1.token, jid: JID, text: 'Boa tarde!', draftId: DRAFT })).toMatchObject({ ok: false, code: 'not_confirmed' })
      const a2 = await prepareAvulsa(JID, 'Bom dia!')
      expect(await service.sendAvulsa({ token: a2.token, jid: OLD, text: 'Bom dia!', draftId: DRAFT })).toMatchObject({ ok: false, code: 'not_confirmed' })
      const a3 = await prepareAvulsa(JID, 'Bom dia!')
      expect(await service.sendAvulsa({ token: a3.token, jid: JID, text: 'Bom dia!', draftId: 'x y' })).toMatchObject({ ok: false, code: 'not_confirmed' })
      clock.advance(5 * 60_000)
      expect(await service.sendAvulsa({ token: a3.token, jid: JID, text: 'Bom dia!', draftId: DRAFT })).toMatchObject({ ok: false, code: 'not_confirmed' })
      await drain()
      expect(repo.sends.counts().queued).toBe(0)
      expect(writes()).toBe(0)
      // as regras de sempre valem: responder, nunca iniciar conversa
      clock.advance(2 * DAY)
      expect(await service.prepareSend({ jid: OLD, text: 'Oi', kind: 'avulsa' })).toMatchObject({ ok: false, code: 'no_recent_contact' })
    })

    it('sai pela mesma fila, sem citação e sem memória; o eco tira de "Para responder" e não vira resposta enviada', async () => {
      await startOpen()
      // uma resposta salva (não enviada) com o mesmo texto: o eco da avulsa nunca é ligado a ela
      const saved = await service.saveReply({ jid: JID, originalSuggestion: null, finalText: 'Combinado, até amanhã!', analysisLastMsgId: null })
      const before = repo.listApproved({ limit: 100 }).length
      const p = await prepareAvulsa(JID, 'Combinado, até amanhã!')
      const r = await service.sendAvulsa({ token: p.token, jid: JID, text: 'Combinado, até amanhã!', draftId: DRAFT })
      if (!r.ok) throw new Error(r.code)
      expect(r.send).toMatchObject({ kind: 'avulsa', replyId: null, status: 'queued', text: 'Combinado, até amanhã!' })
      expect(repo.sends.get(r.send.id)).toMatchObject({ kind: 'avulsa', replyId: null, quotedId: null, address: JID })
      expect(diag.find(([k]) => k === 'send_queued')![1]).toMatch(/ avulsa$/)
      await drain()
      const row = repo.sends.get(r.send.id)!
      expect(row.status).toBe('sent')
      expect(last().spies.sendPresenceUpdate).toHaveBeenCalledWith('composing', JID)
      expect(last().spies.sendMessage).toHaveBeenCalledTimes(1)
      expect(last().spies.sendMessage).toHaveBeenCalledWith(JID, { text: 'Combinado, até amanhã!' }, { messageId: row.msgIds[0] })
      // nada novo na memória, nem escolha de sugestão
      expect(repo.listApproved({ limit: 100 })).toHaveLength(before)
      expect(repo.getApproved(saved)!.sentText).toBeNull()
      // o eco chega pela ingestão normal (com o id gerado): sai de "Para responder" como numa resposta do mentor
      await emit('messages.upsert', { messages: [wamsg({ id: row.msgIds[0], fromMe: true, ts: NOW + 30_000, text: 'Combinado, até amanhã!' })] })
      expect((await service.listContacts(false)).find((c) => c.jid === JID)!.needsReply).toBe(false)
      expect(repo.getApproved(saved)!.sentText).toBeNull()
      // e um "Salvar" depois também não liga a resposta ao texto da avulsa
      const later = await service.saveReply({ jid: JID, originalSuggestion: null, finalText: 'Combinado, até amanhã!', analysisLastMsgId: null })
      expect(repo.getApproved(later)!.sentText).toBeNull()
    })

    it('idempotente pelo rascunho: o mesmo rascunho com o mesmo texto nunca envia duas vezes; outro rascunho é outro envio', async () => {
      await startOpen()
      const text = 'Lembrete: encontro hoje.'
      const r1 = await service.sendAvulsa({ token: (await prepareAvulsa(JID, text)).token, jid: JID, text, draftId: DRAFT })
      const r2 = await service.sendAvulsa({ token: (await prepareAvulsa(JID, text)).token, jid: JID, text, draftId: DRAFT })
      if (!r1.ok || !r2.ok) throw new Error('falhou')
      expect(r2.send.id).toBe(r1.send.id)
      expect(repo.jobCounts('send_message').pending).toBe(1)
      // falhou no "digitando": só volta com nova confirmação, na mesma linha (tentativa 2)
      last().spies.sendPresenceUpdate.mockRejectedValueOnce(new Error('Connection Closed'))
      await drain()
      expect(repo.sends.get(r1.send.id)!.status).toBe('failed')
      const r3 = await service.sendAvulsa({ token: (await prepareAvulsa(JID, text)).token, jid: JID, text, draftId: DRAFT })
      if (!r3.ok) throw new Error('falhou')
      expect(r3.send.id).toBe(r1.send.id)
      expect(repo.sends.get(r1.send.id)!.attempt).toBe(2)
      // o ritmo seguro (30 a 90 s entre envios) vale para a avulsa também
      await drain(120_000)
      expect(repo.sends.get(r1.send.id)!.status).toBe('sent')
      // já enviada: o mesmo rascunho e texto devolvem o mesmo envio, sem enviar de novo
      const r4 = await service.sendAvulsa({ token: (await prepareAvulsa(JID, text)).token, jid: JID, text, draftId: DRAFT })
      if (!r4.ok) throw new Error('falhou')
      expect(r4.send).toMatchObject({ id: r1.send.id, status: 'sent' })
      await drain()
      expect(last().spies.sendMessage).toHaveBeenCalledTimes(1)
      // rascunho novo: outro envio
      const r5 = await service.sendAvulsa({ token: (await prepareAvulsa(JID, text)).token, jid: JID, text, draftId: 'outro-rascunho-1' })
      if (!r5.ok) throw new Error('falhou')
      expect(r5.send.id).not.toBe(r1.send.id)
    })

    it('horário de envio: fora dele sem forçar não há token; com "Forçar envio" sai, preso ao token', async () => {
      await startOpen()
      const d = new Date(NOW)
      clock.advance(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 20, 15).getTime() - clock.now())
      const r = await service.prepareSend({ jid: JID, text: 'Oi!', kind: 'avulsa' })
      expect(r).toMatchObject({ ok: false, code: 'outside_hours', draft: { kind: 'avulsa', quote: null } })
      expect(r).not.toHaveProperty('preview')
      const f = await prepareAvulsa(JID, 'Oi!', true)
      expect(f).toMatchObject({ kind: 'avulsa', forced: true, outsideHours: { next: 'amanhã 09:00' } })
      const q = await service.sendAvulsa({ token: f.token, jid: JID, text: 'Oi!', draftId: DRAFT })
      if (!q.ok) throw new Error(q.code)
      expect(repo.sends.get(q.send.id)!.forced).toBe(true)
      await drain()
      expect(repo.sends.get(q.send.id)!.status).toBe('sent')
      expect(diag.map(([k]) => k)).toContain('send_forced')
    })
  })

  it('confirmado: escolhe a sugestão (memória com as não escolhidas), envia uma vez e grava o texto enviado', async () => {
    await startOpen()
    const a = await service.getAnalysis(JID)
    if (!a.ok) throw new Error('sem análise')
    const text = 'Oi! Custa R$ 100.'
    const p = await prepare(JID, text)
    const r = await service.sendReply({ token: p.token, jid: JID, text, originalSuggestion: a.analysis.suggestions[0], analysisLastMsgId: a.analysis.lastMsgId, chosenIndex: 0 })
    if (!r.ok) throw new Error(r.code)
    expect(r.send).toMatchObject({ status: 'queued', jid: JID, text })
    expect(r.send.etaAt).toBeGreaterThanOrEqual(NOW)
    const stored = repo.getAnalysis(JID)!
    expect([stored.chosenIndex, stored.chosenReplyId]).toEqual([0, r.send.replyId])
    expect(repo.getApproved(r.send.replyId!)).toMatchObject({ finalText: text, rejected: ['Claro, te explico.'] })
    expect(diag.find(([k]) => k === 'send_queued')![1]).toMatch(new RegExp(`^send #${r.send.id} job #\\d+ chat=${chatHash(JID)}$`))

    const events: string[] = []
    service.onSends(JID, () => events.push('sends'))
    await drain()
    expect(last().spies.sendMessage).toHaveBeenCalledTimes(1)
    expect(last().spies.sendMessage).toHaveBeenCalledWith(JID, { text }, { messageId: repo.sends.get(r.send.id)!.msgIds[0] })
    const [view] = await service.listSends(JID)
    expect(view).toMatchObject({ id: r.send.id, status: 'sent', etaAt: null })
    expect(repo.getApproved(r.send.replyId!)!.sentText).toBe(text)
    expect(events.length).toBeGreaterThan(0)
    expect(diag.map(([k]) => k).filter((k) => k.startsWith('send_'))).toEqual(['send_queued', 'send_typing', 'send_sent'])

    // o eco da mensagem enviada chega pela ingestão normal: a conversa sai de "Para responder"
    await emit('messages.upsert', { messages: [wamsg({ id: 'OUT', fromMe: true, ts: NOW + 30_000, text })] })
    expect((await service.listContacts(false)).find((c) => c.jid === JID)!.needsReply).toBe(false)
  })

  it('idempotente: a mesma resposta com o mesmo texto não vira dois envios; depois de falhar, só com nova confirmação', async () => {
    await startOpen()
    const text = 'Combinado!'
    const p1 = await prepare(JID, text)
    const r1 = await service.sendReply({ token: p1.token, jid: JID, text })
    if (!r1.ok) throw new Error('falhou')
    const p2 = await prepare(JID, text)
    const r2 = await service.sendReply({ token: p2.token, jid: JID, text, replyId: r1.send.replyId })
    if (!r2.ok) throw new Error('falhou')
    expect(r2.send.id).toBe(r1.send.id)
    expect(repo.jobCounts('send_message').pending).toBe(1)
    // falhou no "digitando": não volta sozinho para a fila
    last().spies.sendPresenceUpdate.mockRejectedValueOnce(new Error('Connection Closed'))
    await drain()
    expect(repo.sends.get(r1.send.id)!.status).toBe('failed')
    await drain(3_600_000)
    expect(last().spies.sendMessage).not.toHaveBeenCalled()
    expect(await service.retryFailedJobs()).toBe(0)
    // "tentar de novo" = nova confirmação: a mesma linha, tentativa 2, job novo
    const p3 = await prepare(JID, text)
    const r3 = await service.sendReply({ token: p3.token, jid: JID, text, replyId: r1.send.replyId })
    if (!r3.ok) throw new Error('falhou')
    expect(r3.send.id).toBe(r1.send.id)
    expect(repo.sends.get(r1.send.id)!.attempt).toBe(2)
    expect(repo.jobIdByKey(sendJobKey({ id: r1.send.id, attempt: 2 }))).not.toBeNull()
    await drain()
    expect(last().spies.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('"Pausar tudo" segura o envio; parado mais de 10 min volta a "aguardando confirmação" (expirado, nunca sai)', async () => {
    await startOpen()
    await service.pauseAll()
    const p = await prepare(JID, 'Depois')
    const r = await service.sendReply({ token: p.token, jid: JID, text: 'Depois' })
    if (!r.ok) throw new Error('falhou')
    expect(r.send.waitingFor).toBe('paused')
    await drain(5 * 60_000)
    expect(repo.sends.get(r.send.id)!.status).toBe('queued')
    await drain(5 * 60_000 + 20_000)
    expect(repo.sends.get(r.send.id)).toMatchObject({ status: 'expired', error: 'mais de 10 min na fila' })
    await service.resumeAll()
    await drain()
    expect(writes()).toBe(0)
  })

  it('v0.18.0 pausa maior: o envio espera na fila ("pausa de segurança"), não expira nos 10 min e sai depois', async () => {
    settings.save({ sendBreaks: { enabled: true, everyMin: 5, everyMax: 5, pauseMinMin: 20, pauseMaxMin: 20 } })
    // 4 envios seguidos já gravados (de antes de reiniciar): o próximo é o 5º e começa a pausa
    repo.setSetting('limiter:wa_send:break', JSON.stringify({ streak: 4, target: 5, lastAt: NOW, pauseFrom: null, pauseUntil: null, pending: false }))
    service = make()
    await startOpen()
    const p1 = await prepare(JID, 'Primeira')
    const r1 = await service.sendReply({ token: p1.token, jid: JID, text: 'Primeira' })
    if (!r1.ok) throw new Error('falhou')
    await drain()
    expect(repo.sends.get(r1.send.id)!.status).toBe('sent')
    const st = await service.getState()
    expect(st.sendBreakUntil).toBeGreaterThan(clock.now() + 19 * 60_000)
    expect(diag.find(([k]) => k === 'send_break')![1]).toMatch(/^pausa de segurança depois de 5 envios seguidos: \d+ s$/)

    const p2 = await prepare(JID, 'Segunda')
    const r2 = await service.sendReply({ token: p2.token, jid: JID, text: 'Segunda' })
    if (!r2.ok) throw new Error('falhou')
    expect(r2.send).toMatchObject({ status: 'queued', waitingFor: 'break', etaAt: st.sendBreakUntil })
    // 15 min na fila (mais que os 10 min de sempre): continua esperando, nada sai
    for (let i = 0; i < 15; i++) await drain(60_000)
    expect(repo.sends.get(r2.send.id)!.status).toBe('queued')
    expect(last().spies.sendMessage).toHaveBeenCalledTimes(1)
    // a pausa acabou: sai, e a barra volta ao normal
    for (let i = 0; i < 6; i++) await drain(60_000)
    expect(repo.sends.get(r2.send.id)!.status).toBe('sent')
    expect(last().spies.sendMessage).toHaveBeenCalledTimes(2)
    expect((await service.getState()).sendBreakUntil).toBeNull()
  })

  it('v0.18.0 pausa maior desligada nas Configurações: libera a fila na hora', async () => {
    settings.save({ sendBreaks: { enabled: true, everyMin: 5, everyMax: 5, pauseMinMin: 20, pauseMaxMin: 20 } })
    repo.setSetting('limiter:wa_send:break', JSON.stringify({ streak: 0, target: 5, lastAt: NOW, pauseFrom: NOW, pauseUntil: NOW + 20 * 60_000, pending: false }))
    service = make()
    await startOpen()
    expect((await service.getState()).sendBreakUntil).toBe(NOW + 20 * 60_000)
    const p = await prepare(JID, 'Oi')
    const r = await service.sendReply({ token: p.token, jid: JID, text: 'Oi' })
    if (!r.ok) throw new Error('falhou')
    expect(r.send.waitingFor).toBe('break')
    expect(await service.saveSettings({ sendBreaks: { enabled: false, everyMin: 5, everyMax: 5, pauseMinMin: 20, pauseMaxMin: 20 } })).toMatchObject({ ok: true })
    expect((await service.getState()).sendBreakUntil).toBeNull()
    await drain()
    expect(repo.sends.get(r.send.id)!.status).toBe('sent')
  })

  it('"Cancelar envio" enquanto está na fila', async () => {
    await startOpen()
    await service.pauseAll()
    const p = await prepare(JID, 'Ops')
    const r = await service.sendReply({ token: p.token, jid: JID, text: 'Ops' })
    if (!r.ok) throw new Error('falhou')
    expect(await service.cancelSend(r.send.id)).toBe(true)
    expect(await service.cancelSend(r.send.id)).toBe(false)
    await service.resumeAll()
    await drain()
    expect(repo.sends.get(r.send.id)!.status).toBe('canceled')
    expect(writes()).toBe(0)
  })

  it('desligar o envio direto expira o que estava na fila', async () => {
    await startOpen()
    await service.pauseAll()
    const p = await prepare(JID, 'X')
    const r = await service.sendReply({ token: p.token, jid: JID, text: 'X' })
    if (!r.ok) throw new Error('falhou')
    await service.saveSettings({ directSend: false })
    expect(repo.sends.get(r.send.id)).toMatchObject({ status: 'expired', error: 'envio direto desligado' })
  })

  describe('conexão e pedidos em andamento', () => {
    it('sem o WhatsApp conectado: confirmar é recusado (o envio só vale para a conexão em que foi confirmado)', async () => {
      await service.start()
      await emit('messaging-history.set', { chats: [], contacts: [], messages: [wamsg({ id: 'a1', ts: NOW - 60_000 })] })
      expect(await service.prepareSend({ jid: JID, text: 'Oi' })).toMatchObject({ ok: false, code: 'offline' })
    })

    it('o job leva a tentativa e a geração da conexão; a conexão cai com o envio na fila → expira e não sai depois', async () => {
      await startOpen()
      await service.pauseAll()
      const p = await prepare(JID, 'Na fila')
      const r = await service.sendReply({ token: p.token, jid: JID, text: 'Na fila' })
      if (!r.ok) throw new Error(r.code)
      const job = repo.listJobs('pending').find((j) => j.type === 'send_message')!
      expect(job.payload).toEqual({ sendId: r.send.id, attempt: 1, gen: client().connGen() })
      await emit('connection.update', { connection: 'close', lastDisconnect: { error: Object.assign(new Error('x'), { output: { statusCode: 408 } }) } })
      expect(repo.sends.get(r.send.id)).toMatchObject({ status: 'expired', error: 'a conexão caiu antes de enviar' })
      await drain(15_000)
      await emit('connection.update', { connection: 'open' })
      await service.resumeAll()
      await drain()
      expect(writes()).toBe(0)
      expect((await service.listSends(JID))[0].status).toBe('expired')
    })

    it('prazo do job esgotado com o pedido ainda em andamento: fica "enviando" (não desconhecido); nova tentativa recusada até terminar', async () => {
      await startOpen()
      let release: (v: unknown) => void = () => {}
      last().spies.sendMessage.mockImplementation(() => new Promise((res) => (release = res)))
      const text = 'Demorou'
      const p = await prepare(JID, text)
      const r = await service.sendReply({ token: p.token, jid: JID, text })
      if (!r.ok) throw new Error(r.code)
      await drain(30_000)
      expect(repo.sends.get(r.send.id)!.status).toBe('sending')
      // o prazo do job (180 s) passa e o WhatsApp ainda não respondeu
      await drain(200_000)
      expect(repo.sends.get(r.send.id)!.status).toBe('sending')
      expect(diag.some(([k]) => k === 'send_slow')).toBe(true)
      expect(repo.jobCounts('send_message').failed).toBe(0)
      // 10 min sem resposta com a conexão de pé: desconhecido, e "Enviar de novo" recusado enquanto o pedido não terminar
      await drain(10 * 60_000)
      expect(repo.sends.get(r.send.id)!.status).toBe('unknown')
      const p2 = await prepare(JID, text)
      expect(await service.sendReply({ token: p2.token, jid: JID, text, replyId: r.send.replyId })).toMatchObject({ ok: false, code: 'in_flight' })
      release({ key: { id: 'OK-LATE' } })
      await drain(1_000)
      expect(repo.sends.get(r.send.id)).toMatchObject({ status: 'sent', attempt: 1, waMsgId: 'OK-LATE' })
      expect(writes(['sendMessage'])).toBe(1)
    })

    it('chave de idempotência de outra conversa: recusado, nada na fila', async () => {
      await startOpen()
      const replyId = repo.insertApproved({ jid: OLD, contextText: 'c', originalSuggestion: null, finalText: 'Oi!', provider: 'groq' })
      repo.sends.enqueue({ idemKey: `${replyId}:x`, replyId, jid: OLD, text: 'Oi!', address: OLD, quotedId: null })
      expect(() => repo.sends.enqueue({ idemKey: `${replyId}:x`, replyId, jid: JID, text: 'Oi!', address: JID, quotedId: null })).toThrow(/outra conversa/)
    })
  })

  describe('depois de reiniciar: nada sai sozinho, nunca reenviar no escuro', () => {
    /** envios deixados no banco por uma execução que caiu */
    function seed(status: 'queued' | 'typing' | 'sending', text: string): number {
      repo.upsertContact({ jid: JID, pushName: 'Ana' })
      const replyId = repo.insertApproved({ jid: JID, contextText: 'c', originalSuggestion: null, finalText: text, provider: 'groq' })
      const { send } = repo.sends.enqueue({ idemKey: `${replyId}:h`, replyId, jid: JID, text, address: JID, quotedId: null })
      repo.insertJobIgnore('send_message', sendJobKey(send), { sendId: send.id, attempt: 1, gen: 0 }, 20)
      if (status !== 'queued') repo.sends.transition(send.id, 1, ['queued'], 'typing', { startedAt: NOW - 60_000 })
      if (status === 'sending') repo.sends.transition(send.id, 1, ['typing'], 'sending', { newMsgId: `3EB0SEED${send.id}` })
      if (status !== 'queued') repo.markJobRunning(repo.jobIdByKey(sendJobKey(send))!)
      return send.id
    }

    it('na fila / "digitando" → expirado; no meio do envio → desconhecido; nenhuma escrita depois de abrir', async () => {
      const q = seed('queued', 'um')
      const t = seed('typing', 'dois')
      const s = seed('sending', 'três')
      await startOpen()
      await drain(60_000)
      expect(repo.sends.get(q)).toMatchObject({ status: 'expired', error: 'o SagaZap fechou antes de enviar' })
      expect(repo.sends.get(t)).toMatchObject({ status: 'expired' })
      expect(repo.sends.get(s)).toMatchObject({ status: 'unknown', error: 'o SagaZap fechou durante o envio' })
      expect(repo.jobCounts('send_message')).toMatchObject({ pending: 0, running: 0 })
      expect(writes()).toBe(0)
      // "Conferir" sem a mensagem na conversa: continua desconhecido (o mentor decide se envia de novo)
      expect((await service.checkSend(s))!.status).toBe('unknown')
    })

    it('desconhecido e a mensagem (pelo id gerado) já está na conversa: vira enviada, com o texto enviado na memória', async () => {
      const s = seed('sending', 'Combinado!')
      // mesmo texto mas outro id (o mentor digitou no celular): não conta
      repo.insertMessage({ id: 'manual', jid: JID, fromMe: true, ts: NOW - 40_000, kind: 'text', text: 'Combinado!', mediaKeyJson: null, durationSec: null })
      repo.insertMessage({ id: `3EB0SEED${s}`, jid: JID, fromMe: true, ts: NOW - 30_000, kind: 'text', text: 'Combinado!', mediaKeyJson: null, durationSec: null })
      await startOpen()
      expect(repo.sends.get(s)).toMatchObject({ status: 'sent', waMsgId: `3EB0SEED${s}`, sentAt: NOW - 30_000 })
      expect(repo.getApproved(repo.sends.get(s)!.replyId!)!.sentText).toBe('Combinado!')
      expect(writes()).toBe(0)
    })

    it('desconhecido e o eco chega depois pela ingestão: vira enviada sozinho', async () => {
      const s = seed('sending', 'Combinado!')
      await startOpen()
      expect(repo.sends.get(s)!.status).toBe('unknown')
      await emit('messages.upsert', { messages: [wamsg({ id: 'other-id', fromMe: true, ts: NOW + 50_000, text: 'Combinado!' })] })
      expect(repo.sends.get(s)!.status).toBe('unknown')
      await emit('messages.upsert', { messages: [wamsg({ id: `3EB0SEED${s}`, fromMe: true, ts: NOW + 60_000, text: 'Combinado!' })] })
      expect(repo.sends.get(s)).toMatchObject({ status: 'sent', waMsgId: `3EB0SEED${s}` })
    })
  })
})
