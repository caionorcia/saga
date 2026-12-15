import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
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
import { rosterHash } from '../../../src/core/copiloto/identity'
import { CAMPAIGN_AUTO_KEYS } from '../../../src/core/copiloto/campaignAuto'

/**
 * v0.15.0: envio automático das campanhas no serviço (as duas chaves, ritmo, teto diário, freio, conferência antes do
 * envio, opção desligada, vínculo novo), com o WhatsApp falso, relógio falso (fuso de Brasília) e o Copiloto falso.
 * Números e textos fictícios.
 */
const WEBHOOK = 'https://exemplo.supabase.co/functions/v1/sagazap-webhook'
const C1 = '55555555-5555-4555-8555-555555555551'
const C2 = '55555555-5555-4555-8555-555555555552'
const C3 = '55555555-5555-4555-8555-555555555553'
const NOW = 1_764_000_000_000 // segunda 24/11/2025 às 13:00 (Brasília)
const MIN = 60_000
const DAY = 86_400_000
const ANA_PHONE = '5547999998888'
/** a conversa daqui está na forma antiga (sem o 9): a campanha acha pelas duas formas */
const ANA_OLD = '554799998888'
const ANA = `${ANA_OLD}@s.whatsapp.net`
const BIA_PHONE = '5547911110002'
const BIA = `${BIA_PHONE}@s.whatsapp.net`
const DUDA_PHONE = '5547911110003'
const DUDA = `${DUDA_PHONE}@s.whatsapp.net`
/** conversa sem nenhuma mensagem guardada */
const EVA_PHONE = '5547911110004'
const EVA = `${EVA_PHONE}@s.whatsapp.net`
const OWN = '5547900000000:3@s.whatsapp.net'
const INVITE = 'Oi! Tudo bem? Podemos marcar uma conversa rápida para te mostrar as novidades?'
const local = (day: number, h: number, m = 0) => new Date(2025, 10, day, h, m).getTime()

let pending: unknown[] = []
let stopped: string[] = []
let updates: any[] = []
let updateResult: (u: any) => string = () => 'updated'
/** a consulta `followups_pending` falha (rede/5xx) enquanto for true */
let pollDown = false
let pollCalls = 0
const fetchMock = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}'))
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: [rosterHash(ANA_PHONE)] }), { status: 200 })
  if (body.action === 'followups_pending') pollCalls++
  if (body.action === 'followups_pending' && pollDown) return new Response('erro', { status: 503 })
  if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 2, followups: pending, stopped }), { status: 200 })
  if (body.action === 'followup_update') {
    updates.push(...body.updates)
    return new Response(JSON.stringify({ results: body.updates.map((u: { id: string }) => ({ id: u.id, status: updateResult(u) })) }), { status: 200 })
  }
  if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
  return new Response(JSON.stringify({ results: [] }), { status: 200 })
})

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
  sendFails = false
  /** v0.15.0: o erro que o `sendMessage` lança (forma do Boom do Baileys); null = envia */
  sendError: unknown = null
  constructor(public config: any) {
    for (const name of WRITE_METHODS) {
      this.spies[name] = vi.fn(async () => {
        if (name === 'sendMessage' && this.sendError) throw this.sendError
        if (name === 'sendMessage' && this.sendFails) throw new Error('timeout')
        return name === 'sendMessage' ? { key: { id: 'OUT' } } : undefined
      })
      ;(this as any)[name] = this.spies[name]
    }
  }
  emit(event: string, data: unknown): void {
    this.ev.emit(event, data)
  }
}

function dmsg(o: { id: string; jid?: string; fromMe?: boolean; ts: number; text?: string }): any {
  return {
    key: { remoteJid: o.jid ?? ANA, fromMe: o.fromMe ?? false, id: o.id },
    messageTimestamp: Math.floor(o.ts / 1000),
    pushName: o.fromMe ? undefined : 'Contato',
    message: { conversation: o.text ?? 'oi' }
  }
}

const hashes = (...phones: string[]) => phones.map(rosterHash)
const campanha = (id = C1, o: Record<string, unknown> = {}, g: Record<string, unknown> = {}) => ({
  id,
  type: 'campanha',
  target: { kind: 'individual', phone_hashes: hashes(ANA_PHONE, ANA_OLD) },
  text: INVITE,
  author: 'Equipe',
  created_at: new Date(NOW - 3_600_000).toISOString(),
  goal: {
    send_after: new Date(NOW - 10 * MIN).toISOString(),
    send_mode: 'confirm',
    end_day: 5,
    guidelines: null,
    pending_items: [],
    cadence_days: [],
    meetings: [],
    meeting: null,
    note: null,
    scheduling_link: null,
    ...g
  },
  ...o
})

/** A IA falsa da campanha: o que ela devolve; `null` = falha (sem IA). */
let outcomeReply: (user: string) => Record<string, unknown> | null = () => ({ resultado: 'topou', resumo: 'Aceitou marcar a reunião.' })
let outcomeCalls: string[] = []
let convoCalls = 0

describe('campanha com envio automático no serviço (v0.15.0)', () => {
  let tmp: string
  let clock: FakeClock
  let repo: Repo
  let settings: SettingsStore
  let sockets: FakeSocket[]
  let service: SagaService
  let diag: Array<[string, string]>

  const last = () => sockets[sockets.length - 1]
  const client = () => (service as any).wa as WhatsAppClient
  const sentCount = () => sockets.reduce((n, s) => n + s.spies.sendMessage.mock.calls.length, 0)
  const sentTo = () => sockets.flatMap((s) => s.spies.sendMessage.mock.calls.map((c) => c[0] as string))
  const emit = async (event: string, data: unknown) => {
    last().emit(event, data)
    await client().whenIdle()
  }
  const drain = async (ms = 30_000) => {
    for (let left = ms; left > 0; left -= 5_000) {
      const step = Math.min(5_000, left)
      clock.advance(step)
      await vi.advanceTimersByTimeAsync(step)
      await client().whenIdle()
    }
  }
  const jump = async (ms: number) => {
    clock.advance(ms)
    await drain(30_000)
  }
  const sync = async (n = 6) => {
    for (let i = 0; i < n; i++) await service.copiloto.tick().then((x) => clock.advance(x ?? 2_000))
  }
  const poll = async () => {
    ;(service.copiloto as any).followupPollAt = 0
    await sync()
  }
  const camp = (id = C1) => repo.campaigns.get(id)!
  const view = async (id = C1) => (await service.listCampaigns()).find((c) => c.id === id)
  const reportsOf = (id = C1) => updates.filter((u) => u.id === id)

  function make(): SagaService {
    const llm: LlmProvider = {
      name: 'groq',
      complete: async (p: { system: string; user: string }) => {
        if (p.system.startsWith('Você ajuda um mentor a acompanhar uma mensagem')) {
          outcomeCalls.push(p.user)
          const r = outcomeReply(p.user)
          if (!r) throw new Error('sem IA')
          return { text: JSON.stringify(r), inputTokens: 1, outputTokens: 1 }
        }
        if (p.system.startsWith('Você escreve, como o próprio mentor')) convoCalls++
        return { text: JSON.stringify({ precisa_responder: true, motivo: 'x', alertas: [] }), inputTokens: 1, outputTokens: 1 }
      }
    } as any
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

  /** Conversas individuais paradas há 90 dias (com mensagem dela e do mentor); EVA existe sem nenhuma mensagem. */
  async function startOpen(): Promise<void> {
    await service.start()
    await emit('connection.update', { connection: 'open' })
    const old = NOW - 90 * DAY
    await emit('messaging-history.set', {
      chats: [],
      contacts: [],
      messages: [
        dmsg({ id: 'a1', ts: old, text: 'Vou pensar e te falo' }),
        dmsg({ id: 'a2', fromMe: true, ts: old + MIN, text: 'Combinado!' }),
        dmsg({ id: 'b1', jid: BIA, ts: old, text: 'Obrigada!' }),
        dmsg({ id: 'd1', jid: DUDA, fromMe: true, ts: old, text: 'Até mais!' })
      ]
    })
    repo.upsertContact({ jid: EVA, isGroup: false })
    // a conexão fica estável (1 min) antes de qualquer envio
    await drain(70_000)
  }

  async function deliver(items: unknown[]): Promise<void> {
    pending = items
    service.copiloto.save({ url: WEBHOOK })
    service.copiloto.generateCode()
    service.copiloto.save({ enabled: true })
    await sync(8)
  }

  /** "Enviar" com o texto (editado ou não), o envio sai e o eco chega. */
  async function sendAndEcho(id = C1, text = INVITE, jid = ANA): Promise<void> {
    expect(await service.campaignAction(id, { kind: 'send', text })).toMatchObject({ ok: true })
    await drain(90_000)
    const row = repo.sends.listForJid(jid)[0]
    expect(row.status).toBe('sent')
    await emit('messages.upsert', { messages: [dmsg({ id: row.msgIds[0], jid, fromMe: true, ts: clock.now(), text })] })
    await drain(20_000)
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    tmp = mkdtempSync(join(tmpdir(), 'saga-campaign-'))
    clock = new FakeClock(NOW)
    repo = new Repo(openDb(':memory:'), clock)
    settings = new SettingsStore(repo, cipher)
    settings.save({ groqKey: 'gsk_x' })
    sockets = []
    diag = []
    pending = []
    stopped = []
    updates = []
    updateResult = () => 'updated'
    pollDown = false
    pollCalls = 0
    outcomeReply = () => ({ resultado: 'topou', resumo: 'Aceitou marcar a reunião.' })
    outcomeCalls = []
    convoCalls = 0
    service = make()
  })

  afterEach(async () => {
    await service.stop()
    for (const s of sockets) for (const k of WRITE_METHODS.slice(3)) expect(s.spies[k], k).not.toHaveBeenCalled()
    // registro: nunca o texto das mensagens nem o número
    for (const [k, d] of diag) if (k.startsWith('send_') || k.startsWith('copiloto') || k.startsWith('campaign')) expect(d).not.toMatch(/5547999998888|554799998888|Tudo bem|novidades/i)
    vi.useRealTimers()
    rmSync(tmp, { recursive: true, force: true })
  })

  const AUTO = { send_mode: 'auto' }
  const bia = { target: { kind: 'individual', phone_hashes: hashes(BIA_PHONE) } }
  const duda = { target: { kind: 'individual', phone_hashes: hashes(DUDA_PHONE) } }
  const autoOn = async () => expect(await service.copilotoSave({ autoCampaigns: true })).toMatchObject({ ok: true })
  const brake = () => service.copiloto.campaignBrake()
  /** avança de 1 em 1 s até a campanha sair para a fila (ou o limite) */
  const untilSending = async (id = C1, max = 300) => {
    for (let i = 0; i < max && camp(id).status !== 'sending'; i++) {
      clock.advance(1_000)
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(camp(id).status).toBe('sending')
  }
  /** o eco do envio desta conversa */
  const echo = async (jid = ANA, text = INVITE) => {
    const row = repo.sends.listForJid(jid)[0]
    await emit('messages.upsert', { messages: [dmsg({ id: row.msgIds[0], jid, fromMe: true, ts: clock.now(), text })] })
    await drain(10_000)
  }

  describe('as duas chaves', () => {
    it('send_mode auto + opção ligada: sai sozinha e relata sent; send_mode confirm continua com o cartão', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia)])
      expect(camp(C1)).toMatchObject({ sendMode: 'auto', status: 'waiting' })
      expect((await view(C1))!.auto).toMatchObject({ state: 'scheduled', canCancel: true })
      expect((await view(C2))!.auto).toBeNull()
      await drain(3 * MIN)
      expect(sentTo()).toEqual([ANA])
      const [row] = repo.sends.listForJid(ANA)
      expect(row).toMatchObject({ kind: 'avulsa', auto: false, forced: false, text: INVITE })
      expect(camp(C1)).toMatchObject({ autoSent: true, autoAttempts: 1 })
      await echo()
      expect(camp(C1)).toMatchObject({ status: 'sent', finalText: INVITE })
      await sync()
      expect(reportsOf(C1)).toEqual([{ id: C1, status: 'sent', final_text: INVITE, sent_at: expect.any(String), reason: null }])
      // a de confirmação espera o mentor
      await drain(10 * MIN)
      expect(sentCount()).toBe(1)
      expect(camp(C2).status).toBe('waiting')
      expect(diag.some(([k, d]) => k === 'campaign_auto' && /send #\d+ posto na fila \(hoje=1\)/.test(d))).toBe(true)
    })

    it('send_mode auto com a opção desligada: cartão (nada sai); ligar depois não muda as que já estavam aqui', async () => {
      await startOpen()
      await deliver([campanha(C1, {}, AUTO)])
      await drain(10 * MIN)
      expect(sentCount()).toBe(0)
      expect((await view(C1))!.auto).toBeNull()
      await autoOn()
      await drain(10 * MIN)
      expect(sentCount()).toBe(0)
      expect((await view(C1))!.auto).toBeNull()
      // a recebida depois de ligar sai sozinha
      pending = [campanha(C1, {}, AUTO), campanha(C2, bia, AUTO)]
      await poll()
      await drain(3 * MIN)
      expect(sentTo()).toEqual([BIA])
    })

    it('send_mode confirm com a opção ligada: cartão', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, { send_mode: 'confirm' })])
      await drain(10 * MIN)
      expect(sentCount()).toBe(0)
      expect((await view(C1))!.auto).toBeNull()
    })
  })

  describe('ritmo, janela e teto diário', () => {
    it('nunca antes do send_after; várias de uma vez: uma a cada 5 min (com as confirmadas no mesmo ritmo)', async () => {
      await startOpen()
      await autoOn()
      const t0 = clock.now()
      const after = t0 + 40 * MIN
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO), campanha(C3, duda, { ...AUTO, send_after: new Date(after).toISOString() })])
      await drain(5_000)
      const at = async (id: string) => (await view(id))!.auto!.at!
      // rng = 0: agora, +5 min; a terceira no send_after
      expect((await at(C2)) - (await at(C1))).toBe(5 * MIN)
      expect(await at(C3)).toBe(after)
      await drain(4 * MIN)
      expect(sentTo()).toEqual([ANA])
      await drain(5 * MIN)
      expect(sentTo()).toEqual([ANA, BIA])
      await jump(20 * MIN)
      expect(sentCount()).toBe(2)
      await jump(15 * MIN)
      expect(sentTo()).toEqual([ANA, BIA, DUDA])
      const started = [ANA, BIA, DUDA].map((j) => repo.sends.listForJid(j)[0].startedAt!)
      expect(started[1] - started[0]).toBeGreaterThanOrEqual(5 * MIN)
      expect(started[2]).toBeGreaterThanOrEqual(after)
    })

    it('só das 08:00 às 20:00 de Brasília: 19:57 sai; a seguinte fica para amanhã 08:01 (+ sorteio)', async () => {
      clock.advance(local(24, 19, 50) - clock.now())
      await startOpen()
      await autoOn()
      clock.advance(local(24, 19, 56) - clock.now())
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO)])
      await drain(2 * MIN)
      expect(sentTo()).toEqual([ANA])
      expect((await view(C2))!.auto!.at).toBe(local(25, 8, 1))
      await jump(8 * 3_600_000)
      expect(sentCount()).toBe(1)
      clock.advance(local(25, 8, 1) - clock.now())
      await drain(90_000)
      expect(sentTo()).toEqual([ANA, BIA])
      expect(repo.sends.listForJid(BIA)[0].startedAt!).toBeGreaterThanOrEqual(local(25, 8, 1))
    })

    it('fora da janela ao chegar (22:00): o primeiro envio é amanhã às 08:01', async () => {
      clock.advance(local(24, 21, 50) - clock.now())
      await startOpen()
      await autoOn()
      clock.advance(local(24, 22) - clock.now())
      await deliver([campanha(C1, {}, AUTO)])
      await drain(MIN)
      expect((await view(C1))!.auto!.at).toBe(local(25, 8, 1))
      await jump(9 * 3_600_000)
      expect(sentCount()).toBe(0)
      clock.advance(local(25, 8, 1) - clock.now())
      await drain(90_000)
      expect(sentTo()).toEqual([ANA])
    })

    it('teto de 40 por dia de Brasília (gravado): o excedente fica para o dia seguinte e o dia novo zera', async () => {
      await startOpen()
      await autoOn()
      repo.setSetting(CAMPAIGN_AUTO_KEYS.dayCount, JSON.stringify({ day: '2025-11-24', n: 39 }))
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO)])
      await drain(3 * MIN)
      expect(sentTo()).toEqual([ANA])
      expect(JSON.parse(repo.getSetting(CAMPAIGN_AUTO_KEYS.dayCount)!)).toEqual({ day: '2025-11-24', n: 40 })
      await drain(5 * MIN)
      expect(sentCount()).toBe(1)
      expect((await view(C2))!.auto!.at).toBe(local(25, 8, 1))
      expect(diag.some(([k, d]) => k === 'campaign_auto' && d.includes('limite de 40 por dia'))).toBe(true)
      // reiniciar não zera (o contador está no banco)
      await jump(6 * 3_600_000)
      expect(sentCount()).toBe(1)
      clock.advance(local(25, 8, 1) - clock.now())
      await drain(90_000)
      expect(sentTo()).toEqual([ANA, BIA])
      expect(JSON.parse(repo.getSetting(CAMPAIGN_AUTO_KEYS.dayCount)!)).toEqual({ day: '2025-11-25', n: 1 })
    })
  })

  describe('freio: sinal do WhatsApp pausa todas as campanhas automáticas até "Liberar"', () => {
    const boom = (o: Record<string, unknown>) => Object.assign(new Error(String(o.message ?? 'erro')), { name: 'Error', ...o })
    const cases: Array<[string, unknown, string]> = [
      ['429 rate-overlimit', boom({ message: 'rate-overlimit', data: 429, output: { statusCode: 500 } }), 'rate_limit'],
      ['463 (conta restrita)', boom({ message: 'error', data: 463, output: { statusCode: 500 } }), 'account_restricted'],
      ['forbidden 403', boom({ message: 'forbidden', output: { statusCode: 403 } }), 'forbidden'],
      ['conta restrita (texto)', boom({ message: 'Your account has been restricted', output: { statusCode: 500 } }), 'account_restricted'],
      ['desconectado 401 durante o envio', boom({ message: 'Connection Failure', output: { statusCode: 401 } }), 'logged_out']
    ]
    for (const [label, err, code] of cases) {
      it(`erro no envio: ${label} → pausadas (${code}); "Liberar" volta a enviar`, async () => {
        await startOpen()
        await autoOn()
        await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO)])
        last().sendError = err
        await drain(3 * MIN)
        expect(last().spies.sendMessage).toHaveBeenCalledTimes(1)
        expect(brake()).toMatchObject({ code })
        expect((await service.getState()).campaignBrake).toMatchObject({ code })
        expect((await service.copilotoStatus()).campaignBrake).toMatchObject({ code })
        // nunca reenvia a que ficou desconhecida; a outra espera
        expect((await view(C2))!.auto).toMatchObject({ wait: 'brake' })
        last().sendError = null
        await jump(30 * MIN)
        expect(sentCount()).toBe(1)
        expect(diag.some(([k, d]) => k === 'campaign_brake' && d === `campanhas automáticas pausadas sinal=${code}`)).toBe(true)
        expect(diag.some(([k, d]) => k === 'send_signal' && d.startsWith(code))).toBe(true)
        // um clique libera
        expect(await service.copilotoSave({ releaseCampaignBrake: true })).toMatchObject({ ok: true, status: { campaignBrake: null } })
        expect((await service.getState()).campaignBrake).toBeNull()
        await drain(3 * MIN)
        expect(sentTo()).toEqual([ANA, BIA])
        expect(camp(C1).status).toBe('sending')
        expect((await view(C1))!.unknown).toBe(true)
      })
    }

    it('recibo de erro 463 de uma mensagem enviada por este app → pausadas', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO)])
      await drain(2 * MIN)
      expect(sentTo()).toEqual([ANA])
      const row = repo.sends.listForJid(ANA)[0]
      // recibo de outra mensagem (não deste app): ignorado
      await emit('messages.update', [{ key: { remoteJid: ANA, fromMe: true, id: 'OUTRA' }, update: { status: 0, messageStubParameters: ['463'] } }])
      expect(brake()).toBeNull()
      await emit('messages.update', [{ key: { remoteJid: ANA, fromMe: true, id: row.msgIds[0] }, update: { status: 0, messageStubParameters: ['463'] } }])
      expect(brake()).toMatchObject({ code: 'account_restricted' })
      await jump(20 * MIN)
      expect(sentCount()).toBe(1)
    })

    it('restrição temporária da conta (reachout timelock) → pausadas', async () => {
      await startOpen()
      await autoOn()
      await emit('connection.update', { reachoutTimeLock: { isActive: true, enforcementType: 'DEFAULT' } })
      expect(brake()).toMatchObject({ code: 'account_restricted' })
      await deliver([campanha(C1, {}, AUTO)])
      await drain(10 * MIN)
      expect(sentCount()).toBe(0)
      expect((await view(C1))!.auto).toMatchObject({ state: 'scheduled', wait: 'brake' })
    })

    it('conexão substituída (440) logo depois de um envio automático → pausadas', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO)])
      await drain(2 * MIN)
      expect(sentTo()).toEqual([ANA])
      await emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 440 } } } })
      expect(brake()).toMatchObject({ code: 'replaced' })
      expect(await service.copilotoSave({ releaseCampaignBrake: true })).toMatchObject({ ok: true })
      expect(brake()).toBeNull()
    })

    it('desconexão sem envio automático recente não aciona; 403 (conta restrita) aciona', async () => {
      await startOpen()
      await autoOn()
      await emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 440 } } } })
      expect(brake()).toBeNull()
      await service.manualReconnect()
      await drain(10_000)
      await emit('connection.update', { connection: 'open' })
      await emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 403 } } } })
      expect(brake()).toMatchObject({ code: 'restricted' })
    })

    it('duas falhas seguidas de envios automáticos → pausadas (uma só não)', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO), campanha(C3, duda, AUTO)])
      last().sendFails = true
      await drain(3 * MIN)
      expect(sentTo()).toEqual([ANA])
      expect(brake()).toBeNull()
      await drain(5 * MIN)
      expect(sentTo()).toEqual([ANA, BIA])
      expect(brake()).toMatchObject({ code: 'falhas_seguidas' })
      last().sendFails = false
      await jump(30 * MIN)
      expect(sentCount()).toBe(2)
      // nenhuma das desconhecidas volta a sair sozinha
      expect(camp(C1).status).toBe('sending')
      expect(camp(C2).status).toBe('sending')
    })

    it('com a opção desligada, um sinal não aciona o freio (nada a pausar)', async () => {
      await startOpen()
      await emit('connection.update', { reachoutTimeLock: { isActive: true } })
      expect(brake()).toBeNull()
      expect((await service.getState()).campaignBrake).toBeNull()
    })
  })

  describe('conferência antes de cada envio', () => {
    it('parada pela equipe na consulta nova logo antes do envio: não sai', async () => {
      await startOpen()
      await autoOn()
      const after = clock.now() + 20 * MIN
      await deliver([campanha(C1, {}, { ...AUTO, send_after: new Date(after).toISOString() })])
      // a busca de sempre só bem depois: quem pega a parada é a consulta antes do envio
      ;(service.copiloto as any).followupPollAt = Number.MAX_SAFE_INTEGER
      stopped = [C1]
      pending = []
      const before = pollCalls
      clock.advance(after - clock.now())
      await drain(2 * MIN)
      expect(pollCalls).toBeGreaterThan(before)
      expect(sentCount()).toBe(0)
      expect(camp(C1).status).toBe('cancelled')
      expect(repo.sends.listForJid(ANA)).toHaveLength(0)
    })

    it('consulta sem resposta: nada sai, sem gastar vaga do limitador; espera 5 → 10 min; volta quando responde', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO)])
      pollDown = true
      ;(service.copiloto as any).followupPollAt = Number.MAX_SAFE_INTEGER
      await drain(MIN)
      expect(sentCount()).toBe(0)
      expect(repo.sends.listForJid(ANA)).toHaveLength(0)
      expect(Number(repo.getSetting(CAMPAIGN_AUTO_KEYS.pollFailures))).toBe(1)
      expect((await view(C1))!.auto).toMatchObject({ wait: 'copiloto' })
      const calls = pollCalls
      await drain(4 * MIN)
      expect(pollCalls).toBe(calls)
      await drain(2 * MIN)
      expect(Number(repo.getSetting(CAMPAIGN_AUTO_KEYS.pollFailures))).toBe(2)
      pollDown = false
      await drain(9 * MIN)
      expect(sentTo()).toEqual([ANA])
      expect(Number(repo.getSetting(CAMPAIGN_AUTO_KEYS.pollFailures))).toBe(0)
    })
  })

  describe('opção desligada, integração desligada e vínculo novo', () => {
    it('desligar a opção com o envio automático saindo: nunca sai; a campanha volta ao cartão', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO)])
      await untilSending()
      const sendId = camp(C1).sendId!
      expect(['queued', 'typing']).toContain(repo.sends.get(sendId)!.status)
      expect(await service.copilotoSave({ autoCampaigns: false })).toMatchObject({ ok: true })
      await drain(3 * MIN)
      expect(sentCount()).toBe(0)
      expect(['canceled', 'expired']).toContain(repo.sends.get(sendId)!.status)
      expect(camp(C1)).toMatchObject({ status: 'waiting', autoSent: false })
      expect((await view(C1))!.auto).toBeNull()
    })

    it('desligar a integração com o envio automático na fila: nunca sai', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO)])
      await untilSending()
      expect(await service.copilotoSave({ enabled: false })).toMatchObject({ ok: true })
      await drain(3 * MIN)
      expect(sentCount()).toBe(0)
    })

    it('depois de vincular de novo (QR): as campanhas das próximas 24 h e as que já esperavam ficam para a confirmação', async () => {
      await startOpen()
      await autoOn()
      const after = clock.now() + 30 * MIN
      await deliver([campanha(C1, {}, { ...AUTO, send_after: new Date(after).toISOString() })])
      expect((await view(C1))!.auto).not.toBeNull()
      ;(service as any).wa.emit('paired')
      expect((await view(C1))!.auto).toBeNull()
      pending = [campanha(C1, {}, AUTO), campanha(C2, bia, AUTO)]
      await poll()
      await jump(60 * MIN)
      expect(sentCount()).toBe(0)
      expect((await view(C2))!.auto).toBeNull()
      // depois das 24 h, a recebida sai sozinha
      clock.advance(DAY)
      pending = [campanha(C1, {}, AUTO), campanha(C2, bia, AUTO), campanha(C3, duda, AUTO)]
      await poll()
      await drain(3 * MIN)
      expect(sentTo()).toEqual([DUDA])
    })
  })

  describe('ao ligar a opção: as campanhas que já esperavam ("Sim" / "Só as novas")', () => {
    /** C1 (ANA) não tocada; C2 (BIA) confirmada e cancelada pelo mentor (tocada); C3 (DUDA) recusada; todas "auto" */
    async function waitingBeforeToggle(): Promise<void> {
      await startOpen()
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, AUTO), campanha(C3, duda, AUTO)])
      expect(await service.campaignAction(C2, { kind: 'send', text: INVITE })).toMatchObject({ ok: true })
      expect(await service.campaignAction(C2, { kind: 'cancel_send' })).toMatchObject({ ok: true })
      expect(await service.campaignAction(C3, { kind: 'decline' })).toMatchObject({ ok: true })
      await drain(10_000)
      expect(sentCount()).toBe(0)
      expect((await service.copilotoStatus()).campaignsAdoptable).toBe(1)
    }

    it('"Sim": a não tocada entra no envio automático (mesmas travas); a tocada e a recusada não', async () => {
      await waitingBeforeToggle()
      expect(await service.copilotoSave({ autoCampaigns: true, adoptWaitingCampaigns: true })).toMatchObject({ ok: true, status: { autoCampaigns: true, campaignsAdoptable: 0 } })
      expect(camp(C1).autoAdoptedAt).toBe(clock.now())
      expect((await view(C1))!.auto).toMatchObject({ state: 'scheduled' })
      expect((await view(C2))!.auto).toBeNull()
      // a confirmada e cancelada de C2 já foi para a fila: o ritmo de 5 min conta dela
      await drain(6 * MIN)
      expect(sentTo()).toEqual([ANA])
      await jump(30 * MIN)
      expect(sentCount()).toBe(1)
      expect(camp(C2).status).toBe('waiting')
      await echo()
      await sync()
      expect(reportsOf(C1)).toEqual([{ id: C1, status: 'sent', final_text: INVITE, sent_at: expect.any(String), reason: null }])
    })

    it('"Só as novas": as que já esperavam continuam no cartão', async () => {
      await waitingBeforeToggle()
      await autoOn()
      expect(camp(C1).autoAdoptedAt).toBeNull()
      expect((await view(C1))!.auto).toBeNull()
      await jump(30 * MIN)
      expect(sentCount()).toBe(0)
    })

    it('a adoção respeita a espera de 24 h depois de vincular de novo; desligar e ligar sem "Sim" devolve ao cartão', async () => {
      await startOpen()
      const after = clock.now() + 30 * MIN
      await deliver([campanha(C1, {}, { ...AUTO, send_after: new Date(after).toISOString() })])
      await service.copilotoSave({ autoCampaigns: true, adoptWaitingCampaigns: true })
      expect((await view(C1))!.auto).not.toBeNull()
      // desligar e ligar de novo sem "Sim": volta ao cartão
      await service.copilotoSave({ autoCampaigns: false })
      clock.advance(1_000)
      await autoOn()
      expect((await view(C1))!.auto).toBeNull()
      await service.copilotoSave({ autoCampaigns: false })
      // durante a espera depois de vincular de novo, não há o que adotar (o diálogo não aparece)
      ;(service as any).wa.emit('paired')
      expect((await service.copilotoStatus()).campaignsAdoptable).toBe(0)
      await service.copilotoSave({ autoCampaigns: true, adoptWaitingCampaigns: true })
      expect((await view(C1))!.auto).toBeNull()
      await jump(60 * MIN)
      expect(sentCount()).toBe(0)
    })
  })

  it('"Não enviar" na linha da campanha → declined recusado_pelo_mentor; nada sai', async () => {
    await startOpen()
    await autoOn()
    const after = clock.now() + 30 * MIN
    await deliver([campanha(C1, {}, { ...AUTO, send_after: new Date(after).toISOString() })])
    expect((await view(C1))!.auto).toMatchObject({ state: 'scheduled', at: after, canCancel: true })
    expect(await service.campaignAction(C1, { kind: 'decline' })).toMatchObject({ ok: true, campaign: { status: 'declined', auto: null } })
    await sync()
    expect(reportsOf(C1)).toEqual([{ id: C1, status: 'declined', final_text: null, sent_at: null, reason: 'recusado_pelo_mentor' }])
    await jump(60 * MIN)
    expect(sentCount()).toBe(0)
  })

  describe('v0.15.1 (Adendo v2.3): janela de envio da campanha', () => {
    const WIN = (o: Record<string, unknown> = {}) => ({ days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', max_per_day: 10, timezone: 'America/Sao_Paulo', ...o })
    const inCamp = (id: string, win: Record<string, unknown>, g: Record<string, unknown> = {}, o: Record<string, unknown> = {}) =>
      campanha(id, o, { campaign_id: 'camp-x', send_window: win, ...g })
    const spDay = (t: number) => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })

    it('entregue de novo com a janela: o cartão, a adotada e a confirmada na fila são atualizados (horário refeito)', async () => {
      await startOpen()
      // C2: confirmada pelo mentor, na fila para daqui a 2 h (send_after)
      const later = { send_after: new Date(clock.now() + 120 * MIN).toISOString() }
      await deliver([campanha(C1, {}, AUTO), campanha(C2, bia, later), campanha(C3, duda, AUTO)])
      expect(await service.campaignAction(C2, { kind: 'send', text: INVITE })).toMatchObject({ ok: true, campaign: { status: 'approved' } })
      expect(await service.copilotoSave({ autoCampaigns: true, adoptWaitingCampaigns: true })).toMatchObject({ ok: true })
      expect(camp(C1)).toMatchObject({ campaignId: null, sendWindow: null, autoAdoptedAt: expect.any(Number) })
      // o Copiloto passa a mandar a janela (só terça) em todos os itens que devolve, inclusive os já entregues
      const tue = WIN({ days: [2], max_per_day: 2 })
      pending = [inCamp(C1, tue, AUTO), inCamp(C2, tue, later, bia), inCamp(C3, tue, AUTO, duda)]
      await poll()
      for (const id of [C1, C2, C3]) expect(camp(id), id).toMatchObject({ campaignId: 'camp-x', sendWindow: { days: [2], startMin: 540, endMin: 1080, maxPerDay: 2 } })
      expect(camp(C2)).toMatchObject({ status: 'approved', plannedAt: local(25, 9, 1) })
      expect(diag.some(([k, d]) => k === 'copiloto_campaigns' && d.includes('janela_atualizada=3'))).toBe(true)
      await drain(3 * MIN)
      // segunda: nada sai; o limite de 2 por dia vale com a confirmada: C1 na terça depois do espaçamento (270 min) e
      // C3 na terça seguinte (só terça está na janela)
      expect(sentCount()).toBe(0)
      expect((await view(C1))!.auto!.at).toBe(local(25, 9, 1) + 270 * MIN)
      expect(spDay((await view(C3))!.auto!.at!)).toBe('2025-12-02')
      expect((await view(C1))!.limit).toEqual({ today: 0, max: 2 })
      // a mesma janela de novo: nada muda (sem refazer horários a cada busca)
      const before = [camp(C1).autoAt, camp(C2).plannedAt, camp(C3).autoAt]
      await poll()
      expect([camp(C1).autoAt, camp(C2).plannedAt, camp(C3).autoAt]).toEqual(before)
      // status das Configurações: o próximo envio marcado (terça)
      expect((await service.copilotoStatus()).campaigns).toEqual({ queued: 3, nextAt: local(25, 9, 1) })
    })

    it('um envio já na fila nunca é desfeito pela janela nova (a atualização fica para depois)', async () => {
      await startOpen()
      await autoOn()
      await deliver([campanha(C1, {}, AUTO)])
      await untilSending()
      pending = [inCamp(C1, WIN({ days: [2] }), AUTO)]
      await poll()
      expect(camp(C1)).toMatchObject({ status: 'sending', campaignId: null, sendWindow: null })
      await drain(90_000)
      await echo()
      expect(camp(C1).status).toBe('sent')
      expect(sentTo()).toEqual([ANA])
    })

    it('janela inválida ou com outro fuso: o item vale com o ritmo da v0.15.0 (e a contagem vai ao registro)', async () => {
      await startOpen()
      await autoOn()
      await deliver([inCamp(C1, WIN({ start: '18:00', end: '09:00' }), AUTO), inCamp(C2, WIN({ timezone: 'Europe/Lisbon' }), AUTO, bia)])
      expect(camp(C1)).toMatchObject({ status: 'waiting', sendWindow: null, campaignId: 'camp-x' })
      expect(camp(C2)).toMatchObject({ status: 'waiting', sendWindow: null })
      expect(diag.some(([k, d]) => k === 'copiloto_campaigns' && d.includes('janela_ignorada=1 fuso_diferente=1'))).toBe(true)
      await drain(3 * MIN)
      expect(sentTo()).toEqual([ANA])
    })

    it('"Enviar" no cartão respeita a janela, o limite e o espaçamento da campanha (somando manuais e automáticas)', async () => {
      await startOpen()
      await autoOn()
      // 09–18, 2 por dia: 270 min entre os envios da campanha
      const w = WIN({ max_per_day: 2 })
      await deliver([inCamp(C1, w), inCamp(C2, w, AUTO, bia), inCamp(C3, w, AUTO, duda)])
      const t0 = clock.now()
      expect(await service.campaignAction(C1, { kind: 'send', text: INVITE })).toMatchObject({ ok: true, campaign: { status: 'approved', plannedAt: t0 } })
      await drain(2 * MIN)
      expect(sentTo()).toEqual([ANA])
      expect((await view(C2))!.auto!.at).toBe(t0 + 270 * MIN)
      // o limite de hoje (1 manual + 1 automática reservada) acabou: a terceira na terça
      expect((await view(C3))!.auto!.at).toBe(local(25, 9, 1))
      expect((await view(C3))!.limit).toEqual({ today: 1, max: 2 })
      clock.advance(t0 + 270 * MIN - clock.now())
      await drain(90_000)
      expect(sentTo()).toEqual([ANA, BIA])
      expect((await view(C3))!.limit).toEqual({ today: 2, max: 2 })
      await jump(60 * MIN)
      expect(sentCount()).toBe(2)
      clock.advance(local(25, 9, 1) - clock.now())
      await drain(90_000)
      expect(sentTo()).toEqual([ANA, BIA, DUDA])
    })

    it('"Enviar" com o limite do dia cheio: sai no próximo dia da janela ("sai 25/11 às 09:01")', async () => {
      await startOpen()
      const w = WIN({ max_per_day: 1 })
      await deliver([inCamp(C1, w), inCamp(C2, w, {}, bia)])
      expect(await service.campaignAction(C1, { kind: 'send', text: INVITE })).toMatchObject({ ok: true })
      const r = await service.campaignAction(C2, { kind: 'send', text: INVITE })
      expect(r).toMatchObject({ ok: true, campaign: { status: 'approved', plannedAt: local(25, 9, 1) } })
      const { campaignAtText } = await import('../../../src/renderer/src/components/Followups')
      expect(campaignAtText(local(25, 9, 1), clock.now())).toBe('25/11 às 09:01')
      await drain(3 * MIN)
      expect(sentTo()).toEqual([ANA])
    })

    it('"Sim" ao ligar com 35 esperando (09–18 seg–sex, 10 por dia): 10 por dia, ~54 min entre eles, nunca em rajada', async () => {
      // terça 07:00; a opção ligada e desligada antes (as 35 chegaram com ela desligada: cartões)
      clock.advance(local(25, 7, 0) - clock.now())
      const phones = Array.from({ length: 35 }, (_, i) => `55479222${String(i).padStart(5, '0')}`)
      const jids = phones.map((p) => `${p}@s.whatsapp.net`)
      await service.start()
      await emit('connection.update', { connection: 'open' })
      const old = clock.now() - 60 * DAY
      await emit('messaging-history.set', { chats: [], contacts: [], messages: jids.map((jid, i) => dmsg({ id: `h${i}`, jid, ts: old + i, text: 'Obrigado!' })) })
      await drain(70_000)
      const ids = phones.map((_, i) => `66666666-6666-4666-8666-${String(i).padStart(12, '0')}`)
      const items = ids.map((id, i) => inCamp(id, WIN(), AUTO, { target: { kind: 'individual', phone_hashes: hashes(phones[i]) } }))
      await deliver(items)
      expect(ids.every((id) => camp(id).status === 'waiting')).toBe(true)
      await autoOn()
      await service.copilotoSave({ autoCampaigns: false })
      clock.advance(1_000)
      expect((await service.copilotoStatus()).campaignsAdoptable).toBe(35)
      expect(await service.copilotoSave({ autoCampaigns: true, adoptWaitingCampaigns: true })).toMatchObject({ ok: true })
      await drain(10_000)
      const at = ids.map((id) => camp(id).autoAt!).sort((a, b) => a - b)
      expect(at.every((t) => t !== null)).toBe(true)
      const byDay: Record<string, number[]> = {}
      for (const t of at) (byDay[spDay(t)] ??= []).push(t)
      expect(Object.fromEntries(Object.entries(byDay).map(([d, ts]) => [d, ts.length]))).toEqual({ '2025-11-25': 10, '2025-11-26': 10, '2025-11-27': 10, '2025-11-28': 5 })
      for (const ts of Object.values(byDay)) {
        for (let i = 1; i < ts.length; i++) expect(ts[i] - ts[i - 1]).toBeGreaterThanOrEqual(54 * MIN)
        expect(ts[0]).toBeGreaterThanOrEqual(new Date(`${spDay(ts[0])}T09:00:00-03:00`).getTime())
        expect(ts[ts.length - 1]).toBeLessThan(new Date(`${spDay(ts[0])}T18:00:00-03:00`).getTime())
      }
      const status = await service.copilotoStatus()
      expect(status.campaigns).toEqual({ queued: 35, nextAt: at[0] })
      // antes das 09:00 nada sai; depois, um por horário marcado (nunca dois no mesmo intervalo)
      clock.advance(local(25, 8, 59) - clock.now())
      await drain(30_000)
      expect(sentCount()).toBe(0)
      for (let i = 0; i < 10; i++) {
        clock.advance(Math.max(0, byDay['2025-11-25'][i] - clock.now()))
        await drain(90_000)
        expect(sentCount()).toBe(i + 1)
        await jump(30 * MIN)
        expect(sentCount()).toBe(i + 1)
      }
      // o resto do dia: nada mais (o limite da campanha acabou)
      clock.advance(local(25, 21, 0) - clock.now())
      await drain(60_000)
      expect(sentCount()).toBe(10)
      const started = jids.flatMap((j) => repo.sends.listForJid(j).map((s) => s.startedAt!)).sort((a, b) => a - b)
      for (let i = 1; i < started.length; i++) expect(started[i] - started[i - 1]).toBeGreaterThanOrEqual(54 * MIN)
      // quarta: o próximo sai no primeiro horário marcado
      clock.advance(byDay['2025-11-26'][0] - clock.now())
      await drain(90_000)
      expect(sentCount()).toBe(11)
    }, 60_000)
  })
})
