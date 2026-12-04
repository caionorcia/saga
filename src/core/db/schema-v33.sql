-- v0.15.2 (v2.4, decisão do dono): o avulso do Copiloto é automático por padrão. auto_send_off: 1 = o Copiloto mandou
-- `auto_send` com um valor que não liga (`false`): continua cartão e nunca é adotado. Os de antes desta versão ficam 0
-- (o servidor parou de mandar a chave: vinham sem ela).
ALTER TABLE copiloto_followups ADD COLUMN auto_send_off INTEGER NOT NULL DEFAULT 0;
-- "Sim" no diálogo (ou o botão das Configurações): um avulso que já esperava entra no envio automático (epoch ms da
-- adoção; vale como a hora de chegada para a regra "só os recebidos depois de ligar" e para a espera depois de vincular)
ALTER TABLE copiloto_followups ADD COLUMN auto_adopted_at INTEGER;
