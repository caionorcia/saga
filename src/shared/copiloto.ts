/**
 * Copiloto da Saga (v0.5.0): o SagaZap envia ao Copiloto o que acontece nas conversas dos mentorados cadastrados.
 * Contrato: `docs/superpowers/specs/2026-11-26-copiloto-integration.md`. Sem dependências: core e interface importam.
 */

import type { MembershipView, TeamGroupsView, TeamKey } from './membership'

/** Caminho obrigatório do endereço (a função do Copiloto que recebe os eventos). */
export const COPILOTO_PATH = '/functions/v1/sagazap-webhook'
export const COPILOTO_URL_MAX = 300

/** Endereço válido: https, sem usuário/senha, sem `?` nem `#`, terminando em `/functions/v1/sagazap-webhook`. */
export function isCopilotoUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > COPILOTO_URL_MAX) return false
  let u: URL
  try {
    u = new URL(v.trim())
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password || u.search || u.hash) return false
  return u.pathname.replace(/\/$/, '').endsWith(COPILOTO_PATH)
}

export const COPILOTO_TEXT = {
  invalidCode: 'Código do Copiloto inválido',
  invalidUrl: 'O endereço precisa começar com https:// e terminar em /functions/v1/sagazap-webhook.',
  needsSetup: 'Preencha o endereço e gere o código antes de ligar.',
  excludeNotGroup: 'Só dá para tirar do Copiloto uma conversa de grupo.',
  encryption: 'A criptografia do Windows não está disponível. O código não foi salvo.',
  network: 'Sem conexão com o Copiloto. Tente de novo.',
  server: 'O Copiloto não respondeu direito. Tente de novo mais tarde.',
  repairOff: 'Ligue o envio para o Copiloto antes de reenviar o histórico dos grupos.',
  historyOff: 'Ligue o envio para o Copiloto antes de buscar o histórico dos mentorados.',
  historyNoRoster: 'A lista de mentorados ainda não chegou do Copiloto. Clique em "Testar conexão" e tente de novo.',
  historyUnavailable: 'Esta versão do WhatsApp não permite buscar o histórico no celular.'
} as const

/** dd/mm (hora local) */
function dayMonth(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
}

/**
 * v0.8.3: o histórico dos grupos dos mentorados no Copiloto (só contagens, nunca nomes): a mensagem mais antiga já aceita
 * pelo Copiloto, em quantos grupos e quantas mensagens; e quantas ainda estão na fila.
 */
export interface CopilotoGroupHistory {
  /** epoch ms da mensagem de grupo mais antiga já aceita pelo Copiloto (null = nenhuma ainda) */
  oldestTs: number | null
  groups: number
  messages: number
  /** mensagens de grupo ainda na fila deste computador */
  pending: number
}

export function groupHistoryLine(h: CopilotoGroupHistory): string {
  const queued = h.pending > 0 ? ` (${h.pending} na fila)` : ''
  if (h.oldestTs === null || h.messages === 0) return `Histórico dos grupos: nenhuma mensagem de grupo enviada ao Copiloto ainda${queued}`
  return `Histórico dos grupos: mensagem mais antiga em ${dayMonth(h.oldestTs)}; ${h.groups} grupo(s), ${h.messages} mensagem(ns) enviadas ao Copiloto${queued}`
}

/**
 * v0.8.3: "Buscar no celular o histórico dos grupos" (pedidos ao celular, um a cada 20 s, no máximo 60 por dia).
 * v0.9.0: "Buscar no celular o histórico completo dos mentorados": conversas individuais e grupos, até o celular não ter mais.
 * - `running`: pedindo (ou esperando o ritmo, a conexão ou o dia seguinte, quando `capped`);
 * - `waiting_phone`: o celular não respondeu três vezes seguidas (desligado ou sem internet): para até clicar de novo;
 * - `done`: o celular não tinha mais nada antes da mais antiga de cada conversa.
 */
export interface GroupHistoryFetchView {
  state: 'running' | 'waiting_phone' | 'done'
  startedAt: number
  finishedAt: number | null
  /** conversas de mentorados (individuais e grupos) com mensagem guardada aqui (dá para pedir as anteriores) */
  groups: number
  /** desses, quantos já terminaram */
  done: number
  requests: number
  /** mensagens novas guardadas com as respostas do celular */
  received: number
  /** grupos de mentorados sem nenhuma mensagem aqui: sem ponto de partida, só reconectando o aparelho */
  noAnchor: number
  /** o limite do dia (60 pedidos) acabou: continua amanhã */
  capped: boolean
}

export function historyFetchLine(v: GroupHistoryFetchView): string {
  const progress = `${v.done} de ${v.groups} conversa(s) concluída(s) · ${v.requests} pedido(s) ao celular · ${v.received} mensagem(ns) nova(s)`
  if (v.state === 'done') return `Busca no celular concluída: ${progress}`
  if (v.state === 'waiting_phone') return `Busca no celular parada: o celular não respondeu. Deixe o celular ligado e com internet e clique de novo. ${progress}`
  return `Buscando no celular: ${progress}${v.capped ? ' · limite de pedidos de hoje atingido, continua amanhã' : ''}`
}

export function noAnchorLine(n: number): string {
  return `${n} grupo(s) precisam reconectar o aparelho para trazer o histórico`
}

/** v0.8.1: o último "Reenviar histórico dos grupos" (só contagens). */
export interface CopilotoGroupRepair {
  /** epoch ms */
  at: number
  /** grupos de mentorados com mensagens postas na fila */
  groups: number
  messages: number
  /** grupos de mentorados sem nenhuma mensagem guardada neste computador (nada a mandar) */
  empty: number
}

/**
 * v0.10.1: o último reenvio das mensagens de grupo pelo telefone de quem mandou (o automático depois da atualização ou o
 * botão "Reenviar histórico dos grupos"). Só contagens.
 */
export interface CopilotoSenderRepair {
  /** epoch ms */
  at: number
  /** mensagens de grupo que não são do mentor, postas de novo na fila (os mesmos ids) */
  messages: number
  /** dessas, quantas continuam sem o telefone de quem mandou */
  unresolved: number
  /**
   * v0.11.2 (diagnóstico, só contagens): de onde veio o telefone de quem mandou. `key`: a própria mensagem; `lid_pn`: os
   * pares do histórico, dos eventos e dos contatos; `participants`: a consulta dos grupos; `store`: o armazenamento local
   * do WhatsApp; `unresolved`: @lid sem telefone conhecido; `none`: a mensagem sem remetente guardado.
   */
  sources?: SenderSources
}

export interface SenderSources {
  key: number
  lid_pn: number
  participants: number
  store: number
  unresolved: number
  none: number
}

export const emptySenderSources = (): SenderSources => ({ key: 0, lid_pn: 0, participants: 0, store: 0, unresolved: 0, none: 0 })

/** A linha do registro de eventos (só contagens, nunca telefone, @lid ou nome). */
export function senderSourcesLine(s: SenderSources): string {
  return `remetentes dos grupos, origem do telefone: chave=${s.key} pares=${s.lid_pn} participantes=${s.participants} armazenamento=${s.store} sem telefone=${s.unresolved} sem remetente=${s.none}`
}

export function senderRepairLine(r: CopilotoSenderRepair): string {
  return `Remetentes dos grupos: ${r.messages} mensagens reenviadas; ${r.unresolved} ainda sem telefone identificado`
}

/** A linha que Configurações › Copiloto da Saga mostra depois do reenvio. */
export function groupRepairLine(r: CopilotoGroupRepair): string {
  return `Grupos: ${r.groups} grupo(s) e ${r.messages} mensagem(ns) colocados na fila para o Copiloto (${r.empty} grupo(s) sem nenhuma mensagem neste computador)`
}

/** O que a tela de configurações mostra. O código nunca volta para a interface: só se está configurado. */
export interface CopilotoStatus {
  enabled: boolean
  url: string | null
  hasCode: boolean
  /** eventos na fila esperando envio */
  pending: number
  /** epoch ms do último lote aceito pelo Copiloto */
  lastSentAt: number | null
  /** o último erro (texto curto, sem dados pessoais) e quando foi; null depois de um envio bem-sucedido */
  lastError: string | null
  lastErrorAt: number | null
  /** o Copiloto recusou o código (401): o envio está parado até gerar outro código ou testar de novo */
  authFailed: boolean
  /** telefones na lista de mentorados (cada celular vem nas duas formas, com e sem o 9) e quando ela chegou */
  rosterSize: number
  /** v0.12.0 (contrato v1.5): telefones da equipe da Saga no roster (`team_phones`, nas duas formas) */
  teamSize: number
  rosterAt: number | null
  /** v0.12.0: os grupos que o mentor tirou do Copiloto ("Não enviar este grupo ao Copiloto"), com o nome daqui */
  excludedGroups: CopilotoExcludedGroup[]
  /** conversas deste computador que são de mentorados (individuais e grupos) */
  chats: number
  /** v0.8.0 (contrato v1.2): "Enviar follow-ups do Copiloto automaticamente" (padrão: desligado) */
  autoFollowups: boolean
  /** v0.8.1: o último reenvio do histórico dos grupos (null = ainda não rodou) e se há um pedido esperando o roster */
  groupRepair: CopilotoGroupRepair | null
  groupRepairPending: boolean
  /** v0.10.1: o último reenvio pelos remetentes dos grupos (null = nunca) */
  senderRepair: CopilotoSenderRepair | null
  /** v0.8.3: o histórico dos grupos dos mentorados que já está no Copiloto */
  groupHistory: CopilotoGroupHistory
  /** v0.8.3: a última "Buscar no celular o histórico dos grupos" (null = nunca) */
  historyFetch: GroupHistoryFetchView | null
  /** v0.9.0 (contrato v1.3): as pesquisas do Copiloto respondidas (só contagens; nunca o texto procurado) */
  searches: CopilotoSearchStats
  /** v0.10.0: modo de teste dos follow-ups ligado até (epoch ms); null = desligado */
  followupTestUntil: number | null
  /** v0.10.0: conversas de follow-up (onboarding/sumido) em andamento */
  convosActive: number
  /** v0.14.0 (Adendo v2.2): campanhas no privado que ainda não saíram e o próximo envio já confirmado */
  campaigns: CampaignQueueStats
  /** v0.15.0: "Enviar campanhas automaticamente" (padrão: desligado) */
  autoCampaigns: boolean
  /** v0.15.0: as campanhas automáticas estão pausadas (o WhatsApp sinalizou excesso de envios); null = não */
  campaignBrake: CampaignBrake | null
  /** v0.15.0: campanhas automáticas não tocadas esperando você (o "N" do diálogo ao ligar a opção); 0 = sem diálogo */
  campaignsAdoptable: number
  /**
   * v0.15.2: mensagens do Copiloto (avulso) não tocadas esperando você fora do envio automático (o "N" do diálogo ao ligar
   * a opção e do botão "Enviar automaticamente as N pendentes do Copiloto"); 0 durante a espera de 24 h depois de vincular
   */
  followupsAdoptable: number
  /** v0.15.2: os follow-ups no envio automático esperando a hora (quantos e a próxima hora marcada; null = sem hora) */
  autoFollowupsQueue: { count: number; nextAt: number | null }
  /** v0.18.0: o limite diário configurado dos follow-ups automáticos (Configurações › Envio de mensagens); ausente = 30 */
  autoFollowupsPerDay?: number
  /** v0.11.0 (Adendo v1.4): a conferência dos grupos da mentoria (grupos escolhidos e o último resultado de cada) */
  membership: MembershipView
  /** v0.17.0 (Adendo v3.1): os grupos da equipe (coletivos fora da conferência; o Copiloto pode responder neles) */
  team?: TeamGroupsView
  /** v0.16.0 (Adendo v3.0): anexos que subiram ao Copiloto hoje (dia local) e quantos esperam (download ou subida) */
  media?: { uploadedToday: number; queued: number }
  /** v0.16.0: mensagens dos grupos coletivos já aceitas pelo Copiloto (só contagem) */
  collectiveMessages?: number
  /** v0.19.0 (Adendo v3.2): o "Importar histórico (12 meses)" (só contagens; ausente = versão anterior) */
  historyImport?: HistoryImportView
}

/** v0.19.0 (Adendo v3.2): o que os botões do "Importar histórico (12 meses)" pedem. */
/** v0.19.1: `_local` = só o que já está neste computador (nada é pedido ao celular). */
export type HistoryImportAction = 'start' | 'pause' | 'resume' | 'restart' | 'start_local' | 'resume_local' | 'restart_local'
export const HISTORY_IMPORT_ACTIONS: ReadonlySet<string> = new Set<HistoryImportAction>(['start', 'pause', 'resume', 'restart', 'start_local', 'resume_local', 'restart_local'])

/**
 * Por que a importação não anda agora (a tela explica em português simples):
 * - `copiloto`: o envio ao Copiloto está desligado ou o código foi recusado;
 * - `roster`: a lista de mentorados ainda não chegou;
 * - `whatsapp`: o WhatsApp não está conectado (ou conectou há menos de 1 min);
 * - `paused_all`: "Pausar tudo" está ligado;
 * - `brake`: o WhatsApp sinalizou excesso (freio das campanhas automáticas): nada é pedido ao celular;
 * - `phone_busy`: a busca manual no celular está em andamento (a importação espera ela acabar);
 * - `retry`: o Copiloto não respondeu (rede, 429, 5xx): nova tentativa com espera crescente;
 * - `live`: mensagens novas saindo primeiro.
 */
export type HistoryImportWait = 'copiloto' | 'roster' | 'whatsapp' | 'paused_all' | 'brake' | 'phone_busy' | 'retry' | 'live'

export interface HistoryImportView {
  /** `idle`: nunca rodou; `paused`: pelo botão ou parada sozinha (`pausedBy`); `done`: terminou */
  state: 'idle' | 'running' | 'paused' | 'done'
  /** `user`: "Pausar"; `server`: o Copiloto ainda não aceita o histórico; `phone`: o celular não respondeu */
  pausedBy: 'user' | 'server' | 'phone' | null
  wait: HistoryImportWait | null
  /** o que está fazendo na conversa de agora (`pause`: o intervalo entre uma conversa e outra) */
  phase: 'phone' | 'send' | 'pause' | null
  startedAt: number | null
  finishedAt: number | null
  /** o limite fixo do começo: 12 meses antes do início (epoch ms) */
  cutoff: number | null
  /** conversas na lista e quantas já terminaram */
  total: number
  done: number
  /** mensagens aceitas pelo Copiloto e a mais antiga delas (epoch ms; null = nenhuma ainda) */
  messages: number
  oldestTs: number | null
  /** v0.19.1: só o que já está neste computador (nada é pedido ao celular) */
  localOnly: boolean
}

export const HISTORY_IMPORT_TEXT = {
  start: 'Importar histórico (12 meses)',
  startLocal: 'Importar só o que já está no computador',
  restart: 'Importar de novo',
  restartLocal: 'Importar de novo, só do computador',
  pause: 'Pausar',
  resume: 'Continuar pedindo ao celular',
  resumeLocal: 'Continuar só com o que está no computador',
  confirmRestart:
    'Importar de novo? Tudo dos últimos 12 meses é enviado outra vez. O Copiloto não duplica nada (cada mensagem tem o mesmo código), mas leva o mesmo tempo da primeira vez.',
  off: 'Ligue o envio para o Copiloto antes de importar o histórico.',
  noRoster: 'A lista de mentorados ainda não chegou do Copiloto. Clique em "Testar conexão" e tente de novo.',
  serverRefused: 'O Copiloto ainda não aceita o histórico — tente de novo depois.',
  phoneSilent: 'O celular não respondeu. Deixe o celular ligado e com internet e clique em "Continuar".'
} as const

const WAIT_TEXT: Record<HistoryImportWait, string> = {
  copiloto: 'esperando o envio para o Copiloto voltar a funcionar',
  roster: 'esperando a lista de mentorados chegar do Copiloto',
  whatsapp: 'esperando o WhatsApp conectar',
  paused_all: 'esperando você tirar o "Pausar tudo"',
  brake: 'em espera: o WhatsApp pediu calma (veja o aviso das campanhas automáticas)',
  phone_busy: 'esperando a busca no celular terminar',
  retry: 'o Copiloto não respondeu; tenta de novo sozinho daqui a pouco',
  live: 'mensagens novas saindo primeiro'
}

/** dd/mm/aaaa (hora local) */
export function dayMonthYear(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

/** O resumo do fim: "Histórico importado: N conversas, M mensagens, a mais antiga de DD/MM/AAAA". */
export function historyImportSummary(v: Pick<HistoryImportView, 'done' | 'messages' | 'oldestTs'>): string {
  const convs = `${v.done} ${v.done === 1 ? 'conversa' : 'conversas'}`
  const msgs = `${v.messages} ${v.messages === 1 ? 'mensagem' : 'mensagens'}`
  return `Histórico importado: ${convs}, ${msgs}${v.oldestTs !== null ? `, a mais antiga de ${dayMonthYear(v.oldestTs)}` : ''}`
}

/** A linha da importação em Configurações › Copiloto da Saga (null = nunca rodou). */
export function historyImportLine(v: HistoryImportView): string | null {
  if (v.state === 'idle') return null
  if (v.state === 'done') return historyImportSummary(v)
  const current = Math.min(v.done + 1, v.total)
  const sent = `${v.messages} ${v.messages === 1 ? 'mensagem enviada' : 'mensagens enviadas'}`
  if (v.state === 'paused') {
    if (v.pausedBy === 'server') return `${HISTORY_IMPORT_TEXT.serverRefused} (${v.done} de ${v.total} conversas, ${sent})`
    if (v.pausedBy === 'phone') return `Importação parada: ${HISTORY_IMPORT_TEXT.phoneSilent} (${v.done} de ${v.total} conversas)`
    return `Importação pausada em ${v.done} de ${v.total} conversas (${sent})`
  }
  const doing = v.phase === 'phone' ? ' · pedindo ao celular as mensagens antigas' : v.phase === 'pause' ? ' · pausa entre conversas' : v.localOnly ? ' · só o que está no computador' : ''
  const waiting = v.wait ? ` · ${WAIT_TEXT[v.wait]}` : ''
  return `Importando ${current} de ${v.total} conversas · ${sent}${doing}${waiting}`
}

/** v0.12.0: um grupo tirado do Copiloto à mão (o JID fica só neste computador). */
export interface CopilotoExcludedGroup {
  jid: string
  name: string
}

/** v0.9.0: quantas pesquisas do Copiloto foram respondidas hoje (dia local) e quando foi a última. */
export interface CopilotoSearchStats {
  today: number
  /** epoch ms da última respondida (null = nenhuma ainda) */
  lastAt: number | null
}

/** A linha de Configurações › Copiloto da Saga. */
/** v0.16.0 (Adendo v3.0): "Anexos: X enviados hoje, Y na fila" (só contagens). */
export function mediaLine(m: { uploadedToday: number; queued: number }): string {
  return `Anexos: ${m.uploadedToday} ${m.uploadedToday === 1 ? 'enviado' : 'enviados'} hoje, ${m.queued} na fila`
}

/** v0.16.0: "Grupos coletivos: N mensagens enviadas" (só contagem). */
export function collectiveLine(n: number): string {
  return `Grupos coletivos: ${n} ${n === 1 ? 'mensagem enviada' : 'mensagens enviadas'}`
}

export function searchesLine(s: CopilotoSearchStats, now: number = Date.now()): string {
  const n = s.today === 1 ? '1 respondida hoje' : `${s.today} respondidas hoje`
  if (s.lastAt === null) return `Pesquisas do Copiloto: ${n}`
  const d = new Date(s.lastAt)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const today = new Date(now)
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate()
  return `Pesquisas do Copiloto: ${n} · última às ${hm}${sameDay ? '' : ` de ${dayMonth(s.lastAt)}`}`
}

/** v0.8.1: "Reenviar histórico dos grupos". */
export type CopilotoRepairResult = { ok: true; status: CopilotoStatus } | { ok: false; message: string }

export interface CopilotoPatch {
  enabled?: boolean
  /** v0.8.0: "Enviar follow-ups do Copiloto automaticamente" */
  autoFollowups?: boolean
  /** v0.10.0: "Modo de teste dos follow-ups" (1 dia = 2 min; desliga sozinho em 2 h) */
  followupTest?: boolean
  /** `''` apaga o endereço */
  url?: string
  /** v0.12.0: "Não enviar este grupo ao Copiloto" (`excluded: false` desfaz) */
  excludeGroup?: { jid: string; excluded: boolean }
  /** v0.17.0 (Adendo v3.1): escolhe (ou tira, com `jid: null`) um dos grupos da equipe */
  teamGroup?: { key: TeamKey; jid: string | null }
  /** v0.15.0: "Enviar campanhas automaticamente" */
  autoCampaigns?: boolean
  /** v0.15.0: "Liberar" as campanhas automáticas pausadas pelo freio (só `true`) */
  releaseCampaignBrake?: boolean
  /** v0.15.0: junto com `autoCampaigns: true`, "Sim" no diálogo: as campanhas que já esperavam também saem sozinhas */
  adoptWaitingCampaigns?: boolean
  /**
   * v0.15.2: as mensagens do Copiloto (avulso) que já esperavam: `true` = "Sim" (entram no envio automático, com todas as
   * travas; com a opção ligada, ou junto com `autoFollowups: true`), `false` = "Só as novas" (só responde o diálogo da
   * primeira abertura)
   */
  adoptWaitingFollowups?: boolean
}

export type CopilotoSaveResult = { ok: true; status: CopilotoStatus } | { ok: false; message: string }

/** "Gerar código": o código aparece só esta vez. */
export type CopilotoCodeResult = { ok: true; code: string } | { ok: false; message: string }

/** "Testar conexão": quantos telefones de mentorados o Copiloto mandou e quantas conversas daqui são deles. */
export type CopilotoTestResult = { ok: true; phones: number; chats: number } | { ok: false; message: string }

// --- v0.7.0: follow-up do Copiloto (contrato v1.1) ---

/**
 * Estado local de um follow-up escrito pela equipe no Copiloto:
 * - `waiting`: o aviso está na conversa, esperando o mentor ("Abrir para enviar" ou "Recusar");
 * - `sending`: o mentor confirmou o envio (mensagem avulsa na fila, enviando, ou de estado desconhecido);
 * - `sent`: saiu (o eco confirmou) · `declined`: o mentor recusou · `failed`: não dá para enviar (fora dos 30 dias,
 *   conversa não encontrada) · `cancelled`: a equipe cancelou no Copiloto antes do envio.
 */
export type FollowupStatus = 'waiting' | 'sending' | 'sent' | 'declined' | 'failed' | 'cancelled'

export const FOLLOWUP_LIMITS = {
  /** o servidor manda no máximo 50 por vez */
  pendingMax: 50,
  textChars: 4000,
  authorChars: 80,
  /** o motivo da recusa (digitado pelo mentor) vai com no máximo 200 caracteres */
  reasonChars: 200,
  /** atualizações por pedido (`followup_update`) */
  updatesMax: 100,
  /** a busca de follow-ups novos: v0.16.0 (Adendo v3.0) a cada 30 s enquanto a integração está ligada (antes 5 min) */
  pollEveryMs: 30_000,
  /** v0.16.0: com eventos na fila (carga grande), a busca espera a vez deles, mas nunca mais que isto */
  maxPollDelayMs: 60_000,
  /** o aviso de enviado/recusado/sem envio continua visível na conversa por este tempo */
  recentMs: 12 * 60 * 60_000
} as const

/**
 * v0.8.0 (contrato v1.2): envio automático dos follow-ups marcados `auto_send: true`, com a opção ligada. Sai pelo mesmo
 * caminho da mensagem avulsa (todas as travas), sem a tela de confirmação e nunca com "Forçar envio".
 */
export const FOLLOWUP_AUTO = {
  /** envios automáticos por dia (dia do computador); o excedente fica para o dia seguinte */
  perDay: 30,
  /** fora do horário: sai no próximo horário permitido + um atraso sorteado entre 7 e 25 min (nunca na abertura) */
  jitterMinMs: 7 * 60_000,
  jitterMaxMs: 25 * 60_000,
  /** a conexão precisa estar de pé há este tempo (estável) */
  stableMs: 60_000,
  /** tentativas automáticas de um mesmo item que não chegaram a sair (conexão caiu antes etc.); depois, o cartão */
  maxAttempts: 3,
  /** um limitador do WhatsApp (hora/dia) que só libera depois disso: espera, sem pôr na fila (expiraria lá) */
  /**
   * v1.2.1: a conferência com o Copiloto antes de pôr um automático na fila falhou (rede, 5xx): todos os automáticos
   * esperam 5 → 10 → 20 → 30 min (no máximo); volta ao começo na primeira resposta boa
   */
  pollBackoffMinMs: 5 * 60_000,
  pollBackoffMaxMs: 30 * 60_000
} as const

/** Por que um envio automático ainda não saiu (a linha de estado na conversa). */
/** v0.15.2: `brake` = o freio dos envios automáticos; `outside_hours` = fora do horário de envio, sai na hora marcada */
export type FollowupAutoWait = 'connection' | 'daily_cap' | 'no_hours' | 'busy' | 'copiloto' | 'brake' | 'outside_hours' | null

/** v0.8.0: o envio automático de um follow-up, como a interface vê; null no follow-up = cartão da v1.1. */
export interface FollowupAuto {
  /** `scheduled`: espera o horário (`at`) · `sending`: na fila/digitando/enviando · `sent`: saiu */
  state: 'scheduled' | 'sending' | 'sent'
  /** epoch ms do envio escolhido (em `scheduled`); null = ainda sem horário (ex.: nenhum dia liberado) */
  at: number | null
  wait: FollowupAutoWait
  /** em `sending`: ainda na fila (dá para "Não enviar") */
  canCancel: boolean
  /** v0.18.0: o limite diário configurado (em `daily_cap`: "limite de N por dia"); ausente = o padrão */
  perDay?: number
}

/** Motivos curtos do contrato (`reason` do `followup_update`). */
export const FOLLOWUP_REASON = {
  declined: 'recusado_pelo_mentor',
  outside30: 'fora_30_dias',
  notFound: 'conversa_nao_encontrada',
  /** v0.16.0 (Adendo v3.0): o anexo do avulso não pôde ser baixado (expirou, grande demais, tipo não aceito) */
  attachment: 'anexo_indisponivel',
  /** v0.17.0 (Adendo v3.1): resposta para um grupo coletivo que é só de leitura (as comunidades e o SOS Tráfego) */
  readOnly: 'grupo_somente_leitura',
  /** v0.17.0: resposta para um grupo coletivo que o mentor tirou do Copiloto à mão (a exclusão vale) */
  excluded: 'grupo_excluido',
  /** v0.17.0: onboarding/sumido num grupo coletivo (lá só vale o avulso) */
  collectiveOnlyAvulso: 'grupo_coletivo_so_avulso'
} as const

/** Um follow-up, como a interface vê (o alvo do Copiloto não sai do processo principal). */
export interface FollowupView {
  id: string
  /** a conversa local deste follow-up */
  jid: string
  text: string
  author: string | null
  /** epoch ms: quando a equipe escreveu */
  createdAt: number
  status: FollowupStatus
  /** a mensagem avulsa que leva este follow-up (o mesmo id do rascunho) */
  sendId: number | null
  /** o texto que saiu (o mentor pode ter editado) */
  finalText: string | null
  sentAt: number | null
  /** motivo curto da recusa ou do "não dá para enviar" (o que vai ao Copiloto) */
  reason: string | null
  /** o último envio deste follow-up não saiu (falhou, expirou, cancelado): o motivo; o aviso volta a esperar */
  sendError: string | null
  /** v0.8.0: envio automático (opção ligada e item marcado pelo Copiloto); null = cartão "Abrir para enviar" */
  auto: FollowupAuto | null
  /** v0.16.0 (Adendo v3.0): o anexo que vai junto (só o tipo e o nome; `ready` = já baixado, pode sair) */
  media?: AttachmentView | null
}

/** v0.16.0: o anexo de um envio ou de um follow-up, como a interface mostra (nunca o endereço nem o caminho). */
export interface AttachmentView {
  kind: 'image' | 'audio' | 'video' | 'document'
  fileName: string | null
  ptt: boolean
  ready: boolean
}

/** v0.16.0: o nome do tipo de anexo na tela. */
export function attachmentLabel(a: Pick<AttachmentView, 'kind' | 'fileName' | 'ptt'>): string {
  const kind = a.kind === 'image' ? 'imagem' : a.kind === 'video' ? 'vídeo' : a.kind === 'audio' ? (a.ptt ? 'áudio de voz' : 'áudio') : 'documento'
  return a.fileName ? `${kind}: ${a.fileName}` : kind
}

export const FOLLOWUP_TEXT = {
  outside30: 'O SagaZap só envia para quem mandou mensagem nos últimos 30 dias. Esta mensagem do Copiloto foi devolvida à equipe.',
  done: 'Esta mensagem do Copiloto já foi enviada, recusada ou cancelada.',
  notFound: 'Mensagem do Copiloto não encontrada.',
  mediaPending: 'O anexo desta mensagem ainda está sendo baixado. Tente de novo em alguns segundos.',
  /** v0.17.0 (Adendo v3.1): o grupo coletivo ficou só de leitura ou foi tirado do Copiloto depois que a resposta chegou */
  collectiveBlocked: 'Esta mensagem do Copiloto não pode sair neste grupo. Ela foi devolvida à equipe.'
} as const

export type FollowupOpenResult =
  | { ok: true; followup: FollowupView }
  | { ok: false; code: 'fora_30_dias' | 'done' | 'not_found' | 'disabled' | 'media_pending'; message: string }

/** Texto do motivo para o mentor (os códigos do contrato viram frases). */
export function followupReasonText(reason: string | null): string | null {
  if (!reason) return null
  if (reason === FOLLOWUP_REASON.attachment) return 'o anexo não pôde ser baixado (indisponível, grande demais ou de um tipo não aceito)'
  if (reason === FOLLOWUP_REASON.readOnly) return 'este grupo é só de leitura para o Copiloto (não recebe respostas)'
  if (reason === FOLLOWUP_REASON.excluded) return "o grupo está em 'Grupos que não vão ao Copiloto'"
  if (reason === FOLLOWUP_REASON.outside30) return 'fora dos 30 dias (o mentorado não escreveu no último mês)'
  if (reason === FOLLOWUP_REASON.notFound) return 'conversa não encontrada neste computador'
  if (reason === FOLLOWUP_REASON.declined) return 'recusada por você'
  return reason
}

// --- v0.10.0: follow-ups de conversa (contrato v2: onboarding e sumido) ---

/** Os tipos de follow-up do contrato v2 (`avulso` continua sendo o cartão da v1.1). */
export type FollowupType = 'avulso' | 'onboarding' | 'sumido'
/** Os tipos que viram uma conversa conduzida pela IA (o mentor confirma cada mensagem). */
export type ConvoType = 'onboarding' | 'sumido'

/**
 * Estado local de uma conversa de follow-up:
 * - `active`: as tentativas da cadência, esperando a primeira resposta · `responded`: a pessoa respondeu (a IA continua
 *   rumo ao objetivo);
 * - finais: `scheduled` (sumido: reunião marcada), `completed` (onboarding: tudo cumprido), `no_reply`, `declined`
 *   (o mentor encerrou), `failed` (não dá para conduzir: conversa não encontrada, fora do grupo…), `cancelled` (a equipe
 *   parou no Copiloto: só local, sem relatório).
 */
export type ConvoStatus = 'active' | 'responded' | 'scheduled' | 'completed' | 'no_reply' | 'declined' | 'failed' | 'cancelled'

/** Os estados que encerram a conversa. */
export const CONVO_FINAL: ReadonlySet<ConvoStatus> = new Set(['scheduled', 'completed', 'no_reply', 'declined', 'failed', 'cancelled'])

/** O objetivo que o Copiloto mandou (`goal` do contrato v2), já conferido. */
export interface ConvoGoal {
  /** pendências do onboarding (vazio no sumido) */
  pendingItems: string[]
  /** o único link que a IA pode mandar (https) */
  schedulingLink: string | null
  note: string | null
  /** dias, contados do começo, em que a IA escreve se a pessoa não respondeu */
  cadenceDays: number[]
  /** `auto` é para depois: por enquanto vale como `confirm` */
  sendMode: 'confirm' | 'auto'
  /** v2.1: instruções do dono do Copiloto (tom, conduta) para a IA; nunca valem mais que as regras fixas */
  guidelines: string | null
  /** v2.1: o dia (contado do começo) em que encerra sem resposta/sem cumprir; null = no último dia da cadência */
  endDay: number | null
  /** v2.1: a reunião que a IA deve marcar (o `schedulingLink` é o link dela) */
  meeting: { name: string; mentor: string | null } | null
  /** v2.1: todas as reuniões, cada uma com o seu link (https) */
  meetings: Array<{ name: string; mentor: string | null; link: string }>
}

/** Os únicos links que a IA pode mandar: o da agenda e os das reuniões que vieram com o follow-up. */
export function allowedLinks(g: Pick<ConvoGoal, 'schedulingLink' | 'meetings'>): string[] {
  return [...new Set([g.schedulingLink, ...g.meetings.map((m) => m.link)].filter((x): x is string => !!x))]
}

export const CONVO_LIMITS = {
  /** sem `end_day`: encerra no último dia da cadência + esta folga (em dias), para uma resposta a caminho */
  graceDays: 2,
  /** mensagens seguidas do mentorado: espera 1 min de silêncio antes de pedir a resposta à IA (uma chamada só) */
  replyDebounceMs: 60_000,
  /** resumo do `followup_update` */
  summaryChars: 500,
  itemsMax: 20,
  itemChars: 300,
  noteChars: 1000,
  linkChars: 500,
  /** v2.1: a cadência é a que vier (só conferida): até 30 dias de contato, cada um até o dia 365 */
  cadenceMax: 30,
  cadenceDayMax: 365,
  guidelinesChars: 4000,
  meetingsMax: 20,
  nameChars: 120,
  /** o rascunho da IA (o mentor pode editar até o limite da mensagem avulsa) */
  draftChars: 1500,
  /** mensagens do grupo que vão para a IA (dos últimos 30 dias) */
  contextMessages: 60
} as const

/** Modo de teste dos follow-ups (Configurações › Copiloto da Saga): 1 dia = 2 min, desliga sozinho em 2 h. */
export const CONVO_TEST = {
  dayMs: 2 * 60_000,
  durationMs: 2 * 60 * 60_000
} as const

/** Motivos curtos (`reason`) das conversas. */
export const CONVO_REASON = {
  declined: 'recusado_pelo_mentor',
  notFound: 'conversa_nao_encontrada',
  notGroup: 'alvo_nao_e_grupo',
  notMember: 'mentor_fora_do_grupo',
  noHistory: 'sem_historico_do_mentor',
  noSchedule: 'sem_agendamento',
  linkNotAllowed: 'link_nao_permitido'
} as const

/** O rascunho (uma mensagem de cada vez) que espera o mentor, como a interface vê. */
export interface ConvoDraftView {
  /** muda a cada rascunho novo (a interface guarda a edição por id) */
  id: string
  /** `attempt`: tentativa da cadência · `reply`: resposta a uma mensagem do mentorado */
  kind: 'attempt' | 'reply'
  /** a tentativa (1..total) quando `kind === 'attempt'` */
  attempt: number | null
  text: string
  /**
   * `ready`: esperando "Enviar" · `approved`: o mentor confirmou, sai no horário (`at`) · `sending`: na fila/saindo ·
   * `unknown`: o WhatsApp não confirmou (nunca reenviado; conferido pela conversa)
   */
  state: 'ready' | 'approved' | 'sending' | 'unknown'
  /** em `approved`: quando sai (horário permitido + 7..25 min); null = assim que possível */
  at: number | null
  /** o envio anterior deste rascunho não saiu (o motivo); volta a esperar o "Enviar" */
  sendError: string | null
  forced: boolean
}

/** Uma conversa de follow-up, como a interface vê. */
export interface ConvoView {
  id: string
  jid: string
  type: ConvoType
  author: string | null
  createdAt: number
  status: ConvoStatus
  goal: ConvoGoal
  /** pendências que o mentor confirmou como cumpridas */
  itemsDone: string[]
  /** mensagens da cadência que saíram */
  attemptsSent: number
  /** a próxima tentativa (1..total), ou null se acabaram */
  nextAttempt: number | null
  attemptTotal: number
  /** quando a próxima tentativa vence (epoch ms) */
  nextAttemptAt: number | null
  lastAttemptAt: number | null
  repliedAt: number | null
  draft: ConvoDraftView | null
  /** a IA está escrevendo agora */
  drafting: boolean
  /** a pessoa pediu algo que só o mentor decide: sem rascunho, esperando ele */
  needsYou: string | null
  /** a IA não conseguiu escrever (sem chave, teto de gasto…): texto curto */
  aiError: string | null
  /** sugestões da IA que o mentor confirma (nunca viram estado final sozinhas) */
  suggestScheduled: boolean
  suggestItems: string[]
  summary: string | null
  reason: string | null
  /** agora fora do horário de envio (o cartão oferece "Forçar envio") */
  outsideHours: boolean
}

/** Ações do cartão. */
export type ConvoAction =
  | { kind: 'send'; draftId: string; text: string; forced?: boolean }
  | { kind: 'skip' }
  | { kind: 'decline' }
  | { kind: 'scheduled' }
  | { kind: 'item'; item: string; done: boolean }
  | { kind: 'complete' }
  | { kind: 'dismiss_suggestion' }
  | { kind: 'dismiss_needs_you' }
  | { kind: 'retry' }
  | { kind: 'cancel_send' }

export type ConvoActionResult = { ok: true; convo: ConvoView } | { ok: false; message: string }

/** "Follow-up Sumido — tentativa 2 de 4" */
export function convoTitle(c: Pick<ConvoView, 'type' | 'draft' | 'attemptTotal' | 'status'>): string {
  const name = c.type === 'sumido' ? 'Follow-up Sumido' : 'Follow-up Onboarding'
  if (c.draft?.kind === 'attempt' && c.draft.attempt !== null) return `${name} — tentativa ${c.draft.attempt} de ${c.attemptTotal}`
  if (c.draft?.kind === 'reply') return `${name} — resposta`
  return name
}

/** O texto do estado final para o cartão. */
export function convoStatusText(s: ConvoStatus): string {
  switch (s) {
    case 'scheduled':
      return 'Reunião marcada ✓'
    case 'completed':
      return 'Onboarding concluído ✓'
    case 'no_reply':
      return 'Encerrado sem resposta'
    case 'declined':
      return 'Encerrado por você'
    case 'failed':
      return 'Não foi possível conduzir'
    case 'cancelled':
      return 'Parado pela equipe no Copiloto'
    case 'responded':
      return 'Respondeu'
    default:
      return 'Aguardando resposta'
  }
}

// --- v0.14.0: campanha no privado (Adendo v2.2; o dono do Copiloto chama de "v1.5") ---

/**
 * Estado local de uma campanha:
 * - `waiting`: o cartão "Campanha — mensagem pronta" espera o mentor · `approved`: o mentor clicou "Enviar"; sai no
 *   horário escolhido (ritmo próprio das campanhas) · `sending`: na fila do WhatsApp/saindo (ou de estado desconhecido);
 * - `sent`: saiu, esperando resposta · `responded`: a pessoa respondeu (relatado; uma resposta nova relata de novo);
 * - finais: `no_reply` (passaram `end_day` dias sem resposta), `declined` (o mentor recusou), `failed` (conversa não
 *   encontrada, sem histórico…), `cancelled` (a equipe parou no Copiloto: só local, sem relatório).
 */
export type CampaignStatus = 'waiting' | 'approved' | 'sending' | 'sent' | 'responded' | 'no_reply' | 'declined' | 'failed' | 'cancelled'

/** Os estados em que a campanha ainda não saiu (contam como "na fila"). */
export const CAMPAIGN_UNSENT: ReadonlySet<CampaignStatus> = new Set(['waiting', 'approved', 'sending'])
/** Os estados que encerram a campanha. */
export const CAMPAIGN_FINAL: ReadonlySet<CampaignStatus> = new Set(['no_reply', 'declined', 'failed', 'cancelled'])

/** Como a pessoa respondeu ao convite (o `outcome` do `responded`). */
export type CampaignOutcome = 'accepted' | 'declined' | 'unclear'

export const CAMPAIGN_LIMITS = {
  /** no máximo um envio de campanha a cada 5 min (no computador todo), além do ritmo de sempre do WhatsApp */
  gapMs: 5 * 60_000,
  /** a janela das campanhas, em Brasília (fuso fixo, independente do horário de envio do app): 08:00 até 20:00 */
  windowStartMin: 8 * 60,
  windowEndMin: 20 * 60,
  timeZone: 'America/Sao_Paulo',
  /** depois das 20:00: o dia seguinte às 08:00 + 1..10 min sorteados */
  jitterMinMs: 60_000,
  jitterMaxMs: 10 * 60_000,
  /** a cada intervalo de 5 min, até 1 min sorteado a mais */
  gapJitterMs: 60_000,
  /** `end_day` ausente: 7 dias sem resposta → `no_reply` */
  defaultEndDays: 7,
  /** respostas novas continuam sendo relatadas até 30 dias depois do envio */
  trackMs: 30 * 86_400_000,
  /** respostas seguidas: espera 1 min de silêncio antes de resumir (uma chamada à IA) */
  replyDebounceMs: 60_000,
  summaryChars: 500,
  textChars: 4000
} as const

/**
 * v0.15.1 (Adendo v2.3): a janela de envio que o Copiloto manda por campanha (`goal.send_window`). Substitui a janela
 * fixa 08:00–20:00, mas nunca sai de 06:00–22:00 em Brasília.
 */
export const CAMPAIGN_WINDOW = {
  clampStartMin: 6 * 60,
  clampEndMin: 22 * 60,
  maxPerDayMax: 200,
  /** espaçamento mínimo entre envios da mesma campanha: (fim − início) / max_per_day, nunca menos que 5 min */
  minSpacingMs: 5 * 60_000
} as const

export const CAMPAIGN_REASON = {
  declined: 'recusado_pelo_mentor',
  notFound: 'conversa_nao_encontrada',
  /** a conversa individual existe mas não tem nenhuma mensagem guardada (nunca começar conversa) */
  noHistory: 'sem_historico'
} as const

/** A linha de Configurações › Copiloto da Saga. */
export interface CampaignQueueStats {
  /** campanhas que ainda não saíram (esperando você, confirmadas ou saindo) */
  queued: number
  /** o próximo envio já confirmado (epoch ms); null = nenhum */
  nextAt: number | null
}

/** Uma campanha, como a interface vê. */
export interface CampaignView {
  id: string
  jid: string
  author: string | null
  createdAt: number
  status: CampaignStatus
  /** a mensagem pronta que veio do Copiloto */
  text: string
  /** o texto confirmado (o mentor pode ter editado); vai ao Copiloto como `final_text` */
  finalText: string | null
  /** nunca sai antes disso (epoch ms) */
  sendAfter: number
  /** em `approved`: quando sai (epoch ms) */
  plannedAt: number | null
  /** em `sending`: o WhatsApp não confirmou (nunca reenviado) */
  unknown: boolean
  sentAt: number | null
  repliedAt: number | null
  outcome: CampaignOutcome | null
  summary: string | null
  reason: string | null
  /** o envio anterior não saiu (o motivo); o cartão volta a esperar o "Enviar" */
  sendError: string | null
  /** quando vira "sem resposta" (epoch ms), depois de sair */
  noReplyAt: number | null
  /** v0.15.0: envio automático (as duas chaves ligadas); null = o cartão de confirmação */
  auto?: CampaignAuto | null
  /** v0.15.1: a campanha tem limite por dia (janela do Copiloto): quantos dela já saíram hoje e o limite; null = sem */
  limit?: { today: number; max: number } | null
}

/**
 * v0.15.0: envio automático das campanhas. Só com as duas chaves: o item veio com `goal.send_mode: "auto"` E a opção
 * "Enviar campanhas automaticamente" está ligada (recebido depois de ligar). Mesmo ritmo das confirmadas (nunca antes
 * de `send_after`, 1 a cada 5 min, 08:00–20:00 em Brasília) e mais um teto diário próprio; o freio para tudo quando o
 * WhatsApp dá sinal de excesso de envios.
 */
export const CAMPAIGN_AUTO = {
  /** envios automáticos de campanha por dia (dia de Brasília); o excedente fica para o dia seguinte */
  perDay: 40,
  /** tentativas automáticas de um item que não chegaram a sair (conexão caiu antes etc.); depois, o cartão */
  maxAttempts: 3,
  /** falhas seguidas de envios automáticos de campanha que acionam o freio */
  brakeFailures: 2,
  /** conexão substituída/desconectada até este tempo depois de um envio automático de campanha: freio */
  stopAfterSendMs: 15 * 60_000
} as const

/** Por que uma campanha automática ainda não saiu (a linha de estado na conversa). */
export type CampaignAutoWait = 'connection' | 'daily_cap' | 'busy' | 'copiloto' | 'brake' | null

/** v0.15.0: o envio automático de uma campanha, como a interface vê. */
export interface CampaignAuto {
  /** `scheduled`: espera o horário (`at`) · `sending`: na fila/digitando/enviando */
  state: 'scheduled' | 'sending'
  at: number | null
  wait: CampaignAutoWait
  /** "Não enviar" ainda dá (esperando ou só na fila) */
  canCancel: boolean
}

/** v0.15.0: o freio das campanhas automáticas (só o código curto do sinal; nunca texto, nomes ou números). */
export interface CampaignBrake {
  at: number
  code: string
}

/** O aviso do freio (barra do topo e Configurações). */
export const CAMPAIGN_BRAKE_TEXT = 'Envios automáticos pausados (campanhas e mensagens do Copiloto): o WhatsApp sinalizou excesso de envios.'

export type CampaignAction = { kind: 'send'; text: string } | { kind: 'decline' } | { kind: 'cancel_send' }

export type CampaignActionResult = { ok: true; campaign: CampaignView } | { ok: false; message: string }

/** O `outcome` para o mentor. */
export function campaignOutcomeText(o: CampaignOutcome | null): string {
  if (o === 'accepted') return 'topou'
  if (o === 'declined') return 'recusou'
  return 'não deu para saber'
}

/** "Campanhas: 3 na fila, próximo envio às 14:05" (v0.15.1: outro dia → "próximo envio 03/12 às 09:01") */
export function campaignsLine(c: CampaignQueueStats, now = Date.now()): string {
  if (c.nextAt === null) return `Campanhas: ${c.queued} na fila`
  const d = new Date(c.nextAt)
  const n = new Date(now)
  const p2 = (x: number) => String(x).padStart(2, '0')
  const same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
  return `Campanhas: ${c.queued} na fila, próximo envio ${same ? '' : `${p2(d.getDate())}/${p2(d.getMonth() + 1)} `}às ${p2(d.getHours())}:${p2(d.getMinutes())}`
}
