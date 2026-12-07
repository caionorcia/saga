/**
 * v0.19.0 (Adendo v3.2, contrato v1.8): "Importar histórico (12 meses)". Uma ação única, pedida pelo mentor em
 * Configurações › Copiloto da Saga, que manda ao Copiloto as mensagens de até 12 meses atrás (antes da janela de sempre
 * dos 30 dias) das conversas que já vão ao Copiloto: individuais de mentorados, grupos de mentorados e os 8 grupos
 * coletivos (exclusão à mão e regras do remetente valendo, pelo mesmo `EventBuilder`).
 *
 * - Uma conversa por vez. Primeiro, se o que está guardado aqui não chega a 12 meses atrás, pede ao celular as anteriores
 *   pelo mecanismo da busca no celular (`fetch_history`: 20 s entre pedidos, 60 por dia, só com a conexão estável,
 *   pausado com "Pausar tudo"), até o limite, até o celular não ter mais ou no máximo `phoneRequestsPerChat` pedidos.
 *   Depois manda as mensagens dela em [limite, começo da janela dos 30 dias), em lotes de até 100, com 5 s entre lotes.
 *   Entre uma conversa e outra, uma pausa sorteada (20–60 s).
 * - O mesmo evento `message` de sempre (mesmo id) + `historical: true`; áudio sem transcrição guardada vai com
 *   `text: null` e `transcription_status: "skipped"`; sem `media` (nada é baixado). Nunca `reply_state`, alertas ou
 *   resumos; nada vai para a fila de saída de sempre (os lotes são montados na hora, a partir das mensagens guardadas).
 * - Prioridade mais baixa: só roda quando não há evento ao vivo esperando (a volta do envio chama isto por último). Uma
 *   requisição por vez, pelo mesmo caminho (mesmo intervalo, 401 para tudo, 429/5xx/rede com espera crescente, 413
 *   divide o lote). 400 (ou o lote inteiro `invalid`): o Copiloto ainda não aceita o histórico; a importação pausa com o
 *   aviso, sem insistir, e o envio ao vivo continua.
 * - O progresso fica gravado (`copiloto.historyImport`): reiniciar, fechar ou travar continua de onde parou (no pior caso
 *   o último lote vai de novo, com os mesmos ids: o Copiloto não duplica).
 * - Registro: só contagens e status. Nunca texto, nomes, telefones, JIDs, o endereço ou o código.
 */
import type { Clock } from '../clock'
import type { Repo } from '../db/repo'
import type { EventBuilder } from './events'
import { serialize } from './events'
import { GROUP_HISTORY_LIMITS, loadRun, mayHaveOlder, saveRun } from '../wa/groupHistory'
import type { HistoryImportAction, HistoryImportView, HistoryImportWait } from '../../shared/copiloto'
import { HISTORY_IMPORT_TEXT } from '../../shared/copiloto'

const DAY = 24 * 60 * 60_000

export const HISTORY_IMPORT = {
  /** até quantos meses antes do início */
  months: 12,
  /** eventos por requisição (o servidor teve "statement timeout" com cargas grandes: lotes pequenos e espaçados) */
  batchEvents: 100,
  batchBytes: 512 * 1024,
  /** entre dois lotes do histórico (além dos 2 s de sempre entre requisições) */
  gapMs: 5_000,
  /** pausa sorteada entre uma conversa e a próxima */
  pauseMinMs: 20_000,
  pauseMaxMs: 60_000,
  /** pedidos ao celular por conversa, no máximo (50 mensagens cada) */
  phoneRequestsPerChat: 10,
  /** conversas seguidas em que o celular não respondeu: a importação para e espera o "Continuar" */
  phoneSilentChats: 3,
  /** 429/5xx/rede: espera crescente de 1 min até 30 min */
  retryMinMs: 60_000,
  retryMaxMs: 30 * 60_000
} as const

export const HISTORY_IMPORT_KEY = 'copiloto.historyImport'

/** O que fica gravado (JIDs só aqui, no banco local; nunca vão a registro nem à tela). */
export interface HistoryImportState {
  v: 1
  state: 'running' | 'paused' | 'done'
  pausedBy: 'user' | 'server' | 'phone' | null
  startedAt: number
  finishedAt: number | null
  /** o limite fixo: 12 meses antes do início */
  cutoff: number
  /** o começo da janela dos 30 dias no início (o que vem depois disso já foi ou vai ao Copiloto pelo envio de sempre) */
  until: number
  order: string[]
  index: number
  phase: 'phone' | 'send'
  /** o pedido ao celular da conversa de agora já foi feito */
  phoneAsked: boolean
  /** a última mensagem enviada da conversa de agora (horário, posição) */
  cursor: { ts: number; row: number } | null
  /** conversas concluídas: quantas mensagens o Copiloto aceitou de cada (a marca de "feita") */
  sent: Record<string, number>
  messages: number
  oldestTs: number | null
  /** recusas `invalid` de eventos avulsos (só contagem) */
  invalid: number
  /** não sai nada da importação antes disto (pausa entre conversas, intervalo entre lotes, espera crescente) */
  nextAt: number
  /** conversas seguidas em que o celular não respondeu */
  phoneSilent: number
  /** v0.19.1: só o que já está neste computador (nada é pedido ao celular) */
  localOnly?: boolean
}

type PostResult = { kind: 'network' } | { kind: 'http'; status: number; body: unknown }

export interface HistoryImportHost {
  repo: Repo
  clock: Clock
  rng: () => number
  /** o montador de eventos de agora (roster, equipe, coletivos, exclusões); null sem roster */
  builder: () => EventBuilder | null
  /** a mesma requisição do envio (uma por vez; quem chama acerta o intervalo) */
  post: (body: string) => Promise<PostResult>
  /** 401: para tudo, como no envio de sempre */
  authFailed: () => void
  /** por que não pode andar agora (WhatsApp, "Pausar tudo", freio); null = pode */
  gate: () => HistoryImportWait | null
  /** pede ao celular as anteriores de uma conversa (job `fetch_history`); ausente = não dá para pedir */
  requestPhone?: (jid: string, target: number, maxRequests: number) => 'started' | 'busy' | 'unavailable'
  diag: (kind: string, detail: string) => void
}

/** 12 meses antes (mesmo dia e hora, pelo calendário local). */
export function monthsBefore(ts: number, months: number): number {
  const d = new Date(ts)
  d.setMonth(d.getMonth() - months)
  return d.getTime()
}

export class HistoryImport {
  /** espera agora (só na memória, para a tela) */
  private lastWait: HistoryImportWait | null = null
  private failures = 0
  private maxBatch: number = HISTORY_IMPORT.batchEvents

  constructor(private readonly h: HistoryImportHost) {}

  load(): HistoryImportState | null {
    try {
      const v = JSON.parse(this.h.repo.getSetting(HISTORY_IMPORT_KEY) ?? 'null') as HistoryImportState | null
      if (!v || v.v !== 1 || !Array.isArray(v.order) || typeof v.index !== 'number' || typeof v.cutoff !== 'number') return null
      v.sent = v.sent && typeof v.sent === 'object' ? v.sent : {}
      return v
    } catch {
      return null
    }
  }

  private save(s: HistoryImportState): void {
    this.h.repo.setSetting(HISTORY_IMPORT_KEY, JSON.stringify(s))
  }

  /** Para a tela (só contagens e datas). */
  view(): HistoryImportView {
    const s = this.load()
    if (!s)
      return { state: 'idle', pausedBy: null, wait: null, phase: null, startedAt: null, finishedAt: null, cutoff: null, total: 0, done: 0, messages: 0, oldestTs: null, localOnly: false }
    const now = this.h.clock.now()
    const running = s.state === 'running'
    let phase: HistoryImportView['phase'] = null
    if (running) {
      if (s.phase === 'phone' && s.phoneAsked) phase = 'phone'
      else if (s.phase === 'phone' && s.index > 0 && s.nextAt > now) phase = 'pause'
      else phase = 'send'
    }
    return {
      state: s.state,
      pausedBy: s.state === 'paused' ? s.pausedBy : null,
      wait: running ? this.lastWait : null,
      phase,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      cutoff: s.cutoff,
      total: s.order.length,
      done: Math.min(s.index, s.order.length),
      messages: s.messages,
      oldestTs: s.oldestTs,
      localOnly: s.localOnly === true
    }
  }

  running(): boolean {
    return this.load()?.state === 'running'
  }

  /** Quando a importação quer rodar de novo (epoch ms), ou null se parada. */
  nextAt(): number | null {
    const s = this.load()
    return s?.state === 'running' ? s.nextAt : null
  }

  /**
   * Os botões. `start`: só se nunca rodou ou terminou (em andamento, nada muda); `restart`: começa de novo do zero
   * (depois de terminar ou parada); `pause`/`resume`. Devolve null ou a mensagem do motivo de não fazer.
   */
  act(action: HistoryImportAction, enabled: boolean): string | null {
    const s = this.load()
    const now = this.h.clock.now()
    if (action === 'pause') {
      if (s?.state === 'running') {
        s.state = 'paused'
        s.pausedBy = 'user'
        // v0.19.1: pausar também para os pedidos ao celular desta importação (a conversa pede de novo ao continuar)
        this.stopPhone(now)
        s.phoneAsked = false
        this.save(s)
        this.h.repo.logEvent('copiloto_history', `importação do histórico pausada: ${s.index} de ${s.order.length} conversa(s)`)
      }
      return null
    }
    if (!enabled) return HISTORY_IMPORT_TEXT.off
    if (action === 'resume' || action === 'resume_local') {
      if (s?.state === 'paused') {
        s.state = 'running'
        s.pausedBy = null
        s.localOnly = action === 'resume_local'
        if (s.localOnly) {
          this.stopPhone(now)
          s.phoneAsked = false
        }
        s.nextAt = now
        s.phoneSilent = 0
        this.failures = 0
        this.maxBatch = HISTORY_IMPORT.batchEvents
        this.save(s)
        this.h.repo.logEvent('copiloto_history', `importação do histórico retomada: ${s.index} de ${s.order.length} conversa(s)`)
      }
      return null
    }
    if ((action === 'start' || action === 'start_local') && s && s.state !== 'done') return null
    const b = this.h.builder()
    if (!b) return HISTORY_IMPORT_TEXT.noRoster
    const order = this.candidates(b)
    const until = now - 30 * DAY
    const fresh: HistoryImportState = {
      v: 1,
      state: order.length ? 'running' : 'done',
      pausedBy: null,
      startedAt: now,
      finishedAt: order.length ? null : now,
      cutoff: monthsBefore(now, HISTORY_IMPORT.months),
      until,
      order,
      index: 0,
      phase: 'phone',
      phoneAsked: false,
      cursor: null,
      sent: {},
      messages: 0,
      oldestTs: null,
      invalid: 0,
      nextAt: now,
      phoneSilent: 0,
      localOnly: action === 'start_local' || action === 'restart_local'
    }
    this.failures = 0
    this.maxBatch = HISTORY_IMPORT.batchEvents
    this.save(fresh)
    this.h.repo.logEvent('copiloto_history', `importação do histórico (12 meses) ${action === 'restart' ? 'recomeçada' : 'começou'}: ${order.length} conversa(s)`)
    return null
  }

  /**
   * As conversas que já vão ao Copiloto e têm alguma mensagem guardada aqui (o ponto de partida do celular): primeiro as
   * individuais, depois os grupos de mentorados, por fim os coletivos (os maiores); em cada parte, a mais recente primeiro.
   */
  private candidates(b: EventBuilder): string[] {
    const repo = this.h.repo.copiloto
    const jids = repo.listChats().map((c) => c.jid).filter((j) => b.chat(j) !== null)
    const last = repo.lastTsOf(jids)
    const rank = (j: string) => (!j.endsWith('@g.us') ? 0 : b.isCollective(j) ? 2 : 1)
    return jids.filter((j) => last.has(j)).sort((a, c) => rank(a) - rank(c) || (last.get(c) ?? 0) - (last.get(a) ?? 0) || (a < c ? -1 : 1))
  }

  /**
   * Um passo (chamado pela volta do envio, por último). `undefined` = nada a mandar agora; número = fez uma requisição
   * (rodar de novo em tanto); null = código recusado (401).
   */
  async step(now: number, wait: number, liveBusy: boolean): Promise<number | null | undefined> {
    const s = this.load()
    if (!s || s.state !== 'running') {
      this.lastWait = null
      return undefined
    }
    if (liveBusy) {
      this.lastWait = 'live'
      return undefined
    }
    if (s.nextAt > now) {
      if (this.lastWait !== 'retry') this.lastWait = null
      return undefined
    }
    const b = this.h.builder()
    if (!b) {
      this.lastWait = 'roster'
      return undefined
    }
    const gate = this.h.gate()
    if (gate) {
      this.lastWait = gate
      return undefined
    }
    // as conversas que saíram do Copiloto (exclusão à mão, não é mais de mentorado) são puladas
    while (s.index < s.order.length && !b.chat(s.order[s.index])) this.finishChat(s, now, false)
    if (s.index >= s.order.length) {
      this.complete(s, now)
      return undefined
    }
    const jid = s.order[s.index]
    if (s.phase === 'phone') {
      const r = this.phoneStep(s, jid, now)
      if (r === 'wait') return undefined
      s.phase = 'send'
      s.cursor = null
      this.save(s)
    }
    if (wait > 0) return wait
    return this.sendStep(s, b, jid, now)
  }

  /** v0.19.1: encerra o pedido ao celular desta importação que ainda anda (a busca manual não é tocada). */
  private stopPhone(now: number): void {
    const run = loadRun(this.h.repo)
    if (!run || run.source !== 'import' || run.state === 'done') return
    saveRun(this.h.repo, { ...run, state: 'done', finishedAt: now, pending: null })
  }

  /** O pedido ao celular da conversa de agora: 'wait' enquanto ele anda; 'go' para mandar. */
  private phoneStep(s: HistoryImportState, jid: string, now: number): 'wait' | 'go' {
    // v0.19.1: só o que já está neste computador: nada é pedido ao celular
    if (s.localOnly) return 'go'
    const repo = this.h.repo
    const run = loadRun(repo)
    const ours = !!run && run.source === 'import' && run.order.length === 1 && run.order[0] === jid && run.startedAt >= s.startedAt
    if (s.phoneAsked) {
      if (ours && run.state === 'running') {
        this.lastWait = null
        return 'wait'
      }
      if (!ours && run?.state === 'running') {
        this.lastWait = 'phone_busy'
        return 'wait'
      }
      if (ours) {
        const g = run.groups[jid]
        if (g?.s === 'gave_up' || run.state === 'waiting_phone') s.phoneSilent++
        else s.phoneSilent = 0
        if (s.phoneSilent >= HISTORY_IMPORT.phoneSilentChats) {
          s.state = 'paused'
          s.pausedBy = 'phone'
          s.phoneAsked = false
          this.save(s)
          this.h.repo.logEvent('copiloto_history', 'importação do histórico parada: o celular não respondeu')
          return 'wait'
        }
        return 'go'
      }
      // a busca desta conversa foi trocada pela busca manual (que já acabou): pede de novo
      s.phoneAsked = false
    }
    const oldest = repo.oldestMessage(jid)
    // já chega a 12 meses atrás, o celular já disse que não tem mais, ou não dá para pedir
    if (!oldest || oldest.ts - s.cutoff <= GROUP_HISTORY_LIMITS.doneMarginMs || !mayHaveOlder(repo, jid, oldest.id) || !this.h.requestPhone) return 'go'
    const r = this.h.requestPhone(jid, s.cutoff, HISTORY_IMPORT.phoneRequestsPerChat)
    if (r === 'unavailable') return 'go'
    if (r === 'busy') {
      this.lastWait = 'phone_busy'
      return 'wait'
    }
    s.phoneAsked = true
    this.save(s)
    this.lastWait = null
    this.h.diag('copiloto_history', `conversa ${s.index + 1} de ${s.order.length}: pedindo ao celular as mensagens antigas`)
    return 'wait'
  }

  /** Um lote da conversa de agora (ou, sem mais nada, a conversa termina e vem a pausa). */
  private async sendStep(s: HistoryImportState, b: EventBuilder, jid: string, now: number): Promise<number | null | undefined> {
    const repo = this.h.repo
    const L = HISTORY_IMPORT
    const head = '{"version":1,"events":['
    const overhead = Buffer.byteLength(head) + 2
    const batch: Array<{ id: string; json: string; ts: number }> = []
    let bytes = overhead
    let cursor = s.cursor
    let lastIncluded = s.cursor
    let full = false
    while (!full) {
      const page = repo.copiloto.historyPage(jid, s.cutoff, s.until, cursor, L.batchEvents)
      if (page.length === 0) break
      for (const p of page) {
        cursor = { ts: p.ts, row: p.row }
        const m = repo.getMessage(p.id)
        // a que vai pelo envio de sempre (a mais recente de um grupo parado) não entra de novo
        const built = m && m.jid === jid && b.message(m) === null ? b.historical(m) : null
        if (!built || built.jid !== jid) {
          lastIncluded = cursor
          continue
        }
        const { json } = serialize(built.event)
        const size = Buffer.byteLength(json) + 1
        if (overhead + size > L.batchBytes) {
          // um evento sozinho maior que o limite nunca passa
          lastIncluded = cursor
          continue
        }
        if (batch.length >= this.maxBatch || bytes + size > L.batchBytes) {
          full = true
          break
        }
        batch.push({ id: built.id, json, ts: p.ts })
        bytes += size
        lastIncluded = cursor
      }
      if (page.length < L.batchEvents) break
    }
    if (batch.length === 0) {
      this.finishChat(s, now, true)
      if (s.index >= s.order.length) this.complete(s, now)
      else this.save(s)
      return undefined
    }
    const res = await this.h.post(`${head}${batch.map((e) => e.json).join(',')}]}`)
    const after = this.h.clock.now()
    const cur = this.load()
    // pausado (ou recomeçado) durante a requisição: o lote conta, mas o estado gravado não é trocado
    const same = !!cur && cur.state === 'running' && cur.startedAt === s.startedAt && cur.index === s.index
    if (res.kind === 'http' && res.status === 401) {
      this.h.authFailed()
      return null
    }
    if (res.kind === 'network' || (res.status !== 200 && res.status !== 400 && res.status !== 413)) {
      this.failures++
      const delay = Math.min(L.retryMaxMs, L.retryMinMs * 2 ** (this.failures - 1))
      if (same) {
        cur.nextAt = after + delay
        this.save(cur)
      }
      this.lastWait = 'retry'
      this.h.diag('copiloto_history', `lote do histórico: status=${res.kind === 'network' ? 'rede' : res.status} tentativa=${this.failures} nova tentativa em ${Math.round(delay / 60_000)} min`)
      return L.gapMs
    }
    this.lastWait = null
    if (res.status === 413) {
      this.maxBatch = Math.max(1, Math.floor(batch.length / 2))
      this.h.diag('copiloto_history', `lote do histórico: status=413 eventos=${batch.length} lote dividido`)
      if (batch.length === 1 && same) {
        // um evento grande demais: pula ele
        cur.cursor = lastIncluded
        this.save(cur)
      }
      return L.gapMs
    }
    const statuses = new Map<string, string>()
    if (res.status === 200) {
      const list = (res.body as { results?: unknown } | null)?.results
      if (Array.isArray(list)) {
        for (const x of list) {
          const o = x as { id?: unknown; status?: unknown }
          if (typeof o?.id === 'string' && typeof o.status === 'string') statuses.set(o.id, o.status.slice(0, 32))
        }
      }
    }
    const invalid = batch.filter((e) => statuses.get(e.id) === 'invalid').length
    // 400, ou o lote inteiro recusado: o Copiloto ainda não aceita `historical`. Pausa (sem insistir); nada é perdido
    if (res.status === 400 || (invalid === batch.length && batch.length > 0)) {
      if (cur && cur.startedAt === s.startedAt) {
        cur.state = 'paused'
        cur.pausedBy = 'server'
        this.save(cur)
      }
      this.h.repo.logEvent('copiloto_history', `importação do histórico pausada: o Copiloto recusou o lote (status=${res.status} eventos=${batch.length})`)
      return L.gapMs
    }
    this.failures = 0
    this.maxBatch = Math.min(L.batchEvents, this.maxBatch * 2)
    const accepted = batch.filter((e) => statuses.get(e.id) !== 'invalid')
    const counts = new Map<string, number>()
    for (const e of batch) {
      const st = statuses.get(e.id) ?? 'sem_status'
      counts.set(st, (counts.get(st) ?? 0) + 1)
    }
    this.h.diag('copiloto_history', `lote do histórico: status=200 eventos=${batch.length} ${[...counts].map(([k, n]) => `${k}=${n}`).join(' ')}`)
    // o progresso vale mesmo pausado no meio (o lote foi aceito)
    const target = cur && cur.startedAt === s.startedAt && cur.index === s.index ? cur : null
    if (target) {
      target.cursor = lastIncluded
      target.messages += accepted.length
      target.invalid += invalid
      target.sent[jid] = (target.sent[jid] ?? 0) + accepted.length
      for (const e of accepted) if (target.oldestTs === null || e.ts < target.oldestTs) target.oldestTs = e.ts
      target.nextAt = after + L.gapMs
      this.save(target)
    }
    return L.gapMs
  }

  /** A conversa de agora terminou (ou foi pulada): a próxima depois da pausa sorteada. */
  private finishChat(s: HistoryImportState, now: number, pause: boolean): void {
    const jid = s.order[s.index]
    if (jid !== undefined) s.sent[jid] = s.sent[jid] ?? 0
    // a pausa só depois de uma conversa que pediu ao celular ou mandou algo (as vazias seguem direto)
    const worked = (jid !== undefined && (s.sent[jid] ?? 0) > 0) || s.phoneAsked
    s.index++
    s.phase = 'phone'
    s.phoneAsked = false
    s.cursor = null
    const L = HISTORY_IMPORT
    if (pause && worked && s.index < s.order.length) s.nextAt = now + L.pauseMinMs + Math.floor(this.h.rng() * (L.pauseMaxMs - L.pauseMinMs))
    if (s.index % 10 === 0 || s.index >= s.order.length) this.h.diag('copiloto_history', `importação: ${s.index} de ${s.order.length} conversa(s), ${s.messages} mensagem(ns)`)
  }

  private complete(s: HistoryImportState, now: number): void {
    s.state = 'done'
    s.finishedAt = now
    s.index = s.order.length
    this.save(s)
    this.lastWait = null
    this.h.repo.logEvent('copiloto_history', `importação do histórico concluída: ${s.order.length} conversa(s), ${s.messages} mensagem(ns)`)
  }

  /** Desligar a integração: a importação esquece tudo (ligada de novo, começa do zero pelo botão). */
  clear(): void {
    this.h.repo.deleteSetting(HISTORY_IMPORT_KEY)
    this.lastWait = null
  }
}
