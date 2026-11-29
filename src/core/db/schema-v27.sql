-- v0.12.3: "Dispensar" os áudios com falha na barra de cima. 1 = o mentor dispensou a transcrição deste áudio (a
-- mensagem fica com transcript_status 'unavailable' e a conversa mostra "transcrição dispensada" com "Transcrever").
-- NULL = não dispensado. Volta a NULL quando a transcrição é pedida de novo.
ALTER TABLE messages ADD COLUMN transcript_dismissed INTEGER;
