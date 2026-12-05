import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { COPILOTO_KEYS, COPILOTO_LIMITS, CopilotoSync, mediaUploadPath } from '../../../src/core/copiloto/sync'
import { chatKey, messageEventId } from '../../../src/core/copiloto/identity'
import { attachmentInfo } from '../../../src/core/media'
import { FOLLOWUP_LIMITS } from '../../../src/shared/copiloto'
import { ANA, ANA_PHONE, BIA, BIA_PHONE, G_ANA, G_BIA, NOW, ROSTER_PHONES, WEBHOOK, fakeCipher, rosterOf, setup } from './helpers'

/**
 * v0.16.0 (Adendo v3.0): tempo real, anexos (receber) e grupos coletivos. Números, nomes e endereços fictícios.
 */

const TEAM_PHONE = '5511966665555'
const TEAM = `${TEAM_PHONE}@s.whatsapp.net`
const STORAGE = 'https://storage.exemplo.test/upload/sign/arquivo?token=abc'

type Call = { url: string; at: number; method: string; body: any; raw: unknown; headers: Record<string, string> }
let ctx: ReturnType<typeof setup>
let sync: CopilotoSync
let calls: Call[]
let downloads: Array<{ id: string; ts: number }>
let uploadReply: (body: any) => { status: number; body?: unknown }
let putStatus: number
let mediaDir: string
let nowFn: () => number

const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const method = init?.method ?? 'GET'
  const headers = (init?.headers ?? {}) as Record<string, string>
  if (method === 'PUT') {
    calls.push({ url: String(url), at: nowFn(), method, body: null, raw: init?.body, headers })
    return new Response(null, { status: putStatus })
  }
  const body = JSON.parse(String(init?.body ?? '{}'))
  calls.push({ url: String(url), at: nowFn(), method, body, raw: init?.body, headers })
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: rosterOf(ROSTER_PHONES), team_phones: rosterOf([TEAM_PHONE, '551166665555']) }), { status: 200 })
  if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 1, followups: [] }), { status: 200 })
  if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
  if (body.action === 'group_membership') return new Response(JSON.stringify({ status: 'stored', groups: {} }), { status: 200 })
  if (body.action === 'media_upload_url') {
    const r = uploadReply(body)
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status })
  }
  return new Response(JSON.stringify({ results: body.events.map((e: { id: string }) => ({ id: e.id, status: 'stored' })) }), { status: 200 })
})

const events = () => calls.filter((c) => c.body?.events).flatMap((c) => c.body.events)
const lastEvent = (jid: string, id: string) => events().filter((e: any) => e.id === messageEventId(jid, id)).at(-1)
const uploads = () => calls.filter((c) => c.body?.action === 'media_upload_url')
const puts = () => calls.filter((c) => c.method === 'PUT')

function makeSync(clock = ctx.clock as { now(): number; monotonic(): number }): CopilotoSync {
  return new CopilotoSync({
    repo: ctx.repo,
    cipher: fakeCipher,
    clock,
    fetchImpl: fetchMock as unknown as typeof fetch,
    pnForLid: (lid) => ctx.repo.pnForLid(lid),
    waReady: () => true,
    mediaDir,
    requestMediaDownload: (msgId, ts) => downloads.push({ id: msgId, ts })
  })
}

function enable(): void {
  expect(sync.save({ url: WEBHOOK }).ok).toBe(true)
  expect(sync.generateCode().ok).toBe(true)
  expect(sync.save({ enabled: true }).ok).toBe(true)
}

async function drain(max = 60): Promise<void> {
  for (let i = 0; i < max; i++) {
    const next = await sync.tick()
    if (next === null) return
    const media = ctx.repo.copiloto.mediaNextUploadAt()
    if (ctx.repo.copiloto.pendingCount() === 0 && ctx.repo.copiloto.dirtyCount() === 0 && (media === null || media > ctx.clock.now()) && i > 6) return
    ctx.clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
  }
}

/** a chave da mídia como o SagaZap guarda (sem a miniatura) */
const imageKey = (o: { mimetype?: string; fileLength?: number; caption?: string } = {}) =>
  JSON.stringify({ key: { id: 'x' }, message: { imageMessage: { url: 'https://mmg.exemplo.test/x.enc', mimetype: 'image/jpeg', fileLength: 1234, ...o } } })
const docKey = (fileLength: number) =>
  JSON.stringify({ key: { id: 'y' }, message: { documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'application/pdf', fileLength, fileName: 'proposta.pdf', caption: 'Segue' } } } } })

/** o que o job `download_media` faz (aqui sem o WhatsApp): grava o arquivo e marca como baixado */
function simulateDownload(id: string, bytes: Buffer, name = `in_${id}.jpg`): string {
  const file = join(mediaDir, name)
  writeFileSync(file, bytes)
  ctx.repo.copiloto.mediaUpdate(id, { status: 'downloaded', localPath: file, size: bytes.length, nextAt: 0 }, ['queued'])
  return file
}

beforeEach(() => {
  ctx = setup()
  calls = []
  downloads = []
  putStatus = 200
  uploadReply = (body) => ({ status: 200, body: { status: 'ok', path: body.path, upload_url: STORAGE } })
  mediaDir = mkdtempSync(join(tmpdir(), 'saga-v3-'))
  nowFn = () => ctx.clock.now()
  fetchMock.mockClear()
  sync = makeSync()
})

afterEach(() => {
  sync.stop()
  vi.useRealTimers()
  rmSync(mediaDir, { recursive: true, force: true })
})

describe('v0.16.0 tempo real', () => {
  it('uma mensagem nova vai em até ~3 s depois de capturada (uma requisição por vez, ≥ 2 s entre elas)', async () => {
    vi.useFakeTimers({ now: NOW })
    nowFn = () => Date.now()
    sync = makeSync({ now: () => Date.now(), monotonic: () => Date.now() })
    ctx.add(ANA, { text: 'antes' })
    sync.start()
    enable()
    await vi.advanceTimersByTimeAsync(120_000)
    const before = events().length
    expect(before).toBeGreaterThan(0)
    // a mensagem chega e a captura avisa
    const m = ctx.add(ANA, { text: 'chegou agora', minutesAgo: 0 })
    const at = Date.now()
    sync.changed()
    await vi.advanceTimersByTimeAsync(3_000)
    const sent = calls.find((c) => c.body?.events?.some((e: any) => e.id === messageEventId(ANA, m.id)))
    expect(sent).toBeDefined()
    expect(sent!.at - at).toBeLessThanOrEqual(3_000)
    // nunca duas requisições a menos de 2 s uma da outra
    const ats = calls.filter((c) => c.method === 'POST').map((c) => c.at)
    for (let i = 1; i < ats.length; i++) expect(ats[i] - ats[i - 1]).toBeGreaterThanOrEqual(COPILOTO_LIMITS.gapMs)
  })

  it('sem mudança nada sai fora de hora; a busca de follow-ups roda a cada 30 s e a das pesquisas a cada 60 s, nunca juntas', async () => {
    vi.useFakeTimers({ now: NOW })
    nowFn = () => Date.now()
    sync = makeSync({ now: () => Date.now(), monotonic: () => Date.now() })
    sync.start()
    enable()
    await vi.advanceTimersByTimeAsync(60_000)
    const from = Date.now()
    await vi.advanceTimersByTimeAsync(300_000)
    const fu = calls.filter((c) => c.body?.action === 'followups_pending' && c.at >= from).map((c) => c.at)
    const sr = calls.filter((c) => c.body?.action === 'search_pending' && c.at >= from).map((c) => c.at)
    expect(FOLLOWUP_LIMITS.pollEveryMs).toBe(30_000)
    expect(fu.length).toBeGreaterThanOrEqual(8)
    expect(fu.length).toBeLessThanOrEqual(11)
    for (let i = 1; i < fu.length; i++) expect(fu[i] - fu[i - 1]).toBeGreaterThanOrEqual(30_000)
    expect(sr.length).toBeGreaterThanOrEqual(4)
    expect(sr.length).toBeLessThanOrEqual(6)
    const all = calls.filter((c) => c.at >= from).map((c) => c.at)
    for (let i = 1; i < all.length; i++) expect(all[i] - all[i - 1]).toBeGreaterThanOrEqual(COPILOTO_LIMITS.gapMs)
  })

  it('com uma carga grande na fila, a busca de follow-ups não espera mais de 60 s', async () => {
    for (let i = 0; i < 400; i++) ctx.add(ANA, { text: `msg ${i}`, minutesAgo: 60 + i })
    enable()
    let lastPoll = ctx.clock.now()
    let maxGap = 0
    for (let i = 0; i < 80 && (ctx.repo.copiloto.pendingCount() > 0 || i < 3); i++) {
      const before = calls.length
      const next = await sync.tick()
      for (const c of calls.slice(before)) {
        if (c.body?.action === 'followups_pending') {
          maxGap = Math.max(maxGap, c.at - lastPoll)
          lastPoll = c.at
        }
      }
      ctx.clock.advance(Math.max(next ?? 0, COPILOTO_LIMITS.gapMs) + 10_000)
    }
    expect(calls.some((c) => c.body?.action === 'followups_pending')).toBe(true)
    expect(maxGap).toBeLessThanOrEqual(FOLLOWUP_LIMITS.maxPollDelayMs + COPILOTO_LIMITS.gapMs + 10_000)
  })
})

describe('v0.16.0 anexos (receber)', () => {
  it('lê da chave guardada: tipo, MIME, tamanho, nome e legenda', () => {
    expect(attachmentInfo(imageKey({ caption: 'Olha' }))).toEqual({ kind: 'image', mime: 'image/jpeg', size: 1234, fileName: null, caption: 'Olha', durationSec: null })
    expect(attachmentInfo(docKey(10))).toMatchObject({ kind: 'document', mime: 'application/pdf', fileName: 'proposta.pdf', caption: 'Segue' })
    expect(attachmentInfo(JSON.stringify({ message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 42 } } }))).toMatchObject({ kind: 'audio', mime: 'audio/ogg', durationSec: 42 })
    expect(attachmentInfo(JSON.stringify({ message: { stickerMessage: {} } }))).toBeNull()
    expect(attachmentInfo(null)).toBeNull()
  })

  it('imagem de mentorado: evento logo (sem media), download pela fila, upload_url "ok" → PUT com o tipo → evento de novo com media; arquivo local apagado', async () => {
    const m = ctx.add(ANA, { kind: 'other', text: 'Olha', mediaKeyJson: imageKey({ caption: 'Olha' }) })
    enable()
    await drain()
    // o evento não espera o anexo
    expect(lastEvent(ANA, m.id)).toMatchObject({ has_media: true, message_type: 'other', text: 'Olha' })
    // depois do anexo guardado, a foto com legenda vai como imagem
    expect(lastEvent(ANA, m.id).media).toBeUndefined()
    expect(downloads).toEqual([{ id: m.id, ts: m.ts }])
    expect(ctx.repo.copiloto.mediaGet(m.id)).toMatchObject({ status: 'queued', kind: 'image', mime: 'image/jpeg' })
    const bytes = Buffer.from('conteudo-de-imagem-ficticio')
    const file = simulateDownload(m.id, bytes)
    await drain()
    const sha = createHash('sha256').update(bytes).digest('hex')
    expect(uploads()).toHaveLength(1)
    const row0 = ctx.repo.copiloto.mediaGet(m.id)!
    const d0 = new Date(row0.createdAt)
    const path = `sagazap/${d0.getUTCFullYear()}/${String(d0.getUTCMonth() + 1).padStart(2, '0')}/${sha}.jpg`
    expect(uploads()[0].body).toEqual({ version: 1, action: 'media_upload_url', path, mime: 'image/jpeg', size: bytes.length })
    expect(puts()).toHaveLength(1)
    expect(puts()[0].url).toBe(STORAGE)
    expect(puts()[0].headers['Content-Type']).toBe('image/jpeg')
    expect(Buffer.from(puts()[0].raw as Uint8Array).equals(bytes)).toBe(true)
    expect(lastEvent(ANA, m.id).media).toEqual({ path, mime: 'image/jpeg', size: bytes.length, kind: 'image', file_name: null, duration_sec: null, caption: 'Olha' })
    expect(lastEvent(ANA, m.id).id).toBe(messageEventId(ANA, m.id))
    expect(lastEvent(ANA, m.id).message_type).toBe('image')
    expect(existsSync(file)).toBe(false)
    expect(sync.status().media).toEqual({ uploadedToday: 1, queued: 0 })
  })

  it('"exists": não sobe de novo, só o evento com media', async () => {
    uploadReply = (body) => ({ status: 200, body: { status: 'exists', path: body.path } })
    const m = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    enable()
    await drain()
    simulateDownload(m.id, Buffer.from('x'))
    await drain()
    expect(puts()).toHaveLength(0)
    expect(lastEvent(ANA, m.id).media).toMatchObject({ kind: 'image', caption: null })
  })

  it.each([
    ['404 (servidor antigo)', { status: 404 }],
    ['400', { status: 400 }],
    ['resposta fora do contrato', { status: 200, body: { status: 'talvez' } }],
    ['upload_url que não é https', { status: 200, body: { status: 'ok', path: 'sagazap/a.jpg', upload_url: 'http://exemplo.test/x' } }]
  ])('%s: a mensagem já foi sem media; a subida espera (crescente) e as outras pausam', async (_n, reply) => {
    uploadReply = () => reply
    const m = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    const m2 = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    enable()
    await drain()
    simulateDownload(m.id, Buffer.from('a'), 'a.jpg')
    simulateDownload(m2.id, Buffer.from('b'), 'b.jpg')
    await drain()
    expect(uploads()).toHaveLength(1)
    expect(puts()).toHaveLength(0)
    expect(lastEvent(ANA, m.id)).toMatchObject({ has_media: true })
    expect(lastEvent(ANA, m.id).media).toBeUndefined()
    const row = [ctx.repo.copiloto.mediaGet(m.id)!, ctx.repo.copiloto.mediaGet(m2.id)!].find((r) => r.attempts === 1)!
    expect(row).toMatchObject({ status: 'downloaded', attempts: 1 })
    expect(row.nextAt).toBeGreaterThanOrEqual(ctx.clock.now() + 20 * 60_000)
    // depois da espera, tenta de novo (e desiste depois de algumas tentativas)
    for (let i = 0; i < 12; i++) {
      ctx.clock.advance(13 * 60 * 60_000)
      await drain(6)
    }
    expect(['failed', 'downloaded']).toContain(ctx.repo.copiloto.mediaGet(m.id)!.status)
    expect(uploads().length).toBeLessThanOrEqual(2 * COPILOTO_LIMITS.mediaMaxAttempts)
  })

  it('"invalid": só aquele anexo para; os outros seguem sem pausa', async () => {
    uploadReply = (body) => (body.size === 1 && body.path.endsWith('.jpg') && uploads().length === 1 ? { status: 200, body: { status: 'invalid' } } : { status: 200, body: { status: 'ok', path: body.path, upload_url: STORAGE } })
    const m = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    const m2 = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    enable()
    await drain()
    simulateDownload(m.id, Buffer.from('a'), 'a.jpg')
    simulateDownload(m2.id, Buffer.from('bb'), 'b.jpg')
    await drain(10)
    const st = [ctx.repo.copiloto.mediaGet(m.id)!.status, ctx.repo.copiloto.mediaGet(m2.id)!.status].sort()
    expect(st).toEqual(['failed', 'uploaded'])
    expect(puts()).toHaveLength(1)
  })

  it('PUT que falha (5xx) tenta de novo; registro só com contagens', async () => {
    const logged: string[] = []
    const orig = ctx.repo.logEvent.bind(ctx.repo)
    ctx.repo.logEvent = (k: string, d: string) => {
      logged.push(`${k} ${d}`)
      return orig(k, d)
    }
    const diags: string[] = []
    sync = new CopilotoSync({ repo: ctx.repo, cipher: fakeCipher, clock: ctx.clock, fetchImpl: fetchMock as unknown as typeof fetch, mediaDir, diag: (k, d) => diags.push(`${k} ${d}`) })
    putStatus = 503
    const m = ctx.add(ANA, { kind: 'other', text: '[documento: proposta.pdf]', mediaKeyJson: docKey(50) })
    enable()
    await drain()
    simulateDownload(m.id, Buffer.from('%PDF'), 'doc.pdf')
    await drain()
    expect(puts()).toHaveLength(1)
    expect(ctx.repo.copiloto.mediaGet(m.id)).toMatchObject({ status: 'downloaded', attempts: 1, lastStatus: 'put_503' })
    putStatus = 200
    ctx.clock.advance(2 * 60_000)
    await drain()
    expect(lastEvent(ANA, m.id).media).toMatchObject({ kind: 'document', mime: 'application/pdf', file_name: 'proposta.pdf', caption: 'Segue' })
    for (const l of [...logged, ...diags]) expect(l).not.toMatch(/storage\.exemplo|sagazap\/2026|proposta|5547999998888|saga-v3/)
  })

  it('acima de 16 MB: nem baixa (só "tem anexo"); figurinha e mensagem antiga (sem chave) também não', async () => {
    const big = ctx.add(ANA, { kind: 'other', text: '[documento: proposta.pdf]', mediaKeyJson: docKey(17 * 1024 * 1024) })
    const sticker = ctx.add(ANA, { kind: 'other', text: '[figurinha]', mediaKeyJson: null })
    const old = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey(), minutesAgo: 31 * 24 * 60 })
    enable()
    await drain()
    expect(ctx.repo.copiloto.mediaGet(big.id)).toMatchObject({ status: 'too_large' })
    expect(ctx.repo.copiloto.mediaGet(sticker.id)).toBeNull()
    expect(ctx.repo.copiloto.mediaGet(old.id)).toBeNull()
    expect(downloads).toEqual([])
  })

  it('conversa que não é de mentorado: nenhum anexo', async () => {
    ctx.add(BIA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    enable()
    await drain()
    expect(downloads).toEqual([])
  })

  it('áudio: a transcrição vai no texto e o arquivo vai como media (o arquivo local fica)', async () => {
    const m = ctx.add(ANA, { kind: 'audio', text: null, durationSec: 42, mediaKeyJson: JSON.stringify({ message: { audioMessage: { mimetype: 'audio/ogg; codecs=opus', seconds: 42, fileLength: 900 } } }) })
    ctx.repo.setTranscript(m.id, 'transcrição de exemplo', 'done')
    enable()
    await drain()
    expect(ctx.repo.copiloto.mediaGet(m.id)).toMatchObject({ kind: 'audio', mime: 'audio/ogg', durationSec: 42 })
    const file = simulateDownload(m.id, Buffer.from('OggS'), `${m.id}.ogg`)
    await drain()
    expect(lastEvent(ANA, m.id)).toMatchObject({
      message_type: 'audio',
      text: 'transcrição de exemplo',
      is_transcription: true,
      media: { kind: 'audio', mime: 'audio/ogg', duration_sec: 42 }
    })
    expect(existsSync(file)).toBe(true)
  })

  it('depois da atualização: os anexos dos últimos 30 dias das conversas que já iam, uma vez', async () => {
    const m = ctx.add(ANA, { kind: 'other', text: '[imagem]', mediaKeyJson: imageKey() })
    enable()
    await drain()
    // como numa instalação de antes: sem a linha do anexo e sem a marca da carga dos anexos
    ctx.repo.copiloto.clearAll()
    ctx.repo.copiloto.markBackfilled(ANA)
    ctx.repo.deleteSetting(COPILOTO_KEYS.mediaBackfillDone)
    downloads = []
    await drain()
    expect(downloads.map((d) => d.id)).toEqual([m.id])
    expect(ctx.repo.getSetting(COPILOTO_KEYS.mediaBackfillDone)).toBe('1')
    downloads = []
    ctx.repo.deleteSetting(COPILOTO_KEYS.mediaBackfillDone)
    await drain()
    expect(downloads).toEqual([])
  })
})

describe('v0.16.0 grupos coletivos', () => {
  const G_COL = '120363000000000077@g.us'

  function collectiveSetup() {
    ctx.repo.setGroupSubject(G_COL, 'Comunidade de exemplo')
    // só gente que não é mentorada participa: mesmo assim vai (é coletivo)
    ctx.repo.setGroupMembers(G_COL, [BIA])
    expect(sync.membership.setGroup('comunidade_saga', G_COL)).toBe(true)
  }

  it('mensagens dos últimos 30 dias + novas, com chat.collective e phones vazio; remetentes pelas regras da v1.5', async () => {
    collectiveSetup()
    const fromAna = ctx.add(G_COL, { senderJid: ANA, senderName: 'Ana', text: 'oi pessoal' })
    const fromTeam = ctx.add(G_COL, { senderJid: TEAM, senderName: 'Equipe Exemplo', text: 'bem-vindos' })
    const fromBia = ctx.add(G_COL, { senderJid: BIA, senderName: 'Bia', text: 'olá' })
    const noName = ctx.add(G_COL, { senderJid: `${BIA_PHONE}@s.whatsapp.net`, senderName: '5511988887777', text: 'sem nome' })
    const mine = ctx.add(G_COL, { fromMe: true, text: 'eu' })
    const old = ctx.add(G_COL, { senderJid: ANA, text: 'antiga', minutesAgo: 31 * 24 * 60 })
    enable()
    await drain()
    const chat = { key: chatKey(G_COL), kind: 'group', name: 'Comunidade de exemplo', phones: [], collective: 'comunidade_saga' }
    expect(lastEvent(G_COL, fromAna.id)).toMatchObject({ chat, direction: 'inbound', sender: { phone: ANA_PHONE, name: 'Ana', is_mentor: false } })
    expect(lastEvent(G_COL, fromTeam.id)).toMatchObject({ chat, sender: { phone: TEAM_PHONE, name: 'Equipe Exemplo', is_mentor: true } })
    expect(lastEvent(G_COL, fromBia.id)).toMatchObject({ chat, sender: { phone: null, name: 'Bia', is_mentor: false } })
    expect(lastEvent(G_COL, noName.id).sender.phone).toBeNull()
    expect(lastEvent(G_COL, noName.id).sender.name ?? '').not.toMatch(/^\d+$/)
    expect(lastEvent(G_COL, mine.id)).toMatchObject({ chat, direction: 'outbound', sender: { phone: null, is_mentor: true } })
    expect(lastEvent(G_COL, old.id)).toBeUndefined()
    // nada de reply_state, alerta nem resumo deles
    const ofGroup = events().filter((e: any) => e.chat.key === chatKey(G_COL))
    expect(new Set(ofGroup.map((e: any) => e.type))).toEqual(new Set(['message']))
    // nenhum telefone de quem não é mentorado nem da equipe sai do computador
    expect(JSON.stringify(ofGroup)).not.toContain(BIA_PHONE)
    // novas também vão
    const fresh = ctx.add(G_COL, { senderJid: BIA, senderName: 'Bia', text: 'nova', minutesAgo: 0 })
    await drain()
    expect(lastEvent(G_COL, fresh.id)).toMatchObject({ chat })
    expect(sync.status().collectiveMessages).toBe(ofGroup.length + 1)
  })

  it('não vale como grupo de mentorado: fora dos follow-ups e da busca; alertas e "Para responder" não vão', async () => {
    collectiveSetup()
    ctx.repo.setGroupMembers(G_COL, [ANA, BIA])
    ctx.add(G_COL, { senderJid: ANA, senderName: 'Ana', text: 'preciso de ajuda urgente' })
    ctx.repo.upsertAlert({ jid: G_COL, kind: 'urgente', detail: 'exemplo', msgId: null, source: 'rule' })
    enable()
    await drain()
    expect(events().filter((e: any) => e.chat.key === chatKey(G_COL) && e.type !== 'message')).toEqual([])
    expect((sync as any).followupChats().some((c: { jid: string }) => c.jid === G_COL)).toBe(false)
  })

  it('a exclusão à mão vence; grupo só da equipe escolhido como coletivo vai', async () => {
    collectiveSetup()
    ctx.repo.setGroupMembers(G_COL, [TEAM])
    const m = ctx.add(G_COL, { senderJid: TEAM, senderName: 'Equipe Exemplo', text: 'aviso' })
    enable()
    await drain()
    expect(lastEvent(G_COL, m.id)).toMatchObject({ chat: { collective: 'comunidade_saga' } })
    const n = events().length
    expect(sync.save({ excludeGroup: { jid: G_COL, excluded: true } }).ok).toBe(true)
    ctx.add(G_COL, { senderJid: TEAM, text: 'depois de excluir', minutesAgo: 0 })
    await drain()
    expect(events().slice(n).filter((e: any) => e.chat.key === chatKey(G_COL))).toEqual([])
  })

  it('carga única depois da atualização (e quando a escolha muda); um grupo de mentorado que vira coletivo é reenviado com o chat novo', async () => {
    ctx.repo.setGroupMembers(G_ANA, [ANA, BIA])
    const m = ctx.add(G_ANA, { senderJid: ANA, senderName: 'Ana', text: 'oi' })
    enable()
    await drain()
    expect(lastEvent(G_ANA, m.id).chat).toEqual({ key: chatKey(G_ANA), kind: 'group', name: null, phones: [ANA_PHONE] })
    expect(sync.membership.setGroup('grupo_avisos', G_ANA)).toBe(true)
    await drain()
    expect(lastEvent(G_ANA, m.id).chat).toEqual({ key: chatKey(G_ANA), kind: 'group', name: null, phones: [], collective: 'grupo_avisos' })
    const n = events().length
    // nada muda: nada é reenviado
    await drain()
    expect(events().length).toBe(n)
    expect(sync.syncCollective()).toBe(false)
    // primeira abertura desta versão (sem a marca): a carga dos coletivos, uma vez
    ctx.repo.deleteSetting(COPILOTO_KEYS.collectiveJids)
    expect(sync.syncCollective()).toBe(true)
    expect(sync.syncCollective()).toBe(false)
    // um grupo sem nada a ver: não entra
    ctx.add(G_BIA, { senderJid: BIA, text: 'fora' })
    await drain()
    expect(events().some((e: any) => e.chat.key === chatKey(G_BIA))).toBe(false)
  })
})

describe('mediaUploadPath (contrato v1.6)', () => {
  it('sagazap/AAAA/MM/<sha256>.<ext>', () => {
    const sha = 'A'.repeat(64)
    expect(mediaUploadPath(sha, 'image/jpeg', Date.UTC(2026, 0, 31, 23))).toBe(`sagazap/2026/01/${'a'.repeat(64)}.jpg`)
    expect(mediaUploadPath(sha, 'application/x-desconhecido', Date.UTC(2026, 11, 5))).toMatch(/^sagazap\/2026\/12\/a{64}\.bin$/)
  })
})
