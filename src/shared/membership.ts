/**
 * Adendo v1.4 (contrato do Copiloto): conferência dos grupos da mentoria. O mentor escolhe, em Configurações › Copiloto
 * da Saga, qual grupo (ou comunidade) do WhatsApp é cada um; o SagaZap manda ao Copiloto só os hashes do roster de quem
 * participa. Sem dependências: core e interface importam.
 */

/** As quatro marcas do perfil no Copiloto: a chave do contrato e o nome na tela. */
export const MEMBERSHIP_SLOTS = [
  { key: 'comunidade_saga', label: 'Comunidade Saga' },
  { key: 'comunidade_legacy', label: 'Comunidade Legacy' },
  { key: 'grupo_avisos', label: 'Grupo de Avisos' },
  { key: 'grupo_sos_trafego', label: 'SOS Tráfego' }
] as const

export type MembershipKey = (typeof MEMBERSHIP_SLOTS)[number]['key']

export const MEMBERSHIP_KEYS: ReadonlyArray<MembershipKey> = MEMBERSHIP_SLOTS.map((s) => s.key)

export const isMembershipKey = (v: unknown): v is MembershipKey => typeof v === 'string' && (MEMBERSHIP_KEYS as readonly string[]).includes(v)

/**
 * v0.17.0 (Adendo v3.1, contrato v1.7 do Copiloto): os grupos da equipe. Vão ao Copiloto como grupos coletivos
 * (`chat.collective`), mas NÃO entram na conferência dos mentorados (nada de `group_membership` para eles). O Copiloto
 * pode responder neles (avulso pela fila de sempre).
 */
const TEAM_FIXED = [
  { key: 'grupo_financeiro', label: 'Financeiro' },
  { key: 'grupo_mentores', label: 'Mentores' },
  { key: 'grupo_operacoes', label: 'Operações' },
  { key: 'grupo_video_tasks', label: 'Video Tasks' }
] as const

/**
 * v0.20.0 (contrato v1.9 do Copiloto): mais grupos da equipe, além dos 4 fixos. Chaves genéricas numeradas; o nome que
 * aparece no Copiloto é o do grupo no WhatsApp (`chat.name`). Valem as mesmas regras dos grupos da equipe (o Copiloto
 * pode responder neles).
 */
export const TEAM_EXTRA_KEYS = [
  'grupo_equipe_1',
  'grupo_equipe_2',
  'grupo_equipe_3',
  'grupo_equipe_4',
  'grupo_equipe_5',
  'grupo_equipe_6',
  'grupo_equipe_7',
  'grupo_equipe_8',
  'grupo_equipe_9',
  'grupo_equipe_10'
] as const

export type TeamKey = (typeof TEAM_FIXED)[number]['key'] | (typeof TEAM_EXTRA_KEYS)[number]

export const TEAM_SLOTS: ReadonlyArray<{ key: TeamKey; label: string; extra: boolean }> = [
  ...TEAM_FIXED.map((s) => ({ key: s.key, label: s.label, extra: false })),
  ...TEAM_EXTRA_KEYS.map((key, i) => ({ key, label: `Outro grupo da equipe ${i + 1}`, extra: true }))
]

export const TEAM_KEYS: ReadonlyArray<TeamKey> = TEAM_SLOTS.map((s) => s.key)

export const isTeamKey = (v: unknown): v is TeamKey => typeof v === 'string' && (TEAM_KEYS as readonly string[]).includes(v)

/** v0.17.0: a chave de um grupo coletivo (`chat.collective`): as marcas da mentoria e os grupos da equipe. */
export type CollectiveKey = MembershipKey | TeamKey

/**
 * v0.17.0 (contrato v1.7): os grupos coletivos em que o Copiloto pode responder (avulso). Os outros (as comunidades e o
 * SOS Tráfego) são só de leitura: uma resposta para eles volta como `failed` com `grupo_somente_leitura`.
 */
export const REPLY_COLLECTIVE_KEYS: ReadonlySet<string> = new Set<CollectiveKey>(['grupo_avisos', ...TEAM_KEYS])

export const collectiveAcceptsReply = (key: string): boolean => REPLY_COLLECTIVE_KEYS.has(key)

/** v0.17.0: um grupo da equipe, como a tela vê. */
export interface TeamSlotView {
  key: TeamKey
  label: string
  /** v0.20.0: um dos "outros grupos da equipe" (aparece só depois de "Adicionar outro grupo da equipe") */
  extra: boolean
  /** o grupo escolhido (null = "Não usar") */
  jid: string | null
  name: string | null
  /** o grupo escolhido está em "Grupos que não vão ao Copiloto": a exclusão vale (nada dele vai) */
  excluded: boolean
}

export interface TeamGroupsView {
  slots: TeamSlotView[]
}

export const TEAM_TEXT = {
  excluded: "Este grupo está em 'Grupos que não vão ao Copiloto'. Tire de lá para as mensagens irem.",
  invalid: 'Não foi possível escolher este grupo.',
  add: '+ Adicionar outro grupo da equipe',
  full: 'Já são 10 outros grupos da equipe (o máximo).',
  remove: 'Tirar'
} as const

export const MEMBERSHIP_LIMITS = {
  /** hashes por grupo num pedido (acima disso, vão os primeiros 1500 e a tela avisa) */
  membersMax: 1500,
  /** "Conferir agora": no máximo uma vez a cada 10 min */
  manualEveryMs: 10 * 60_000,
  /** alguém entrou num grupo escolhido: espera 2 min sem entrada nova (no máximo 10 min desde a primeira) */
  joinDebounceMs: 2 * 60_000,
  joinMaxWaitMs: 10 * 60_000,
  /** a conferência diária: começo do horário de envio + 3 a 12 min (sorteado uma vez por dia) */
  jitterMinMs: 3 * 60_000,
  jitterMaxMs: 12 * 60_000,
  /** sem horário de envio ligado: o "começo do expediente" é 09:00 */
  defaultStartMin: 9 * 60,
  /** participantes de um grupo escolhido ainda desconhecidos: pede a consulta dele e espera até 5 min */
  metaWaitMs: 5 * 60_000
} as const

/** O que o Copiloto respondeu para um grupo na última conferência aceita (`status: "stored"`). */
export interface MembershipResult {
  /** epoch ms da conferência (`checked_at`) */
  at: number
  received: number
  matched: number
  marked: number
  /** reconhecidos que estão num grupo que não é deles (regra dos grupos oficiais, aplicada pelo Copiloto); null = não informado */
  outsideRule: number | null
  /** mais de 1500 participantes do roster: foram só os primeiros 1500 */
  capped: boolean
}

/** Um grupo ou comunidade de que a conta participa (para escolher na lista). */
export interface MembershipGroupOption {
  jid: string
  name: string
  kind: 'group' | 'community' | 'announce'
}

export interface MembershipSlotView {
  key: MembershipKey
  label: string
  /** o grupo escolhido (null = "Não conferir") */
  jid: string | null
  name: string | null
  last: MembershipResult | null
}

export interface MembershipView {
  slots: MembershipSlotView[]
  /** a última conferência que foi ao Copiloto (aceita ou não), epoch ms */
  lastAttemptAt: number | null
  /** o último problema (texto curto, sem dados de ninguém); null depois de uma conferência aceita */
  lastProblem: string | null
  /** quando o "Conferir agora" volta a valer (null = já vale) */
  manualAvailableAt: number | null
}

export type MembershipCheckResult = { ok: true; view: MembershipView } | { ok: false; message: string }

export const MEMBERSHIP_TEXT = {
  off: 'Ligue o envio para o Copiloto antes de conferir os grupos.',
  none: 'Escolha pelo menos um grupo antes de conferir.',
  wait: (min: number) => `Aguarde ${min} min para conferir de novo.`,
  invalid: 'O Copiloto recusou a última conferência (fora do contrato).',
  queued: 'Conferência pedida ✓ (sai em alguns segundos)'
} as const

const pad = (n: number) => String(n).padStart(2, '0')

/** "Última conferência DD/MM HH:MM — recebidos X, reconhecidos Y, marcados agora Z" (hora local). */
export function membershipLine(r: MembershipResult): string {
  const d = new Date(r.at)
  const line = `Última conferência ${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())} — recebidos ${r.received}, reconhecidos ${r.matched}, marcados agora ${r.marked}${r.outsideRule !== null ? `, fora da regra ${r.outsideRule}` : ''}`
  return r.capped ? `${line} (mais de ${MEMBERSHIP_LIMITS.membersMax} mentorados no grupo: só os primeiros ${MEMBERSHIP_LIMITS.membersMax} foram enviados)` : line
}
