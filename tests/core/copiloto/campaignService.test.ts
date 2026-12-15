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

/**
 * v0.14.0 (Adendo v2.2): campanha no privado no serviço, com o WhatsApp falso, relógio falso (fuso de Brasília), IA
 * falsa e o Copiloto falso. Números e textos fictícios.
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
const fetchMock = vi.fn(async (_u: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}'))
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: [rosterHash(ANA_PHONE)] }), { status: 200 })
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
  constructor(public config: any) {
    for (const name of WRITE_METHODS) {
      this.spies[name] = vi.fn(async () => {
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

describe('campanha no privado no serviço (v0.14.0, Adendo v2.2)', () => {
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
    outcomeReply = () => ({ resultado: 'topou', resumo: 'Aceitou marcar a reunião.' })
    outcomeCalls = []
    convoCalls = 0
    service = make()
  })

  afterEach(async () => {
    await service.stop()
    for (const s of sockets) for (const k of WRITE_METHODS.slice(3)) expect(s.spies[k], k).not.toHaveBeenCalled()
    // registro: nunca o texto das mensagens nem o número
    for (const [k, d] of diag) if (k.startsWith('send_') || k.startsWith('copiloto')) expect(d).not.toMatch(/5547999998888|554799998888|Tudo bem|novidades/i)
    vi.useRealTimers()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('acha a conversa individual pelas duas formas do 9º dígito; o cartão espera o mentor (nada sai sozinho)', async () => {
    await startOpen()
    await deliver([campanha()])
    expect(camp()).toMatchObject({ jid: ANA, status: 'waiting', text: INVITE })
    const v = await view()
    expect(v).toMatchObject({ status: 'waiting', author: 'Equipe', text: INVITE, plannedAt: null })
    // um dia inteiro depois, nada saiu
    await jump(DAY)
    expect(sentCount()).toBe(0)
    expect(camp().status).toBe('waiting')
    // a mesma campanha de novo na fila não duplica
    await poll()
    expect((await service.listCampaigns()).filter((c) => c.id === C1)).toHaveLength(1)
    expect((await service.copilotoStatus()).campaigns).toEqual({ queued: 1, nextAt: null })
  })

  it('sem a regra dos 30 dias (conversa parada há 90 dias): "Enviar" com o texto editado sai uma vez; relata sent com final_text; a avulsa comum continua barrada', async () => {
    await startOpen()
    await deliver([campanha()])
    const edited = `${INVITE} Abraço!`
    await sendAndEcho(C1, edited)
    expect(sentCount()).toBe(1)
    const [row] = repo.sends.listForJid(ANA)
    expect(row).toMatchObject({ kind: 'avulsa', auto: false, forced: false, quotedId: null, replyId: null, text: edited })
    expect(last().spies.sendMessage).toHaveBeenCalledWith(ANA, { text: edited }, { messageId: row.msgIds[0] })
    expect(last().spies.sendPresenceUpdate).toHaveBeenCalledWith('composing', ANA)
    expect(camp()).toMatchObject({ status: 'sent', finalText: edited })
    await sync()
    expect(reportsOf()).toEqual([{ id: C1, status: 'sent', final_text: edited, sent_at: expect.any(String), reason: null }])
    // nunca duas vezes
    expect(await service.campaignAction(C1, { kind: 'send', text: edited })).toMatchObject({ ok: false })
    await drain(10 * MIN)
    expect(sentCount()).toBe(1)
    // a regra dos 30 dias continua valendo fora da campanha
    expect(await service.prepareSend({ jid: ANA, text: 'Oi', kind: 'avulsa' })).toMatchObject({ ok: false, code: 'no_recent_contact' })
    // nem a IA escreveu resposta
    expect(convoCalls).toBe(0)
  })

  it('sem conversa neste computador → failed conversa_nao_encontrada; conversa sem nenhuma mensagem → failed sem_historico (nunca começa conversa)', async () => {
    await startOpen()
    await deliver([campanha(C1, { target: { kind: 'individual', phone_hashes: hashes('5547911119999') } }), campanha(C2, { target: { kind: 'individual', phone_hashes: hashes(EVA_PHONE) } })])
    expect(camp(C1)).toMatchObject({ status: 'failed', reason: 'conversa_nao_encontrada', jid: null })
    expect(camp(C2)).toMatchObject({ status: 'failed', reason: 'sem_historico' })
    await sync()
    expect(updates).toEqual(
      expect.arrayContaining([
        { id: C1, status: 'failed', final_text: null, sent_at: null, reason: 'conversa_nao_encontrada' },
        { id: C2, status: 'failed', final_text: null, sent_at: null, reason: 'sem_historico' }
      ])
    )
    await drain(5 * MIN)
    expect(sentCount()).toBe(0)
  })

  it('nunca antes do send_after: o cartão mostra "pendente até"; "Enviar" põe na fila para o send_after', async () => {
    await startOpen()
    const after = clock.now() + 2 * 3_600_000
    await deliver([campanha(C1, {}, { send_after: new Date(after).toISOString() })])
    expect((await view())!.sendAfter).toBe(after)
    const r = await service.campaignAction(C1, { kind: 'send', text: INVITE })
    expect(r).toMatchObject({ ok: true, campaign: { status: 'approved', plannedAt: after } })
    expect((await service.copilotoStatus()).campaigns).toEqual({ queued: 1, nextAt: after })
    await jump(110 * MIN)
    expect(sentCount()).toBe(0)
    await jump(15 * MIN)
    expect(sentCount()).toBe(1)
    expect(repo.sends.listForJid(ANA)[0].startedAt!).toBeGreaterThanOrEqual(after)
  })

  it('várias confirmadas de uma vez: uma a cada 5 min (no computador todo), na ordem', async () => {
    await startOpen()
    await deliver([
      campanha(C1),
      campanha(C2, { target: { kind: 'individual', phone_hashes: hashes(BIA_PHONE) } }),
      campanha(C3, { target: { kind: 'individual', phone_hashes: hashes(DUDA_PHONE) } })
    ])
    const t0 = clock.now()
    const plans: number[] = []
    for (const id of [C1, C2, C3]) {
      const r = await service.campaignAction(id, { kind: 'send', text: INVITE })
      if (!r.ok) throw new Error(r.message)
      plans.push(r.campaign.plannedAt!)
    }
    // rng = 0: agora, +5 min, +10 min
    expect(plans.map((t) => t - t0)).toEqual([0, 5 * MIN, 10 * MIN])
    await drain(4 * MIN)
    expect(sentCount()).toBe(1)
    await drain(5 * MIN)
    expect(sentCount()).toBe(2)
    await drain(5 * MIN)
    expect(sentTo()).toEqual([ANA, BIA, DUDA])
    const started = [ANA, BIA, DUDA].map((j) => repo.sends.listForJid(j)[0].startedAt!)
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(5 * MIN)
    expect(started[2] - started[1]).toBeGreaterThanOrEqual(5 * MIN)
  })

  it('só das 08:00 às 20:00 de Brasília (independente do horário de envio do app): 19:58 sai; a seguinte fica para amanhã 08:01', async () => {
    clock.advance(local(24, 19, 40) - clock.now())
    await startOpen()
    await deliver([campanha(C1), campanha(C2, { target: { kind: 'individual', phone_hashes: hashes(BIA_PHONE) } })])
    clock.advance(local(24, 19, 58) - clock.now()) // fora do horário do app (09:00–18:00), dentro da janela
    const a = await service.campaignAction(C1, { kind: 'send', text: INVITE })
    const b = await service.campaignAction(C2, { kind: 'send', text: INVITE })
    expect(a).toMatchObject({ ok: true })
    // 19:58+5 min passa das 20:00: o dia seguinte às 08:00 + 1 min (rng = 0)
    expect(b).toMatchObject({ ok: true, campaign: { plannedAt: local(25, 8, 1) } })
    await drain(2 * MIN)
    expect(sentTo()).toEqual([ANA])
    await jump(6 * 3_600_000)
    expect(sentCount()).toBe(1)
    clock.advance(local(25, 8, 1) - clock.now())
    await drain(90_000)
    expect(sentTo()).toEqual([ANA, BIA])
    // o horário de envio do app (a partir das 09:00) não segurou a campanha
    expect(repo.sends.listForJid(BIA)[0].startedAt!).toBeLessThan(local(25, 9))
  })

  it('a janela fecha com a confirmada esperando (WhatsApp ocupado): fica para o dia seguinte', async () => {
    clock.advance(local(24, 19, 40) - clock.now())
    await startOpen()
    await deliver([campanha()])
    clock.advance(local(24, 19, 59) - clock.now())
    // a conexão cai: espera
    await emit('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } })
    await service.campaignAction(C1, { kind: 'send', text: INVITE })
    await drain(2 * MIN)
    expect(sentCount()).toBe(0)
    expect((await view())!.plannedAt).toBe(local(25, 8, 1))
  })

  it('"Recusar" → declined recusado_pelo_mentor; nada sai', async () => {
    await startOpen()
    await deliver([campanha()])
    expect(await service.campaignAction(C1, { kind: 'decline' })).toMatchObject({ ok: true, campaign: { status: 'declined' } })
    await sync()
    expect(reportsOf()).toEqual([{ id: C1, status: 'declined', final_text: null, sent_at: null, reason: 'recusado_pelo_mentor' }])
    await drain(5 * MIN)
    expect(sentCount()).toBe(0)
  })

  it('stopped pela equipe: o cartão (esperando ou confirmado) fecha e nada sai', async () => {
    await startOpen()
    const after = clock.now() + 30 * MIN
    await deliver([campanha(C1), campanha(C2, { target: { kind: 'individual', phone_hashes: hashes(BIA_PHONE) } }, { send_after: new Date(after).toISOString() })])
    await service.campaignAction(C2, { kind: 'send', text: INVITE })
    expect(camp(C2).status).toBe('approved')
    pending = []
    stopped = [C1, C2]
    await poll()
    expect(camp(C1).status).toBe('cancelled')
    expect(camp(C2).status).toBe('cancelled')
    expect((await service.listCampaigns()).map((c) => c.id)).toEqual([])
    await jump(40 * MIN)
    expect(sentCount()).toBe(0)
    expect(updates).toEqual([])
  })

  it('resposta: outcome e resumo pela IA; cada resposta nova relata de novo; a IA nunca escreve resposta', async () => {
    await startOpen()
    await deliver([campanha()])
    await sendAndEcho()
    // a resposta: 1 min de silêncio antes de resumir
    const r1 = clock.now()
    await emit('messages.upsert', { messages: [dmsg({ id: 'r1', ts: r1, text: 'Oi! Pode ser sim, quinta à tarde.' })] })
    await drain(20_000)
    expect(outcomeCalls).toHaveLength(0)
    await drain(60_000)
    expect(outcomeCalls).toHaveLength(1)
    expect(outcomeCalls[0]).toContain('quinta à tarde')
    expect(camp()).toMatchObject({ status: 'responded', outcome: 'accepted', summary: 'Aceitou marcar a reunião.', repliedAt: r1 })
    expect(await view()).toMatchObject({ status: 'responded', outcome: 'accepted' })
    await sync()
    expect(reportsOf()).toContainEqual({ id: C1, status: 'responded', final_text: null, sent_at: null, reason: null, replied_at: new Date(r1).toISOString(), summary: 'Aceitou marcar a reunião.', outcome: 'accepted' })
    // outra resposta: outro relatório
    outcomeReply = () => ({ resultado: 'incerto', resumo: 'Perguntou se pode ser online.' })
    const r2 = clock.now()
    await emit('messages.upsert', { messages: [dmsg({ id: 'r2', ts: r2, text: 'Pode ser online?' })] })
    await drain(90_000)
    expect(outcomeCalls).toHaveLength(2)
    await sync()
    const responded = reportsOf().filter((u) => u.status === 'responded')
    expect(responded).toHaveLength(2)
    expect(responded[1]).toMatchObject({ replied_at: new Date(r2).toISOString(), outcome: 'unclear', summary: 'Perguntou se pode ser online.' })
    // nada saiu além do convite; a IA da conversa nunca foi chamada
    await drain(10 * MIN)
    expect(sentCount()).toBe(1)
    expect(convoCalls).toBe(0)
    // depois de responder, nunca vira no_reply
    await jump(6 * DAY)
    await sync()
    expect(reportsOf().some((u) => u.status === 'no_reply')).toBe(false)
  })

  it('sem IA: responded com outcome "unclear" e resumo nulo (nada inventado)', async () => {
    outcomeReply = () => null
    await startOpen()
    await deliver([campanha()])
    await sendAndEcho()
    const r1 = clock.now()
    await emit('messages.upsert', { messages: [dmsg({ id: 'r1', ts: r1, text: 'Agora não dá.' })] })
    await drain(90_000)
    await sync()
    expect(reportsOf()).toContainEqual(expect.objectContaining({ status: 'responded', outcome: 'unclear', summary: null, replied_at: new Date(r1).toISOString() }))
  })

  it('sem resposta em end_day dias → no_reply', async () => {
    await startOpen()
    await deliver([campanha()])
    await sendAndEcho()
    const sentAt = camp().sentAt!
    expect((await view())!.noReplyAt).toBe(sentAt + 5 * DAY)
    await jump(4 * DAY)
    expect(camp().status).toBe('sent')
    await jump(DAY)
    expect(camp().status).toBe('no_reply')
    await sync()
    expect(reportsOf().map((u) => u.status)).toEqual(['sent', 'no_reply'])
    expect(reportsOf()[1]).toEqual({ id: C1, status: 'no_reply', final_text: null, sent_at: null, reason: null })
  })

  it('tetos do WhatsApp: com o teto por hora cheio a campanha espera na fila e sai quando ele libera; o envio conta no teto', async () => {
    await startOpen()
    await deliver([campanha()])
    for (let i = 0; i < 40; i++) service.limiters.wa_send.record()
    const entries = () => (service.limiters.wa_send as any).entries.length as number
    const free = service.limiters.wa_send.nextAllowedAt(clock.now())
    expect(free).toBeGreaterThan(clock.now() + 30 * MIN)
    await service.campaignAction(C1, { kind: 'send', text: INVITE })
    await drain(10 * MIN)
    expect(sentCount()).toBe(0)
    expect(camp().status).toBe('approved')
    clock.advance(free - clock.now())
    await drain(2 * MIN)
    expect(sentCount()).toBe(1)
    // o envio da campanha entrou no limitador (conta nos tetos por hora e por dia)
    expect(entries()).toBe(41)
  })

  it('"Cancelar envio" devolve a confirmada ao cartão; o relatório cancelled do Copiloto fecha', async () => {
    await startOpen()
    await deliver([campanha(C1, {}, { send_after: new Date(clock.now() + 30 * MIN).toISOString() })])
    await service.campaignAction(C1, { kind: 'send', text: INVITE })
    expect(await service.campaignAction(C1, { kind: 'cancel_send' })).toMatchObject({ ok: true, campaign: { status: 'waiting', plannedAt: null } })
    updateResult = () => 'cancelled'
    await service.campaignAction(C1, { kind: 'decline' })
    await sync()
    expect(camp().status).toBe('declined')
  })

  it('estado desconhecido nunca é reenviado (nem conta como enviada)', async () => {
    await startOpen()
    await deliver([campanha()])
    last().sendFails = true
    await service.campaignAction(C1, { kind: 'send', text: INVITE })
    await drain(90_000)
    expect(sentCount()).toBe(1)
    expect(repo.sends.listForJid(ANA)[0].status).toBe('unknown')
    expect(await view()).toMatchObject({ status: 'sending', unknown: true })
    await jump(30 * MIN)
    expect(sentCount()).toBe(1)
    expect(await service.campaignAction(C1, { kind: 'send', text: INVITE })).toMatchObject({ ok: false })
    await sync()
    expect(reportsOf()).toEqual([])
  })
})
