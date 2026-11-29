/**
 * v0.12.5: nomes de pessoas na tela e nos pedidos à IA. O WhatsApp identifica muita gente pelo @lid (um número interno,
 * como "231782440005804"), que nunca é nome: quem não tem nome conhecido aparece como "Participante".
 */

/** Quem não tem nome nem telefone conhecido. */
export const PERSON_FALLBACK = 'Participante'

/** `@` seguido de dígitos: uma menção como vem no texto do WhatsApp (`@<número do @lid ou do telefone>`). */
const MENTION_RE = /@(\d{5,20})(?!\d)/g

/** O texto tem alguma menção `@<dígitos>`? */
export const hasRawMention = (text: string | null | undefined): boolean => !!text && /@\d{5,20}(?!\d)/.test(text)

/** Troca cada `@<dígitos>` por `@<nome>` (o `label` decide o nome de cada um). */
export function replaceMentions(text: string, label: (digits: string) => string): string {
  return text.replace(MENTION_RE, (_m, d: string) => `@${label(d)}`)
}

/**
 * Última proteção da tela: um rótulo que é só um número comprido sem espaços (um @lid, mesmo com "+" na frente) ou um
 * JID nunca aparece como nome. O telefone formatado ("+55 47 99999-9999") passa.
 */
export function shownName(name: string | null | undefined, fallback = PERSON_FALLBACK): string {
  const t = typeof name === 'string' ? name.trim() : ''
  if (!t || t.includes('@') || /^\+?\d{14,}$/.test(t)) return fallback
  return t
}

/** O texto com as menções que sobraram em número (`@231782440005804`) como `@Participante`. */
export function hideRawMentions(text: string): string {
  return text.replace(/@(\d{14,20})(?!\d)/g, `@${PERSON_FALLBACK}`)
}

/** O texto da mensagem como aparece na tela e vai à IA (menções com nome); `text` é o original. */
export const shownText = (m: { text: string | null; shownText?: string }): string | null => m.shownText ?? m.text
