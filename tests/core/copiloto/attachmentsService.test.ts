import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeClock } from '../../../src/core/clock'
import { openDb } from '../../../src/core/db/db'
import { Repo } from '../../../src/core/db/repo'
import { WhatsAppClient } from '../../../src/core/wa/client'
import { useAtomicAuthState } from '../../../src/core/wa/authState'
import type { LlmProvider } from '../../../src/core/ai/llm'
import { SettingsStore, type Cipher } from '../../../src/core/settings'
import { SagaService } from '../../../src/core/service'
import { messageEventId, rosterHash } from '../../../src/core/copiloto/identity'
import { parseFollowup } from '../../../src/core/copiloto/followups'

/**
 * v0.16.0 (Adendo v3.0) no serviço inteiro: anexos que chegam (download pela fila do WhatsApp, subida ao Copiloto) e
 * anexos que o Copiloto manda enviar (avulso com `media`). Números, nomes e endereços fictícios.
 */

const WEBHOOK = 'https://exemplo.supabase.co/functions/v1/sagazap-webhook'
const FILE_URL = 'https://storage.exemplo.test/object/sign/anexo?token=abc'
const PUT_URL = 'https://storage.exemplo.test/object/upload/sign/x?token=def'
const FU = '44444444-4444-4444-8444-444444444444'
const NOW = 1_764_000_000_000
const JID = '5547999998888@s.whatsapp.net'
const OWN = '5547900000000:3@s.whatsapp.net'
const GOOD = JSON.stringify({ resumo: 'Quer saber o preço', sugestoes: ['Oi! Custa R$ 100.', 'Claro, te explico.'] })
const WRITE_METHODS = ['sendMessage', 'sendPresenceUpdate', 'readMessages', 'sendReceipt', 'sendReceipts', 'chatModify', 'updateMediaMessage', 'logout'] as const
const PNG = Buffer.from('89504e470d0a1a0a-imagem-ficticia')

let pending: unknown[] = []
let updates: any[] = []
let eventsSent: any[] = []
let uploadsAsked: any[] = []
let putBodies: Buffer[] = []
let file: { status: number; body: Buffer; type: string; length?: number }
let gets = 0

const fetchMock = vi.fn(async (u: string | URL | Request, init?: RequestInit) => {
  const url = String(u)
  const method = init?.method ?? 'GET'
  if (method === 'GET' && url === FILE_URL) {
    gets++
    const headers: Record<string, string> = { 'content-type': file.type }
    if (file.length !== undefined) headers['content-length'] = String(file.length)
    return new Response(file.status === 200 ? new Uint8Array(file.body) : null, { status: file.status, headers })
  }
  if (method === 'PUT') {
    putBodies.push(Buffer.from(init?.body as Uint8Array))
    return new Response(null, { status: 200 })
  }
  const body = JSON.parse(String(init?.body ?? '{}'))
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: [rosterHash('5547999998888'), rosterHash('554799998888')] }), { status: 200 })
  if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 1, followups: pending }), { status: 200 })
  if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
  if (body.action === 'followup_update') {
    updates.push(...body.updates)
    return new Response(JSON.stringify({ results: body.updates.map((x: { id: string }) => ({ id: x.id, status: 'updated' })) }), { status: 200 })
  }
  if (body.action === 'media_upload_url') {
    uploadsAsked.push({ path: body.path, mime: body.mime, size: body.size })
    return new Response(JSON.stringify({ status: 'ok', path: body.path, upload_url: PUT_URL }), { status: 200 })
  }
  if (Array.isArray(body.events)) {
    eventsSent.push(...body.events)
    return new Response(JSON.stringify({ results: body.events.map((e: { id: string }) => ({ id: e.id, status: 'stored' })) }), { status: 200 })
  }
  return new Response(JSON.stringify({ results: [] }), { status: 200 })
})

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

const wamsg = (o: { id: string; ts: number; message?: unknown; text?: string }): any => ({
  key: { remoteJid: JID, fromMe: false, id: o.id },
  messageTimestamp: Math.floor(o.ts / 1000),
  pushName: 'Ana',
  message: o.message ?? { conversation: o.text ?? 'oi' }
})

describe('anexos no serviço (v0.16.0, Adendo v3.0)', () => {
  let tmp: string
  let clock: FakeClock
  let repo: Repo
  let settings: SettingsStore
  let sockets: FakeSocket[]
  let service: SagaService
  let diag: Array<[string, string]>
  let download: ReturnType<typeof vi.fn>

  const last = () => sockets[sockets.length - 1]
  const client = () => (service as any).wa as WhatsAppClient
  const writes = () => sockets.reduce((n, s) => n + s.spies.sendMessage.mock.calls.length, 0)
  const emit = async (event: string, data: unknown) => {
    last().emit(event, data)
    await client().whenIdle()
  }
  const drain = async (ms = 30_000) => {
    for (let left = ms; left > 0; left -= 5_000) {
      clock.advance(5_000)
      await vi.advanceTimersByTimeAsync(5_000)
      await client().whenIdle()
    }
  }
  const sync = async (n = 8) => {
    for (let i = 0; i < n; i++) await service.copiloto.tick().then((x) => clock.advance(x ?? 2_000))
  }
  /** o arquivo é gravado de verdade (disco): roda fila e envio até a condição valer (máquina carregada demora mais) */
  const until = async (cond: () => boolean, rounds = 60) => {
    for (let i = 0; i < rounds && !cond(); i++) {
      await drain(5_000)
      await new Promise((r) => setImmediate(r))
      await sync(2)
    }
  }

  function make(): SagaService {
    const llm: LlmProvider = { name: 'groq', complete: async () => ({ text: GOOD, inputTokens: 1, outputTokens: 1 }) } as any
    return new SagaService({
      repo,
      cipher,
      fetchImpl: fetchMock as unknown as typeof fetch,
      settings,
      clock,
      rng: () => 0,
      paths: { authDir: join(tmp, 'auth'), backupDir: join(tmp, 'auth-backup'), mediaDir: join(tmp, 'media') },
      hasFreeSpace: async () => true,
      diag: (k, d) => diag.push([k, d]),
      waClientFactory: (deps) =>
        new WhatsAppClient({
          ...deps,
          download: download as any,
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
      transcriberFactory: () => ({ transcribe: async () => 'transcrição de exemplo' }) as any,
      fetchWaVersion: async () => ({ version: [2, 3000, 1_100_000_001], isLatest: true })
    })
  }

  async function startOpen(extra: any[] = []): Promise<void> {
    await service.start()
    await emit('connection.update', { connection: 'open' })
    await emit('messaging-history.set', { chats: [], contacts: [], messages: [wamsg({ id: 'a1', ts: NOW - 3_600_000, text: 'Quanto custa a mentoria?' }), ...extra] })
  }

  async function enable(): Promise<void> {
    service.copiloto.save({ url: WEBHOOK })
    service.copiloto.generateCode()
    service.copiloto.save({ enabled: true })
    await sync()
  }

  const item = (media: Record<string, unknown> | undefined, text = 'Segue o material') => ({
    id: FU,
    target: { kind: 'individual', phone_hashes: [rosterHash('5547999998888')] },
    text,
    author: 'Equipe',
    created_at: new Date(NOW - 3_600_000).toISOString(),
    auto_send: false,
    ...(media ? { media } : {})
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    tmp = mkdtempSync(join(tmpdir(), 'saga-anexos-'))
    clock = new FakeClock(NOW)
    repo = new Repo(openDb(':memory:'), clock)
    settings = new SettingsStore(repo, cipher)
    settings.save({ groqKey: 'gsk_x' })
    sockets = []
    diag = []
    pending = []
    updates = []
    eventsSent = []
    uploadsAsked = []
    putBodies = []
    gets = 0
    file = { status: 200, body: PNG, type: 'image/png' }
    download = vi.fn(async () => Buffer.from('arquivo-baixado-do-whatsapp'))
    service = make()
  })

  afterEach(async () => {
    await service.stop()
    for (const s of sockets) for (const k of WRITE_METHODS.slice(3)) expect(s.spies[k], k).not.toHaveBeenCalled()
    // nunca o endereço, o caminho nem o nome do arquivo no registro
    for (const [, d] of diag) expect(d).not.toMatch(/storage\.exemplo|sagazap\/2026|contrato\.pdf|saga-anexos/)
    vi.useRealTimers()
    rmSync(tmp, { recursive: true, force: true })
  })

  describe('enviar (avulso com media)', () => {
    it('lê o media: https, tipo aceito; legenda = caption ?? text; áudio de voz vai sem texto', () => {
      const base = item({ url: FILE_URL, mime: 'image/png', kind: 'image' })
      expect(parseFollowup(base)).toMatchObject({ text: 'Segue o material', media: { kind: 'image', mime: 'image/png', caption: null, ptt: false }, mediaInvalid: false })
      expect(parseFollowup(item({ url: FILE_URL, mime: 'image/png', kind: 'image', caption: 'Legenda' }))).toMatchObject({ text: 'Legenda' })
      expect(parseFollowup(item({ url: FILE_URL, mime: 'audio/ogg', kind: 'audio', ptt: true }))).toMatchObject({ text: '', media: { ptt: true } })
      expect(parseFollowup({ ...item({ url: FILE_URL, mime: 'application/pdf', kind: 'document', file_name: 'contrato.pdf' }), text: '' })).toMatchObject({ text: '', media: { fileName: 'contrato.pdf' } })
      for (const bad of [
        { url: 'http://storage.exemplo.test/x', mime: 'image/png', kind: 'image' },
        { url: FILE_URL, mime: 'application/x-msdownload', kind: 'document' },
        { url: FILE_URL, mime: 'image/png', kind: 'sticker' }
      ])
        expect(parseFollowup(item(bad))).toMatchObject({ media: null, mediaInvalid: true })
      // sem media: texto vazio continua inválido
      expect(parseFollowup(item(undefined, ''))).toBeNull()
    })

    it('baixa ao chegar, mostra o anexo, e o envio confirmado sai como imagem com a legenda (uma vez só)', async () => {
      await startOpen()
      pending = [item({ url: FILE_URL, mime: 'image/png', kind: 'image' })]
      await enable()
      const f = repo.followups.get(FU)!
      expect(f).toMatchObject({ status: 'waiting', mediaState: 'ready' })
      expect(existsSync(f.mediaPath!)).toBe(true)
      const view = (await service.listFollowups()).find((x) => x.id === FU)!
      expect(view.media).toEqual({ kind: 'image', fileName: null, ptt: false, ready: true })
      expect(JSON.stringify(view)).not.toContain('storage.exemplo')
      expect(await service.followupOpen(FU)).toMatchObject({ ok: true })
      const prep = await service.prepareSend({ jid: JID, text: f.text, kind: 'avulsa', draftId: FU })
      if (!prep.ok) throw new Error(prep.code)
      expect(prep.preview.media).toEqual({ kind: 'image', fileName: null, ptt: false })
      const r = await service.sendAvulsa({ token: prep.preview.token, jid: JID, text: f.text, draftId: FU })
      if (!r.ok) throw new Error(r.code)
      expect(r.send.media).toEqual({ kind: 'image', fileName: null, ptt: false })
      const again = await service.prepareSend({ jid: JID, text: f.text, kind: 'avulsa', draftId: FU })
      if (!again.ok) throw new Error(again.code)
      expect(await service.sendAvulsa({ token: again.preview.token, jid: JID, text: f.text, draftId: FU })).toMatchObject({ ok: false, code: 'in_flight' })
      await until(() => writes() >= 1)
      await drain()
      expect(writes()).toBe(1)
      const [to, content] = last().spies.sendMessage.mock.calls[0]
      expect(to).toBe(JID)
      expect(content).toMatchObject({ mimetype: 'image/png', caption: 'Segue o material' })
      expect(Buffer.isBuffer(content.image) && content.image.equals(PNG)).toBe(true)
      expect(gets).toBe(1)
    })

    it('áudio de voz (ptt) sai sem texto; documento leva o nome', async () => {
      await startOpen()
      file = { status: 200, body: Buffer.from('OggS-audio-ficticio'), type: 'audio/ogg' }
      pending = [item({ url: FILE_URL, mime: 'audio/ogg', kind: 'audio', ptt: true }, '')]
      await enable()
      const prep = await service.prepareSend({ jid: JID, text: '', kind: 'avulsa', draftId: FU })
      if (!prep.ok) throw new Error(prep.code)
      // sem o anexo, texto vazio continua recusado
      expect(await service.prepareSend({ jid: JID, text: '', kind: 'avulsa' })).toMatchObject({ ok: false, code: 'empty' })
      const r = await service.sendAvulsa({ token: prep.preview.token, jid: JID, text: '', draftId: FU })
      expect(r.ok).toBe(true)
      await until(() => writes() >= 1)
      const [, content] = last().spies.sendMessage.mock.calls[0]
      expect(content).toMatchObject({ mimetype: 'audio/ogg; codecs=opus', ptt: true })
      expect(content.caption).toBeUndefined()
      expect(content.text).toBeUndefined()
    })

    it('falha ao baixar (404, grande demais, tipo diferente) → "anexo_indisponivel" ao Copiloto, nada escrito', async () => {
      for (const bad of [
        { status: 404, body: Buffer.alloc(0), type: 'text/plain' },
        { status: 200, body: PNG, type: 'image/png', length: 17 * 1024 * 1024 },
        { status: 200, body: PNG, type: 'text/html' }
      ]) {
        repo.followups.clearAll()
        updates = []
        file = bad
        if (!sockets.length) await startOpen()
        pending = [item({ url: FILE_URL, mime: 'image/png', kind: 'image' })]
        if (!service.copiloto.enabled()) await enable()
        else await sync()
        expect(repo.followups.get(FU)).toMatchObject({ status: 'failed', reason: 'anexo_indisponivel', mediaState: 'failed' })
        await sync(4)
        expect(updates).toContainEqual({ id: FU, status: 'failed', final_text: null, sent_at: null, reason: 'anexo_indisponivel' })
      }
      expect(writes()).toBe(0)
    })

    it('rede caindo: tenta de novo (até 3) e, até baixar, não abre nem sai', async () => {
      await startOpen()
      file = { status: 503, body: Buffer.alloc(0), type: 'image/png' }
      pending = [item({ url: FILE_URL, mime: 'image/png', kind: 'image' })]
      await enable()
      expect(repo.followups.get(FU)).toMatchObject({ status: 'waiting', mediaState: 'pending', mediaAttempts: 1 })
      expect(await service.followupOpen(FU)).toMatchObject({ ok: false, code: 'media_pending' })
      const prep = await service.prepareSend({ jid: JID, text: 'Segue o material', kind: 'avulsa', draftId: FU })
      if (!prep.ok) throw new Error(prep.code)
      expect(await service.sendAvulsa({ token: prep.preview.token, jid: JID, text: 'Segue o material', draftId: FU })).toMatchObject({ ok: false })
      file = { status: 200, body: PNG, type: 'image/png' }
      clock.advance(2 * 60_000)
      await sync()
      expect(repo.followups.get(FU)).toMatchObject({ mediaState: 'ready' })
      expect(writes()).toBe(0)
    })

    it('o arquivo sumiu antes de sair → o envio falha e o follow-up vai como "anexo_indisponivel"', async () => {
      await startOpen()
      pending = [item({ url: FILE_URL, mime: 'image/png', kind: 'image' })]
      await enable()
      const prep = await service.prepareSend({ jid: JID, text: 'Segue o material', kind: 'avulsa', draftId: FU })
      if (!prep.ok) throw new Error(prep.code)
      const r = await service.sendAvulsa({ token: prep.preview.token, jid: JID, text: 'Segue o material', draftId: FU })
      expect(r.ok).toBe(true)
      unlinkSync(repo.followups.get(FU)!.mediaPath!)
      await until(() => repo.sends.listForJid(JID)[0]?.status === 'failed')
      expect(writes()).toBe(0)
      service.copiloto.reconcileFollowups()
      expect(repo.followups.get(FU)).toMatchObject({ status: 'failed', reason: 'anexo_indisponivel' })
    })
  })

  describe('receber (download pela fila do WhatsApp e subida)', () => {
    const image = (id: string, ts: number) =>
      wamsg({ id, ts, message: { imageMessage: { url: 'https://mmg.exemplo.test/x.enc', mimetype: 'image/jpeg', fileLength: 27, caption: 'Olha', mediaKey: Buffer.alloc(32), jpegThumbnail: Buffer.alloc(10) } } })

    it('imagem de mentorado: baixa (limitador próprio), sobe e o evento ganha media', async () => {
      await startOpen([image('img1', NOW - 60_000)])
      await enable()
      await until(() => repo.copiloto.mediaGet('img1')?.status === 'uploaded' && eventsSent.some((e) => e.id === messageEventId(JID, 'img1') && e.media))
      expect(download).toHaveBeenCalledTimes(1)
      const row = repo.copiloto.mediaGet('img1')!
      expect(row).toMatchObject({ status: 'uploaded', kind: 'image', mime: 'image/jpeg' })
      expect(uploadsAsked).toEqual([{ path: expect.stringMatching(new RegExp(`^sagazap/\\d{4}/\\d{2}/${row.sha256}\\.jpg$`)), mime: 'image/jpeg', size: 27 }])
      expect(putBodies[0].toString()).toBe('arquivo-baixado-do-whatsapp')
      const ev = eventsSent.filter((e) => e.id === messageEventId(JID, 'img1')).at(-1)
      expect(ev.media).toMatchObject({ kind: 'image', mime: 'image/jpeg', size: 27, caption: 'Olha' })
      // o arquivo local de imagem sai depois da subida
      expect(row.localPath).toBeNull()
      expect(service.copiloto.status().media).toEqual({ uploadedToday: 1, queued: 0 })
      expect(service.limiters.wa_attach).toBeDefined()
    })

    it('mídia expirada no WhatsApp: indisponível, sem tentar de novo nem pedir ao celular', async () => {
      download.mockRejectedValue(Object.assign(new Error('Media not found'), { output: { statusCode: 410 } }))
      await startOpen([image('img2', NOW - 60_000)])
      await enable()
      await until(() => repo.copiloto.mediaGet('img2')?.status === 'unavailable')
      await drain(30_000)
      expect(download).toHaveBeenCalledTimes(1)
      expect(repo.copiloto.mediaGet('img2')).toMatchObject({ status: 'unavailable' })
      const ev = eventsSent.filter((e) => e.id === messageEventId(JID, 'img2')).at(-1)
      expect(ev).toMatchObject({ has_media: true })
      expect(ev.media).toBeUndefined()
    })

    it('áudio: transcrição no texto e o mesmo arquivo como media (não baixa duas vezes)', async () => {
      const audio = wamsg({ id: 'aud1', ts: NOW - 60_000, message: { audioMessage: { url: 'https://mmg.exemplo.test/a.enc', mimetype: 'audio/ogg; codecs=opus', seconds: 12, ptt: true, mediaKey: Buffer.alloc(32) } } })
      await startOpen([audio])
      await enable()
      await until(() => !!eventsSent.filter((e) => e.id === messageEventId(JID, 'aud1')).at(-1)?.media && eventsSent.filter((e) => e.id === messageEventId(JID, 'aud1')).at(-1)?.is_transcription)
      const ev = eventsSent.filter((e) => e.id === messageEventId(JID, 'aud1')).at(-1)
      expect(ev).toMatchObject({ message_type: 'audio', text: 'transcrição de exemplo', is_transcription: true, media: { kind: 'audio', mime: 'audio/ogg', duration_sec: 12 } })
      expect(download).toHaveBeenCalledTimes(1)
      expect(existsSync(repo.getMessage('aud1')!.audioPath!)).toBe(true)
    })
  })
})
