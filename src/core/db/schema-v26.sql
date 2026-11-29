-- v0.12.1 (contrato v1.6, `mentions_me` no reply_state): as menções (@) das mensagens de grupo do contato. Só neste
-- computador; nunca saem (o Copiloto recebe só o `mentions_me` da última mensagem do mentorado).
-- `mentioned_json`: os JIDs mencionados (normalizados, @lid e telefone quando conhecido), JSON; NULL = guardada antes
-- da v0.12.1. `mentions_owner`: 1 = me menciona (meu telefone ou meu @lid), 0 = não, NULL = não se sabe.
ALTER TABLE messages ADD COLUMN mentioned_json TEXT;
ALTER TABLE messages ADD COLUMN mentions_owner INTEGER;
-- A mesma mensagem chegou de novo com as menções (guardada antes sem elas): o reply_state volta ao Copiloto.
DROP TRIGGER IF EXISTS copiloto_msg_mentions_au;
CREATE TRIGGER copiloto_msg_mentions_au AFTER UPDATE OF mentions_owner ON messages
WHEN new.mentions_owner IS NOT old.mentions_owner AND new.from_me = 0 AND new.jid LIKE '%@g.us'
 AND (SELECT value FROM settings_kv WHERE key = 'copiloto.enabled') = '1' BEGIN
  INSERT INTO copiloto_dirty(ref, jid) VALUES ('r:' || new.jid, new.jid) ON CONFLICT DO NOTHING;
END;
