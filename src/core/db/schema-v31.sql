-- v0.15.0: envio automático das campanhas (as duas chaves: `goal.send_mode` "auto" no item E a opção ligada).
-- send_mode: como veio do Copiloto (NULL nas campanhas de antes: sempre confirmação).
ALTER TABLE copiloto_campaigns ADD COLUMN send_mode TEXT;
-- quando o envio automático sai (epoch ms; escolhido uma vez, nunca sorteado de novo enquanto no futuro)
ALTER TABLE copiloto_campaigns ADD COLUMN auto_at INTEGER;
-- 1 = o automático acabou para este item (desconhecido, recusa, tentativas): volta ao cartão de confirmação
ALTER TABLE copiloto_campaigns ADD COLUMN auto_off INTEGER NOT NULL DEFAULT 0;
-- tentativas automáticas que não chegaram a sair
ALTER TABLE copiloto_campaigns ADD COLUMN auto_attempts INTEGER NOT NULL DEFAULT 0;
-- 1 = o envio atual (send_id) foi posto na fila pelo envio automático
ALTER TABLE copiloto_campaigns ADD COLUMN auto_sent INTEGER NOT NULL DEFAULT 0;
-- "Sim" no diálogo ao ligar a opção: uma campanha que já esperava entra no envio automático (epoch ms da adoção; vale
-- como a hora de chegada para a regra "só as recebidas depois de ligar" e para a espera depois de vincular de novo)
ALTER TABLE copiloto_campaigns ADD COLUMN auto_adopted_at INTEGER;
