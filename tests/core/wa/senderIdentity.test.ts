import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeClock } from '../../../src/core/clock'
import { openDb } from '../../../src/core/db/db'
import { Repo } from '../../../src/core/db/repo'
import { JobQueue, type JobType } from '../../../src/core/queue/queue'
import { LIMITS, RateLimiter } from '../../../src/core/queue/limiter'
import { WhatsAppClient } from '../../../src/core/wa/client'
import { useAtomicAuthState } from '../../../src/core/wa/authState'
import { EventBuilder } from '../../../src/core/copiloto/events'
import { messageEventId, rosterHash } from '../../../src/core/copiloto/identity'
import { COPILOTO_KEYS, COPILOTO_LIMITS, CopilotoSync } from '../../../src/core/copiloto/sync'
import { memberHashes } from '../../../src/core/copiloto/membership'
import { senderRepairLine } from '../../../src/shared/copiloto'

/**
 * v0.11.2: o sintoma do campo. Depois de vincular de novo (QR), as mensagens dos grupos dos mentorados iam ao Copiloto
 * com `sender.phone` e `sender.name` vazios, enquanto a conferência dos grupos achava os mentorados pelos participantes.
 *
 * Causa: no histórico (WebMessageInfo cru do rc14) o remetente de uma mensagem de grupo vem no `participant` do TOPO da
 * mensagem, com a chave sem `participant` (e às vezes como `@hosted.lid`). O SagaZap só lia `key.participant`: a
 * mensagem ficava guardada sem remetente nenhum (`sender_jid` NULL), e nenhum par @lid → telefone aprendido depois (da
 * consulta dos grupos, dos contatos) tinha a que se ligar. Números e nomes fictícios.
 */
const DAY = 86_400_000
const NOW = 1_764_000_000_000
const OWN = '5547900000000:3@s.whatsapp.net'
const OWN_LID = '777000:3@lid'
const G1 = '120363025555555555@g.us'
const G2 = '120363026666666666@g.us'
const MENTEE_PHONE = '5547911110001'
const MENTEE = `${MENTEE_PHONE}@s.whatsapp.net`
const MENTEE_LID = '111000111000111@lid'
const OTHER_PHONE = '5511922220002'
const OTHER = `${OTHER_PHONE}@s.whatsapp.net`
const OTHER_LID = '222000222000222@lid'
const WEBHOOK = 'https://exemplo.supabase.co/functions/v1/sagazap-webhook'
const fakeCipher = {
  isAvailable: () => true,
  encrypt: (s: string) => Buffer.from(`enc:${s}`),
  decrypt: (b: Buffer) => b.toString().slice(4)
}

class FakeSocket {
  ev = new EventEmitter()
  end = vi.fn()
  signalRepository = { lidMapping: { getPNForLID: vi.fn(async (_lid: string) => null as string | null) } }
  groupFetchAllParticipating = vi.fn(async () => ({}) as Record<string, unknown>)
  groupMetadata = vi.fn(async (_jid: string) => null)
  constructor(public config: any) {}
}

/** Uma mensagem de grupo como o histórico do rc14 entrega: o remetente só no topo, sem pushName nem participantAlt. */
const historyMsg = (group: string, id: string, top: string, ts: number, text = 'pergunta do grupo') => ({
  key: { remoteJid: group, fromMe: false, id },
  participant: top,
  messageTimestamp: Math.floor(ts / 1000),
  message: { conversation: text }
})

describe('v0.11.2: remetente das mensagens de grupo do histórico (rc14)', () => {
  let tmp: string
  let clock: FakeClock
  let repo: Repo
  let queue: JobQueue
  let client: WhatsAppClient
  let sock: FakeSocket
  let sync: CopilotoSync
  let calls: any[]
  const emit = async (ev: string, data: unknown) => {
    sock.ev.emit(ev, data)
    await client.whenIdle()
  }
  const runQueue = async () => {
    while ((await queue.tick()) === 'ran') {
      /* roda a fila */
    }
    await client.whenIdle()
  }
  const roster = [rosterHash(MENTEE_PHONE)]
  const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? ''))
    calls.push(body)
    if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: roster }), { status: 200 })
    if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 1, followups: [] }), { status: 200 })
    if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
    if (body.action === 'group_membership') return new Response(JSON.stringify({ version: 1, status: 'ok' }), { status: 200 })
    return new Response(JSON.stringify({ results: (body.events ?? []).map((e: { id: string }) => ({ id: e.id, status: 'stored' })) }), { status: 200 })
  })
  const sent = () => calls.filter((c) => c.events).flatMap((c) => c.events)
  const lastEvent = (group: string, id: string) => sent().filter((e: any) => e.id === messageEventId(group, id)).at(-1)
  const drain = async () => {
    for (let i = 0; i < 40; i++) {
      const next = await sync.tick()
      if (next === null) return
      if (repo.copiloto.pendingCount() === 0 && repo.copiloto.dirtyCount() === 0 && i > 2) return
      clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
    }
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    tmp = mkdtempSync(join(tmpdir(), 'saga-sid-'))
    clock = new FakeClock(NOW)
    repo = new Repo(openDb(':memory:'), clock)
    calls = []
    const limiters: Partial<Record<JobType, RateLimiter>> = {
      download_audio: new RateLimiter(LIMITS.wa_media, clock, () => 0),
      transcribe: new RateLimiter(LIMITS.groq_audio, clock, () => 0),
      fetch_profile: new RateLimiter(LIMITS.wa_profile, clock, () => 0),
      send_message: new RateLimiter(LIMITS.wa_send, clock, () => 0),
      fetch_history: new RateLimiter(LIMITS.wa_history, clock, () => 0)
    }
    queue = new JobQueue(repo, clock, limiters)
    client = new WhatsAppClient({
      repo,
      queue,
      clock,
      authDir: join(tmp, 'auth'),
      backupDir: join(tmp, 'auth-backup'),
      mediaDir: join(tmp, 'media'),
      limiters: Object.values(limiters),
      rng: () => 0.5,
      fetchWaVersion: (async () => ({ version: [2, 3000, 1], isLatest: true })) as any,
      socketFactory: (cfg) => (sock = new FakeSocket(cfg)) as any,
      authStateFactory: async (dir, backupDir) => {
        const a = await useAtomicAuthState(dir, backupDir)
        a.state.creds.me = { id: OWN, name: 'Mentor', lid: OWN_LID }
        return a
      },
      download: (async () => Buffer.from('x')) as any,
      hasFreeSpace: async () => true
    })
    sync = new CopilotoSync({
      repo,
      cipher: fakeCipher as any,
      clock,
      fetchImpl: fetchMock as unknown as typeof fetch,
      pnForLid: (lid) => client.pnForLid(lid),
      waReady: () => true
    })
    // como no serviço
    client.on('membership', () => sync.membershipChanged())
    await client.start()
  })

  afterEach(async () => {
    await client.stop()
    vi.useRealTimers()
    rmSync(tmp, { recursive: true, force: true })
  })

  async function enableCopiloto(): Promise<void> {
    expect(sync.save({ url: WEBHOOK }).ok).toBe(true)
    expect(sync.generateCode().ok).toBe(true)
    expect(sync.save({ enabled: true }).ok).toBe(true)
  }

  /** Vincular por QR, histórico chegando (com os contatos do histórico), depois a consulta dos grupos pela fila. */
  async function relinkAndSync(): Promise<void> {
    await emit('connection.update', { qr: '2@abc,def,ghi' })
    await emit('connection.update', { connection: 'open' })
    await emit('messaging-history.set', {
      chats: [],
      // o nome de perfil (notify) chega pelo @lid; o de quem não é mentorado também
      contacts: [
        { id: MENTEE_LID, notify: 'Pessoa Mentorada' },
        { id: OTHER_LID, notify: 'Pessoa Visitante' }
      ],
      messages: [
        historyMsg(G1, 'g1-mentee', MENTEE_LID, NOW - DAY),
        historyMsg(G1, 'g1-other', OTHER_LID, NOW - DAY + 60_000),
        // grupo parado: a mais recente é de 40 dias atrás (a exceção "mensagem mais recente" do contrato); com dispositivo e hospedado
        historyMsg(G2, 'g2-latest', '111000111000111:7@hosted.lid', NOW - 40 * DAY)
      ]
    })
    sock.groupFetchAllParticipating.mockResolvedValue({
      [G1]: {
        id: G1,
        subject: 'Turma de exemplo',
        participants: [
          { id: MENTEE_LID, phoneNumber: MENTEE },
          { id: OTHER_LID, phoneNumber: OTHER }
        ]
      },
      // a outra forma do rc14: o id é o telefone e o @lid vem junto
      [G2]: { id: G2, subject: 'Grupo parado', participants: [{ id: MENTEE, lid: MENTEE_LID }] }
    })
    await runQueue()
    await drain()
  }

  it('re-vínculo → histórico → consulta dos grupos: o evento sai com o telefone e o nome do mentorado; de quem não é mentorado, só o nome', async () => {
    await enableCopiloto()
    await relinkAndSync()

    // o remetente do topo ficou guardado (antes: NULL)
    expect(repo.getMessage('g1-mentee')).toMatchObject({ senderJid: MENTEE_LID, senderPn: MENTEE })
    expect(repo.getMessage('g2-latest')).toMatchObject({ senderJid: MENTEE_LID, senderPn: MENTEE })

    expect(lastEvent(G1, 'g1-mentee').sender).toEqual({ phone: MENTEE_PHONE, name: 'Pessoa Mentorada', is_mentor: false })
    // privacidade: o telefone de quem não está no roster nunca sai; o nome de WhatsApp sim
    expect(lastEvent(G1, 'g1-other').sender).toEqual({ phone: null, name: 'Pessoa Visitante', is_mentor: false })
    // a exceção da mensagem mais recente de um grupo parado também
    expect(lastEvent(G2, 'g2-latest').sender).toEqual({ phone: MENTEE_PHONE, name: 'Pessoa Mentorada', is_mentor: false })

    const json = JSON.stringify(sent())
    expect(json).not.toContain('@lid')
    expect(json).not.toContain(OTHER_PHONE)
    expect(json).not.toContain('222000222000222')

    // a conferência dos grupos usa o mesmo caminho: o mentorado casa pelos dois grupos
    const pn = (l: string) => client.pnForLid(l)
    expect(memberHashes([MENTEE_LID], new Set(roster), pn).hashes).toEqual(roster)
    expect(memberHashes(['111000111000111:7@hosted.lid'], new Set(roster), pn).hashes).toEqual(roster)
  })

  it('banco da v0.11.1 (remetente NULL): o histórico entregue de novo preenche o remetente e reenvia o mesmo id com telefone e nome', async () => {
    await enableCopiloto()
    // como a v0.11.1 guardou: sem remetente
    repo.upsertContact({ jid: G1, isGroup: true })
    repo.insertMessage({ id: 'g1-mentee', jid: G1, fromMe: false, ts: NOW - DAY, kind: 'text', text: 'pergunta do grupo', mediaKeyJson: null, durationSec: null, isGroup: true, senderJid: null, senderName: null })
    repo.setGroupMembers(G1, [MENTEE_LID, MENTEE])
    await drain()
    const before = lastEvent(G1, 'g1-mentee')
    expect(before.sender).toEqual({ phone: null, name: null, is_mentor: false })
    calls = []
    await relinkAndSync()
    const after = lastEvent(G1, 'g1-mentee')
    expect(after.id).toBe(before.id)
    expect(after.sender).toEqual({ phone: MENTEE_PHONE, name: 'Pessoa Mentorada', is_mentor: false })
  })

  it('reenvio único da v0.11.2: as linhas de Configurações e o diagnóstico (só contagens)', async () => {
    await enableCopiloto()
    await relinkAndSync()
    repo.deleteSetting(COPILOTO_KEYS.senderRepairDone)
    calls = []
    await drain()
    const st = sync.status().senderRepair!
    // G1: as duas de outros; G2: a mais recente
    expect(st).toMatchObject({ messages: 3, unresolved: 0 })
    expect(senderRepairLine(st)).toBe('Remetentes dos grupos: 3 mensagens reenviadas; 0 ainda sem telefone identificado')
    const log = repo.recentEvents(50).filter((e) => e.kind === 'copiloto_senders').map((e) => e.detail)
    expect(log).toContain('remetentes dos grupos, origem do telefone: chave=0 pares=0 participantes=3 armazenamento=0 sem telefone=0 sem remetente=0')
    expect(log.join(' ')).not.toMatch(/@|5547911110001|5511922220002|Pessoa/)
  })

  it('vincular de novo (QR): a contagem do reenvio é refeita depois de o histórico chegar (10 min)', async () => {
    await enableCopiloto()
    await relinkAndSync()
    repo.setSetting(COPILOTO_KEYS.senderRepairDone, '1')
    repo.deleteSetting('copiloto.senderRepairResult')
    sync.senderRepairAfterPairing()
    await sync.tick()
    expect(sync.status().senderRepair).toBeNull()
    clock.advance(10 * 60_000)
    await drain()
    expect(sync.status().senderRepair).toMatchObject({ messages: 3, unresolved: 0 })
  })

  it('nunca número como nome: sem pushName nem nome guardado, o nome vai null', () => {
    repo.upsertContact({ jid: G1, isGroup: true })
    repo.setGroupMembers(G1, [MENTEE])
    repo.insertMessage({ id: 'x', jid: G1, fromMe: false, ts: NOW, kind: 'text', text: 'oi', mediaKeyJson: null, durationSec: null, isGroup: true, senderJid: OTHER_LID, senderName: '+55 11 92222-0002' })
    expect(repo.savePersonName(OTHER_LID, '5511922220002', 2)).toBe(false)
    const b = new EventBuilder({ repo, roster: new Set(roster), pnForLid: () => null })
    expect((b.message(repo.getMessage('x')!)!.event as any).sender).toEqual({ phone: null, name: null, is_mentor: false })
  })
})
