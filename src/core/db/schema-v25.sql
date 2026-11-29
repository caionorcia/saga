-- v0.12.0 (contrato v1.5, equipe no roster): os JIDs de pessoa (telefone e @lid, normalizados) deste computador que são da
-- equipe da Saga pelos `team_phones` do roster. Recalculada pela integração com o Copiloto a cada roster e a cada
-- conferência dos grupos. Num grupo, mensagem de alguém da equipe conta como resposta do lado do mentor ("Para
-- responder") e nunca como texto do mentorado. Só neste computador; nunca sai.
CREATE TABLE IF NOT EXISTS team_jids (
  jid TEXT PRIMARY KEY
);
