-- v0.11.2: de onde veio cada par @lid → telefone (só para o registro de diagnóstico, só contagens): 'key' (a própria
-- mensagem), 'history'/'event' (os pares que o WhatsApp manda no histórico e nos eventos), 'contacts' (contatos e
-- conversas), 'participants' (a consulta dos grupos), 'store' (o armazenamento local do Baileys).
ALTER TABLE lid_pn ADD COLUMN source TEXT;
-- O nome que a pessoa usa no WhatsApp (pushName, perfil/notify, nome verificado, agenda), por JID de pessoa (telefone ou
-- @lid, normalizado), mesmo de quem nunca falou no individual. Só neste computador. Nunca guarda número como nome.
CREATE TABLE IF NOT EXISTS person_names (
  jid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  rank INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- O remetente de uma mensagem de grupo apareceu depois (histórico entregue de novo com o `participant` do topo): a
-- mensagem volta ao Copiloto com o mesmo id.
DROP TRIGGER IF EXISTS copiloto_msg_sender_au;
CREATE TRIGGER copiloto_msg_sender_au AFTER UPDATE OF sender_pn, sender_jid ON messages
WHEN (new.sender_pn IS NOT old.sender_pn OR new.sender_jid IS NOT old.sender_jid) AND new.from_me = 0 AND new.jid LIKE '%@g.us'
 AND (SELECT value FROM settings_kv WHERE key = 'copiloto.enabled') = '1' BEGIN
  INSERT INTO copiloto_dirty(ref, jid) VALUES ('m:' || new.id, new.jid) ON CONFLICT DO NOTHING;
END;
