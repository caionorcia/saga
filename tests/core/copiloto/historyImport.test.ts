import { beforeEach, describe, expect, it, vi } from 'vitest'
import { COPILOTO_LIMITS, CopilotoSync } from '../../../src/core/copiloto/sync'
import { HISTORY_IMPORT, HISTORY_IMPORT_KEY, monthsBefore, type HistoryImportState } from '../../../src/core/copiloto/historyImport'
import { chatKey, messageEventId } from '../../../src/core/copiloto/identity'
import { GROUP_HISTORY_RUN, loadRun, newRun, runView, saveRun } from '../../../src/core/wa/groupHistory'
import { historyImportLine, historyImportSummary, type HistoryImportWait } from '../../../src/shared/copiloto'
import { ANA, ANA_PHONE, BIA, CAIO_PHONE, G_ANA, G_BIA, ROSTER_PHONES, WEBHOOK, fakeCipher, rosterOf, setup } from './helpers'

/**
 * v0.19.0 (Adendo v3.2, contrato v1.8): "Importar histórico (12 meses)". O mesmo evento `message` (mesmo id) com
 * `historical: true`, só no período [12 meses antes do início, começo da janela dos 30 dias), só das conversas que já vão
 * ao Copiloto, uma por vez, depois dos eventos ao vivo; 400 pausa a importação; o progresso sobrevive a um reinício.
 */

const roster = rosterOf([...ROSTER_PHONES, CAIO_PHONE])
const G_COL = '120363000000000077@g.us'

let ctx: ReturnType<typeof setup>
let sync: CopilotoSync
let calls: Array<{ body: any; raw: string }>
/** o que o servidor responde aos lotes do histórico: 200 (`stored`), 400, `invalid` em todos, ou 503 */
let historicalReply: 'ok' | '400' | 'invalid' | '503'
let gate: HistoryImportWait | null
let phoneAsks: Array<{ jid: string; target: number; max: number }>
let phoneReply: 'started' | 'busy' | 'unavailable'
let downloads: string[]

const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
  const raw = String(init?.body ?? '')
  const body = JSON.parse(raw)
  calls.push({ body, raw })
  if (body.action === 'roster') return new Response(JSON.stringify({ version: 1, phones: roster, team_phones: [] }), { status: 200 })
  if (body.action === 'followups_pending') return new Response(JSON.stringify({ version: 1, followups: [] }), { status: 200 })
  if (body.action === 'search_pending') return new Response(JSON.stringify({ version: 1, searches: [], cancelled_ids: [] }), { status: 200 })
  if (body.action === 'group_membership') return new Response(JSON.stringify({ version: 1, results: [] }), { status: 200 })
  const historical = body.events.some((e: any) => e.historical === true)
  if (historical && historicalReply === '400') return new Response(JSON.stringify({ error: 'invalid' }), { status: 400 })
  if (historical && historicalReply === '503') return new Response('{}', { status: 503 })
  const status = historical && historicalReply === 'invalid' ? 'invalid' : 'stored'
  return new Response(JSON.stringify({ results: body.events.map((e: { id: string }) => ({ id: e.id, status })) }), { status: 200 })
})

const DAY = 24 * 60 * 60_000
const daysAgo = (d: number) => ({ minutesAgo: d * 24 * 60 })
const batches = () => calls.filter((c) => Array.isArray(c.body.events))
const histBatches = () => batches().filter((c) => c.body.events.some((e: any) => e.historical === true))
const liveBatches = () => batches().filter((c) => !c.body.events.some((e: any) => e.historical === true))
const histEvents = () => histBatches().flatMap((c) => c.body.events)
const liveEvents = () => liveBatches().flatMap((c) => c.body.events)
const state = (): HistoryImportState => JSON.parse(ctx.repo.getSetting(HISTORY_IMPORT_KEY) ?? 'null')

function makeSync(): CopilotoSync {
  return new CopilotoSync({
    repo: ctx.repo,
    cipher: fakeCipher,
    clock: ctx.clock,
    fetchImpl: fetchMock as unknown as typeof fetch,
    rng: () => 0,
    requestMediaDownload: (msgId) => downloads.push(msgId),
    historyGate: () => gate,
    requestPhoneHistory: (jid, target, max) => {
      phoneAsks.push({ jid, target, max })
      if (phoneReply === 'started') saveRun(ctx.repo, { ...newRun(ctx.clock.now(), target, [jid], 0), source: 'import', maxPerGroup: max })
      return phoneReply
    }
  })
}

async function enable(): Promise<void> {
  expect(sync.save({ url: WEBHOOK }).ok).toBe(true)
  expect(sync.generateCode().ok).toBe(true)
  expect(sync.save({ enabled: true }).ok).toBe(true)
}

/** Roda a volta do envio até a importação parar (terminou ou pausou), ou `max` voltas. */
async function run(max = 600, until: () => boolean = () => state()?.state !== 'running'): Promise<void> {
  for (let i = 0; i < max; i++) {
    const next = await sync.tick()
    if (next === null) return
    if (until() && ctx.repo.copiloto.pendingCount() === 0) return
    ctx.clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
  }
}

/** A carga de sempre (30 dias) e as consultas do começo. */
async function drainLive(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const next = await sync.tick()
    if (next === null) return
    if (i > 4 && ctx.repo.copiloto.pendingCount() === 0 && ctx.repo.copiloto.dirtyCount() === 0) return
    ctx.clock.advance(Math.max(next, COPILOTO_LIMITS.gapMs))
  }
}

/** Liga, deixa a carga de sempre (30 dias) sair e começa a importação. */
async function startImport(): Promise<void> {
  await enable()
  await drainLive()
  calls = []
  const r = sync.historyImportAction('start')
  expect(r.ok).toBe(true)
}

beforeEach(() => {
  ctx = setup()
  calls = []
  historicalReply = 'ok'
  gate = null
  phoneAsks = []
  phoneReply = 'unavailable'
  downloads = []
  fetchMock.mockClear()
  sync = makeSync()
})

describe('v0.19.0 importar histórico: o evento', () => {
  it('mesmo id e campos + historical: true; áudio sem transcrição vai "skipped"; com transcrição, normal; sem media', async () => {
    const text = ctx.add(ANA, { text: 'do semestre passado', ...daysAgo(200) })
    const audio = ctx.add(ANA, { kind: 'audio', text: null, durationSec: 12, ...daysAgo(150) })
    const heard = ctx.add(ANA, { kind: 'audio', text: null, durationSec: 7, ...daysAgo(140) })
    ctx.repo.setTranscript(heard.id, 'áudio já transcrito aqui', 'done')
    const image = ctx.add(ANA, { kind: 'other', text: '[imagem]', fromMe: true, ...daysAgo(100) })
    ctx.add(ANA, { text: 'recente', ...daysAgo(2) })
    await startImport()
    await run()
    const byId = new Map(histEvents().map((e: any) => [e.id, e]))
    expect(byId.get(messageEventId(ANA, text.id))).toEqual({
      type: 'message',
      id: messageEventId(ANA, text.id),
      chat: { key: chatKey(ANA), kind: 'individual', name: expect.any(String), phones: [ANA_PHONE] },
      direction: 'inbound',
      sender: { phone: ANA_PHONE, name: expect.any(String), is_mentor: false },
      message_type: 'text',
      sent_at: new Date(text.ts).toISOString(),
      text: 'do semestre passado',
      is_transcription: false,
      transcription_status: null,
      has_media: false,
      sent_via_sagazap: false,
      historical: true
    })
    expect(byId.get(messageEventId(ANA, audio.id))).toMatchObject({ message_type: 'audio', text: null, is_transcription: false, transcription_status: 'skipped', has_media: true, historical: true })
    expect(byId.get(messageEventId(ANA, heard.id))).toMatchObject({ text: 'áudio já transcrito aqui', is_transcription: true, transcription_status: 'done', historical: true })
    const img = byId.get(messageEventId(ANA, image.id))
    expect(img).toMatchObject({ message_type: 'image', has_media: true, direction: 'outbound', sender: { phone: null, name: null, is_mentor: true } })
    expect(img).not.toHaveProperty('media')
    // nenhum anexo nem transcrição pedidos por causa do histórico
    expect(ctx.repo.copiloto.mediaGet(image.id)).toBeNull()
    expect(ctx.repo.copiloto.mediaGet(audio.id)).toBeNull()
  })

  it('só [12 meses antes do início, começo da janela dos 30 dias): nem o mais antigo, nem o recente', async () => {
    const tooOld = ctx.add(ANA, { text: 'antes do limite', ...daysAgo(380) })
    const inside = ctx.add(ANA, { text: 'dentro', ...daysAgo(300) })
    const edge = ctx.add(ANA, { text: 'logo antes da janela', ...daysAgo(31) })
    const recent = ctx.add(ANA, { text: 'recente', ...daysAgo(5) })
    await startImport()
    const cutoff = state().cutoff
    expect(cutoff).toBe(monthsBefore(ctx.clock.now(), 12))
    await run()
    const ids = histEvents().map((e: any) => e.id)
    expect(ids).toEqual([messageEventId(ANA, inside.id), messageEventId(ANA, edge.id)])
    expect(ids).not.toContain(messageEventId(ANA, tooOld.id))
    expect(ids).not.toContain(messageEventId(ANA, recent.id))
    for (const e of histEvents()) expect(Date.parse(e.sent_at)).toBeGreaterThanOrEqual(cutoff)
  })
})

describe('v0.19.0 importar histórico: o escopo e as regras', () => {
  it('só conversas que vão ao Copiloto; grupo excluído à mão fica de fora; remetente de fora só com o nome', async () => {
    ctx.repo.setGroupMembers(G_ANA, [ANA, BIA])
    ctx.repo.setGroupMembers(G_BIA, [BIA])
    ctx.add(BIA, { text: 'não é mentorada', ...daysAgo(100) })
    ctx.add(G_BIA, { senderJid: BIA, text: 'grupo sem mentorado', ...daysAgo(100) })
    const fromBia = ctx.add(G_ANA, { senderJid: BIA, senderName: 'Pessoa de fora', text: 'oi grupo', ...daysAgo(100) })
    const fromAna = ctx.add(G_ANA, { senderJid: ANA, text: 'sou mentorada', ...daysAgo(90) })
    ctx.add(G_ANA, { fromMe: true, text: 'recente no grupo', ...daysAgo(1) })
    const excluded = '120363000000000055@g.us'
    ctx.repo.setGroupMembers(excluded, [ANA])
    ctx.add(excluded, { senderJid: ANA, text: 'grupo excluído', ...daysAgo(100) })
    ctx.add(excluded, { senderJid: ANA, text: 'recente excluído', ...daysAgo(1) })
    await enable()
    expect(sync.save({ excludeGroup: { jid: excluded, excluded: true } }).ok).toBe(true)
    await drainLive()
    calls = []
    expect(sync.historyImportAction('start').ok).toBe(true)
    await run()
    const ev = histEvents()
    expect(new Set(ev.map((e: any) => e.chat.key))).toEqual(new Set([chatKey(G_ANA)]))
    const bia = ev.find((e: any) => e.id === messageEventId(G_ANA, fromBia.id))
    expect(bia.sender).toEqual({ phone: null, name: 'Pessoa de fora', is_mentor: false })
    const ana = ev.find((e: any) => e.id === messageEventId(G_ANA, fromAna.id))
    expect(ana.sender.phone).toBe(ANA_PHONE)
    expect(bia.chat.phones).toEqual([ANA_PHONE])
    for (const c of histBatches()) expect(c.raw).not.toContain('5511988887777')
  })

  it('grupo coletivo: phones [] e collective; telefone de quem não é mentorado nunca sai', async () => {
    ctx.repo.setGroupSubject(G_COL, 'Comunidade de exemplo')
    ctx.repo.setGroupMembers(G_COL, [BIA])
    expect(sync.membership.setGroup('comunidade_saga', G_COL)).toBe(true)
    const m = ctx.add(G_COL, { senderJid: BIA, senderName: 'Pessoa de fora', text: 'na comunidade', ...daysAgo(120) })
    await startImport()
    await run()
    const e = histEvents().find((x: any) => x.id === messageEventId(G_COL, m.id))
    expect(e.chat).toEqual({ key: chatKey(G_COL), kind: 'group', name: 'Comunidade de exemplo', phones: [], collective: 'comunidade_saga' })
    expect(e.sender).toEqual({ phone: null, name: 'Pessoa de fora', is_mentor: false })
  })

  it('nunca reply_state, alerta ou resumo no histórico; a fila de sempre não muda; nada de anexo, transcrição ou alerta local', async () => {
    const old = ctx.add(ANA, { text: 'pode me ajudar com isso?', ...daysAgo(60) })
    ctx.add(ANA, { kind: 'audio', text: null, durationSec: 30, ...daysAgo(61) })
    await startImport()
    const before = { alerts: ctx.repo.listAlerts().length ?? 0, jobs: ctx.repo.listJobs('pending').length }
    await run()
    expect(histEvents().length).toBe(2)
    for (const c of histBatches()) for (const e of c.body.events) expect(e.type).toBe('message')
    // os eventos do histórico nunca passam pela fila de saída de sempre
    expect(ctx.repo.copiloto.pendingCount()).toBe(0)
    expect(liveEvents().some((e: any) => e.id === messageEventId(ANA, old.id))).toBe(false)
    expect(ctx.repo.listJobs('pending').length).toBe(before.jobs)
    expect(ctx.repo.listAlerts().length ?? 0).toBe(before.alerts)
  })
})

describe('v0.19.0 importar histórico: ritmo, prioridade e falhas', () => {
  it('lotes de até 100, uma conversa por vez, com pausa entre conversas; as conversas vazias seguem direto', async () => {
    for (let i = 0; i < 230; i++) ctx.add(ANA, { text: `msg ${i}`, minutesAgo: 60 * 24 * 100 + i })
    ctx.add(OLDJID(), { text: 'outra mentorada', ...daysAgo(50) })
    ctx.add(OLDJID(), { text: 'recente', ...daysAgo(1) })
    await startImport()
    await run()
    // a mais recente primeiro: a outra mentorada (1 mensagem), depois os 230 em lotes de até 100
    expect(histBatches().map((c) => c.body.events.length)).toEqual([1, 100, 100, 30])
    // uma conversa por lote (nunca mistura)
    for (const c of histBatches()) expect(new Set(c.body.events.map((e: any) => e.chat.key)).size).toBe(1)
    expect(state()).toMatchObject({ state: 'done', messages: 231 })
  })

  it('eventos ao vivo saem antes do histórico', async () => {
    for (let i = 0; i < 150; i++) ctx.add(ANA, { text: `antiga ${i}`, minutesAgo: 60 * 24 * 90 + i })
    await startImport()
    // um lote do histórico sai
    await run(30, () => histBatches().length >= 1)
    expect(histBatches().length).toBe(1)
    // chega mensagem nova: a próxima requisição de eventos é a dela
    const fresh = ctx.add(ANA, { text: 'mensagem nova', minutesAgo: 0 })
    sync.changed()
    const n = batches().length
    await run(30, () => batches().length > n)
    expect(batches()[n].body.events.map((e: any) => e.id)).toContain(messageEventId(ANA, fresh.id))
    for (const e of batches()[n].body.events) expect(e).not.toHaveProperty('historical')
    await run()
    expect(state().state).toBe('done')
  })

  it('400 do Copiloto: a importação pausa com o aviso, sem insistir; o envio ao vivo continua', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(90) })
    historicalReply = '400'
    await startImport()
    await run()
    expect(state()).toMatchObject({ state: 'paused', pausedBy: 'server', messages: 0, index: 0 })
    expect(histBatches().length).toBe(1)
    const view = sync.status().historyImport!
    expect(historyImportLine(view)).toMatch(/^O Copiloto ainda não aceita o histórico — tente de novo depois/)
    // o envio de sempre segue
    const fresh = ctx.add(ANA, { text: 'nova', minutesAgo: 0 })
    await run(30, () => liveEvents().some((e: any) => e.id === messageEventId(ANA, fresh.id)))
    expect(liveEvents().some((e: any) => e.id === messageEventId(ANA, fresh.id))).toBe(true)
    expect(histBatches().length).toBe(1)
    expect(sync.status().lastError).toBeNull()
    // "Continuar" depois que o Copiloto passou a aceitar
    historicalReply = 'ok'
    expect(sync.historyImportAction('resume').ok).toBe(true)
    await run()
    expect(state()).toMatchObject({ state: 'done', messages: 1 })
  })

  it('o lote inteiro "invalid" também pausa', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(90) })
    historicalReply = 'invalid'
    await startImport()
    await run()
    expect(state()).toMatchObject({ state: 'paused', pausedBy: 'server' })
  })

  it('503: espera crescente e tenta de novo (sem perder nada)', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(90) })
    historicalReply = '503'
    await startImport()
    await run(20, () => histBatches().length >= 1)
    expect(sync.status().historyImport!.wait).toBe('retry')
    expect(state().nextAt).toBeGreaterThanOrEqual(ctx.clock.now() + HISTORY_IMPORT.retryMinMs - 20_000)
    historicalReply = 'ok'
    await run()
    expect(state()).toMatchObject({ state: 'done', messages: 1 })
  })

  it('401 para tudo (como no envio de sempre)', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(90) })
    await startImport()
    fetchMock.mockImplementationOnce(async (_u, init) => {
      calls.push({ body: JSON.parse(String(init?.body)), raw: String(init?.body) })
      return new Response('{}', { status: 401 })
    })
    await run(10)
    expect(sync.status().authFailed).toBe(true)
  })

  it('espera o WhatsApp, o "Pausar tudo" e o freio (mostra o motivo); nada sai enquanto isso', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(90) })
    await startImport()
    for (const g of ['whatsapp', 'paused_all', 'brake'] as const) {
      gate = g
      await run(8, () => false)
      expect(histBatches().length).toBe(0)
      expect(sync.status().historyImport!.wait).toBe(g)
    }
    gate = null
    await run()
    expect(state().state).toBe('done')
  })

  it('pausar e continuar pelos botões', async () => {
    for (let i = 0; i < 150; i++) ctx.add(ANA, { text: `antiga ${i}`, minutesAgo: 60 * 24 * 90 + i })
    await startImport()
    await run(30, () => histBatches().length >= 1)
    expect(sync.historyImportAction('pause').ok).toBe(true)
    const n = histBatches().length
    await run(20, () => false)
    expect(histBatches().length).toBe(n)
    expect(historyImportLine(sync.status().historyImport!)).toMatch(/^Importação pausada em 0 de 1 conversas \(100 mensagens enviadas\)/)
    expect(sync.historyImportAction('resume').ok).toBe(true)
    await run()
    expect(state()).toMatchObject({ state: 'done', messages: 150 })
  })
})

describe('v0.19.0 importar histórico: continua depois de reiniciar', () => {
  it('fechar o app no meio: a outra execução continua de onde parou, sem repetir o que já foi aceito', async () => {
    for (let i = 0; i < 250; i++) ctx.add(ANA, { text: `antiga ${i}`, minutesAgo: 60 * 24 * 90 + i })
    ctx.add(OLDJID(), { text: 'outra', ...daysAgo(60) })
    ctx.add(OLDJID(), { text: 'recente', ...daysAgo(1) })
    await startImport()
    await run(80, () => histBatches().length >= 2)
    // a outra mentorada (a mais recente) já terminou; da primeira, 100 de 250
    expect(state()).toMatchObject({ index: 1, messages: 101 })
    // "reinício": um objeto novo no mesmo banco
    sync.stop()
    sync = makeSync()
    await run()
    const ids = histEvents().map((e: any) => e.id)
    expect(ids.length).toBe(251)
    expect(new Set(ids).size).toBe(251)
    expect(state()).toMatchObject({ state: 'done', index: 2, messages: 251 })
    expect(Object.values(state().sent).sort()).toEqual([1, 250])
  })
})

describe('v0.19.0 importar histórico: pedir ao celular', () => {
  it('sem as mensagens de 12 meses atrás aqui: pede ao celular (limite e no máximo N pedidos) e espera a busca acabar', async () => {
    const m = ctx.add(ANA, { text: 'a mais antiga aqui', ...daysAgo(100) })
    phoneReply = 'started'
    await startImport()
    await run(10, () => false)
    expect(phoneAsks).toEqual([{ jid: ANA, target: state().cutoff, max: HISTORY_IMPORT.phoneRequestsPerChat }])
    expect(histBatches().length).toBe(0)
    expect(sync.status().historyImport!.phase).toBe('phone')
    // a busca manual não mostra a da importação
    expect(runView(ctx.repo, ctx.clock.now())).toBeNull()
    // o celular mandou as anteriores e a busca acabou
    const older = ctx.add(ANA, { text: 'veio do celular', ...daysAgo(250) })
    const r = loadRun(ctx.repo)!
    r.state = 'done'
    r.groups[ANA].s = 'done'
    saveRun(ctx.repo, r)
    await run()
    expect(histEvents().map((e: any) => e.id)).toEqual([messageEventId(ANA, older.id), messageEventId(ANA, m.id)])
    expect(phoneAsks.length).toBe(1)
  })

  it('já chega a 12 meses: não pede ao celular', async () => {
    ctx.add(ANA, { text: 'bem antiga', ...daysAgo(370) })
    ctx.add(ANA, { text: 'antiga', ...daysAgo(100) })
    phoneReply = 'started'
    await startImport()
    await run()
    expect(phoneAsks).toEqual([])
    expect(state().state).toBe('done')
  })

  it('busca manual no celular em andamento: a importação espera ela', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(100) })
    phoneReply = 'busy'
    await startImport()
    await run(8, () => false)
    expect(sync.status().historyImport!.wait).toBe('phone_busy')
    expect(histBatches().length).toBe(0)
  })

  it('o celular não respondeu em 3 conversas seguidas: para e espera o "Continuar"', async () => {
    const jids = [ANA, OLDJID(), G_ANA]
    ctx.repo.setGroupMembers(G_ANA, [ANA])
    for (const j of jids) ctx.add(j, { text: 'antiga', senderJid: j === G_ANA ? ANA : undefined, ...daysAgo(100) })
    phoneReply = 'started'
    await startImport()
    for (let i = 0; i < 3; i++) {
      await run(6, () => false)
      const r = loadRun(ctx.repo)!
      r.state = 'done'
      r.groups[r.order[0]].s = 'gave_up'
      saveRun(ctx.repo, r)
    }
    await run(10, () => state().state !== 'running')
    expect(state()).toMatchObject({ state: 'paused', pausedBy: 'phone' })
    expect(historyImportLine(sync.status().historyImport!)).toMatch(/o celular não respondeu|O celular não respondeu/)
  })
})

describe('v0.19.0 importar histórico: progresso, resumo e botões', () => {
  it('resumo do fim e "Importar de novo" (mesmos ids)', async () => {
    const a = ctx.add(ANA, { text: 'antiga', ...daysAgo(200) })
    ctx.add(ANA, { text: 'menos antiga', ...daysAgo(100) })
    await startImport()
    await run()
    const v = sync.status().historyImport!
    expect(v).toMatchObject({ state: 'done', total: 1, done: 1, messages: 2, oldestTs: a.ts })
    const d = new Date(a.ts)
    const dd = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
    expect(historyImportSummary(v)).toBe(`Histórico importado: 1 conversa, 2 mensagens, a mais antiga de ${dd}`)
    // começar de novo sem "restart" não recomeça nada já terminado? (start depois de terminar recomeça)
    const first = histEvents().map((e: any) => e.id)
    calls = []
    expect(sync.historyImportAction('restart').ok).toBe(true)
    await run()
    expect(histEvents().map((e: any) => e.id)).toEqual(first)
  })

  it('"Importando 37 de 242" vem do índice; começar exige a integração ligada; start em andamento não recomeça', async () => {
    expect(sync.historyImportAction('start')).toEqual({ ok: false, message: 'Ligue o envio para o Copiloto antes de importar o histórico.' })
    for (let i = 0; i < 150; i++) ctx.add(ANA, { text: `antiga ${i}`, minutesAgo: 60 * 24 * 90 + i })
    await startImport()
    const startedAt = state().startedAt
    ctx.clock.advance(1000)
    expect(sync.historyImportAction('start').ok).toBe(true)
    expect(state().startedAt).toBe(startedAt)
    expect(historyImportLine({ ...sync.status().historyImport!, done: 36, total: 242, wait: null, phase: 'send' })).toMatch(/^Importando 37 de 242 conversas/)
  })

  it('desligar a integração esquece a importação', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(90) })
    await startImport()
    expect(sync.save({ enabled: false }).ok).toBe(true)
    expect(ctx.repo.getSetting(HISTORY_IMPORT_KEY)).toBeNull()
    expect(sync.status().historyImport!.state).toBe('idle')
    expect(ctx.repo.getSetting(GROUP_HISTORY_RUN)).toBeNull()
  })

  it('o registro de eventos só tem contagens', async () => {
    ctx.add(ANA, { text: 'texto secreto antigo', senderName: 'Nome Secreto', ...daysAgo(90) })
    await startImport()
    await run()
    const log = JSON.stringify(ctx.repo.recentEvents(200))
    expect(log).toMatch(/importação do histórico/)
    expect(log).not.toContain('texto secreto')
    expect(log).not.toContain(ANA_PHONE)
    expect(log).not.toContain(WEBHOOK)
    expect(DAY).toBeGreaterThan(0)
  })
})

/** a outra mentorada (conta antiga, 12 dígitos) */
function OLDJID(): string {
  return '554788887777@s.whatsapp.net'
}

describe('v0.19.1 só o que já está no computador', () => {
  it('"start_local": nada é pedido ao celular e as mensagens guardadas vão com historical', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(100) })
    phoneReply = 'started'
    await enable()
    await drainLive()
    calls = []
    expect(sync.historyImportAction('start_local').ok).toBe(true)
    await run()
    expect(phoneAsks).toEqual([])
    expect(state()).toMatchObject({ state: 'done', localOnly: true })
    expect(histEvents().length).toBe(1)
    expect(sync.status().historyImport!.localOnly).toBe(true)
  })

  it('"Pausar" encerra o pedido ao celular em andamento; "Continuar só com o computador" segue sem pedir de novo', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(100) })
    phoneReply = 'started'
    await startImport()
    await run(6, () => false)
    expect(phoneAsks.length).toBe(1)
    expect(loadRun(ctx.repo)!.state).toBe('running')
    expect(sync.historyImportAction('pause').ok).toBe(true)
    expect(loadRun(ctx.repo)!.state).toBe('done')
    expect(sync.historyImportAction('resume_local').ok).toBe(true)
    await run()
    expect(phoneAsks.length).toBe(1)
    expect(state()).toMatchObject({ state: 'done', localOnly: true })
    expect(histEvents().length).toBe(1)
  })

  it('a busca manual no celular não é tocada pela pausa', async () => {
    ctx.add(ANA, { text: 'antiga', ...daysAgo(100) })
    await startImport()
    saveRun(ctx.repo, newRun(ctx.clock.now(), 0, [ANA], 0))
    expect(sync.historyImportAction('pause').ok).toBe(true)
    expect(loadRun(ctx.repo)!.state).toBe('running')
  })
})
