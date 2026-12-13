# SagaZap → Copiloto da Saga: contrato de integração (v1)

Status: aprovado pelo mentor em 2026-11-26 (enviar tudo, incluindo grupos, só de mentorados cadastrados).

## Objetivo

O SagaZap (app Windows) envia ao Copiloto da Saga (Lovable + Supabase) o que acontece no WhatsApp profissional do mentor.
O Copiloto passa a ter, por mentorado:
- mensagens, com os áudios já transcritos;
- alertas;
- o estado de "Para responder";
- os resumos;
- as respostas enviadas.

Não são enviados:
- chaves de IA;
- a memória de estilo (respostas aprovadas);
- a base de conhecimento;
- arquivos de mídia (vai só "tem anexo"; Adendo v3.0: os anexos de até 16 MB vão, ver no fim);
- nada de contatos que não sejam mentorados cadastrados.

## Arquitetura

```
SagaZap (SQLite local) ──outbox──► POST https://<projeto>.supabase.co/functions/v1/sagazap-webhook
                                    Authorization: Bearer <código SagaZap>
                                    └─► service role → RPC ingest_sagazap_events (só service_role)
                                        → tabelas whatsapp_* do Copiloto
```

**Autenticação.** Um código secreto compartilhado (≥ 32 bytes aleatórios, base64url):
- O SagaZap gera o código no botão "Gerar código".
- O mentor cola o código como secret `SAGAZAP_WEBHOOK_SECRET` no Lovable Cloud.
- A comparação no servidor é em tempo constante.
- O SagaZap guarda o código com safeStorage.
- O SagaZap nunca tem a chave de serviço do Supabase.

**Logs.** Nunca há payload nem texto de mensagem em log, de nenhum lado. As falhas vão para o `monitorIntegration('sagazap-webhook')`, que só registra categorias fixas.

## Só mentorados cadastrados

1. **Roster.** `POST {action:"roster"}` devolve `{ version: 1, phones: string[] }`.
   - Cada item é `sha256hex("sagazap-v1:" + telefoneNormalizado)`.
   - Os telefones vêm de `mentorados.telefone` e `mentorados.whatsapp_segunda_cadeira`, só de mentorados ativos.
   - **Nono dígito:** para celular BR, vão as duas formas, com e sem o 9 depois do DDD. O WhatsApp de contas antigas usa `55DD8XXXXXXX` (12 dígitos), sem o 9.
   - **Normalização** (dos dois lados, igual): fica só com os dígitos. Com 10 ou 11 dígitos, ganha o prefixo 55.
2. **Filtro no SagaZap.** O SagaZap só põe na fila:
   - conversas individuais cujo telefone está no roster;
   - grupos em que algum participante está no roster.

   Ele atualiza o roster ao ativar a integração e depois a cada 6 h. Se entrar um mentorado novo, o histórico dessa conversa (até 30 dias) entra na fila.
3. **Conferência no servidor.** O servidor confere de novo cada evento, porque ele é a fonte da verdade:
   - `chat.phones` precisa resolver para exatamente 1 mentorado.
   - Se não resolver para nenhum, o evento é descartado sem gravar nada (`skipped_unmatched`).
   - Se resolver para mais de um, também é descartado (`skipped_ambiguous`).

   Em grupo, `chat.phones` traz só os telefones dos participantes que estão no roster. Telefones de quem não é mentorado nunca saem do computador.

## Envio

- O corpo é `{ version: 1, events: Event[] }`, com no máximo 100 eventos e 512 KB.
- A resposta 200 é `{ results: [{ id, status }] }`, com um resultado por evento. `status` pode ser:
  - `stored`
  - `updated`
  - `duplicate`
  - `skipped_unmatched`
  - `skipped_ambiguous`
  - `invalid`
- Como o SagaZap trata cada resposta:

| Resposta | O que o SagaZap faz |
|---|---|
| 200, qualquer status | marca o evento como concluído (não reenvia) |
| 401 | para a fila e mostra "Código do Copiloto inválido" |
| 400 | marca o lote inteiro como inválido |
| 413 | divide o lote |
| 429, 5xx ou erro de rede | nova tentativa com espera crescente (1 min → 30 min) |

- O ritmo é de 1 requisição por vez, com ≥ 2 s entre lotes. Isso é HTTPS para o Supabase e não toca no WhatsApp.
- **Carga inicial:** ao ativar, vão os últimos 30 dias das conversas filtradas. Depois disso, o envio é incremental.

## Identificadores

- `chat.key` = `sha256hex("sagazap-chat-v1:" + jid)`. É estável, e o JID não sai do computador.
- `id` de mensagem = `"sz1:m:" + sha256hex(jid + "|" + waMessageId)`, truncado em 40 hex.
- `id` de alerta = `"sz1:a:" + idLocal`.

Os ids de estado de resposta (`"sz1:r:" + chat.key`) e de resumo (`"sz1:s:" + chat.key`) são um por conversa. Um envio novo com o mesmo id **atualiza** o registro (upsert).

Uma mensagem reenviada com o mesmo id também atualiza: é o caso do áudio que ganhou transcrição.

## Eventos

`Chat` é o mesmo em todos:

```ts
type Chat = { key: string; kind: 'individual' | 'group'; name: string | null; phones: string[] /* normalizados */ }
```

### message
```ts
{ type: 'message', id, chat: Chat,
  direction: 'inbound' | 'outbound',
  sender: { phone: string | null /* só se estiver no roster */, name: string | null, is_mentor: boolean },
  message_type: 'text' | 'audio' | 'image' | 'document' | 'other',
  sent_at: string /* ISO-8601 */,
  text: string | null /* texto, ou a transcrição do áudio */,
  is_transcription: boolean,
  transcription_status: 'done' | 'failed' | 'unavailable' | 'pending' | null,
  has_media: boolean,
  sent_via_sagazap: boolean /* envio direto confirmado pelo mentor */ }
```

### alert
```ts
{ type: 'alert', id, chat: Chat,
  kind: 'urgente' | 'desanimo' | 'reuniao' | 'travado' | 'esperando',
  detail: string, message_id: string | null /* id sz1:m: */,
  source: 'ai' | 'rule' | 'user', created_at: string,
  status: 'open' | 'dismissed', dismissed_at: string | null,
  feedback: null | { verdict: 'up' | 'down', reason_code: string | null, reason_text: string | null, correct_kind: string | null } }
```

### reply_state (uma por conversa)
```ts
{ type: 'reply_state', id, chat: Chat,
  last_inbound_message_id: string | null, waiting_since: string | null,
  needs_reply: boolean | null /* null = ainda não classificado: fica na lista */,
  decided_by: 'rule' | 'ai' | 'mentor' | null, reason: string | null,
  resolution: null | 'replied' | 'replied_in_group' | 'not_needed', updated_at: string,
  mentions_me?: boolean /* v1.6, só grupo; ausente = não se sabe */ }
```

### summary (uma por conversa, a mais recente)
```ts
{ type: 'summary', id, chat: Chat, summary: string, last_message_id: string | null, generated_at: string }
```

## Mapeamento no Copiloto

O detalhamento fica na migration da integração no repositório do Copiloto.

- **message → `whatsapp_messages`**
  - O `id` vai em `whatsapp_message_id`.
  - Colunas novas:
    - `source = 'sagazap'`;
    - `chat_key`, `chat_kind` e `chat_name`;
    - `sender_name`;
    - `is_transcription` e `transcription_status`;
    - `sent_via_sagazap`.
  - O contato vem pelo telefone já casado.
- **alert → `whatsapp_actions`**
  - `action_key = id`;
  - categoria e origem em colunas novas;
  - a prioridade segue o tipo:

    | Tipo | Prioridade |
    |---|---|
    | urgente | urgent |
    | desanimo, travado | high |
    | reuniao, esperando | medium |

  - `dismissed` vira `completed` ou `dismissed`;
  - o feedback vai em jsonb.
- **reply_state** → uma ação "Responder" por conversa (`action_key = id`). Fica `pending` enquanto precisar de resposta e `completed` quando for resolvida.
- **summary → `whatsapp_conversation_summaries`**. É uma linha por mentorado e conversa, com a chave de origem numa coluna nova.

## Privacidade (LGPD)

- **Finalidade:** o acompanhamento dos mentorados pela equipe da Saga. O destino foi autorizado pelo mentor.
- **Só mentorados:** só vão dados de mentorados cadastrados, e o servidor descarta o resto sem gravar.
- **Acesso:** a leitura no Copiloto segue a RLS que já existe, `can_access_whatsapp()`.
- **Desligar:** a integração vem desligada. Ao desligar, a fila local é apagada. Os dados já enviados ficam no Copiloto, e apagá-los é decisão do mentor, lá.

---

# Adendo v1.1 — Follow-up do Copiloto enviado pelo SagaZap (2026-11-26)

Aprovado pelo mentor: a equipe escreve o follow-up no Copiloto; o SagaZap busca a fila, mostra o aviso na
conversa, abre o texto no campo de **mensagem avulsa** (editável) e o mentor confirma cada envio. Valem todas as
travas da mensagem avulsa, **inclusive a regra dos 30 dias** (o mentorado sempre já conversou com o mentor).
Follow-up não entra na memória de respostas.

Mesma URL e mesmo `Authorization: Bearer` do contrato v1. Mesmo corpo `{version: 1, ...}`.

## `{action: "followups_pending"}` → 200
```ts
{ version: 1, followups: Array<{
  id: string,                     // uuid do Copiloto
  target: { kind: 'individual', phone_hashes: string[] }   // sha256hex("sagazap-v1:" + telefone), as duas formas do 9º dígito
        | { kind: 'group', chat_key: string },             // o mesmo chat.key que o SagaZap enviou
  text: string,                   // ≤ 4000 caracteres
  author: string | null,          // nome de quem escreveu (só para mostrar)
  created_at: string              // ISO com fuso
}> }
```
- Devolve no máximo 50, mais antigos primeiro, só de mentorados ativos; marca cada um como entregue ao SagaZap
  (`delivered_at`). Pode devolver de novo um já entregue que ainda não recebeu status (o SagaZap deduplica por `id`).
- O SagaZap pergunta a cada 5 min (e ao abrir/ligar a integração), na mesma fila de 1 requisição por vez.

## `{action: "followup_update", updates: [...]}` → 200 `{results: [{id, status}]}`
```ts
updates: Array<{ id: string,
  status: 'sent' | 'declined' | 'failed',
  final_text: string | null,      // texto enviado (se o mentor editou, o editado)
  sent_at: string | null,         // ISO com fuso
  reason: string | null           // curto; ex.: 'fora_30_dias', 'conversa_nao_encontrada', 'recusado_pelo_mentor'
}>  // ≤ 100
```
- `results[].status`: `updated` | `duplicate` (já tinha status final) | `cancelled` (a equipe cancelou antes) | `invalid`.
- O SagaZap envia o status assim que o envio é confirmado (eco) ou recusado; reenvia com a mesma espera crescente.

## Cancelamento
Se a equipe cancelar no Copiloto, o próximo `followups_pending` não traz mais o item; se o SagaZap já mostrou o
aviso, o `followup_update` volta `cancelled` e o SagaZap remove o aviso (se ainda não enviou).

## Implementação no SagaZap (v0.7.0)
- A busca vem depois dos eventos pendentes da fila (no máximo alguns minutos de atraso durante a carga inicial).
- `final_text` vai com no máximo 10000 caracteres; o texto do envio é limitado a 4000 na tela.
- Resultado `invalid` (por item, ou 400 no lote) é final: não reenvia. `cancelled` de um já enviado conta como
  confirmado (o Copiloto guarda o envio).
- Envio que não saiu (falha, fora do horário, cancelado pelo mentor) não vira `failed`: o aviso volta a esperar o
  mentor, que envia de novo ou recusa.

---

# Adendo v1.2 — Follow-up com envio automático (2026-11-26)

Aprovado pelo mentor (único usuário do SagaZap):
- Cada item de `followups_pending` ganha `auto_send: boolean`. O Copiloto põe `true` só quando o autor é
  administrador (e a criação de follow-up passa a ser só para administrador). O clique "Enviar pelo SagaZap" no
  Copiloto, com a janela de confirmação, é a confirmação do mentor.
- No SagaZap, a opção **"Enviar follow-ups do Copiloto automaticamente"** (Configurações, desligada por padrão).
  Ligada + `auto_send: true` → o SagaZap envia sem tela de confirmação, pelo mesmo caminho da mensagem avulsa e
  com todas as travas (regra dos 30 dias, "digitando…", intervalo 30–90 s, limites por hora/dia, nunca duas vezes,
  marcar como lida). Limite próprio: **30 envios automáticos por dia**; o excedente fica para o dia seguinte.
- **Fora do horário permitido:** espera; sai no próximo horário permitido **com alguns minutos a mais, nunca no
  minuto de abertura** (atraso aleatório de 7 a 25 min depois da abertura; vários itens seguem o intervalo normal
  entre envios). Nunca usa "Forçar envio".
- Opção desligada ou `auto_send: false` → comportamento da v1.1 (cartão e confirmação no SagaZap).
- Sem mudança no `followup_update`.
- No Copiloto, follow-ups **enviados** (e cancelados) saem da lista do quadro; ficam só os pendentes e os que
  falharam ou foram recusados (com "dispensar"). A mensagem enviada continua visível na conversa.

## Implementação no SagaZap (v0.8.0)
- `auto_send` ausente, `null` ou de outro tipo = `false`. Guardado no primeiro recebimento (dedupe pelo `id`). **Mudou na v2.4**: ausente/`null` = `true` (ver o Adendo v2.4).
- A opção fica em Configurações › Copiloto da Saga (`copiloto.autoFollowups`). O envio automático confere por dentro
  com o mesmo `prepareSend` e o mesmo token de uso único do `sendAvulsa` (id do follow-up = id do rascunho) e marca o
  envio como automático (`sends.auto`); o `executeSend` confere de novo a opção, a integração e o follow-up antes do
  "digitando…" e logo antes de enviar.
- O horário escolhido (abertura + 7..25 min) fica gravado no follow-up. Um por vez, só com a conexão de pé há 1 min e o
  teto do WhatsApp livre. O limite de 30 conta, no banco, os automáticos que saíram, estão saindo ou ficaram de estado
  desconhecido desde a meia-noite local.
- Estado desconhecido → o automático daquele item acaba (cartão da v1.1 com "Conferir"); nunca reenvia sozinho. Envio
  que não chegou a sair (conexão caiu antes, horário acabou) tenta de novo no máximo 3 vezes, com as mesmas regras;
  depois volta ao cartão.
- "Não enviar" = `declined` `recusado_pelo_mentor` (cancela o envio se ainda estiver na fila).
- Cancelamento no Copiloto: resolvido pela v1.2.1 (abaixo).

### v1.2.1 — cancelados informados
- A resposta de `followups_pending` ganha `cancelled_ids: string[]`: ids cancelados no Copiloto que já tinham sido
  entregues ao SagaZap nos últimos 7 dias (no máximo 200). Ausente → `[]`.
- O SagaZap remove esses itens (cartão ou envio automático agendado) a cada consulta e, **logo antes de cada envio
  automático**, faz uma consulta nova e não envia se o id vier em `cancelled_ids`.

Implementação no SagaZap (v0.8.0): `cancelled_ids` ausente ou fora do formato → `[]`. A cada consulta, os cancelados
saem (esperando o mentor, agendados, ou com o envio ainda só na fila, que é cancelado), sem `followup_update`; um que já
saiu, está saindo ou ficou desconhecido fica como está. Antes de pôr cada envio automático na fila (sem gastar vaga do
limitador do WhatsApp nem ocupar a fila dele), uma consulta nova na fila de uma requisição por vez: id cancelado → não
sai. Só põe na fila com o limitador já livre, então o "digitando…" vem segundos depois da consulta (não há outra
consulta dentro do `executeSend`). Sem resposta válida (rede, 5xx) → nada sai e todos os automáticos esperam 5 → 10 →
20 → 30 min (volta ao começo na primeira resposta boa). Código recusado (401) → o automático para.

---

# Nota de implementação v0.8.1 (sem mudança no contrato)

- Grupo que passa a ter um mentorado entre os participantes depois da carga inicial (participação conhecida depois,
  @lid que ganhou telefone, grupo novo) ganha a carga dos últimos 30 dias na hora, não só no roster de 6 h.
- Grupo sem mensagem nos últimos 30 dias: vai a mensagem mais recente guardada no computador (com o `sent_at` dela), para o
  Copiloto saber que o grupo existe.
- Reenvio único do histórico dos grupos depois da atualização (e pelo botão "Reenviar histórico dos grupos"): os mesmos
  eventos `message`, `alert`, `reply_state` e `summary`, com os mesmos ids; o Copiloto faz upsert pelo id.
- Grupos de mentorados sem nenhuma mensagem neste computador só são contados na tela. Informar a existência deles
  pediria um evento novo no contrato (não implementado).
- Nome novo de um grupo: a mensagem mais recente dele vai de novo (mesmo id) com o `chat.name` novo.

# Nota de implementação v0.10.1 (sem mudança no contrato): remetente dos grupos

- Defeito: nos grupos, quem mandou chega como @lid. O SagaZap só sabia o telefone quando a própria mensagem trazia o
  endereço alternativo (`key.participantAlt`, tirado de `participant_pn` pelo Baileys 7); o histórico não traz, e os pares
  @lid → telefone ficavam só na memória. O evento ia com `sender.phone` null (nunca o @lid).
- Agora o telefone de quem mandou fica em cada mensagem (`sender_pn`) e os pares ficam guardados no computador, aprendidos
  de: chave da mensagem (`participantAlt`/`remoteJidAlt`), `lid-mapping.update`, `lidPnMappings` do histórico, contatos
  com `id`/`lid`, participantes dos grupos (`phoneNumber`/`lid`) e o armazenamento local do Baileys (`getPNForLID`, sem
  rede). Vale para eventos, participação nos grupos, resposta nos follow-ups de conversa, "Respondido no grupo" e pesquisa.
- `sender.phone` continua: telefone do roster ou null. Telefone que aparece depois: a mensagem de grupo vai de novo, com o
  mesmo id.
- Reenvio único depois da atualização (e no botão "Reenviar histórico dos grupos"): mensagens de grupo de mentorados dos
  últimos 30 dias (ou a mais recente) que não são do mentor, mesmos ids. Tela: "Remetentes dos grupos: X mensagens
  reenviadas; Y ainda sem telefone identificado" (só contagens).

# Nota de implementação v0.11.2 (sem mudança no contrato): remetente das mensagens do histórico

- Defeito (campo, depois de vincular de novo): todas as mensagens de grupo vindas do histórico iam com `sender.phone` e
  `sender.name` vazios, enquanto a conferência dos grupos achava os mentorados. Causa: no histórico (WebMessageInfo cru do
  Baileys 7 rc14) o remetente vem no `participant` do topo da mensagem, com a chave sem `participant` (às vezes
  `@hosted.lid`). O SagaZap só lia `key.participant`: a mensagem ficava sem remetente (`sender_jid` NULL) e nenhum par
  @lid → telefone tinha a que se ligar.
- Agora: o remetente vem de `key.participantAlt`, `key.participant` ou o `participant` do topo; todo JID de pessoa passa
  por uma forma só (sem dispositivo; `@hosted.lid` → `@lid`, `@hosted` → `@s.whatsapp.net`) e um caminho só até o
  telefone (eventos, conferência dos grupos, follow-ups, pesquisa, "Respondido no grupo"). `sender_jid` fica como chegou;
  o telefone, em `sender_pn`. Os pares são guardados de toda fonte (também contatos e participantes sem nome), com a
  fonte. Mensagem já guardada sem remetente que chega de novo (histórico de um novo vínculo) ganha o remetente e vai de
  novo, mesmo id.
- `sender.name`: o nome de WhatsApp de quem mandou (pushName da mensagem; senão perfil/notify, nome verificado ou agenda
  guardados para o telefone ou o @lid); senão null. Nunca número, telefone ou @lid. Vale para quem não é mentorado.
- `sender.phone` sem mudança: só telefone do roster; nunca @lid; telefone de quem não é mentorado não sai.
- Reenvio único de novo depois da atualização (e outra vez 10 min depois de vincular por QR). Registro, só contagens:
  "origem do telefone: chave / pares / participantes / armazenamento / sem telefone / sem remetente".

---

# Adendo v1.3 — Histórico completo só no SagaZap + pesquisa pelo Copiloto (2026-11-27)

Aprovado pelo mentor:
- O SagaZap guarda **todo** o histórico que o celular mandar (sem a janela de 30 dias na gravação local).
- O Copiloto continua recebendo **só os últimos 30 dias** (eventos v1 inalterados; a janela de 30 dias passa a valer só
  para o envio ao Copiloto e para a IA). Mensagens mais antigas **nunca** vão como evento `message`, com uma exceção
  (pedido do mentor, para os follow-ups): grupo de mentorado sem mensagem nos últimos 30 dias manda a **sua mensagem mais
  recente** guardada (uma só, de qualquer data, mesmas regras de id), para o Copiloto saber que o grupo existe.
- Áudios com mais de 30 dias não são baixados nem transcritos automaticamente; no SagaZap aparecem como "🎤 áudio" com
  "Transcrever" sob pedido.
- O Copiloto pesquisa o histórico completo de um mentorado **pedindo ao SagaZap** (fila puxada pelo SagaZap).

Mesma URL, mesmo `Authorization: Bearer`, corpo `{version: 1, ...}`.

## `{action: "search_pending"}` → 200
```ts
{ version: 1, searches: Array<{
  id: string,                         // uuid do Copiloto
  target: { phone_hashes: string[],   // sha256hex("sagazap-v1:"+telefone), as duas formas do 9º dígito,
                                      //   de mentorados.telefone e whatsapp_segunda_cadeira
            chat_keys: string[] },    // grupos/conversas desse mentorado já conhecidos do Copiloto (pode ser [])
  query: string,                      // 1..200 caracteres
  from: string | null,                // ISO com fuso (inclusivo) ou null
  to: string | null,                  // ISO com fuso (inclusivo) ou null
  created_at: string
}>, cancelled_ids: string[] }
```
- Devolve no máximo 10, mais antigos primeiro, só pedidos com menos de 10 min (mais velhos viram `expired` no
  servidor) e ainda sem resultado; marca `delivered_at`. Qualquer chamada autenticada do SagaZap atualiza o
  "último contato" (`last_seen_at`) que o Copiloto mostra.
- O SagaZap consulta a cada **60 s** enquanto a integração estiver ligada (fila de 1 requisição por vez; não toca no
  WhatsApp).

## Escopo da busca no SagaZap
Conversas do mentorado: a(s) individual(is) cujo telefone bate com `phone_hashes`, os grupos em que algum participante
bate com `phone_hashes`, e as conversas de `chat_keys`. Busca no texto e nas transcrições (sem acento/maiúscula),
dentro de `from..to`. Só leitura; não toca no WhatsApp.

## `{action: "search_result", id, status, results, total_found, truncated}` → 200 `{status: 'stored'|'expired'|'invalid'}`
```ts
status: 'done' | 'error'
results: Array<{                      // no máximo 50, mais recentes primeiro
  chat: { key: string, kind: 'individual' | 'group', name: string | null },
  sent_at: string,                    // ISO com fuso
  from_mentor: boolean,
  sender: 'mentor' | 'mentorado' | 'outro',
  sender_name: string | null,         // nome exibido; nunca telefone
  message_type: 'text' | 'audio' | 'image' | 'document' | 'other',
  is_transcription: boolean,
  excerpt: string                     // ≤ 400 caracteres em volta do termo
}>
total_found: number                   // total de mensagens encontradas
truncated: boolean
error: string | null                  // curto, quando status = 'error'
```
- O Copiloto guarda os resultados por **24 h** e depois apaga.
- Nada de mídia; nunca telefone de quem não é mentorado.

## Implementação no SagaZap (v0.9.0)
- Janela de 30 dias pelo relógio do computador em todos os caminhos de evento `message` (carga, gatilho, transcrição
  nova, reenvio, grupo que passou a casar, nome novo). Exceção: grupo de mentorado sem mensagem nos últimos 30 dias
  manda a mais recente guardada (só ela, de qualquer data; a nota v0.8.1 continua valendo). `reply_state` de conversa
  parada há mais de 30 dias: `needs_reply: false`, `decided_by: 'rule'`, `resolution: 'not_needed'`, sem
  `last_inbound_message_id`.
- `search_pending`: a cada 60 s; com eventos na fila espera a vez deles, no máximo 2 min. Pedido fora do contrato (alvo,
  consulta ou período inválidos) responde `status: 'error'` com `alvo_invalido`, `consulta_invalida` ou
  `periodo_invalido`; erro local, `falha_local`. Sem conversa do mentorado ou só palavras vazias: `done` sem resultados.
- Busca: as palavras da consulta como prefixo (o mesmo índice da busca geral), todas; sem nada, qualquer uma. `from..to`
  inclusivo. `sender_name`: nome guardado (personalizado, agenda/perfil, ou o do remetente no grupo); nunca um número.
  `mentorado` = telefone do pedido ou da lista de mentorados (segunda cadeira inclusive).
- `search_result` reenviado até o Copiloto responder 200 (qualquer `status`) ou 400; só `stored` conta em "respondidas
  hoje". Um id já respondido que volte em até 30 min não é refeito.

---

# Adendo v2 — tipos de follow-up (onboarding/sumido) (2026-11-27)

Definido pelo dono do Copiloto (que chamou de "v1.2"; numerado aqui como v2 porque estende o v1.1/v1.2/v1.2.1 deste
documento sem mudar o que já vale). Mesma URL, mesmo segredo; sempre no grupo do mentorado; nada de quem não é
mentorado; sem mídia; nunca texto de mensagem em log.

## Tipos
1. **Avulso:** igual à v1.1/v1.2 (texto pronto; o mentor confirma e envia).
2. **Onboarding:** no começo da mentoria, a IA conversa com o mentorado no grupo dele até ele cumprir as pendências do
   Copiloto (ex.: assistir às Aulas Essenciais, compartilhar fotos/vídeos/press kit no Drive, marcar a Reunião 1). Para
   marcar reunião, manda o link da agenda.
3. **Sumido:** a pessoa está há muito tempo sem falar. A IA insiste até ela responder; quando responder, manda o link da
   agenda e acompanha até a reunião ser marcada.

Fora do horário ou mudando de assunto: a IA responde como o mentor responderia, sem inventar dados, preços ou datas.
Pedido que só o mentor decide: a IA avisa o mentor e espera.

## `{version: 1, action: "followups_pending", accepts: ["onboarding", "sumido"]}` → 200
Sem `accepts`, a resposta continua v1.1 (só avulso). Com `accepts`:
```ts
{ version: 2,
  followups: Array<{
    id: string,                                  // uuid
    type: 'avulso' | 'onboarding' | 'sumido',
    target: { kind: 'group', chat_key: string }, // (avulso pode continuar individual, como na v1.1)
    text: string | null,                         // null em onboarding/sumido
    author: string | null,
    created_at: string,                          // ISO
    goal: null /* avulso */ | {
      pending_items: string[],                   // vazio no sumido
      scheduling_link: string | null,            // https
      note: string | null,
      cadence_days: number[],                    // dias (contados do começo) em que a IA escreve se não houve resposta
      send_mode: 'confirm' | 'auto'
    }
  }>,
  stopped: string[] }                            // parados pela equipe depois da entrega: parar a conversa já
```
- Sumido: `cadence_days` [0,2,5,10] (4 tentativas em 10 dias; sem resposta → para). Onboarding: [0,2,4,7,10,14,21,28]
  (até cumprir as pendências, no máximo 30 dias).
- `send_mode: "confirm"`: cada mensagem da IA espera o OK do mentor no SagaZap (o que vale agora); `"auto"` é para depois.

## `{action: "followup_update", updates: [...]}`
O mesmo formato, mais campos opcionais:
```ts
{ id, status, final_text, sent_at, reason,
  attempts: number, last_attempt_at: string | null, replied_at: string | null,
  summary: string | null }   // ≤ 500 caracteres: o que aconteceu até agora
```
- `running`: a cada mensagem que sai (com `attempts`/`last_attempt_at`) · `responded`: com `replied_at`.
- Finais do sumido: `scheduled`, `no_reply` (4 tentativas sem resposta), `declined` (o mentor recusou), `failed` (com
  `reason`). Finais do onboarding: `completed`, `no_reply` (30 dias sem cumprir), `declined`, `failed`.
- Avulso continua `sent`/`declined`/`failed`.
- `results[].status`: `updated`, `duplicate` (já final), `cancelled` (a equipe parou: parar a conversa), `invalid`.

## Implementação no SagaZap (v0.10.0)
- Toda busca (`followups_pending`, inclusive a conferência antes do envio automático) manda `accepts`. Resposta sem
  `version: 2` é lida como v1.1. Avulso v2 sem `auto_send` = `false` (com o campo, vale a v1.2; **mudou na v2.4**: ausente = `true`). `stopped` é tratado
  como `cancelled_ids` (que continua aceito), e vale também para as conversas. Tipo desconhecido, onboarding/sumido fora
  de grupo ou `goal` fora do formato (link que não é https, cadência fora de ordem, pendência que não é texto) = item
  inválido. Sumido nunca tem pendências. (A cadência padrão por tipo saiu no Adendo v2.1.)
- O mesmo id entregue de novo com outro `goal` (ex.: menos pendências) atualiza o plano local; pendências confirmadas que
  continuam na lista ficam confirmadas.
- Na entrega: grupo não encontrado → `failed` `conversa_nao_encontrada`; mentor fora do grupo → `failed`
  `mentor_fora_do_grupo`; nenhuma mensagem do mentor guardada no grupo → `failed` `sem_historico_do_mentor`.
- `send_mode: "auto"` vale como `confirm` por enquanto (só a contagem vai ao registro).
- Dia 0 = o primeiro horário de envio permitido depois da entrega. Resposta = mensagem do mentorado (telefone do roster,
  inclusive segunda cadeira) no grupo depois da última tentativa; mensagens de outros participantes não contam.
- `running` leva `final_text` e `sent_at` da mensagem que saiu (o texto editado, se o mentor editou), `attempts` conta só
  as tentativas da cadência que saíram (respostas não contam). `summary` vem da IA, sem telefones, ≤ 500 caracteres
  (sem IA: só contagens).
- `no_reply`: ver o Adendo v2.1 (`end_day`; sem ele, último dia da cadência + 2 dias); sumido que respondeu e não
  marcou leva `reason: "sem_agendamento"`. `declined` leva `recusado_pelo_mentor`.
- Os relatórios das conversas vão numa fila própria, na ordem em que aconteceram (vários do mesmo id no mesmo lote são
  casados com os resultados na ordem). `cancelled`/`duplicate` param a conversa (sem novo relatório); `invalid` e 400 não
  voltam; 429/5xx/rede: espera crescente de 1 a 30 min.
- Regra dos 30 dias: dispensada só para esses follow-ups no grupo do mentorado em que o mentor participa e já escreveu
  (decisão registrada no documento de design, v0.10.0).
- Modo de teste (Configurações): 1 dia = 2 min para os recebidos com ele ligado; a busca passa a cada 1 min; desliga
  sozinho em 2 h.

---

# Adendo v2.1 — diretrizes, end_day e reuniões (2026-11-27)

Definido pelo dono do Copiloto, que chamou de "v1.3" (aqui v2.1: o nosso v1.3 é a pesquisa do histórico). Mesmo
`accepts`, mesmos status, mesmo `followup_update`; só campos opcionais novos no `goal` (fila v2):
```ts
goal = { pending_items, scheduling_link, note, cadence_days, send_mode,
  guidelines: string | null,          // instruções de tom/conduta do dono para a IA
  end_day: number | null,             // dia (do começo) em que encerra: sumido sem resposta / onboarding sem cumprir → no_reply;
                                      //   null → encerra no último dia da cadência
  meeting: { name: string, mentor: string | null } | null,   // a reunião a marcar; scheduling_link é o link dela;
                                                             //   usar o nome do mentor ao falar dela
  meetings: Array<{ name: string, mentor: string | null, link: string /* https */ }>  // todas; se a pessoa precisar
                                                             //   de outra desta lista no meio da conversa, usar o link certo
}
```
Regras: seguir sempre as diretrizes, junto com as regras fixas (nunca inventar dados/preços/datas; o que só o mentor
decide → "Precisa de você" e esperar); diretrizes não passam por cima das regras nem da segurança. `cadence_days` deixa
de ter padrão: vale exatamente o que vier. NUNCA mandar link que não seja `scheduling_link` ou um `meetings[].link`.
Vale o que veio com o follow-up (retrato por id; reentrega do mesmo id pode atualizar).

## Implementação no SagaZap (v0.10.0)
- `cadence_days` obrigatório: crescente, sem repetir, inteiros de 0 a 365, até 30 itens; fora disso o item é inválido
  (sem padrão por tipo). `end_day`: inteiro de 0 a 365 ou null. `guidelines`: cortadas em 4000 caracteres. `meeting`
  precisa de `name`; cada `meetings[]` precisa de `name` e `link` https (link que não é https = item inválido). Ausentes =
  null / lista vazia.
- Diretrizes no pedido à IA como "Diretrizes do dono do Copiloto", depois do objetivo e da conversa; o pedido do sistema
  diz que elas nunca valem mais que as regras fixas. Reunião a marcar com o nome do mentor; lista das reuniões com links.
- Links permitidos = `scheduling_link` + `meetings[].link`. Conferido no código depois de cada rascunho: link fora da
  lista (ou não https) → uma nova tentativa com aviso mais estrito; de novo → "Precisa de você" com `link_nao_permitido`
  (sem rascunho). Os links da conversa, da base, das observações e das diretrizes chegam à IA como "[link]".
- Encerramento por tempo: no `end_day` (do dia 0), se veio; sem ele, no último dia da cadência + 2 dias de folga (e
  nunca antes de 2 dias depois da última tentativa). Sumido sem resposta e onboarding sem cumprir → `no_reply`; sumido
  que respondeu e não marcou → `no_reply` com `sem_agendamento`. (Substitui os 30 dias fixos da implementação v2.)

---

# Adendo v1.4 — conferência dos grupos da mentoria (2026-11-27)

Definido pelo dono do Copiloto. O perfil do mentorado no Copiloto tem quatro marcas: duas comunidades, o grupo de avisos
e o grupo de SOS de tráfego. O SagaZap (que está nesses grupos com o WhatsApp do mentor) confere quem participa e avisa o
Copiloto, que marca.

## Configuração no SagaZap (uma vez)
Configurações › Copiloto da Saga: o mentor escolhe qual grupo (ou comunidade) do WhatsApp é cada chave. As quatro chaves
do contrato estão em `MEMBERSHIP_SLOTS` (`src/shared/membership.ts`): `comunidade_saga`, a da segunda comunidade,
`grupo_avisos` e `grupo_sos_trafego`. Sem escolha → não é conferido. Se a "Comunidade" for uma Comunidade do WhatsApp
(com subgrupos), conta como participante quem está na comunidade (o grupo de avisos dela serve).

## Quando
Uma vez por dia (no começo do expediente) e sempre que o WhatsApp avisar a entrada de um participante num desses grupos.
Saídas não precisam ser informadas.

## Privacidade (obrigatório)
Nunca mandar a lista de participantes. Para cada participante: o telefone real (a mesma regra @lid → telefone dos
eventos), o hash do roster `sha256hex("sagazap-v1:" + telefoneNormalizado)` nas duas formas do 9º dígito, e só os hashes
que estão no roster. Sem telefone resolvido ou fora do roster: não vai. Nada disso em log.

## `{version: 1, action: "group_membership", checked_at, groups}` → 200
```ts
{ version: 1, action: "group_membership",
  checked_at: "2026-11-28T12:00:00Z",          // ISO-8601 com fuso, nunca no futuro
  groups: {                                    // só as quatro chaves; omitir os não conferidos; pelo menos um
    comunidade_saga:   { members: ["<hash>", ...] },
    grupo_avisos:      { members: [...] },
    grupo_sos_trafego: { members: [] }        // lista vazia vale
  } }                                          // members: até 1500 hashes por grupo, 64 hex minúsculos
```
- `200 { status: "stored", groups: { grupo_avisos: { received: 12, matched: 11, marked: 2 } } }`.
- `200 { status: "invalid" }`: fora do contrato; não repetir o mesmo pedido.
- 400/401/413/500: as mesmas regras das outras ações (500 pode tentar de novo depois).
- O servidor só marca, nunca desmarca; mandar de novo a mesma conferência não tem problema.

## Implementação no SagaZap (v0.11.0)
- Escolha guardada pelo JID do grupo (`copiloto.membershipGroups`). A lista mostra os grupos e comunidades de que a conta
  participa, pelo nome (comunidade com "(comunidade)"; o grupo de avisos como "<comunidade> › avisos").
- Participantes: os guardados neste computador (`group_members`), que já vêm da consulta diária dos grupos
  (`groupFetchAllParticipating`, os campos `id`/`phoneNumber`/`lid` do Baileys 7) e dos eventos `groups.upsert` e
  `group-participants.update`; @lid pelo mesmo caminho dos eventos (memória, `lid_pn`, `getPNForLID` local). Comunidade
  (`isCommunity`): a própria comunidade mais o grupo com `linkedParent` = ela e `isCommunityAnnounce`. Os tipos ficam em
  `wa.groupKinds`. Nenhuma consulta nova ao WhatsApp: grupo escolhido sem participantes conhecidos ganha uma consulta só
  dele (`groupMetadata`) pela fila, dentro dos limites que já valiam (10/h, 40/dia, uma por grupo por dia), e a
  conferência espera até 5 min por ela; depois vai sem esse grupo.
- Diária: no primeiro horário de envio do dia (Configurações › Envio direto; desligado = 09:00) + 3 a 12 min sorteados
  uma vez por dia; computador ligado depois disso confere assim que ligar, no mesmo dia; dia sem envio liberado não
  confere. Entrada (`add`) num grupo escolhido (ou no grupo de avisos de uma comunidade escolhida): espera 2 min sem
  entrada nova (no máximo 10 min desde a primeira) e manda só aquele grupo, com a lista guardada (que já tem quem entrou).
  "Conferir agora": todos os escolhidos, no máximo uma vez a cada 10 min.
- Hashes: as duas formas do 9º dígito, só as do roster atual, sem repetir, na ordem dos JIDs; acima de 1500 vão os
  primeiros 1500 e a tela avisa. `checked_at` = agora, em UTC, sem milissegundos.
- Fila de uma requisição por vez do Copiloto. 429/5xx/rede: espera crescente (1 → 30 min), refazendo a lista na hora.
  `invalid` e 400: a impressão do pedido (sem `checked_at`) fica guardada e o mesmo pedido não vai de novo ("Conferir
  agora" libera). 413 com vários grupos: um grupo por pedido; com um, como `invalid`. 401: para tudo, como as outras
  ações.
- Tela: por grupo, "Última conferência DD/MM HH:MM — recebidos X, reconhecidos Y, marcados agora Z" (da resposta
  `stored`). Registro: só o status e quantos grupos; nunca participantes, hashes, nomes ou JIDs.

### v1.4.1 — `outside_rule` na resposta (2026-11-28)
- A resposta de cada grupo pode trazer `outside_rule` (quantos reconhecidos estão num grupo que não é deles pela
  regra dos grupos oficiais, aplicada só pelo Copiloto). O SagaZap mostra "fora da regra N" na linha da última
  conferência; ausente → não mostra.
- O SagaZap **não filtra** pela regra: manda todos os mentorados do roster encontrados em cada grupo, sempre a lista
  **completa** do grupo conferido (também na conferência disparada por entrada), para o Copiloto tirar o aviso de
  quem saiu.

# Adendo v1.5 — equipe no roster (2026-11-29)

Definido pelo dono do Copiloto. A equipe da Saga também escreve nos grupos dos mentorados; o Copiloto precisa saber quem
é da equipe para mostrar "Saga · Nome" e para não confundir a equipe com o mentorado.

## Roster
`{action: "roster"}` continua `version: 1` e com `phones`. Campo novo:
- `team_phones: string[]`: os hashes da equipe ativa, no mesmo formato (`sha256hex("sagazap-v1:" + telefone)`, as duas
  formas do 9º dígito). Ausente → `[]`.

## Quem mandou a mensagem de grupo (`sender`)
1. Está em `phones` (mentorado): `sender.phone` = o telefone real (só dígitos, com 55) e `sender.name`.
2. Está em `team_phones` (equipe): `sender.phone` = o telefone real, `sender.name` e `sender.is_mentor: true` (o Copiloto
   mostra "Saga · Nome").
3. Qualquer outro: `sender.phone` vazio, só `sender.name` (o nome de WhatsApp). Nunca número, nunca @lid.

`sender.name` nunca é só dígitos; sem nome → null.

## Grupos
Grupo que só tem gente da equipe (um grupo interno, por exemplo) **não** é grupo de mentorado e não vai ao Copiloto.

## Depois da correção
O SagaZap reenvia as mensagens de grupo dos últimos 30 dias com os mesmos ids; o Copiloto atualiza o `sender` sem
duplicar.

## Implementação no SagaZap (v0.12.0)
- O roster guarda `team_phones` junto (`copiloto.roster`, campo `team`) e atualiza no mesmo ritmo (ao ligar e a cada
  6 h). Um roster guardado por uma versão anterior (sem `team`) vale como vencido: a equipe chega logo depois da
  atualização. Hash fora do formato é descartado.
- **Um telefone nas duas listas é da equipe** (decisão do SagaZap): nunca conta como mentorado — nem para o grupo
  casar, nem para `chat.phones`, nem como resposta do mentorado — e manda como equipe. Vale também para a conversa
  individual (mentorado = em `phones` e fora de `team_phones`).
- Grupo de mentorado = pelo menos um participante ou remetente com telefone em `phones` e fora de `team_phones`.
  `chat.phones` leva só esses. Grupo só da equipe fica de fora da carga, do reenvio, dos follow-ups (o alvo vira
  "conversa não encontrada") e da busca. A conferência dos grupos da mentoria (v1.4) não muda: usa os grupos escolhidos.
- **"Não enviar este grupo ao Copiloto"** (Configurações › Copiloto da Saga › Grupos que não vão ao Copiloto): uma trava
  à mão, desligada por padrão, guardada pelo JID (`copiloto.excludedGroups`). Grupo excluído nunca vira evento (nem
  follow-up nem busca); os pendentes dele saem da fila. "Voltar a enviar" desfaz: o que ficou de fora (últimos 30 dias)
  vai, com os mesmos ids.
- Equipe nos grupos: `direction: 'inbound'`, `is_mentor: true`, telefone e nome. Não é mensagem do mentor: nunca é eco
  de envio, não conta para o "nunca duas vezes" nem para `sent_via_sagazap`.
- "Para responder": num grupo, a mensagem da equipe conta como resposta do lado do mentor (o grupo deixa de esperar até
  o mentorado escrever de novo); `reply_state.last_inbound_message_id` nunca aponta para ela. A conversa individual do
  mentorado não muda por isso ("Respondido no grupo" continua contando só a mensagem do mentor). Localmente, os JIDs
  (telefone e @lid) da equipe ficam na tabela `team_jids`, recalculada a cada roster e a cada conferência dos grupos.
- Alertas e IA: o texto da equipe não é do mentorado (não vira alerta nem "precisa responder"); no prompt aparece como
  "Equipe da Saga (Nome)". Follow-up de conversa: mensagem da equipe não é resposta do mentorado.
- Pesquisa (v1.3): mensagem da equipe vai com `sender: 'mentor'` e o nome dela (`from_mentor` continua false).
- Reenvio único (`copiloto.teamRepairV0120`), só com um roster que já trouxe `team_phones` e o WhatsApp de pé: o mesmo
  reenvio dos grupos (últimos 30 dias, ou a mais recente do grupo parado), mesmos ids, sem os grupos só da equipe e os
  excluídos.

# Adendo v1.6 — mentions_me e agradecimento (2026-11-29)

Definido pelo dono do Copiloto. O `reply_state` continua `version: 1`; um campo novo, opcional, e uma regra para o
`needs_reply`.

## `reply_state.mentions_me` (opcional)
- `mentions_me: boolean`: `true` quando a **última mensagem do mentorado** menciona com @ o dono do WhatsApp (o telefone
  ou o @lid dele está no `mentionedJid` da mensagem). Serve para o Copiloto saber que uma conversa de grupo com alguém da
  equipe também é com o mentor.
- Só conta a mensagem do mentorado (remetente resolvido como mentorado pelas regras da v1.5); a da equipe e a de quem não
  é mentorado não contam.
- Sem saber, o campo **não vai** (nunca `false` sem saber).

## Agradecimento não precisa de resposta
Conversa cuja última mensagem do mentorado é só agradecimento, confirmação, despedida ou emoji ("Valeu!", "Combinado",
"Fechou", "🙏", "Obrigado(a)", "Show", "Top", "Beleza", "Ok", "Perfeito", "Tmj", "👍", "Até mais", "Boa noite"…, também
com um nome ou emoji junto, como "Valeu, Ana! 🙏") vai com `needs_reply: false`, `decided_by: 'rule'`, na hora, sem IA,
em conversa individual e em grupo. O resto continua com a IA.

## Implementação no SagaZap (v0.12.1)
- **Menções**: na ingestão, as menções (@) das mensagens de grupo do contato (`contextInfo.mentionedJid` de qualquer tipo:
  texto, legenda de imagem, vídeo e documento, áudio) ficam guardadas só neste computador, normalizadas como em `wa/jid.ts`
  (sem dispositivo, `@hosted.lid` → `@lid`; o @lid também com o telefone, quando conhecido). Comparadas com todas as formas
  do dono (`creds.me.id` e `creds.me.lid`, sem dispositivo). A citação de uma mensagem do mentor **não** conta como menção.
  Um @lid mencionado sem o @lid do dono conhecido decide pelo telefone desse @lid; sem telefone, fica "não se sabe".
- `mentions_me` vai **só em grupo**, pela mensagem mais nova do mentorado (até 50 mensagens do contato, nos últimos 30
  dias), pulando as da equipe e as de quem não é mentorado. Fica de fora quando: a mensagem é de antes da v0.12.1 (menção
  não guardada), um remetente sem telefone conhecido aparece antes da do mentorado (não dá para saber se é ele), não há
  mensagem do mentorado na janela, ou a conversa é individual. Nenhum telefone de quem não é mentorado sai por isso.
  Mensagem que chega de novo com a menção conhecida atualiza a guardada, e o `reply_state` vai de novo (mesmo id).
- **Regra do agradecimento** (determinística, sem acento e sem maiúsculas): mensagem curta (até 6 palavras e 60
  caracteres), sem "?", sem palavra de pedido ("preciso", "pode", "quando", "como", "mas", "dúvida"…), feita de palavras de
  agradecimento/confirmação/despedida, risada, emoji ou figurinha, com no máximo um nome (uma palavra com maiúscula) junto.
  Vale a última mensagem do contato; se uma mensagem anterior da mesma espera (depois da última resposta do mentor ou da
  equipe) pergunta ou pede algo, a IA decide ("Pode revisar?" + "obrigado" continua precisando de resposta). Roda na
  chegada de cada mensagem (individual e grupo, com ou sem chave da Groq) e o `reply_state` sai logo, com o mesmo id.
- **Por que tantos `needs_reply: null`** (causa corrigida): o classify (IA) só era pedido na chegada de uma mensagem, e só
  se ela tivesse menos de 7 dias e a chave da Groq já estivesse salva; e ele esperava até o dia seguinte quando o teto de
  gasto do dia (gasto com o Claude ou com a transcrição paga) era atingido, mesmo usando só a IA gratuita. Conversa que caía
  fora disso (chave colocada depois, histórico de 7 a 30 dias, IA sem "needsReply" na resposta, job que estourou) ficava
  sem decisão para sempre; e "Valeu, Ana!" (com nome) não passava na regra. Agora: uma varredura (ao ligar e a cada
  5 min) aplica a regra a toda conversa sem decisão e manda o resto à IA (uma vez por mensagem por sessão); a IA decide só
  o "precisa responder" das mensagens de 7 a 30 dias (sem alerta); o teto de gasto não segura mais a IA gratuita.
- Junto: a mensagem de grupo de um @lid sem telefone conhecido deixava de contar como do contato quando a equipe estava
  carregada (SQL da equipe com remetente nulo); corrigido.

# Adendo v2.2 — campanha no privado (2026-12-02)

Definido pelo dono do Copiloto, que chamou de "v1.5" (aqui v2.2: o nosso v1.5 é a equipe no roster, e isto estende a fila
v2 dos follow-ups). Mesma URL, mesmo segredo, mesmo `followup_update`.

## `{version: 1, action: "followups_pending", accepts: ["onboarding", "sumido", "campanha"]}`
Item novo na fila v2:
```ts
{ id: string, type: 'campanha',
  target: { kind: 'individual', phone_hashes: string[] },   // sempre a conversa individual
  text: string,                                             // a mensagem pronta (≤ 4000)
  author: string | null, created_at: string,
  goal: { send_after: string,          // ISO: nunca enviar antes
          send_mode: 'confirm',        // o mentor confirma (ou edita) cada envio
          end_day: number,             // dias sem resposta, contados do envio, até no_reply
          guidelines: null, pending_items: [], cadence_days: [], meetings: [], meeting: null, note: null,
          scheduling_link: null } }
```
- Achar a conversa individual pelo `phone_hashes` (como o avulso sem grupo). Não achou → `failed`
  `conversa_nao_encontrada` (nunca começar conversa nova).
- Sem a regra dos 30 dias (a conversa pode estar parada há meses). Nunca antes de `send_after`.
- Contra bloqueio: no máximo 1 envio a cada 5 min, só das 08:00 às 20:00 (Brasília), mesmo com vários itens atrasados;
  depois das 20:00, o dia seguinte às 08:00.
- `stopped` (cancelado pela equipe): não enviar; se o cartão estiver aberto, fechar.

## `followup_update` da campanha
- `sent` `{final_text, sent_at}` · `declined` `recusado_pelo_mentor` · `failed` com `reason` curto · `no_reply` depois de
  `end_day` dias sem resposta.
- `responded` `{replied_at, summary (≤ 500), outcome: 'accepted' | 'declined' | 'unclear'}`: pode ir de novo a cada
  resposta nova da pessoa.
- Sem diretrizes (`guidelines` nulo, o caso agora): não responder sozinho; só avisar o Copiloto e deixar a conversa com
  o mentor.
- `results[].status` como antes (`updated`, `duplicate`, `cancelled`, `invalid`). Conferido no Copiloto (função
  `apply_sagazap_followup_updates`): aceita `outcome` e, para `campanha`, `sent`/`responded`/`no_reply`/`declined`/
  `failed`; `sent` depois de cancelada é guardado e volta `cancelled`; `responded` pode repetir; `no_reply` depois de
  `responded` volta `duplicate`.

## Implementação no SagaZap (v0.14.0)
- Validação própria da campanha: `cadence_days` vazio, ausente ou em outro formato não recusa (é ignorado); alvo de
  grupo, `send_after` ausente/inválido, texto vazio ou `end_day` fora de 0..365 = item inválido. `send_mode` diferente
  de `confirm` vale como `confirm` (só contado no registro). `end_day` nulo = 7 dias. Tabela `copiloto_campaigns`
  (schema v30); os relatórios usam a fila dos follow-ups de conversa (mesma ordem e espera crescente).
- Conversa: a individual de telefone (as duas formas do 9º dígito) ou de @lid com telefone conhecido (memória, `lid_pn`,
  armazenamento local); entre duas da mesma pessoa, a de mensagem mais recente. Achou sem nenhuma mensagem guardada (nem
  da pessoa nem do mentor) → `failed` `sem_historico`.
- **Regra dos 30 dias:** dispensada só para o envio de uma campanha numa conversa individual deste computador com pelo
  menos uma mensagem guardada (retomar uma conversa que existe nunca é começar uma). Conferido no `prepareSend`, no
  consumo da confirmação e de novo no `executeSend`. Para todo o resto a regra continua.
- **Cartão** "Campanha — mensagem pronta" na conversa (autor, texto editável, **Enviar** / **Recusar**), a qualquer hora.
  Nada sai sozinho. "Enviar" escolhe o horário na hora (nunca antes de `send_after`; pelo menos 5 min, + até 1 min
  sorteado, depois da última campanha reservada ou posta na fila; dentro de 08:00–20:00 em Brasília, senão o próximo
  dia às 08:00 + 1..10 min sorteados) e mostra "sai às HH:MM"; "Cancelar envio" devolve ao cartão.
- **Envio:** pelo `prepareSend` + `sendAvulsa` (id da campanha como id do rascunho; o mesmo id nunca sai duas vezes),
  com todas as travas (um envio por vez com a conexão estável, ritmo de 30–90 s e tetos por hora/dia do WhatsApp — a
  campanha conta neles; teto cheio = espera na fila —, "digitando…", marcar como lida, sem citação, desconhecido nunca
  reenviado). A janela das campanhas (08:00–20:00 em Brasília, fuso fixo) substitui o horário de envio do app para
  esses envios e é conferida também antes do "digitando…" e logo antes de enviar; a janela fechando com a campanha
  esperando (WhatsApp ocupado, sem conexão) a passa para a próxima abertura. Envio que não saiu (conexão caiu, falha)
  volta ao cartão com o motivo.
- **Resposta:** mensagem da pessoa na conversa depois do envio (o eco, ou 2 min depois sem ele). Depois de 1 min de
  silêncio, a IA (mesma corrente, limitador e teto das sugestões) classifica topou/recusou/não dá para saber e resume em
  pt-BR (≤ 500, sem telefones nem links no pedido); sem IA (sem chave, teto, erro) → `outcome: 'unclear'`, `summary:
  null`. Cada resposta nova relata de novo (até 30 dias depois do envio). Nenhum rascunho de resposta: a conversa segue
  no "Para responder" de sempre.
- `no_reply` quando passam `end_day` dias do envio sem resposta. `stopped`/`cancelled_ids`/resultado `cancelled`: a
  campanha para (um envio só na fila é cancelado; um que já começou termina e o relatório conta); `duplicate` antes do
  envio também fecha.
- Tela: linha da campanha na conversa (pendente até / na fila, sai às / enviando / enviada / respondeu com o resultado /
  sem resposta) e, em Configurações › Copiloto da Saga, "Campanhas: N na fila, próximo envio às HH:MM". Registro: só
  contagens e estados.

## Implementação no SagaZap (v0.15.0) — campanha com envio automático
- **Duas chaves:** a campanha sai sozinha só com `goal.send_mode: "auto"` no item **e** a opção "Enviar campanhas
  automaticamente" (Configurações › Copiloto da Saga, desligada por padrão) ligada; só as recebidas depois de ligar (as
  já mostradas continuam como cartão). Qualquer outro `send_mode`, ou a opção desligada: o cartão de confirmação. O
  `send_mode` fica guardado (`copiloto_campaigns.send_mode`, schema v31). Só para campanhas: ao ligar a opção com N > 0
  campanhas `auto` esperando sem terem sido tocadas (nunca editadas, confirmadas, recusadas nem tentadas), o diálogo
  "Enviar automaticamente também as N campanhas que já estão esperando?" — **Sim** as adota (`auto_adopted_at` = a
  hora de ligar, que vale como chegada; a espera de 24 h depois de vincular de novo continua valendo), **Só as novas**
  mantém a regra. N = 0 (ou durante a espera de 24 h): sem diálogo. Os follow-ups continuam com a regra de sempre.
- **Ritmo:** o mesmo das confirmadas (nunca antes de `send_after`; 1 envio de campanha a cada 5 min no computador todo,
  somando confirmadas e automáticas; só 08:00–20:00 em Brasília; depois, o dia seguinte às 08:00 + 1..10 min). Horário
  escolhido uma vez e gravado (`auto_at`). Teto próprio: **40 automáticas por dia de Brasília** (contadas no banco); o
  excedente vai para o dia seguinte. As confirmadas continuam nos tetos de sempre do WhatsApp.
- **Conferência antes de cada envio:** uma consulta nova do `followups_pending` antes de pôr na fila (sem gastar vaga do
  limitador); `stopped`/`cancelled_ids` → não sai; sem resposta válida → nada sai e todas esperam 5 → 10 → 20 → 30 min.
  A opção, a integração, o freio e o item são conferidos de novo antes do "digitando…" e logo antes de enviar. Desligar
  a opção ou a integração cancela na hora o envio automático que está só na fila (volta a cartão). Depois de vincular
  de novo por QR (ou de um histórico importado), as recebidas nas 24 h seguintes ficam para a confirmação.
- **Relatórios:** os mesmos (`sent` com `final_text` = o texto que veio; "Não enviar" na linha = `declined`
  `recusado_pelo_mentor`; `responded`/`no_reply` como antes). Desconhecido nunca é reenviado; falha → o cartão.
- **Freio:** sinal do WhatsApp num envio (erro com 429/`rate-overlimit`, 463, 403/`forbidden`, "account restricted",
  401/440 no envio; recibo de erro `messages.update` `ERROR` com `463`/`429` de uma mensagem enviada pelo app;
  `reachoutTimeLock.isActive`; conexão `stopped_restricted`, ou `stopped_logged_out`/`stopped_replaced` até 15 min
  depois de um envio automático) ou 2 falhas seguidas de envios automáticos de campanha → todas as campanhas
  automáticas pausadas (o que está só na fila é cancelado) até "Liberar" (barra do topo e Configurações). Registro: só
  o código e as contagens.


---

# Adendo v2.3 — janela de envio da campanha no SagaZap (2026-12-03)

Aprovado pelo mentor (opção "respeitar o limite também para o que já foi entregue"):
- Em item `type: "campanha"`, o `goal` ganha:
  ```json
  "campaign_id": "uuid da campanha",
  "send_window": { "days": [1,2,3,4,5], "start": "09:00", "end": "18:00",
                   "max_per_day": 10, "timezone": "America/Sao_Paulo" }
  ```
  `days`: dias ISO (1 = segunda … 7 = domingo). `start`/`end`: "HH:MM" (início < fim). `max_per_day`: 1–200.
- O Copiloto manda `send_window` **em todo item de campanha que devolve**, inclusive nos já entregues
  (`delivered`) que continuam aparecendo na fila — assim o SagaZap atualiza os que já tem.
- O SagaZap aplica, por campanha (`campaign_id`): só nos dias e horários da janela; no máximo `max_per_day`
  envios por dia (contando o que já saiu daquela campanha no dia, manuais e automáticos); espaçamento mínimo de
  `(end − start) / max_per_day` (mínimo 5 min) entre envios da mesma campanha. Continua valendo o mínimo global de
  5 min entre quaisquer envios de campanha, o teto de 40 envios automáticos por dia e o freio contra bloqueio.
- A janela do Copiloto substitui a janela fixa 08:00–20:00 do SagaZap, limitada por segurança a 06:00–22:00.
- Sem `send_window` (Copiloto antigo): comportamento da v0.15.0 (08:00–20:00, 5 min, 40/dia).

## Implementação no SagaZap (v0.15.1)
- `campaign_id` (texto até 100) e `send_window` conferidos à parte: janela fora do contrato ou com outro fuso é
  ignorada (o item vale com o comportamento da v0.15.0; contagens `janela_ignorada`/`fuso_diferente` no registro).
  Sem `campaign_id`, o limite e o espaçamento valem para o próprio item.
- Entregue de novo (inclusive `delivered`): `campaign_id`/`send_window` atualizados nos que ainda não saíram (cartão,
  adotada, confirmada na fila); o horário já escolhido é refeito com a janela nova. Um envio já na fila de envio não é
  mexido (a próxima busca atualiza depois).
- O mesmo agendador para "Enviar" (o cartão mostra "Sai às HH:MM" ou "Sai DD/MM às HH:MM"), envio automático e o
  "Sim" da adoção; "Limite da campanha: X/Y hoje" no cartão e na linha automática; a linha das Configurações mostra o
  próximo envio marcado (confirmado ou automático), com a data quando não é hoje.

# Adendo v2.4 — avulso do Copiloto é automático por padrão (2026-12-04)

Decisão do dono (regra: "Quando vier do Copiloto tem que ser enviado automaticamente, sem que eu tenha que abrir pra
enviar."). O Copiloto agora tem uma caixa de entrada em que o dono responde os mentorados; cada resposta vira um
follow-up `avulso` entregue pelo `followups_pending`. O servidor deixou de mandar `auto_send` em todos os itens
(migration `20261203110000_sagazap_v23_janela_no_goal.sql` do Copiloto), e criar avulso no Copiloto é só do
administrador.

- Em item avulso (v1.1 sem `type` ou v2 `type: "avulso"`): **`auto_send` ausente ou `null` = `true`**. Só um valor
  explícito que não seja `true` (ex.: `false`) mantém o cartão de confirmação. O Copiloto pode continuar sem mandar o
  campo; para pedir confirmação num item, manda `auto_send: false`.
- Continua valendo só com a opção "Enviar follow-ups do Copiloto automaticamente" ligada (desligada = cartão) e só
  para o que chegou depois de ligar (ou foi adotado, abaixo).
- Todas as travas do envio automático continuam: horário de envio do app (fora dele, a abertura + 7–25 min sorteados,
  nunca na abertura), regra dos 30 dias na conversa individual (barrou → `failed` com `fora_30_dias`, como hoje),
  ritmo de 30–90 s e tetos do WhatsApp, até 30 automáticos por dia, consulta nova do `followups_pending` antes de pôr
  na fila (cancelado lá não sai), nunca duas vezes, estado desconhecido nunca reenviado, espera de 24 h depois de
  vincular de novo, a opção conferida de novo antes do "digitando…" e antes de enviar.
- **Freio:** o freio das campanhas automáticas (sinal do WhatsApp de excesso de envios ou restrição) passa a valer para
  os dois: com ele acionado, nenhum follow-up sai sozinho até o mentor clicar em "Liberar"; os sinais acionam o freio
  com qualquer das duas opções automáticas ligada.
- Onboarding e sumido (mensagens redigidas pela IA) continuam só com confirmação: esta regra é só do avulso.

## Implementação no SagaZap (v0.15.2)
- O que já esperava como cartão (chegou sem o campo antes desta versão, ou antes de ligar a opção): ao ligar a opção
  com N > 0, o diálogo "Enviar automaticamente também as N mensagens do Copiloto que estão esperando?" (Sim / Só as
  novas). Com a opção já ligada, o mesmo diálogo uma vez na primeira abertura desta versão (se N > 0). Nas
  Configurações, o botão "Enviar automaticamente as N pendentes do Copiloto" (opção ligada e N > 0).
- "Sim" adota só os não tocados: esperando, nunca enviados, tentados, recusados nem com erro de envio, sem
  `auto_send: false` explícito (coluna `auto_send_off`, schema v33). A hora da adoção (`auto_adopted_at`) vale como
  chegada (a espera de 24 h depois de vincular de novo continua valendo: durante ela, N = 0).
- Visível: na conversa, "fora do horário de envio: sai sozinho amanhã às HH:MM"; nas Configurações, "N mensagens do
  Copiloto esperando para sair sozinhas: a próxima sai às HH:MM (horário de envio do app)".

---

# Adendo v3.0 (aprovado em 2026-12-05)

Tempo real, anexos e grupos coletivos. Aprovado pelo dono e pela equipe do Copiloto exatamente como está abaixo, com:
16 MB por arquivo; mensagens novas + últimos 30 dias; o arquivo do áudio também vai (além da transcrição); grupos
coletivos com os últimos 30 dias + as novas, `chat.phones: []` e a chave `chat.collective`, e quem não é mentorado nem
da equipe só com o nome (nunca o telefone); nada de alertas, `reply_state` ou resumos dos coletivos; anexo do avulso pela
fila, com URL assinada válida por ≥ 1 h e `ptt` para áudio de voz; tempo real: eventos em ~3 s e `followups_pending` a
cada 30 s.

## 1. Tempo real (sem mudar o formato)
- SagaZap → Copiloto: o SagaZap passa a enviar cada mensagem nova em até ~3 s depois que ela chega no WhatsApp
  (hoje o lote pode esperar a varredura). Mesmo `POST` de eventos de hoje.
- Copiloto → SagaZap: a fila (`followups_pending`) passa a ser consultada a cada 30 s (hoje 5 min), para as respostas
  da caixa de entrada saírem rápido.
- Na tela do Copiloto, quem atualiza é o próprio Copiloto: ligar o Supabase Realtime em `whatsapp_messages`
  (e nas tabelas da caixa de entrada), em vez de recarregar de tempos em tempos.

## 2. Anexos (receber)
Novo pedido, antes de enviar o evento da mensagem:
```json
{ "version": 1, "action": "media_upload_url",
  "media": { "message_id": "sz1:m:…", "mime": "image/jpeg", "size": 183422, "sha256": "<hex>" } }
```
Resposta `200 { "status": "ok", "path": "sagazap/<ano>/<mes>/<sha256>.jpg", "upload_url": "<signed upload URL do Storage>" }`
ou `200 { "status": "exists", "path": "…" }` (mesmo sha256 já enviado). O SagaZap envia o arquivo direto ao Storage
(bucket privado) e o evento `message` ganha:
```json
"media": { "path": "sagazap/2026/12/<sha256>.jpg", "mime": "image/jpeg", "size": 183422,
           "kind": "image" | "audio" | "video" | "document" | "sticker",
           "file_name": "proposta.pdf" | null, "duration_sec": 42 | null, "caption": "texto" | null }
```
- Limites propostos: até 16 MB por arquivo; vídeo até 16 MB (acima disso só "tem vídeo"); figurinhas opcionais.
- Período: mensagens novas + últimos 30 dias das conversas de mentorado (mesma janela de hoje).
- O Copiloto mostra com URL assinada de curta duração. Sem `media` (arquivo grande, expirado no WhatsApp) segue
  como hoje (`has_media: true`).

## 3. Anexos (enviar pelo Copiloto)
O item `avulso` da fila ganha `media` opcional:
```json
"media": { "url": "<signed URL de download, válida ≥ 1 h>", "mime": "application/pdf",
           "kind": "image" | "audio" | "document" | "video", "file_name": "contrato.pdf",
           "caption": "Segue o contrato", "ptt": false }
```
O SagaZap baixa, confere tamanho/tipo (≤ 16 MB) e envia (áudio com `ptt: true` vai como áudio de voz). `text` vira a
legenda se `caption` faltar. Mesmas travas do avulso. Falha ao baixar → `failed` com `reason: "anexo_indisponivel"`.

## 4. Mensagens dos grupos coletivos
Os 4 grupos escolhidos em "Grupos da mentoria" (`comunidade_saga`, `comunidade_legacy`, `grupo_avisos`,
`grupo_sos_trafego`) passam a mandar mensagens (novas + últimos 30 dias) como eventos `message` com:
```json
"chat": { "key": "<chat_key>", "kind": "group", "name": "Nome do grupo", "phones": [],
          "collective": "comunidade_saga" }
```
- Não exigem mentorado: o Copiloto grava com `mentorado_id` nulo e liga cada mensagem ao mentorado **pelo remetente**
  (`sender.phone` de mentorado ou da equipe, mesmas regras da v1.5; outras pessoas só com `sender.name`).
- Nada de `reply_state`, alertas ou resumos desses grupos (são grupos grandes); só mensagens (e anexos, item 2).

## Implementação no SagaZap (v0.16.0)
- **Tempo real.** Toda mudança capturada (mensagem nova, transcrição, envio, anexo baixado) chama a volta do envio em
  até 0,7 s (rajadas viram uma volta só); o lote sai assim que o intervalo de 2 s entre requisições permitir (~3 s no
  pior caso). Continua uma requisição por vez, com a espera crescente depois de falhas. `followups_pending` a cada 30 s
  (antes 5 min); `search_pending` continua a cada 60 s; as duas nunca saem juntas (2 s entre elas). Com uma carga grande
  na fila, a busca de follow-ups não espera mais de 60 s.
- **Anexos (receber).** Para as conversas que vão ao Copiloto (mentorados e coletivos), mensagens dos últimos 30 dias:
  imagem, vídeo e documento até 16 MB e o arquivo do áudio (além da transcrição). Figurinha, localização e contato não
  vão. Imagem, vídeo e documento passam a guardar a chave da mídia (sem a miniatura); as guardadas antes desta versão
  não têm a chave e seguem só com `has_media: true`. O download é um job novo (`download_media`) da fila do WhatsApp,
  com limitador próprio e gravado (8–20 s entre downloads, ≤ 120/h, ≤ 1500/dia), pausado junto com os áudios (conexão
  fechada, disco abaixo de 1 GB, "Pausar tudo"). Erro sem volta (mídia expirada/apagada, sem chave, não descriptografa)
  → "indisponível" (como os áudios da v0.12.3), sem pedir reenvio ao celular de ninguém. O áudio usa o mesmo arquivo da
  transcrição (`<id>.ogg`), que fica guardado; imagem/vídeo/documento são apagados depois da subida confirmada.
- O evento `message` sai logo, sem esperar o anexo; quando o arquivo sobe (`media_upload_url` → `ok` + PUT com o
  `Content-Type` do arquivo, ou `exists`), a mesma mensagem é reenviada com `media` (mesmo id: o Copiloto atualiza).
  400/404/resposta fora do contrato (servidor antigo) → as subidas pausam (30 min, crescente até 12 h) e o anexo tenta
  de novo até 6 vezes; 429/5xx/rede → espera crescente (1 → 30 min). 413 → grande demais. Registro: só status e
  contagens (nunca o endereço, o caminho ou o nome do arquivo). Uma vez depois da atualização, os anexos dos últimos 30
  dias das conversas que já iam ao Copiloto entram na fila.
- **Anexos (enviar).** O avulso com `media` válido é baixado logo que chega (HTTPS, sem redirecionamento, ≤ 16 MB pelo
  cabeçalho e pelo corpo, tipo conferido contra a lista aceita por tipo de anexo) e guardado na pasta de mídia. Até
  baixar, o item não abre nem sai sozinho ("baixando…" no cartão). Falha de vez (4xx, grande demais, tipo diferente,
  `media` fora do contrato, ou 3 tentativas de rede/5xx) → `failed` com `reason: "anexo_indisponivel"`. O envio segue o
  caminho do avulso de sempre (confirmação/automático, nunca duas vezes, estado desconhecido nunca reenviado, tetos,
  horário, regra dos 30 dias, freio) e sai como imagem/vídeo/documento com a legenda (`caption ?? text`) ou áudio (de
  voz com `ptt: true`; o WhatsApp não tem legenda em áudio, então o texto do áudio não vai). Com anexo, o texto pode ser
  vazio. O anexo aparece no cartão, na confirmação e no estado do envio na conversa. O arquivo sumiu antes de sair →
  `anexo_indisponivel`. Os arquivos de avulsos já encerrados são apagados (com mais de 1 dia) a cada atualização do
  roster.
- **Grupos coletivos.** Os grupos escolhidos em "Grupos da mentoria" (numa comunidade, ela e o grupo de avisos dela) vão
  com `chat: {key, kind: 'group', name, phones: [], collective: '<chave da marca>'}`, sem exigir mentorado nem a regra
  "só da equipe"; a exclusão à mão continua valendo. Remetente pelas regras da v1.5. Nunca `reply_state`, alertas nem
  resumos; não contam como grupo de mentorado para follow-ups, pesquisas e a busca no celular. Ao mudar a escolha (e
  uma vez depois da atualização, `copiloto.collectiveV0160`), a carga dos últimos 30 dias dos grupos que entraram ou
  saíram é refeita com os mesmos ids (um grupo de mentorado que virou coletivo é reenviado com o `chat` novo).
- Configurações › Copiloto da Saga: "Anexos: X enviados hoje, Y na fila" e "Grupos coletivos: N mensagens enviadas"
  (só contagens).
- Banco: schema v34 (`copiloto_media`; colunas `media_*` em `copiloto_followups`; `media_json` em `sends`).

## Adendo v3.0.1: formato publicado pelo Copiloto (contrato v1.6 do lado deles), SagaZap 0.16.1

- `media_upload_url`: o pedido é `{ "version": 1, "action": "media_upload_url", "path": "sagazap/AAAA/MM/<sha256>.<ext>", "mime", "size" }`. O SagaZap monta o caminho com o mês (UTC) em que registrou o anexo, o sha256 em hex minúsculo e a extensão pelo tipo (`bin` se for desconhecido). Isso substitui o `media: {message_id, mime, size, sha256}` da proposta.
- As respostas são `ok` (`upload_url`, `token`, `method: "PUT"`, `expires_in`), `exists` ou `invalid`. Com `invalid`, só aquele anexo fica como `failed`, sem pausar os outros. Um `method` diferente de PUT é tratado como resposta fora do contrato.
- `message_type` aceita `video`. Quando o anexo está guardado, o tipo vem do `media.kind`, então uma foto com legenda vai como `image`.
- O retorno `skipped_unmatched` dos grupos coletivos conta como entregue, sem nova tentativa.
- O `media` do avulso fica para uma próxima entrega do Copiloto. O SagaZap já aceita esse campo, e sem ele nada muda.

# Adendo v3.1 — grupos da equipe (contrato v1.7 do Copiloto), SagaZap 0.17.0

O Copiloto publicou o contrato v1.7: quatro valores novos de `chat.collective` para os grupos da equipe e respostas do
Copiloto nos grupos coletivos que aceitam resposta.

## Contrato (lado do Copiloto, já publicado)
- `chat.collective` aceita também `grupo_financeiro`, `grupo_mentores`, `grupo_operacoes` e `grupo_video_tasks`. Mesmas
  regras dos 4 de antes: `kind: "group"`, `phones: []`, só eventos `message` são guardados (alerta, `reply_state` e
  `summary` voltariam `skipped_unmatched`, então o SagaZap não manda). Remetente como na v1.5 (telefone só de mentorado
  ou da equipe; das outras pessoas só o nome).
- Respostas do Copiloto: aceitam resposta `grupo_avisos`, `grupo_financeiro`, `grupo_mentores`, `grupo_operacoes`,
  `grupo_video_tasks`. São só de leitura as duas comunidades da v1.4 (`comunidade_saga` e a outra) e `grupo_sos_trafego`. A resposta vem na
  fila de sempre (`followups_pending`) como
  `{ id, target: { kind: "group", chat_key: "<64 hex>" }, text, author, type: "avulso", goal: null }`, sem mentorado.

## Implementação no SagaZap (v0.17.0)
- **Escolha.** Configurações › Copiloto da Saga ganha o cartão **"Grupos da equipe"** (logo depois de "Grupos da
  mentoria"), com quatro listas (procurar + escolher, "Não usar"): Financeiro, Mentores, Operações, Video Tasks (rótulos
  genéricos; as chaves são as do contrato). Guardado na configuração `copiloto.teamGroups` (JSON `{chave: jid}`), sem
  migração de banco (o schema continua v34). Pela interface, a escolha vai pelo `copilotoSave` com
  `teamGroup: { key, jid | null }` (o guard do IPC aceita só as 4 chaves e um JID de grupo ou `null`).
- **Fora da conferência.** Os grupos da equipe não são marcas da v1.4: nunca vão num `group_membership`, não entram na
  conferência diária nem na de "alguém entrou" e não contam para o "Conferir agora".
- **Mapeamento.** O mapa dos coletivos (JID → chave) junta as 4 marcas da mentoria e, depois, os 4 grupos da equipe
  (numa comunidade, ela e o grupo de avisos dela). Um grupo escolhido nos dois lugares fica com a marca da mentoria
  (a primeira na ordem). Os eventos `message` saem com o `chat.collective` da chave; nunca `reply_state`, alertas nem
  resumos; fora dos follow-ups de mentorado, das pesquisas e da busca no celular (como na v0.16.0).
- **Carga única.** Mudar a escolha (inclusive "Não usar") refaz, uma vez, a carga dos últimos 30 dias dos grupos que
  entraram ou saíram (o mesmo `syncCollective` da v0.16.0, mesmos ids).
- **Exclusão à mão vence.** Um grupo da equipe que está em "Grupos que não vão ao Copiloto" não manda nada. A tela mostra
  embaixo da lista: "Este grupo está em 'Grupos que não vão ao Copiloto'. Tire de lá para as mensagens irem."
- **Respostas do Copiloto (avulso).** Um avulso cujo `chat_key` é o de um grupo coletivo (o mesmo `chatKey(jid)` dos
  eventos) é decidido antes da busca normal da conversa:
  - grupo que aceita resposta (as 5 chaves acima) → guardado como qualquer avulso, na conversa do grupo;
  - grupo só de leitura → `failed` com `reason: "grupo_somente_leitura"`, nunca enviado (o anexo nem é baixado);
  - grupo coletivo tirado do Copiloto à mão → `failed` com `reason: "grupo_excluido"` (vale antes do "só de leitura").
  Grupos excluídos que não são coletivos continuam como antes (`conversa_nao_encontrada`).
- **Só avulso nos coletivos.** Onboarding/sumido com alvo num grupo coletivo → `failed` com
  `reason: "grupo_coletivo_so_avulso"` (ou `grupo_excluido`, se o grupo foi tirado à mão). Campanha só tem alvo
  individual (v2.2), então nunca cai num coletivo.
- **Conferido de novo antes de sair.** Ao abrir ("Abrir para enviar"), ao enviar (manual ou automático) e logo antes do
  "digitando…"/envio de um automático: se o grupo virou só de leitura ou foi tirado do Copiloto depois que a resposta
  chegou, ela não sai e volta ao Copiloto como `failed` com o motivo (`grupo_somente_leitura`/`grupo_excluido`). Um grupo
  que deixou de ser coletivo segue as regras normais da conversa.
- **Travas que continuam valendo (nada de caminho novo de envio).** A resposta sai só pelo número do mentor, pelo
  caminho do avulso de sempre: confirmação de uso único (também no automático, nunca "Forçar envio"); avulso automático
  por padrão (v2.4, com a opção ligada; `auto_send: false` mantém o cartão); horário de envio do app (fora dele, a
  abertura + 7–25 min sorteados); ritmo de 30–90 s e os tetos do WhatsApp; até 30 automáticos por dia; consulta nova do
  `followups_pending` antes de pôr na fila; freio; nunca duas vezes; estado desconhecido nunca reenviado; espera de 24 h
  depois de vincular de novo; `media` opcional (v3.0). A **regra dos 30 dias** também vale: no grupo, precisa haver
  mensagem de outra pessoa nos últimos 30 dias (senão `fora_30_dias`, como hoje). Nenhuma regra de "só mentorado"
  barra a resposta: o alvo é achado pelo mapa dos coletivos, não pelo roster.
- **Na tela.** A resposta aparece como os outros avulsos: na conversa do grupo (o nome do grupo na lista e no topo da
  conversa) com "por <autor>"; os motivos novos aparecem em texto simples no histórico do cartão.
- **Contagem.** "Grupos coletivos: N mensagens enviadas" conta os 8 grupos.
- **Registro.** Só contagens (`coletivos=N coletivos_recusados=N` na busca dos follow-ups) e os códigos dos motivos;
  nunca texto, telefone, nome ou JID.

## SagaZap 0.17.1: botão "Enviar agora" no envio automático marcado para depois

- Um follow-up automático que espera a vez (por exemplo, porque o limite de 30 automáticos do dia acabou) mostra o botão **Enviar agora**. O botão tira o automático daquele item e abre a confirmação, pelo mesmo caminho e com as mesmas conferências do "Abrir para enviar".
- Nada sai sem o clique em Enviar. O envio é à mão e não conta no limite dos automáticos. Continuam valendo o horário, o ritmo, os tetos por hora e por dia do envio e o freio.
- O Copiloto não recebe aviso: o item continua "enviando" até sair (`sent`) ou ser recusado.
- Se o automático já estiver na fila ou saindo, o botão recusa e o envio não é alterado.

## SagaZap 0.18.0: pausas maiores e limite diário configurável

Sem mudança no contrato com o Copiloto (nenhuma ação nova nem campo novo no webhook).

- **Pausas maiores (fila de envio do WhatsApp).** Ligadas por padrão. Depois de N envios seguidos (N sorteado entre um
  mínimo e um máximo, padrão 10–15, faixa 5–50), a fila para por uma duração sorteada (padrão 3–6 min, faixa 1–30 min).
  Vale para **todos** os envios do número do mentor (confirmados, follow-ups automáticos, campanhas, conversas): a trava
  fica no limitador `wa_send`, então os automáticos (`limiterAt`) também esperam. Intervalo normal (30–90 s), tetos
  (40/h, 200/dia), "digitando…" e freio não mudam.
- **Sequência.** Volta a zero quando a pausa começa e quando a fila fica parada pelo menos o mínimo da pausa (pausa
  natural; nunca menos de 3 min 15 s, mais que o maior intervalo normal do aquecimento, senão um intervalo comum zeraria
  a conta). A pausa conta a partir do fim do envio que a disparou.
- **Gravado.** Sequência, alvo sorteado e pausa em andamento ficam em `settings` (`limiter:wa_send:break`), como os
  registros do limitador: reiniciar o app não zera. Relógio que voltou: a pausa nunca passa do máximo a partir de agora.
- **Nunca derruba envio.** O tempo de pausa que um envio passou na fila não conta nos 10 min máximos de fila. Na tela: a
  barra mostra "Pausa de segurança: volta às HH:MM" (`AppState.sendBreakUntil`) e o cartão "Na fila — pausa de
  segurança, volta às HH:MM" (`SendView.waitingFor = 'break'`).
- **Limite diário dos follow-ups automáticos.** Antes fixo em 30 (`FOLLOWUP_AUTO.perDay`, agora só o padrão);
  configurável de 1 a 100 (`autoFollowupsPerDay`), com aviso acima de 50. Os textos usam o valor salvo
  (`FollowupAuto.perDay` na linha "limite de N por dia", `CopilotoStatus.autoFollowupsPerDay` nas Configurações). O que
  já foi marcado para amanhã continua marcado ao subir o limite. Campanhas: 40/dia, sem mudança.
- **Configurações.** `sendBreaks: { enabled, everyMin, everyMax, pauseMinMin, pauseMaxMin }` e `autoFollowupsPerDay`,
  validados no guarda do IPC e no `SettingsStore` (inteiros, faixas, mínimo ≤ máximo; o resto é recusado sem gravar
  nada) e incluídos na cópia de segurança.
- **Registro.** `send_break`: só quantos envios seguidos e a duração em segundos; nunca texto, telefone ou nome.

# Adendo v3.2 — importar histórico (contrato v1.8), SagaZap 0.19.0

Proposta aprovada pelo dono (contrato v1.8); o lado do Copiloto será adaptado pela equipe dele. Até lá, o Copiloto
recusa o campo novo e o SagaZap só pausa a importação (o envio de sempre não muda).

## O que muda no webhook
Nenhuma ação nova. O mesmo `POST {version: 1, events: [...]}` de sempre leva, além dos eventos ao vivo, eventos `message`
do **histórico importado**, com duas diferenças:

- `historical: true` (só nesses eventos; nos de sempre o campo **não existe**);
- `transcription_status` ganha o valor `"skipped"`: áudio antigo sem transcrição guardada no SagaZap (ele não transcreve
  áudios antigos). Nesse caso `text: null` e `is_transcription: false`. Áudio que já tinha transcrição guardada vai como
  hoje (`text` = transcrição, `is_transcription: true`, `transcription_status: "done"`).

Todo o resto é idêntico ao evento `message` de hoje: o **mesmo `id`** (`"sz1:m:" + sha256hex(jid + "|" + waMessageId)`
truncado), o mesmo `chat` (individual, grupo de mentorado com `phones` dos mentorados, ou coletivo com `phones: []` e
`collective`), o mesmo `sender` (mentorado → telefone + nome; equipe → telefone + nome + `is_mentor: true`; qualquer
outra pessoa → só o nome, nunca o telefone), `direction`, `message_type`, `sent_at`, `has_media`, `sent_via_sagazap`.
**Sem `media`**: anexos antigos não são baixados (`has_media: true` + `message_type` dizem que havia um anexo).

```json
{ "version": 1, "events": [
  { "type": "message", "id": "sz1:m:0f3c…(40 hex)",
    "chat": { "key": "<64 hex>", "kind": "individual", "name": "Nome do mentorado", "phones": ["5547999998888"] },
    "direction": "inbound",
    "sender": { "phone": "5547999998888", "name": "Nome do mentorado", "is_mentor": false },
    "message_type": "audio", "sent_at": "2026-03-14T18:22:05.000Z",
    "text": null, "is_transcription": false, "transcription_status": "skipped",
    "has_media": true, "sent_via_sagazap": false,
    "historical": true },
  { "type": "message", "id": "sz1:m:9a1b…(40 hex)",
    "chat": { "key": "<64 hex>", "kind": "group", "name": "Nome do grupo", "phones": [], "collective": "comunidade_saga" },
    "direction": "inbound",
    "sender": { "phone": null, "name": "Pessoa de fora", "is_mentor": false },
    "message_type": "text", "sent_at": "2026-02-02T11:40:00.000Z",
    "text": "texto da mensagem", "is_transcription": false, "transcription_status": null,
    "has_media": false, "sent_via_sagazap": false,
    "historical": true }
] }
```

## O que o Copiloto precisa fazer
1. **Aceitar** `historical: true` e `transcription_status: "skipped"` (hoje um campo/valor desconhecido pode dar `400` ou
   `invalid`). Responder como sempre: `200 {results: [{id, status}]}`, `stored`/`updated`/`duplicate`/`skipped_*`.
2. **Upsert pelo `id`**, como hoje: o mesmo id pode chegar de novo ("Importar de novo", ou o último lote repetido depois
   de um reinício) e não pode duplicar. Se o id já existe como mensagem ao vivo, não rebaixar nada (pode só ignorar o
   `historical`).
3. Para mensagens com `historical: true`: **não** criar alertas, pendências ("Para responder"), respostas/follow-ups,
   campanhas nem rodar IA/análise/resumo; não disparar notificações nem o Realtime da caixa de entrada como "mensagem
   nova". Só guardar (para a linha do tempo, a pesquisa e o contexto).
4. **Volume:** até 12 meses de ~250 conversas (dezenas de milhares de mensagens), em lotes de até 100 eventos, uma
   requisição por vez, com ≥ 5 s entre lotes do histórico e uma pausa de 20–60 s entre conversas. Gravar em lote (um
   `upsert` por requisição, não um por evento) e manter cada requisição bem abaixo do `statement_timeout` (o incidente de
   antes). Se precisar de fôlego: `429`/`503` fazem o SagaZap esperar (1 → 30 min, crescente) sem perder nada.
5. Enquanto não aceitar: `400` (lote inteiro) ou `invalid` em todos os eventos de um lote do histórico → o SagaZap
   **pausa** a importação com "O Copiloto ainda não aceita o histórico — tente de novo depois" (não insiste) e o mentor
   clica em **Continuar** depois. O envio ao vivo segue normal.

## Implementação no SagaZap (v0.19.0)
- **Botão.** Configurações › Copiloto da Saga › **Importar histórico (12 meses)** (só com o Copiloto ligado). Importando:
  "Importando 37 de 242 conversas" + **Pausar**; pausada: **Continuar**; no fim: "Histórico importado: N conversas, M
  mensagens, a mais antiga de DD/MM/AAAA" + **Importar de novo** (com confirmação; seguro porque os ids se repetem).
  IPC novo `copilotoHistoryImport(action)` com `action` ∈ `start | pause | resume | restart` (o guarda recusa o resto).
  `CopilotoStatus.historyImport` traz só contagens e datas (`state`, `pausedBy`, `wait`, `phase`, `total`, `done`,
  `messages`, `oldestTs`, `cutoff`, `startedAt`, `finishedAt`).
- **Escopo.** As conversas que já vão ao Copiloto e têm mensagem guardada: individuais de mentorados, grupos de mentorados
  e os 8 coletivos (4 da mentoria + 4 da equipe), pelo mesmo `EventBuilder` (exclusão à mão vence; regra do remetente da
  v1.5). Ordem: individuais, grupos, coletivos; em cada parte, a conversa mais recente primeiro. Uma conversa que deixa de
  ir ao Copiloto durante a importação é pulada.
- **Período.** [limite, começo da janela) com os dois fixos no início: limite = 12 meses antes (calendário local), janela
  = 30 dias antes. O que é mais novo já vai pelo envio de sempre. A mensagem que o envio de sempre já manda (a mais
  recente de um grupo parado, exceção do contrato v1.3) não vai de novo como histórico.
- **Celular.** Para cada conversa, se a mais antiga guardada não chega ao limite (margem de 1 h) e o celular ainda não
  disse que não tem mais: pede as anteriores pelo job `fetch_history` (busca de UMA conversa, `source: "import"`, até o
  limite, no máximo 10 pedidos de 50), com o ritmo e os limites da busca no celular (20 s entre pedidos, 60 por dia, só
  com a conexão estável há 1 min, parado com "Pausar tudo"). A busca manual ("Buscar no celular…") tem prioridade: a
  importação espera. O celular sem responder em 3 conversas seguidas → a importação pausa ("O celular não respondeu…").
  O que chega entra pela ingestão de sempre: mensagem com mais de 30 dias não baixa áudio, não vira alerta, "Para
  responder", IA nem evento ao vivo. A resposta do celular a uma busca da importação só segura os follow-ups automáticos
  por 24 h (a regra da v0.8.3) se trouxer mensagem dos últimos 30 dias; senão a importação seguraria os automáticos por
  dias. A linha da busca manual não mostra a busca da importação (o progresso aparece na linha da importação).
- **Envio.** Na volta do envio de sempre, por último: só sem nenhum evento ao vivo pendente nem mudança anotada; uma
  requisição por vez (2 s de sempre + 5 s entre lotes do histórico), até 100 eventos / 512 KB, uma conversa por lote. Os
  lotes são montados na hora a partir das mensagens guardadas (não passam pela fila `copiloto_outbox`: a fila de sempre e
  o "Pendentes" não incham). 200 → avança o cursor (`invalid` avulsos só contados); 400 ou lote todo `invalid` → pausa
  (`pausedBy: "server"`); 401 → para tudo (como sempre); 413 → lote menor; 429/5xx/rede → espera crescente 1 → 30 min.
  Nunca `reply_state`, alertas, resumos, anexos (`media_upload_url`), transcrição nem efeito em follow-ups, conversas ou
  pesquisas.
- **Espera.** Só anda com o Copiloto ligado (código aceito), a lista de mentorados recebida, o WhatsApp conectado há 1
  min, sem "Pausar tudo" e sem o freio do WhatsApp (o mesmo das campanhas automáticas). A tela mostra o motivo.
- **Progresso gravado** em `settings` (`copiloto.historyImport`, JSON): limite, janela, a lista das conversas e a ordem, a
  conversa atual e a fase (celular/envio), o cursor (horário + posição) da última mensagem aceita, as conversas concluídas
  (com quantas mensagens cada), mensagens aceitas, a mais antiga, recusas `invalid` e a próxima hora. Reiniciar, fechar ou
  travar continua dali (no pior caso, o último lote vai de novo, com os mesmos ids). Desligar a integração apaga o
  progresso. Sem migração de banco (o schema continua v34).
- **Registro.** `copiloto_history`: só contagens e status (conversas, mensagens, status HTTP); nunca texto, nomes,
  telefones, JIDs, o endereço ou o código.
- **Duração.** Dominada pelos pedidos ao celular (60 por dia). Uma conversa não pede nada ao celular quando o que está
  guardado já chega a 12 meses ou quando a busca manual já foi até o fim dela; aí ~250 conversas levam algumas horas
  (lotes de ~7 s; pausas de 20–60 s só nas conversas que pediram ao celular ou mandaram algo). Uma conversa que começou
  há menos de 12 meses pede pelo menos uma vez (o celular responde "nada antes" e ela fica marcada). Com 1 a 3 pedidos
  por conversa: ~250 a 750 pedidos → ~4 a 13 dias; o pior caso (10 pedidos em todas) passaria de um mês.

## SagaZap 0.19.1: importar só o que já está no computador

- "Importar histórico" passa a ter duas formas. A primeira, **só o que já está no computador** (`localOnly`), não faz nenhum pedido ao celular e manda o que o SagaZap já guardou. É a recomendada e não acrescenta nenhum risco com o WhatsApp. A segunda **pede ao celular** o que faltar, como na 0.19.0.
- Pausada, a importação pode continuar de qualquer uma das duas formas.
- "Pausar" agora também encerra o pedido ao celular dessa importação que ainda estava em andamento. A busca manual não é tocada.
- Para o Copiloto nada muda: o mesmo evento com `historical: true`.

## SagaZap 0.20.0: "Mensagens em dia" e outros grupos da equipe (contrato v1.9)

- **"Mensagens em dia"** (lista de conversas). O cliente marca a base como em dia quando o WhatsApp avisa que entregou os
  pendentes (`connection.update` com `receivedPendingNotifications: true`, que pode vir antes ou depois do `open`). Sem o
  aviso, considera em dia 3 min depois de abrir. Com a conexão aberta, a hora fica no disco (`wa.syncedAt`), renovada a
  cada minuto. Ao sair de `open`, guarda a hora da queda. A hora da última mensagem em tempo real fica em
  `wa.lastMessageAt`. `AppState.sync` traz `state` (`live`/`catching_up`/`offline`), `upToDateAt`, `lastMessageAt` e
  `refreshAvailableAt`.
- **"Atualizar mensagens"** (IPC `refreshMessages`, sem argumentos). Refaz a conexão: o WhatsApp entrega os pendentes ao
  reconectar.
  - No máximo 1 por minuto.
  - Recusa se houver envio na fila ou saindo, porque uma conexão nova expira os envios confirmados.
  - Recusa se estiver pedindo QR.
  - Com uma parada guardada (`stopped_*`, `manual_retry_needed` ou falha no início), faz o mesmo que "Reconectar".
  - Não segura os automáticos: isso só acontece num vínculo por QR.
- **Outros grupos da equipe.** Além dos 4 fixos, até 10 chaves genéricas: `grupo_equipe_1` … `grupo_equipe_10`.
  - O nome mostrado no Copiloto é o `chat.name`, ou seja, o nome do grupo no WhatsApp.
  - Aceitam resposta do Copiloto (`REPLY_COLLECTIVE_KEYS`), como os outros grupos da equipe.
  - A tela mostra um extra só depois de "Adicionar outro grupo da equipe". "Não usar" tira o grupo.
  - O Copiloto precisa aceitar as chaves (CHECK de `whatsapp_messages.collective`, `sagazap_ingest_one`,
    `responder_grupo_whatsapp` e `SAGAZAP_COLLECTIVES` na função). Antes disso, os eventos voltam `invalid`.

