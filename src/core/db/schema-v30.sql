-- v0.14.0 (Adendo v2.2: campanha no privado; o dono do Copiloto chama de "v1.5"). Texto pronto que a equipe manda
-- para a conversa INDIVIDUAL de um mentorado; o mentor confirma (ou edita) e o envio sai pelo caminho da mensagem
-- avulsa, com o ritmo próprio das campanhas (1 a cada 5 min, 08:00–20:00 em Brasília). `target_json` guarda o alvo
-- como veio (hashes, nunca um número). Os relatórios vão pela fila `copiloto_convo_reports` (mesma ordem e espera).
CREATE TABLE IF NOT EXISTS copiloto_campaigns (
  id TEXT PRIMARY KEY,
  target_json TEXT NOT NULL,
  author TEXT,
  created_at INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  jid TEXT,
  text TEXT NOT NULL,
  -- nunca sai antes disso (epoch ms)
  send_after INTEGER NOT NULL,
  -- dias sem resposta (contados do envio) até `no_reply`; NULL = padrão
  end_day INTEGER,
  guidelines TEXT,
  status TEXT NOT NULL CHECK (status IN ('waiting', 'approved', 'sending', 'sent', 'responded', 'no_reply', 'declined', 'failed', 'cancelled')),
  reason TEXT,
  -- o texto confirmado pelo mentor (o que vai como `final_text`)
  final_text TEXT,
  -- em `approved`: quando sai (epoch ms)
  planned_at INTEGER,
  -- quando foi posto na fila do WhatsApp (o ritmo de 1 a cada 5 min conta daqui)
  dispatched_at INTEGER,
  send_id INTEGER,
  send_error TEXT,
  sent_at INTEGER,
  -- a primeira e a mais nova resposta relatadas; `handled_ts` = a mais nova já tratada (resumida)
  replied_at INTEGER,
  handled_ts INTEGER NOT NULL DEFAULT 0,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('accepted', 'declined', 'unclear')),
  summary TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campaigns_status ON copiloto_campaigns(status);
CREATE INDEX IF NOT EXISTS idx_campaigns_send ON copiloto_campaigns(send_id);
