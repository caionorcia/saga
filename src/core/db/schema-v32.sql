-- v0.15.1 (Adendo v2.3): a janela de envio da campanha. campaign_id: a campanha do Copiloto (o limite por dia e o
-- espaçamento valem por campanha); send_window: a janela já conferida (JSON {days, startMin, endMin, maxPerDay}, em
-- Brasília); NULL = sem janela (o ritmo da v0.15.0). Atualizadas a cada entrega de novo do mesmo item.
ALTER TABLE copiloto_campaigns ADD COLUMN campaign_id TEXT;
ALTER TABLE copiloto_campaigns ADD COLUMN send_window TEXT;
