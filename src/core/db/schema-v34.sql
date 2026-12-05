-- v0.16.0 (Adendo v3.0): anexos das mensagens das conversas que vão ao Copiloto (mentorados e grupos coletivos), nos
-- últimos 30 dias. Uma linha por mensagem com mídia. status: 'queued' (esperando o download pela fila do WhatsApp),
-- 'downloaded' (arquivo local pronto para subir), 'uploaded' (o Copiloto tem o arquivo: `remote_path`), 'unavailable'
-- (expirou/apagado no WhatsApp ou guardado sem a chave da mídia), 'too_large' (acima de 16 MB), 'failed' (tentativas
-- acabaram). O arquivo local de imagem/vídeo/documento é apagado depois da subida confirmada; o do áudio fica (ouvir e
-- transcrever). Nada daqui vai para registro: só contagens.
CREATE TABLE IF NOT EXISTS copiloto_media (
  msg_id TEXT PRIMARY KEY,
  jid TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  local_path TEXT,
  mime TEXT,
  size INTEGER,
  sha256 TEXT,
  file_name TEXT,
  duration_sec INTEGER,
  caption TEXT,
  remote_path TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  last_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  uploaded_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_copiloto_media_status ON copiloto_media(status, next_at);
-- v0.16.0: o anexo de um avulso do Copiloto (`media` do item). media_json: o que veio (endereço assinado, tipo, nome,
-- legenda, ptt), só local; media_state: 'pending' (baixando), 'ready' (arquivo em media_path), 'failed'.
ALTER TABLE copiloto_followups ADD COLUMN media_json TEXT;
ALTER TABLE copiloto_followups ADD COLUMN media_state TEXT;
ALTER TABLE copiloto_followups ADD COLUMN media_path TEXT;
ALTER TABLE copiloto_followups ADD COLUMN media_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE copiloto_followups ADD COLUMN media_next_at INTEGER NOT NULL DEFAULT 0;
-- v0.16.0: o anexo de um envio (JSON {path, mime, kind, fileName, ptt}); NULL = só texto.
ALTER TABLE sends ADD COLUMN media_json TEXT;
