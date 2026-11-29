/**
 * v0.11.2: a forma única de um JID de pessoa, e o único caminho de um JID (telefone ou @lid) até o telefone. Puro, sem
 * banco e sem Baileys: usado pela ingestão, pelos eventos do Copiloto, pela conferência dos grupos, pela busca, pelos
 * follow-ups e pelo "Respondido no grupo".
 *
 * - Sem o sufixo de dispositivo (`user:12@lid` → `user@lid`).
 * - Contas hospedadas como o Baileys faz em `cleanMessage`: `@hosted.lid` → `@lid`, `@hosted` → `@s.whatsapp.net`.
 */
const PN = 's.whatsapp.net'
const LID = 'lid'

/** O JID de pessoa normalizado (`<user>@s.whatsapp.net` ou `<user>@lid`), ou null se não for de pessoa. */
export function personJid(jid: string | null | undefined): string | null {
  if (typeof jid !== 'string') return null
  const at = jid.lastIndexOf('@')
  if (at <= 0) return null
  const user = jid.slice(0, at).split(':')[0]
  if (!user) return null
  const server = jid.slice(at + 1)
  if (server === PN || server === 'hosted') return `${user}@${PN}`
  if (server === LID || server === 'hosted.lid') return `${user}@${LID}`
  return null
}

export const isPnJid = (j: string | null | undefined): j is string => !!j && j.endsWith(`@${PN}`)
export const isLidJid = (j: string | null | undefined): j is string => !!j && j.endsWith(`@${LID}`)

/**
 * O telefone (`@s.whatsapp.net`) de um JID de pessoa: o próprio, se já é telefone; para um @lid, o par conhecido
 * (`pnForLid`: memória do cliente e `lid_pn`). null se não souber. Nunca devolve um @lid.
 */
export function resolvePnJid(jid: string | null | undefined, pnForLid?: ((lid: string) => string | null) | null): string | null {
  const j = personJid(jid)
  if (!j) return null
  if (isPnJid(j)) return j
  if (!pnForLid) return null
  try {
    const pn = personJid(pnForLid(j))
    return isPnJid(pn) ? pn : null
  } catch {
    return null
  }
}

/** Um nome que só tem dígitos e pontuação de telefone (ou um JID) não é nome: nunca vai como nome de pessoa. */
export function isRealName(name: string | null | undefined): name is string {
  if (typeof name !== 'string') return false
  const t = name.trim()
  if (!t || t.includes('@')) return false
  return /[^\d\s+().\-]/.test(t)
}
