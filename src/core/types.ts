export interface NormalizedMessage {
  id: string
  /** a conversa: a pessoa (telefone ou @lid) ou o grupo (`@g.us`) */
  jid: string
  fromMe: boolean
  /** epoch em milissegundos (messageTimestamp do WhatsApp) */
  ts: number
  kind: 'text' | 'audio' | 'other'
  text: string | null
  mediaKeyJson: string | null
  durationSec: number | null
  /** a conversa é um grupo (`@g.us`) */
  isGroup?: boolean
  /** grupo: quem mandou (telefone quando conhecido, senão @lid); null nas minhas */
  senderJid?: string | null
  /** v0.10.1, grupo: o telefone (`@s.whatsapp.net`) de quem mandou, quando conhecido (pela chave ou pelos pares @lid) */
  senderPn?: string | null
  /** grupo: o pushName de quem mandou */
  senderName?: string | null
  /** grupo: a mensagem me menciona (@) ou cita uma mensagem minha */
  mentionsMe?: boolean
  /**
   * v0.12.1 (contrato v1.6), grupo, só nas do contato: quem a mensagem menciona com @ (`contextInfo.mentionedJid` de
   * qualquer tipo: texto, legenda de imagem/vídeo/documento…), normalizados (sem dispositivo; @lid como veio e, na
   * ingestão, também o telefone quando conhecido). Só neste computador.
   */
  mentioned?: string[]
  /**
   * v0.12.1 (contrato v1.6), grupo, só nas do contato: a mensagem me menciona com @ (pelo meu telefone ou pelo meu
   * @lid; a citação não conta). null = não dá para saber (minhas formas desconhecidas para a forma mencionada).
   */
  mentionsOwner?: boolean | null
  /**
   * grupo, só nas minhas: quem a mensagem menciona (@) e o autor da mensagem citada (sem dispositivo), para saber se
   * respondi a alguém num grupo grande ("Respondido no grupo")
   */
  targets?: string[]
  /**
   * v0.4.0, só nas do contato: a chave original no WhatsApp (`{ remoteJid, id, participant? }`, JSON), para citar a
   * mensagem num grupo e marcar como lida ao responder. Sem conteúdo.
   */
  waKeyJson?: string | null
}
