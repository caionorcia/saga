-- v0.13.0: por que o alerta saiu de "Com alerta" (NULL = resolvido antes desta versão).
-- 'respondido' (o mentor escreveu depois), 'equipe' (a equipe escreveu no grupo depois), 'grupo' (respondido no grupo
-- do mentorado), 'nao_precisa' (a conversa foi marcada "não precisa responder"), 'expirado' (7 dias sem mensagem nova
-- do mentorado), 'manual' ("Resolver" ou 👎 do mentor).
ALTER TABLE alerts ADD COLUMN resolved_reason TEXT CHECK (resolved_reason IS NULL OR resolved_reason IN ('respondido', 'equipe', 'grupo', 'nao_precisa', 'expirado', 'manual'));
