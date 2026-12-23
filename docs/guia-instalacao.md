# Guia de instalação do SagaZap

Este guia é para quem **não usa terminal**. Você só vai clicar e copiar/colar. Leva uns 10 minutos.

O SagaZap lê as suas conversas do WhatsApp (guarda todo o histórico; o automático vale para os últimos 30 dias), transcreve os áudios e sugere respostas. **Ele nunca envia mensagens**: você copia a sugestão e cola no WhatsApp.

## 1. Baixar o instalador

1. No navegador, abra: <https://github.com/caionorcia/saga/releases/latest>
2. Role a página até a parte **Assets** (arquivos).
3. Clique em **SagaZap-Setup-…exe** (o número da versão aparece no nome). O download começa.
4. Quando terminar, abra o arquivo pela lista de downloads do navegador ou pela pasta **Downloads**.

## 2. Instalar (aviso do Windows)

Na primeira vez, o Windows pode mostrar uma tela azul: **"O Windows protegeu o computador"**. Isso é normal: o SagaZap é um programa novo e ainda não tem a assinatura paga que a Microsoft reconhece. Não significa que há um vírus.

1. Clique em **Mais informações** (um texto pequeno, logo abaixo da mensagem).
2. Vai aparecer o botão **Executar assim mesmo**. Clique nele.
3. O instalador abre. Clique em **Instalar** e aguarde.
4. No fim, o SagaZap abre sozinho e um atalho **SagaZap** aparece na área de trabalho.

## 3. Assistente de configuração

O SagaZap mostra um assistente em 5 passos.

### Passo 1: Boas-vindas

![Tela de boas-vindas](img/01-boas-vindas.png)

Leia o aviso e clique em **Entendi, vamos começar**. O SagaZap usa o WhatsApp como um aparelho vinculado (como o WhatsApp Web). Esse uso não é oficial e há um pequeno risco de o WhatsApp limitar a conta; por isso o SagaZap vai devagar, só responde a quem falou com você nos últimos 30 dias, só envia o que você confirma e só marca como lida a conversa que você respondeu.

### Passo 2: Chave do Groq (grátis)

![Tela da chave do Groq](img/02-chave-groq.png)

A chave é uma "senha" que permite ao SagaZap usar a inteligência artificial do Groq, de graça. Para criar:

1. Abra <https://console.groq.com/keys> e entre com a sua conta Google ou e-mail (crie uma conta se for a primeira vez).
2. Clique em **Create API Key** (criar chave) e dê um nome, por exemplo "SagaZap".
3. Clique em **Copy** (copiar). A chave começa com `gsk_`. Ela só aparece uma vez.
4. Volte ao SagaZap, cole no campo e clique em **Testar**. Deve aparecer **Chave funcionando ✓**.
5. Clique em **Continuar**.

### Passo 3: Chave do Claude (opcional)

Você pode **pular** este passo. É para quem prefere que o Claude (pago, por uso) escreva as sugestões. Dá para configurar depois em **Configurações**.

### Passo 4: Vincular o WhatsApp (QR Code)

![Tela do QR Code](img/03-qr-code.png)

1. No celular: **WhatsApp › Aparelhos conectados › Conectar um aparelho**.
2. Aponte a câmera do celular para o QR Code na tela do computador.
3. O código troca de tempos em tempos. Se ele não aparecer ou o celular não aceitar, clique em **Gerar novo QR Code**.

Quando vincular, o assistente avança sozinho.

Embaixo do código aparece a **Situação** da conexão. Se algo der errado, o SagaZap explica o motivo e mostra o botão **Tentar de novo**. Se o QR Code não aparecer, veja [QR Code não aparece](#qr-code-não-aparece).

### Passo 5: Importação

![Importando as conversas](img/04-importando.png)

O SagaZap traz os últimos 30 dias de conversas e baixa os áudios aos poucos, de propósito devagar, para não sobrecarregar o WhatsApp. Você já pode clicar em **Começar a usar**.

## 4. Usando o SagaZap

![Tela principal](img/05-tela-principal.png)

**Configurações** (botão na barra de cima) tem um menu à esquerda com seis partes: **Inteligência artificial** (quem escreve e quem transcreve, chaves, IAs de reserva, gasto e qualidade dos alertas), **Envio de mensagens** (envio direto e horário de envio), **Copiloto da Saga**, **Base de conhecimento**, **Cópia de segurança** e **Aplicativo** (tema, iniciar com o Windows, atualizações, diagnóstico e eventos recentes). Os textos mais longos ficam fechados: clique na linha verde (por exemplo **Limites de segurança**) para abrir.

- **Esquerda:** as conversas, pessoas e grupos. O selo "há 3 h" indica que alguém está aguardando a sua resposta e há quanto tempo (num grupo: a última mensagem não é sua). No topo, escolha **Todos**, **Individuais** ou **Grupos**; o SagaZap lembra a escolha. A busca procura pessoas e grupos.
- **Meio:** a conversa, com os áudios já transcritos e o resumo "O que a pessoa quer". Nos grupos, cada mensagem mostra o nome de quem mandou, as que mencionam você aparecem marcadas, e o resumo se chama "O que pedem a você": perguntas e pedidos para você, não um resumo do grupo inteiro.
- **Direita:** sugestões de resposta (num grupo, mensagens para você postar no grupo). Edite como quiser e clique em **Enviar** (você confirma cada envio; veja "Enviar pelo SagaZap" abaixo), ou clique em **Copiar** e cole no WhatsApp. **Enviar**, **Copiar** e **Salvar** escolhem a resposta: as outras sugestões somem e ela fica marcada como "✓ Resposta escolhida" (**Mostrar as outras sugestões** traz elas de volta). Escolher guarda a sua versão final, e também o que você deixou de lado, para o SagaZap aprender o seu jeito. **Gerar novas** pede outras sugestões.

### Fila do dia e alertas (versão 0.2.0)

Para ninguém ficar sem resposta:

- **Para responder**: o botão no alto da lista mostra só quem está esperando a sua resposta, **quem espera há mais tempo primeiro**. O número no botão diz quantas conversas são. O selo de cada conversa diz há quanto tempo a pessoa espera: cinza até 1 dia, **amarelo** de 1 a 2 dias e **vermelho** depois de 2 dias. Clique de novo no botão para voltar a ver todas.
- **Com alerta**: mostra as conversas que pedem atenção, as mais graves primeiro. Os alertas aparecem como etiquetas coloridas na conversa: **Urgente** (pressa ou prazo), **Desânimo** (frustração, vontade de desistir, reclamação), **Travado** (uma dúvida impedindo de avançar), **Reunião** (pedido de reunião, ligação ou horário) e **Esperando 2 dias** (sem resposta há mais de 2 dias).
- Ao abrir a conversa, uma faixa logo abaixo do nome explica cada alerta. Clique no texto do alerta para ir até a mensagem; clique em **Resolver** para tirá-lo da lista.
- Desde a versão 0.13.0, um alerta (de qualquer tipo, Desânimo incluído) sai de **Com alerta** sozinho quando: você ou alguém da equipe escreve na conversa depois da mensagem do alerta (numa conversa individual, também quando você responde no grupo do mentorado); a conversa é marcada **Não precisa responder** (por você, pela regra do agradecimento ou pela IA); ou passam **7 dias** sem mensagem nova do mentorado. Ele não é apagado: abra a conversa e clique em **Alertas resolvidos** para ver cada um com o motivo, por exemplo "Resolvido (equipe respondeu)" ou "Resolvido (expirou)", e ainda dar 👍/👎. Uma mensagem nova pode criar outro alerta normalmente.
- Na faixa de cima, "**5 para responder · 2 com alerta**" mostra o resumo do dia; clique nele para abrir a lista **Para responder**.

Os alertas são procurados aos poucos, em segundo plano, pela IA **gratuita** da Groq (a mesma chave da transcrição), uma conversa de cada vez e só quando chega mensagem nova. O SagaZap **nunca** usa o Claude (pago) para isso. Sem a chave da Groq, só o alerta "Esperando" funciona.

### Ensinar o SagaZap: 👍 e 👎 nos alertas (versão 0.2.1)

- Cada alerta da IA tem dois botões na faixa da conversa: **👍** (o alerta está certo) e **👎** (está errado). O 👍 não tira o alerta: ele continua até você resolver.
- O **👎** abre a janela "**O que está errado neste alerta?**". Escolha o motivo (por exemplo "Era brincadeira/ironia" ou "Não era comigo"); em "**Não é esse tipo de alerta**", diga qual seria o certo — o SagaZap troca o alerta por esse, marcado como "marcado por você". Se quiser, explique com suas palavras. Ao salvar, o alerta errado sai da lista.
- O SagaZap deixou passar algo? Clique em "**Faltou um alerta?**", no canto do cabeçalho da conversa, escolha o tipo e, se quiser, a mensagem e um comentário. O alerta é criado na hora.
- Cada avaliação vira um exemplo para a IA: as próximas análises levam alguns desses exemplos e o SagaZap não repete um alerta que você marcou como errado na mesma mensagem.
- Em **Configurações → Qualidade dos alertas** você vê, por tipo, quantos 👍, 👎 e "faltou" houve nos últimos 30 dias e a % de acerto. O botão **Exportar avaliações (CSV)** salva uma planilha que abre no Excel. Com "**Anonimizar nomes**" (ligado por padrão), o nome de cada conversa vira "Contato 1", "Contato 2"… **Atenção:** a planilha traz trechos das mensagens; guarde e compartilhe com cuidado.

Fechar a janela (no X) **não** encerra o SagaZap: ele continua na bandeja, perto do relógio. Para sair de verdade, clique com o botão direito no ícone e escolha **Sair**.

### "Para responder" mais certeiro (versão 0.2.2)

- Nem toda mensagem pede resposta. Quando a pessoa só manda "**obrigado**", "**ok**", "**valeu**", um **emoji** (👍 🙏) ou uma figurinha depois da sua resposta, o SagaZap tira a conversa de **Para responder** sozinho. A IA gratuita também avisa quando a mensagem é só informativa ou, num grupo, quando a conversa é entre os participantes e não com você. Na dúvida, a conversa fica na lista.
- Essas conversas continuam em **Todos**, com a etiqueta cinza "**Não precisa responder**". Ao abrir, aparece "O SagaZap acha que esta conversa não precisa de resposta" e o motivo. Se ele errou, clique em **Precisa sim** e a conversa volta para a lista. Se ele acertou, clique em 👍.
- O SagaZap deixou alguém na lista sem precisar? Clique em **Não precisa responder** (no alto da conversa, ou no ícone 💬✓ ao lado do nome, na lista **Para responder**) e escolha o motivo: "Era só agradecimento / ok / emoji", "Respondi no grupo dele", "Respondi por ligação/pessoalmente", "Mensagem de grupo que não é comigo", "Conversa encerrada" ou "Outro". A conversa sai da lista e o alerta "Esperando" some.
- Isso vale até a pessoa mandar outra mensagem: aí a conversa volta para a lista e o SagaZap olha de novo.
- O alerta **Esperando** e os alertas "marcados por você" agora também têm 👍 e 👎. No Esperando, o 👍 diz "precisa mesmo responder" e o 👎 abre a mesma janela "Por que esta conversa não precisa de resposta?".
- Tudo isso ensina o SagaZap. Em **Configurações → Qualidade dos alertas**, a linha **Para responder** mostra quantas conversas você tirou, quantas devolveu e a % de acerto do SagaZap; essas avaliações também vão na planilha exportada (tipo "para_responder").

### Respondido no grupo do mentorado (versão 0.2.3)

Cada mentorado costuma ter o próprio grupo, e é lá que você responde. O SagaZap agora entende isso sozinho:

- Se a pessoa mandou mensagem no privado e **depois** disso você escreveu num **grupo pequeno** de que ela participa (até 10 pessoas, como o grupo dela com você), a conversa sai de **Para responder** (e não ganha o alerta "Esperando").
- Em grupos maiores (uma turma, por exemplo), um recado geral **não** conta: só conta se você **marcou a pessoa** (@nome) ou **respondeu a uma mensagem dela** (citando). Enquanto o SagaZap ainda não sabe quantas pessoas o grupo tem, ele trata como grupo grande.
- Na lista **Todos**, a conversa aparece com a etiqueta "**respondido em** _nome do grupo_".
- Ao abrir a conversa, aparece "**Respondido no grupo** _nome do grupo_ **às** _hora_". Clique no nome do grupo para abrir a conversa do grupo.
- Se ainda precisa responder no privado, clique em **Precisa sim**: a conversa volta para a lista (e o SagaZap aprende com isso). Se estiver certo, clique em 👍.
- O SagaZap sabe quem está em cada grupo pela lista de participantes (consultada uma vez por dia, só leitura) e por quem já escreveu no grupo. Logo depois de atualizar, a lista de participantes é buscada na primeira conexão.

![Respondido no grupo](img/respondido-no-grupo.png)

### Tema escuro (versão 0.2.3)

Em **Configurações › Tema**, escolha **Automático (do Windows)** (o padrão: segue o modo claro/escuro do Windows), **Claro** ou **Escuro**. Para trocar rápido, use o botão de **sol/lua** na barra de cima, ao lado de **Configurações**. O QR Code continua em fundo branco para o celular conseguir ler.

![Tema escuro](img/tema-escuro.png)

### Base de conhecimento do seu método (versão 0.3.0)

Ensine ao SagaZap o seu método, para as sugestões responderem as dúvidas dos mentorados com o que você ensina.

1. Abra **Configurações › Base de conhecimento**.
2. Clique em **Importar pacote / skill** e escolha o arquivo `.zip` ou `.skill` do seu material (ou clique em **ou uma pasta** para escolher uma pasta). Para um arquivo solto, use **Adicionar arquivo** (`.md`, `.txt` ou `.docx`); para um texto rápido, **Colar texto** (título + texto). PDF ainda não é aceito: salve como `.docx` ou `.txt`.
3. O SagaZap lê os arquivos de texto, ignora repetidos, imagens e `.zip` dentro do `.zip`, divide cada arquivo em seções pelos títulos e mostra a lista com o **papel** de cada arquivo, que você pode trocar:
   - **Regras (sempre):** um resumo curto das regras e do vocabulário vai em toda sugestão.
   - **Conhecimento:** trechos buscados quando a mensagem do mentorado pede. Aparecem embaixo da sugestão.
   - **Interno (só orientação):** a IA usa só para entender o método e o tom; nunca cita nomes, preços nem trechos. O SagaZap já marca assim os arquivos que o próprio pacote avisa que são internos e os que têm muitos nomes de pessoas ou valores. **Confira essa lista**: material com nomes, preços ou falas de outros alunos deve ficar como Interno ou Desligado.
   - **Desligado:** não é usado (anúncios, exemplos prontos, o LEIA-ME).
4. Importar de novo o mesmo pacote substitui a versão anterior de uma vez (os papéis que você mudou continuam valendo). **Usar** liga e desliga um arquivo ou o pacote inteiro; **Remover** apaga o pacote do SagaZap.

Nas sugestões, aparece **Baseado em:** com o arquivo e a seção usados (só os de Conhecimento). Clique para ver o trecho. Se a dúvida não estiver no material, a sugestão diz que você vai confirmar e retornar, em vez de inventar.

> **Atenção:** a base fica só no seu computador, mas os trechos usados vão junto com a conversa para a IA que escreve as sugestões (Groq ou Claude).

![Configurações › Base de conhecimento](img/base-de-conhecimento.png)

![Sugestão com "Baseado em"](img/baseado-em.png)

### Foco (versão 0.3.0)

O botão **Foco**, no alto da lista de conversas, apaga bem (desde a versão 0.3.1, quase some e fica sem cor) as conversas que **não precisam** da sua resposta (você falou por último, o SagaZap ou você marcou "Não precisa responder", ou foi respondido no grupo). Elas continuam na lista e dá para abrir normalmente; as que esperam a sua resposta ficam em destaque. Funciona junto com **Para responder**, **Com alerta**, **Individuais/Grupos** e a busca, nos dois temas. Clique de novo para desligar; o SagaZap lembra a escolha neste computador.

![Foco ligado](img/foco.png)

### Sem conversas escondidas (versão 0.3.0)

Como o telefone do SagaZap é só profissional, a opção **Mostrar escondidos** e o **Esconder/Mostrar** do menu ⋯ saíram. Se você tinha escondido alguma conversa numa versão anterior, ela volta a aparecer, e os áudios dela que ficaram sem baixar entram na fila aos poucos, no ritmo normal.

### Janela maximizada (versão 0.3.1)

O SagaZap abre com a janela **maximizada**. Se você tirar do maximizado (botão do meio, no canto de cima), ele lembra o tamanho e a posição e abre do mesmo jeito da próxima vez.

### Sugestões só quando a conversa precisa (versão 0.3.1)

Ao abrir uma conversa que **não precisa** da sua resposta (você falou por último, marcou "Não precisa responder" ou respondeu no grupo), o SagaZap não escreve resumo nem sugestões sozinho, para não gastar à toa. A coluna da direita mostra **Esta conversa não precisa de resposta agora.** Se quiser mesmo assim, clique em **Gerar sugestões mesmo assim**. Quando a pessoa mandar mensagem nova, as sugestões voltam a aparecer sozinhas.

### Procurar em todas as conversas (versão 0.3.1)

Use a caixa **Procurar nas conversas** (com a lupa), no alto da lista. Dá para escrever uma pergunta do jeito que você falaria, por exemplo **quem falou sobre preço?** — o SagaZap ignora palavras como "quem", "falou" e "sobre" e procura o assunto em todas as mensagens e nas **transcrições dos áudios**. Atalho: **Ctrl+F** (ou **Ctrl+K**).

- Os resultados aparecem no lugar da lista, por conversa, com quem mandou (nos grupos), a data e o trecho com as palavras em destaque.
- Clique num resultado para abrir a conversa já na mensagem, destacada.
- Filtros: **Todos / Individuais / Grupos**, período (**últimos 7 dias**, **30 dias** ou **todo o período**), **Só áudios** e uma conversa específica.
- Para uma frase exata, use aspas: **"plano de ação"**.
- **Resumir com IA** (opcional): manda até 30 trechos encontrados para a IA das sugestões e mostra uma resposta curta, com links para as conversas. Só acontece quando você clica e conta no teto de gasto diário.
- **Limpar** (ou a tecla Esc) volta para a lista normal.

A busca é feita no seu computador; nada sai dele, a não ser no **Resumir com IA**.

![Busca: resumo da IA e a mensagem destacada](img/busca.png)

### Cópia de segurança (versão 0.3.1)

Para não perder o que o SagaZap aprendeu se trocar de computador, abra **Configurações › Cópia de segurança**.

1. **Exportar:** deixe marcado **Proteger com senha (recomendado)**, digite a senha duas vezes e clique em **Exportar cópia**. Escolha onde salvar o arquivo `SagaZap-copia-AAAA-MM-DD.sagabackup` (um pendrive, o Google Drive, o OneDrive…). **Anote a senha**: sem ela a cópia não abre.
   - A cópia leva as respostas aprovadas, os nomes e notas dos contatos, as avaliações (👍/👎, "Não precisa responder"), a base de conhecimento e as configurações (tema, IA, transcrição, teto, filtros).
   - **Não** leva as chaves de acesso nem a ligação com o WhatsApp: no computador novo, digite as chaves de novo e vincule o WhatsApp pelo QR Code (as mensagens voltam sozinhas). Se quiser levar também as mensagens e transcrições, marque **Incluir mensagens e transcrições (arquivo maior)**.
2. **Restaurar** (no computador novo): clique em **Restaurar cópia**, escolha o arquivo e digite a senha. O SagaZap mostra o que tem na cópia antes de mudar qualquer coisa. Escolha **Juntar com o que já existe** (o mais seguro: nada se repete e nada do que já está aqui é apagado) ou **Substituir** (troca o que está aqui pelo que está na cópia; o SagaZap pede confirmação).
3. **Cópia automática:** marque **Fazer cópia automática semanal** e clique em **Escolher pasta**. Dica: escolha uma pasta do **Google Drive** ou do **OneDrive** no seu computador — assim a cópia também fica guardada na nuvem. Uma vez por semana, quando o computador estiver parado, o SagaZap grava uma cópia ali e guarda as 5 mais novas. Dá para pôr uma senha nas cópias automáticas também. Embaixo aparece a data da **última cópia**.

![Configurações › Cópia de segurança](img/copia-de-seguranca.png)

### Enviar pelo SagaZap (versão 0.4.0)

Agora dá para responder sem sair do SagaZap.

1. No cartão da sugestão, ajuste o texto e clique em **Enviar**.
2. Abre a confirmação: **para quem** vai (o nome e o número, ou o nome do grupo), nos grupos **a mensagem que vai ser citada** ("Respondendo a …") e o **texto final**, que ainda dá para mudar. Clique em **Enviar** (ou aperte **Ctrl+Enter**). **Cancelar** fecha sem enviar nada.
3. A resposta fica escolhida e guardada na memória (como no Copiar/Salvar), e o cartão mostra como está o envio.

![Confirmação do envio](img/enviar-confirmacao.png)

Nos grupos, a resposta sai **citando** a mensagem que você está respondendo: a mais recente que te marcou ou respondeu uma mensagem sua; se ninguém te marcou, a última mensagem depois da sua. Nas conversas individuais ela sai sem citação.

![Confirmação num grupo, com a mensagem citada](img/enviar-grupo.png)

**O que cada estado do cartão quer dizer:**

| No cartão | O que significa | O que fazer |
|---|---|---|
| **Na fila — envia em 42 s** | Confirmada, esperando a vez. O SagaZap envia no máximo uma mensagem a cada 30 a 90 segundos. | Nada. Mudou de ideia? **Cancelar envio**. |
| **Na fila — pausado** | Você clicou em **Pausar tudo**. | **Retomar** no topo. Se passar de 10 minutos, o envio não sai mais sozinho (veja abaixo). |
| **Digitando…** | O SagaZap está mostrando "digitando…" para a pessoa, por alguns segundos (mais tempo para textos longos), e já vai enviar. | Nada. |
| **Enviada ✓ às 14:07** | O WhatsApp recebeu a mensagem. A conversa sai de "Para responder" assim que ela aparece no histórico, e os alertas se resolvem como quando você responde pelo celular. | Nada. |
| **Não enviada — tentar de novo** | Não saiu (por exemplo, a internet caiu antes de enviar). Nada chegou para a pessoa. | **Tentar de novo** abre a confirmação outra vez. |
| **Não enviada — a conexão caiu. Enviar de novo?** | A internet ou o WhatsApp caiu antes de a mensagem sair. **O SagaZap nunca envia sozinho depois de reconectar.** | Quando a faixa de cima voltar a **Conectado**, clique em **Enviar de novo** e confirme. |
| **Não enviada — aguardando confirmação** | Ficou mais de 10 minutos na fila, ou o SagaZap foi fechado antes de enviar. **O SagaZap nunca envia sozinho depois de reabrir ou reconectar.** | **Tentar de novo** e confirme, se ainda fizer sentido. |
| **Não sei se foi enviada — conferir** | A conexão caiu bem na hora do envio. O SagaZap procura a mensagem na conversa e, se ela aparecer, marca como enviada sozinho. | Clique em **Conferir**. Se ela não aparecer, olhe no celular: se não chegou, clique em **Enviar de novo** (o SagaZap pede a confirmação de novo; se a primeira chegar nesse meio-tempo, ele não manda a segunda). Se o WhatsApp ainda estiver respondendo ao primeiro envio, o SagaZap pede para esperar um pouco. |

![Envio na fila, com a contagem regressiva](img/envio-na-fila.png)

![Não sei se foi enviada: conferir e enviar de novo](img/envio-nao-sei.png)

O botão **Enviar** só funciona com o WhatsApp **Conectado**; sem conexão, a confirmação avisa e não deixa enviar.

**Configurações › Envio direto** (tudo ligado por padrão):

- **Mostrar o botão Enviar nas sugestões**: desligado, o botão some e o SagaZap volta a ser só copiar e colar (o que estava na fila não sai).
- **Mostrar "digitando…" antes de enviar**.
- **Marcar como lidas as mensagens da conversa respondida**: só daquela conversa, nunca das outras.
- **Nos grupos, citar a mensagem que está sendo respondida**.

![Configurações › Envio direto](img/config-envio-direto.png)

### Horário de envio e "Forçar envio" (versão 0.4.1)

Você escolhe em que dias e horários o SagaZap pode enviar. O padrão é **de segunda a sexta, das 09:00 às 18:00**; sábado e domingo ficam sem envio.

Para mudar, vá em **Configurações › Envio de mensagens › Horário de envio**. Em cada dia, marque se pode enviar e escolha o horário de início e de fim (de 15 em 15 minutos). Vale o relógio do seu computador. Para enviar a qualquer hora, desmarque **Só enviar nos dias e horários abaixo**.

![Configurações › Horário de envio](img/config-horario-envio.png)

**Fora do horário:**

- No topo aparece **Fora do horário de envio**. Clique nele para abrir o horário nas Configurações.
- O botão **Enviar** continua no cartão. A confirmação avisa, por exemplo: "Fora do horário de envio (Seg–Sex, 09:00–18:00). Próximo horário: segunda 09:00." O botão de enviar fica desligado.
- Para enviar mesmo assim, marque **Forçar envio**. O botão vira **Enviar mesmo assim**. Todo o resto continua igual: você confirma, o SagaZap espera a vez, mostra "digitando…" e respeita os limites.

![Confirmação fora do horário, com Forçar envio](img/enviar-fora-do-horario.png)

Vai responder várias mensagens da mesma pessoa fora do horário? Clique em **Forçar envio** no topo da conversa. Enquanto ele estiver ligado, a confirmação daquela conversa já abre com **Forçar envio** marcado. Ele desliga sozinho depois de 30 minutos ou quando você abre outra conversa. Você continua confirmando cada envio.

Se uma resposta ainda estiver na fila quando o horário acabar, ela **não sai depois**: o cartão mostra **Não enviada — fora do horário de envio. Enviar de novo?**. Para enviar, clique em **Enviar de novo** e marque **Forçar envio**, ou espere o próximo horário.

**Para não arriscar a sua conta (leia com atenção):** enviar por um aparelho vinculado não é um uso oficial do WhatsApp, e mandar muitas mensagens parecidas, rápido, é o que mais faz o WhatsApp limitar contas. Por isso o SagaZap:

- só envia para quem **mandou mensagem nos últimos 30 dias** (responde, nunca puxa conversa);
- pede a sua **confirmação em cada envio**, um por um;
- espera **30 a 90 segundos** entre um envio e outro (o dobro nos primeiros 15 minutos depois de abrir) e envia no máximo **40 por hora e 200 por dia**.

E você pode ajudar: responda de verdade a cada pessoa (evite mandar o mesmo texto para muita gente), não tente "zerar" dezenas de conversas de uma vez e continue usando o WhatsApp normalmente pelo celular. Se aparecer **Conta restrita pelo WhatsApp**, pare de enviar pelo SagaZap por alguns dias.

### Pausas maiores e limite diário (versão 0.18.0)

Em **Configurações › Envio de mensagens › Pausas maiores e limites**:

- **Pausas maiores** (ligado por padrão): depois de uma sequência de mensagens, o SagaZap para alguns minutos, como uma pessoa faria. O padrão é **a cada 10 a 15 envios, uma pausa de 3 a 6 minutos** (o número exato é sorteado a cada vez). Você pode mudar: de 5 a 50 envios e de 1 a 30 minutos (o primeiro número sempre menor ou igual ao segundo). Vale para **todas** as mensagens que o SagaZap envia: as que você confirma, as do Copiloto que saem sozinhas, as campanhas e as conversas de acompanhamento.
- Durante a pausa, aparece no topo **Pausa de segurança: volta às 14:32**. Quem está na fila **espera e sai depois** (o cartão mostra "Na fila — pausa de segurança, volta às 14:32"); nada é descartado por causa da pausa.
- Se a fila ficar parada por alguns minutos (por exemplo, você parou de enviar), isso já conta como pausa e a contagem recomeça. Fechar e abrir o SagaZap **não** zera a contagem nem a pausa em andamento.
- **Follow-ups automáticos do Copiloto por dia:** o padrão é **30**; você pode escolher de 1 a 100. Acima de 50, o SagaZap avisa: "acima de 50 por dia aumenta o risco de bloqueio". O que passar do limite fica para o dia seguinte (a linha na conversa mostra "envio automático amanhã (limite de N por dia)").
- Continuam fixos (não dá para mudar): no máximo **40 envios por hora e 200 por dia**, somando tudo, e 30 a 90 segundos entre uma mensagem e outra.
- **Restaurar padrão** volta tudo para os números de fábrica.

### Enviar mensagem avulsa (versão 0.6.0)

Para mandar uma mensagem que não é resposta a uma sugestão (um lembrete, um aviso, um "e aí, como foi?"):

1. Abra a conversa.
2. Na coluna da direita, clique em **Enviar mensagem avulsa**. Ele fica logo abaixo de **Gerar sugestões mesmo assim** (quando a conversa não precisa de resposta) ou no fim das sugestões.
3. Escreva a mensagem na caixa e clique em **Enviar**.
4. Confira para quem vai e clique em **Enviar** de novo (ou Ctrl+Enter).

Funciona igual às respostas: você confirma cada envio, o SagaZap espera a vez, mostra "digitando…", respeita o horário de envio (fora dele, marque **Forçar envio**) e os limites. Também só vai para quem mandou mensagem nos últimos 30 dias. A diferença: a mensagem avulsa **não cita** nenhuma mensagem (nem em grupo) e **não entra no aprendizado** das sugestões. Depois que ela sai, a conversa deixa de aparecer em "Para responder", como quando você responde pelo celular.

O botão só aparece com **Configurações › Envio direto** ligado. **Descartar** fecha a caixa e apaga o rascunho; depois de enviada, **Nova mensagem avulsa** abre a caixa vazia para outra.

### IAs gratuitas de reserva: Gemini e Mistral (versão 0.6.2)

![Chaves das IAs gratuitas de reserva](img/config-ias-reserva.png)

A Groq gratuita tem um limite de uso por dia. Quando ele acaba, o SagaZap pode passar sozinho para outra IA gratuita
(primeiro o **Gemini**, do Google, depois o **Mistral**) até a Groq voltar. É opcional: sem chave, nada muda. Quando
uma reserva escreve as sugestões, aparece embaixo **Gerado por: Gemini (grátis, reserva)**.

**Atenção à privacidade:** no plano gratuito, o provedor pode usar as conversas enviadas para melhorar os modelos dele
(Google: plano gratuito do Gemini; Mistral: o plano Experiment exige aceitar isso). Use só se concordar.

Chave do Gemini:

1. Abra <https://aistudio.google.com/apikey> e entre com a sua conta Google.
2. Clique em **Get API key** (ou **Create API key**) e copie a chave.
3. No SagaZap, abra **Configurações › Inteligência artificial › IAs gratuitas de reserva**, clique em **Adicionar** ao lado de
   **Gemini (Google, gratuito)**, cole a chave, clique em **Testar** e depois em **Salvar**.

Chave do Mistral:

1. Abra <https://console.mistral.ai> e crie uma conta. Escolha o plano gratuito **Experiment** (ele pede um número de
   celular e o aceite do uso dos dados).
2. No menu, abra **API Keys**, clique em **Create new key** e copie a chave.
3. No SagaZap, clique em **Adicionar** ao lado de **Mistral (gratuito)**, cole, **Testar** e **Salvar**.

Se todas as IAs gratuitas estiverem no limite ao mesmo tempo, o SagaZap avisa e elas voltam sozinhas mais tarde.

### Copiloto da Saga (versão 0.5.0)

O SagaZap pode enviar ao **Copiloto da Saga** o que acontece nas conversas dos **mentorados cadastrados lá**: as mensagens (com os áudios já transcritos), os alertas, o "Para responder", os resumos e as respostas que você enviou. Entram também os grupos em que há um mentorado. Não vão as chaves de IA, as respostas aprovadas, a base de conhecimento, os arquivos de mídia nem nada de quem não é mentorado (num grupo, os números de quem não é mentorado ficam no computador).

Vem desligado. Para ligar, em **Configurações › Copiloto da Saga**:

1. Cole o **Endereço do Copiloto** (termina em `/functions/v1/sagazap-webhook`) e clique em **Salvar endereço**.
2. Clique em **Gerar código** e em **Copiar**. Cole o código no Lovable Cloud como o secret `SAGAZAP_WEBHOOK_SECRET`. O código aparece só essa vez; depois a tela mostra só **código configurado**.
3. Clique em **Testar conexão**. Aparece quantos telefones de mentorados o Copiloto mandou e quantas conversas deste computador são deles.
4. Marque **Enviar para o Copiloto da Saga**. Vão os últimos 30 dias dessas conversas e, depois, o que for acontecendo.

A linha embaixo mostra quantos eventos estão **pendentes**, o **último envio** e o **último erro**. Sem internet, o SagaZap tenta de novo sozinho, cada vez esperando mais (até 30 minutos). Se aparecer **Código do Copiloto inválido**, o envio para: gere outro código e cole no Copiloto de novo. Mentorado novo no Copiloto entra sozinho em até 6 horas (ou na hora, com **Testar conexão**).

Ao desligar, a fila deste computador é apagada. O que já foi enviado continua no Copiloto.

#### Grupos e nomes dos grupos (versão 0.8.1)

- Um grupo entra no Copiloto assim que o SagaZap fica sabendo que um mentorado participa dele (também num grupo novo,
  em poucos segundos depois da sua primeira mensagem lá), com os últimos 30 dias. Grupo sem mensagem nos últimos 30 dias
  leva só a mensagem mais recente que estiver neste computador (o resto antigo fica só aqui).
- Depois de atualizar para a 0.8.1, o SagaZap reenvia uma vez o histórico dos grupos dos mentorados (sozinho, uns
  minutos depois de conectar). Em **Configurações › Copiloto da Saga** aparece a linha **Grupos: X grupo(s) e Y
  mensagem(ns) colocados na fila para o Copiloto (Z grupo(s) sem nenhuma mensagem neste computador)**; os pendentes
  vão baixando sozinhos. Nada fica duplicado no Copiloto.
- O botão **Reenviar histórico dos grupos** faz isso de novo quando você quiser e também pede ao WhatsApp os nomes dos
  grupos (os que apareciam como "Grupo sem nome"). Grupo de que você saiu pode continuar sem nome: dê um nome a ele na
  conversa, se quiser.

#### Quem mandou nos grupos (versão 0.10.1)

- Nos grupos, o WhatsApp às vezes não mostra o número de quem escreveu. Antes, o Copiloto recebia essas mensagens dos
  mentorados como de "desconhecido". Agora o SagaZap guarda o número de cada pessoa assim que o WhatsApp o mostra em
  qualquer lugar (na mensagem, nos contatos, nos participantes do grupo) e não esquece ao fechar o app.
- Depois de atualizar, o SagaZap reenvia uma vez, sozinho, as mensagens dos grupos dos mentorados dos últimos 30 dias.
  Em **Configurações › Copiloto da Saga** aparece **Remetentes dos grupos: X mensagens reenviadas; Y ainda sem telefone
  identificado**. O botão **Reenviar histórico dos grupos** faz isso de novo. Nada fica duplicado no Copiloto.
- "Ainda sem telefone" são pessoas cujo número o WhatsApp ainda não mostrou; quando mostrar, a mensagem vai de novo.

#### Quem mandou nos grupos, mensagens antigas (versão 0.11.2)

- As mensagens dos grupos que vieram do histórico (as que o celular manda ao vincular) chegavam ao Copiloto sem o nome e
  sem o número de quem escreveu. Agora o SagaZap lê quem mandou também nessas mensagens, e o Copiloto recebe o nome de
  WhatsApp da pessoa (de qualquer participante) e o número só dos mentorados.
- Para corrigir as mensagens que já estavam guardadas, **vincule o WhatsApp de novo pelo QR Code** depois de atualizar:
  o histórico chega outra vez e as mensagens vão de novo ao Copiloto, sem duplicar. Uns 10 minutos depois, a linha
  **Remetentes dos grupos** em Configurações mostra a contagem nova.

#### Nomes nas conversas (versão 0.12.5)

- Onde antes aparecia um número comprido no lugar do nome (nas conversas, nos grupos e nas menções com @), agora aparece o nome da pessoa; sem nome conhecido, o telefone; sem os dois, **Participante**.

#### Correção (versão 0.12.4)

- **Não precisa responder** e a análise das conversas às vezes falhavam com a integração do Copiloto ligada ("UNIQUE constraint failed"). Corrigido; se um erro do banco aparecer de novo, o aviso diz "Erro interno ao salvar (banco)" e o diagnóstico leva o detalhe.

#### Áudios com falha (versão 0.12.3)

- Áudio que o WhatsApp já apagou ou que não dá para transcrever fica como **🎤 áudio indisponível** e não conta mais como falha; na barra de cima, **Dispensar** tira os que sobraram do aviso (na conversa, cada um fica com **Transcrever** para tentar depois).

#### Avaliações (versão 0.12.2)

- Se uma avaliação (👍/👎, **Não precisa responder**, **Precisa sim**) não puder ser salva, o aviso agora diz o motivo; e numa conversa que você ou a equipe já respondeu, ela é aceita com o aviso "Essa conversa já foi respondida".

#### Agradecimentos e menções (versão 0.12.1)

- Quando a última mensagem do mentorado é só um agradecimento, uma confirmação, uma despedida ou um emoji ("Valeu,
  Ana! 🙏", "Combinado", "Fechou", "Tmj", "Boa noite", "👍"…), a conversa sai de **Para responder** na hora, sem IA, no
  privado e nos grupos. Se antes disso ele perguntou ou pediu algo, a conversa continua na lista até a IA decidir.
- Conversas que ficavam sem decisão (por exemplo, a chave da Groq colocada depois, ou mensagens de mais de 7 dias) são
  revistas sozinhas ao abrir o SagaZap e a cada 5 minutos.
- Num grupo, o Copiloto passa a saber quando a última mensagem do mentorado **menciona você com @**.

#### Equipe da Saga nos grupos e grupos que não vão ao Copiloto (versão 0.12.0)

- O Copiloto agora manda também a lista da **equipe da Saga**. Quando alguém da equipe escreve no grupo de um mentorado,
  o Copiloto mostra **Saga · Nome** (com o número dela). Quem não é mentorado nem da equipe aparece só com o nome de
  WhatsApp, nunca com o número.
- Num grupo, a resposta de alguém da equipe conta como resposta sua: o grupo sai de **Para responder** até o mentorado
  escrever de novo. A mensagem da equipe também não vira alerta.
- Grupo que só tem gente da equipe (um grupo interno, por exemplo) **não vai** ao Copiloto.
- Depois de atualizar, o SagaZap reenvia uma vez, sozinho, as mensagens dos grupos dos últimos 30 dias com quem mandou
  corrigido. Nada fica duplicado no Copiloto.

**Para tirar um grupo do Copiloto à mão** (por exemplo, um grupo interno que ainda assim aparece lá):

1. Abra **Configurações › Copiloto da Saga** e desça até **Grupos que não vão ao Copiloto**.
2. Digite parte do nome no campo **Procurar…** e escolha o grupo na lista ao lado.
3. Clique em **Não enviar este grupo ao Copiloto**. Ele aparece na lista logo abaixo e nada dele sai mais deste
   computador (mensagens, alertas, "Para responder", follow-ups e pesquisas). O que já tinha ido continua no Copiloto.
4. Para desfazer, clique em **Voltar a enviar** ao lado do nome do grupo.

![Grupos que não vão ao Copiloto](img/copiloto-excluir-grupo.png)

#### Grupos da mentoria (versão 0.11.0)

O Copiloto marca no perfil de cada mentorado se ele está nas comunidades e nos grupos da mentoria. Para isso:

1. Abra **Configurações › Copiloto da Saga** e desça até **Grupos da mentoria**.
2. Em cada um dos quatro itens, digite parte do nome no campo **Procurar…** e escolha o grupo (ou a comunidade)
   na lista ao lado. Deixe **Não conferir** nos que não quiser conferir.
3. Pronto. O SagaZap confere sozinho uma vez por dia, alguns minutos depois do começo do seu horário de envio, e também
   2 minutos depois de alguém entrar num desses grupos. O botão **Conferir agora** confere na hora (uma vez a cada 10 min).

Embaixo de cada grupo aparece **Última conferência DD/MM HH:MM — recebidos X, reconhecidos Y, marcados agora Z**: o que o
Copiloto respondeu. Só vai ao Copiloto um código (hash) do telefone de quem já é mentorado cadastrado; nomes, a lista de
participantes e quem não é mentorado nunca saem do computador. Comunidade: vale quem está nela (o grupo de avisos dela).
Quem sai de um grupo não é desmarcado.

#### Histórico antigo dos grupos (versão 0.8.3)

Se o SagaZap foi vinculado antes da versão 0.1.5, os grupos só têm mensagens daquele dia em diante (o WhatsApp manda o
histórico só ao vincular). A linha **Histórico dos grupos: mensagem mais antiga em DD/MM; X grupo(s), Y mensagem(ns)
enviadas ao Copiloto** mostra até onde o Copiloto já tem. Há dois jeitos de trazer o histórico:

1. **Buscar no celular o histórico completo dos mentorados** (botão em **Configurações › Copiloto da Saga**; desde a 0.9.0
   vale também para as conversas individuais e vai até o celular não ter mais): para as conversas que já têm alguma
   mensagem aqui, o SagaZap pede ao seu celular as mensagens anteriores, aos poucos (um pedido a cada 20 s, no máximo 60
   por dia; se acabar, continua no dia seguinte). Deixe o celular ligado e com internet e o SagaZap conectado.
   Nada é enviado a ninguém. A linha **Buscando no celular…** mostra o progresso. Se aparecer **N grupo(s) precisam
   reconectar o aparelho**, esses grupos não têm nenhuma mensagem aqui: só o jeito 2 traz o histórico deles.
2. **Vincular o aparelho de novo** (traz tudo de uma vez): no celular, **WhatsApp › Aparelhos conectados**, toque no
   SagaZap e em **Desconectar**. No SagaZap aparece "vincule novamente": clique em **Reconectar** e escaneie o QR Code.
   O WhatsApp manda o histórico de novo; o SagaZap guarda só o que faltava (nada duplica, áudios já transcritos não são
   baixados de novo, respostas aprovadas, memória e configurações ficam). Nas 24 horas seguintes, os follow-ups do
   Copiloto ficam esperando a sua confirmação (nenhum sai sozinho por causa do histórico antigo).

#### Histórico completo e pesquisa pelo Copiloto (versão 0.9.0)

- O SagaZap guarda **todo** o histórico que o celular mandar, de qualquer data. Conversas longas abrem com as mensagens
  mais novas; **Carregar mensagens mais antigas**, no alto, traz mais.
- O que é automático continua só com os **últimos 30 dias**: o envio ao Copiloto, os alertas, o "Para responder", os
  resumos e sugestões, e o download e a transcrição dos áudios. Conversa parada há mais de 30 dias sai de "Para
  responder".
- Áudio com mais de 30 dias aparece como **🎤 áudio** com o botão **Transcrever**: ele baixa e transcreve só aquele
  áudio, na fila de sempre (e dentro do limite de gasto do dia).
- O Copiloto pode **pesquisar** o histórico completo de um mentorado: o SagaZap confere os pedidos a cada minuto (com o
  SagaZap aberto e o Copiloto ligado), procura neste computador (texto e transcrições) e devolve até 50 trechos. Não toca
  no WhatsApp; nunca vão números de quem não é mentorado nem arquivos. A linha **Pesquisas do Copiloto: N respondidas
  hoje** mostra só a contagem (o que foi procurado não fica registrado).
- O caminho mais rápido para trazer o histórico antigo continua sendo **vincular o aparelho de novo** (jeito 2 acima).

#### Importar histórico dos últimos 12 meses (versão 0.19.0)

Normalmente o Copiloto recebe só os **últimos 30 dias**. O botão **Importar histórico (12 meses)**, em
**Configurações › Copiloto da Saga**, manda também as mensagens de até **12 meses atrás** (ou desde o começo da conversa),
uma vez só, quando você quiser.

- **O que vai:** as conversas que já vão ao Copiloto: as dos mentorados, os grupos com mentorados e os grupos da mentoria
  e da equipe. Os grupos que você tirou do Copiloto ficam de fora. As regras de sempre continuam: de quem não é mentorado
  nem da equipe vai só o nome, nunca o número.
- **Como anda:** uma conversa por vez. Se este computador ainda não tem as mensagens de 12 meses atrás daquela conversa,
  o SagaZap pede ao seu celular as mais antigas (o mesmo pedido da "Buscar no celular": um a cada 20 segundos, no máximo
  60 por dia, até 10 por conversa). Depois manda ao Copiloto em pacotes pequenos e faz uma pausa de 20 a 60 segundos antes
  da próxima conversa. **Pode levar alguns dias** (o limite de 60 pedidos por dia ao celular é o que mais pesa). As
  mensagens novas continuam indo na hora, antes do histórico.
- **O que não vai:** fotos, vídeos e documentos antigos não são baixados (o Copiloto só fica sabendo que havia um
  anexo) e áudios antigos não são transcritos (vão como "áudio sem transcrição"; os que você já transcreveu vão com o
  texto). O histórico não cria alertas, "Para responder" nem resumos, aqui nem no Copiloto.
- **Precisa:** o Copiloto ligado e o WhatsApp conectado, com o celular ligado e com internet. Se não der para andar
  agora, a linha diz o motivo (WhatsApp desconectado, **Pausar tudo** ligado, freio do WhatsApp, busca no celular em
  andamento) e a importação espera sozinha.
- **Na tela:** enquanto importa, **Importando 37 de 242 conversas** e o botão **Pausar**; pausada, **Continuar**. Se
  fechar o SagaZap ou o computador desligar, continua de onde parou. No fim: **Histórico importado: N conversas, M
  mensagens, a mais antiga de DD/MM/AAAA**. **Importar de novo** pede confirmação: nada duplica no Copiloto, mas leva o
  mesmo tempo.
- Se aparecer **O Copiloto ainda não aceita o histórico — tente de novo depois**, o Copiloto ainda não foi atualizado
  para receber o histórico. Nada se perde: quando a equipe do Copiloto avisar, clique em **Continuar**.

### Mensagens do Copiloto (versão 0.7.0)

Com o Copiloto da Saga ligado, a equipe pode escrever no Copiloto uma mensagem para um mentorado (ou um grupo). O SagaZap busca essas mensagens a cada 30 segundos (versão 0.16.0; antes, a cada 5 minutos):

- Na lista de conversas aparece **📨** na conversa e o filtro **Do Copiloto** com quantas estão esperando você.
- Abra a conversa: no alto da coluna das sugestões fica o aviso **Mensagem do Copiloto**, com quem escreveu e quando.
- **Abrir para enviar** coloca o texto na caixa da mensagem avulsa. Edite à vontade e clique em **Enviar**: aparece a confirmação de sempre (horário de envio, "Forçar envio", ritmo seguro). Nada sai sem o seu clique.
- **Recusar** não envia. Pode escrever um motivo (opcional) para a equipe.

A equipe vê no Copiloto se foi enviada (com o texto que saiu, se você editou), recusada ou se não deu para enviar (por exemplo, o mentorado não escreve há mais de 30 dias, ou a conversa não está neste computador). Mensagens do Copiloto não entram no aprendizado das sugestões.

#### Envio automático (versão 0.8.0)

Em **Configurações › Copiloto da Saga** há a opção **Enviar follow-ups do Copiloto automaticamente** (vem desligada). Ligada, as mensagens que o Copiloto marcar como automáticas (só as de administradores, que já confirmaram lá) saem **sem a tela de confirmação**, com as mesmas travas de sempre: só para quem escreveu nos últimos 30 dias, "digitando…", marcar como lida, intervalo de 30 a 90 segundos entre envios e no máximo **30 automáticas por dia** (o resto fica para o dia seguinte).

- Elas só saem **no horário de envio**, nunca com "Forçar envio". Fora dele, saem no próximo horário com alguns minutos a mais (7 a 25 minutos depois da abertura, nunca no minuto em que abre). Com o computador desligado nessa hora, saem depois que o SagaZap abrir, com as mesmas regras.
- Só saem com o WhatsApp conectado. Sem conexão, esperam.
- Na conversa, no lugar do aviso com "Abrir para enviar", aparece uma linha: **📨 Follow-up do Copiloto: envio automático às 09:14** (depois "enviando…" e "enviado ✓"). **Não enviar** cancela: a equipe vê que você recusou.
- Se o SagaZap não souber se uma mensagem saiu (a conexão caiu no meio), ele **não envia de novo sozinho**: o aviso volta a ser o de sempre, com **Conferir**.
- Desligar a opção vale na hora: o que ainda não saiu fica esperando você, como antes. As mensagens que o Copiloto não marcar como automáticas continuam pedindo a sua confirmação. Ao ligar, só as mensagens que chegarem depois saem sozinhas; as que já estavam na conversa continuam esperando você. Se a equipe cancelar uma mensagem no Copiloto, ela some daqui e não sai.

#### Respostas da caixa de entrada do Copiloto saem sozinhas (versão 0.15.2)

As mensagens que você escreve no Copiloto (por exemplo, respondendo um mentorado pela caixa de entrada) agora saem **sozinhas**, sem você precisar abrir a conversa no SagaZap — desde que **Enviar follow-ups do Copiloto automaticamente** esteja ligada. Só ficam esperando o seu clique as que vierem marcadas no Copiloto para confirmação. Os acompanhamentos de onboarding e de sumido (escritos pela IA) continuam pedindo a sua confirmação.

- Continuam valendo todas as travas: **horário de envio** do SagaZap (por padrão, segunda a sexta, das 9h às 18h), só para quem escreveu nos últimos 30 dias (se você responde alguém que acabou de escrever, passa), uma de cada vez, no máximo 30 por dia (a partir da versão 0.18.0, você escolhe esse número; veja **Pausas maiores e limite diário** abaixo).
- **Fora do horário de envio** a mensagem espera a abertura do próximo horário (7 a 25 minutos depois). Você vê isso na conversa — **📨 Follow-up do Copiloto: fora do horário de envio: sai sozinho amanhã às 09:14** — e em **Configurações › Copiloto da Saga**: **"2 mensagens do Copiloto esperando para sair sozinhas: a próxima sai às 09:14"**. Para mandar na hora, abra a conversa, clique em **Não enviar** e envie pela mensagem avulsa com **Forçar envio**; ou mude o horário de envio.
- **Mensagens que já estavam esperando:** ao ligar a opção (ou, se ela já estava ligada, na primeira vez que abrir esta versão), o SagaZap pergunta **"Enviar automaticamente também as N mensagens do Copiloto que estão esperando?"**. **Sim**: as que você ainda não enviou nem recusou saem sozinhas, com as mesmas travas. **Só as novas**: elas continuam esperando o seu clique. Depois, em **Configurações › Copiloto da Saga**, o botão **Enviar automaticamente as N pendentes do Copiloto** faz o mesmo que o **Sim**.
- **Freio de segurança:** se o WhatsApp der sinal de excesso de envios, param também estas mensagens (o aviso no topo passa a ser **"Envios automáticos pausados (campanhas e mensagens do Copiloto): …"**, com **Liberar**).

#### Follow-ups de onboarding e de sumido (versão 0.10.0)

Além da mensagem pronta (avulsa), o Copiloto agora pode mandar dois tipos de acompanhamento, sempre **no grupo do mentorado**:

- **Onboarding:** no começo da mentoria, a IA escreve ao mentorado até ele cumprir as pendências que o Copiloto mandou (ex.: assistir às Aulas Essenciais, compartilhar fotos no Drive, marcar a Reunião 1). Para marcar reunião, ela manda o link da agenda.
- **Sumido:** a pessoa está há muito tempo sem falar. A IA insiste nos dias que o Copiloto definir (por exemplo, dias 0, 2, 5 e 10) até ela responder; quando responder, manda o link da agenda e acompanha até a reunião ser marcada.

O Copiloto também manda, junto com cada follow-up, as **diretrizes de tom** da equipe (a IA segue, mas nunca acima das regras: não inventa nada e o que só você decide vem para você), o **dia de encerrar** e a **reunião a marcar** (com o nome do mentor dela e o link certo de cada reunião). A IA só pode mandar os links que vieram com o follow-up: se tentar outro, o SagaZap pede um texto novo e, se insistir, mostra **Precisa de você**.

Como funciona na tela:

- No grupo, no topo da coluna das sugestões, aparece o cartão **🔁 Follow-up Sumido — tentativa 2 de 4** (ou Onboarding), com o objetivo, a mensagem que a IA escreveu (você pode editar) e os botões **Enviar**, **Pular esta tentativa**, **Encerrar** e, no sumido, **Reunião marcada**. No onboarding, marque cada pendência cumprida; com todas marcadas, o onboarding termina.
- **Nada sai sem o seu "Enviar".** O envio segue todas as travas da mensagem avulsa: horário de envio (fora dele, sai na abertura com 7 a 25 minutos a mais), ritmo, limites, nunca duas vezes, nunca reenvia no escuro, sem citar, e marca como lida. Fora do horário, o cartão oferece **Forçar envio agora**.
- A IA escreve como você, curto, em português, sem inventar dados, preços, datas ou links (o único link que ela usa é o da agenda que veio do Copiloto). Ela só escreve quando uma tentativa vence ou o mentorado manda mensagem nova, e há no máximo um rascunho por vez.
- Se o mentorado pedir algo que só você decide (dinheiro, contrato, cancelamento, exceção, reclamação), aparece **⚠ Precisa de você** e nenhum rascunho. Responda você mesmo no WhatsApp (o aviso some) ou clique em **Gerar rascunho mesmo assim**.
- Quando a IA achar que a reunião foi marcada ou que uma pendência foi cumprida, ela só **sugere** no cartão; vale o que você confirmar.
- Mensagens de outras pessoas do grupo não contam como resposta: só as do mentorado (ou da segunda cadeira).
- Enquanto o follow-up anda, as sugestões normais daquele grupo não são geradas sozinhas (para não escrever em dobro).
- Como você já participa do grupo do mentorado, escrever lá não é "começar conversa": a regra dos 30 dias não barra este follow-up **só nesse caso** (grupo em que você está e onde já escreveu antes). Conversas individuais continuam com a regra.
- A equipe vê no Copiloto cada mensagem enviada, a resposta do mentorado e o final (reunião marcada, concluído, sem resposta, encerrado por você). Se a equipe parar o follow-up lá, o cartão some aqui na hora.

##### Como testar um follow-up de sumido

1. Use um **mentorado de teste** cadastrado no Copiloto (com o seu segundo número, por exemplo) e um grupo no WhatsApp com você e esse número, onde você já tenha mandado pelo menos uma mensagem.
2. No SagaZap, em **Configurações › Copiloto da Saga**, ligue **Modo de teste dos follow-ups: cadência acelerada (1 dia = 2 minutos)**. Aparece uma faixa amarela no topo; o modo desliga sozinho em 2 horas.
3. No Copiloto, crie um follow-up **Sumido** para o mentorado de teste. Em até 1 minuto ele aparece no grupo de teste, com a tentativa 1 escrita pela IA.
4. Clique em **Enviar** (dentro do horário de envio; fora dele, marque **Forçar envio agora**). A mensagem chega ao grupo; no Copiloto aparece "running".
5. Sem responder, a tentativa 2 aparece uns 4 minutos depois do começo (2 dias = 4 minutos), e assim por diante. Use **Pular esta tentativa** para andar mais rápido.
6. Responda do número de teste no grupo. Em cerca de 1 minuto o cartão mostra "respondeu" e a IA escreve a resposta com o link da agenda.
7. Mande do número de teste "posso parcelar?": aparece **Precisa de você**, sem rascunho.
8. Clique em **Reunião marcada** para encerrar (ou deixe sem responder: no dia de encerrar que veio do Copiloto, ou, sem ele, 4 minutos depois do último dia da cadência, encerra como "sem resposta"). Confira o final no Copiloto.

Só os follow-ups recebidos com o modo de teste ligado andam rápido; os de mentorados de verdade seguem os dias normais.

#### Campanhas no privado (versão 0.14.0)

A equipe também pode mandar pelo Copiloto uma **campanha**: a mesma mensagem pronta (por exemplo, um convite para uma reunião) para vários mentorados, cada um na **conversa individual** dele. Funciona assim:

- Na conversa do mentorado, no topo da coluna das sugestões, aparece o cartão **📣 Campanha — mensagem pronta**, com quem escreveu e o texto. Você pode editar à vontade.
- **Nada sai sem o seu clique.** **Enviar** coloca a mensagem na fila das campanhas e mostra **"Na fila ✓ Sai às 14:05"**. **Recusar** não envia (a equipe vê que você recusou). Enquanto não saiu, **Cancelar envio** devolve o cartão.
- **Ritmo seguro, para o WhatsApp não bloquear:** sai no máximo **uma campanha a cada 5 minutos**, só **das 08:00 às 20:00 (horário de Brasília)**, mesmo que você confirme várias de uma vez. Depois das 20:00, fica para o dia seguinte, pouco depois das 08:00. Essa janela vale no lugar do horário de envio das Configurações (só para as campanhas). Continuam valendo o "digitando…", marcar como lida, nunca enviar duas vezes e os limites por hora e por dia.
- A campanha nunca sai antes do horário que a equipe marcou no Copiloto (o cartão mostra "pendente até…").
- Como a conversa já existe no seu WhatsApp, a campanha pode sair **mesmo que a pessoa não escreva há meses**. Mas só para uma conversa que está neste computador e tem pelo menos uma mensagem; se não tiver, a equipe vê "conversa não encontrada" ou "sem histórico", e nada é enviado.
- Depois do envio, a linha da campanha na conversa mostra **enviada**, depois **respondeu · topou / recusou / não deu para saber** (com um resumo curto feito pela IA) ou **sem resposta** (passado o prazo da campanha). A equipe vê o mesmo no Copiloto. O SagaZap **não responde sozinho**: a conversa aparece no "Para responder" de sempre, para você continuar.
- Se a equipe parar a campanha no Copiloto, o cartão some e nada sai.
- Em **Configurações › Copiloto da Saga** aparece **Campanhas: N na fila, próximo envio às HH:MM**.

#### Campanhas automáticas (versão 0.15.0)

Algumas campanhas podem sair **sem o seu clique**. Para isso, precisam das **duas chaves** ligadas:

1. a equipe marcou a campanha como **automática** no Copiloto; **e**
2. você ligou **Enviar campanhas automaticamente** em **Configurações › Copiloto da Saga** (vem **desligada**).

Sem as duas, continua o cartão de sempre, esperando o seu **Enviar**. Também:

- Ao ligar a opção, se já houver campanhas automáticas esperando você, o SagaZap pergunta **"Enviar automaticamente também as N campanhas que já estão esperando?"**. **Sim**: as que você ainda não editou, enviou nem recusou também saem sozinhas, com o mesmo ritmo. **Só as novas**: elas continuam esperando o seu clique, e só as que chegarem depois saem sozinhas.
- Na conversa aparece a linha **📣 Campanha: envio automático às HH:MM**, com o botão **Não enviar** (a equipe vê que você recusou).
- **Mesmo ritmo seguro:** nunca antes do horário da equipe, **uma campanha a cada 5 minutos** (somando as que você confirma), só **das 08:00 às 20:00 (Brasília)**, e no máximo **40 automáticas por dia**. O que passar disso fica para o dia seguinte, pouco depois das 08:00.
- Logo antes de cada envio, o SagaZap confere com o Copiloto se a equipe não parou a campanha. Se o Copiloto não responder, **nada sai** e ele tenta de novo mais tarde.
- **Desligar a opção** (ou o envio ao Copiloto) cancela na hora o que estava na fila automática; as campanhas voltam a ser cartões.
- Depois de **vincular o WhatsApp de novo** (QR Code), as campanhas das 24 horas seguintes ficam para a sua confirmação.
- **Freio de segurança:** se o WhatsApp der qualquer sinal de excesso de envios ou de restrição da conta (ou se dois envios automáticos seguidos falharem), **todas as campanhas automáticas param**. Aparece no topo e em Configurações o aviso **"Envios automáticos pausados (campanhas e mensagens do Copiloto): o WhatsApp sinalizou excesso de envios."** com o botão **Liberar**. Antes de liberar, espere algumas horas e confira se o WhatsApp do celular está normal.

#### Janela de envio da campanha (versão 0.15.1)

A equipe pode definir no Copiloto **quando** cada campanha sai: em quais dias da semana, em qual horário (por exemplo, de segunda a sexta, das 09:00 às 18:00) e **quantas por dia**. O SagaZap segue isso sozinho, e vale tanto para o seu **Enviar** quanto para o envio automático:

- Fora dos dias ou do horário da campanha, ela espera o próximo dia da janela, pouco depois do início. Por segurança, nunca antes das 06:00 nem depois das 22:00.
- No máximo o **limite por dia** da campanha (somando o que você enviou e o que saiu sozinho), com um intervalo entre os envios dela (por exemplo, 10 por dia das 09:00 às 18:00 = um a cada 54 minutos). Continuam valendo os 5 minutos entre quaisquer campanhas, as 40 automáticas por dia e o freio.
- Ao clicar em **Enviar**, o cartão mostra quando sai: **Sai às 14:05** (hoje) ou **Sai 03/12 às 09:01** (outro dia). Pode aparecer também **Limite da campanha: 3/10 hoje**.
- Se você disser **Sim** para enviar automaticamente as que já esperavam, elas também são espalhadas assim, alguns por dia (nunca todas de uma vez).
- Se a equipe mudar a janela, as campanhas que ainda não saíram passam a seguir a nova. Sem janela definida, vale o de sempre (08:00–20:00).

#### Tempo real, anexos e grupos coletivos (versão 0.16.0)

- **Mais rápido:** cada mensagem nova (e cada áudio que acabou de ser transcrito) chega ao Copiloto em poucos segundos. As respostas que você escreve na caixa de entrada do Copiloto são buscadas a cada 30 segundos. O ritmo continua seguro: uma conversa com o Copiloto por vez, com pelo menos 2 segundos entre elas. Isso não toca no WhatsApp.
- **Anexos que chegam:** fotos, vídeos e documentos de até 16 MB e os arquivos de áudio (além da transcrição) das conversas dos mentorados e dos grupos coletivos, dos últimos 30 dias, vão ao Copiloto. O SagaZap baixa cada arquivo do WhatsApp devagar (no máximo 120 por hora e 1500 por dia), só com o WhatsApp conectado e com espaço em disco, e apaga a cópia da foto/vídeo/documento depois que o Copiloto confirma (os áudios ficam, para você ouvir). Figurinhas não vão. Arquivo que já expirou no WhatsApp fica como "tem anexo", sem o arquivo. Fotos e documentos recebidos antes desta versão não têm como ser baixados de novo e também ficam só como "tem anexo".
- **Anexos que o Copiloto manda enviar:** a mensagem do Copiloto pode vir com uma foto, um vídeo, um documento ou um áudio (de voz). O SagaZap baixa o arquivo assim que a mensagem chega; o cartão e a confirmação mostram **📎 Anexo: documento: contrato.pdf**. O texto vira a legenda (no áudio não há legenda: vai só o áudio). Todas as travas de sempre continuam (horário, 30 dias, ritmo, nunca duas vezes, freio). Se o arquivo não puder ser baixado (expirou, passa de 16 MB ou é de um tipo não aceito), a equipe vê "anexo indisponível" no Copiloto e nada é enviado.
- **Grupos coletivos:** os grupos escolhidos em **Configurações › Copiloto da Saga › Grupos da mentoria** (Comunidade, Avisos, SOS Tráfego…) passam a mandar as mensagens (as novas e as dos últimos 30 dias) ao Copiloto, que liga cada uma ao mentorado pelo número de quem mandou. De quem não é mentorado nem da equipe vai só o nome do WhatsApp, nunca o número. Desses grupos não vão alertas, "Para responder" nem resumos. **Não enviar este grupo ao Copiloto** continua valendo para eles.
- Em **Configurações › Copiloto da Saga** aparecem as linhas **Anexos: X enviados hoje, Y na fila** e **Grupos coletivos: N mensagens enviadas**.

#### Grupos da equipe (versão 0.17.0)

1. Abra **Configurações › Copiloto da Saga** e desça até **Grupos da equipe** (logo abaixo de **Grupos da mentoria**).
2. Para cada um (**Financeiro**, **Mentores**, **Operações**, **Video Tasks**), procure o grupo pelo nome e escolha na lista. **Não usar** tira a escolha.

O que acontece:

- As mensagens desses grupos (as novas e as dos últimos 30 dias) vão ao Copiloto, como nos grupos coletivos. De quem não é mentorado nem da equipe vai só o nome do WhatsApp, nunca o número. Não geram alertas, "Para responder" nem resumos, e não entram na conferência dos grupos da mentoria.
- **O Copiloto pode responder** nesses grupos e também no **Grupo de Avisos**. A resposta chega como as outras mensagens do Copiloto (aparece na conversa do grupo, com o nome de quem escreveu) e sai pelo seu WhatsApp com as mesmas travas de sempre: horário de envio, ritmo entre envios, limite por dia, freio, nunca duas vezes e só para grupo com mensagem de outra pessoa nos últimos 30 dias.
- Nas comunidades e no SOS Tráfego o Copiloto só lê: uma resposta para eles nunca sai e volta para a equipe como "grupo só de leitura".
- Se um grupo escolhido estiver em **Grupos que não vão ao Copiloto**, aparece o aviso "Este grupo está em 'Grupos que não vão ao Copiloto'. Tire de lá para as mensagens irem." Enquanto estiver lá, nada dele vai ao Copiloto e nenhuma resposta sai nele.

#### Outros grupos da equipe (versão 0.20.0)

Criou mais um grupo interno? Em **Grupos da equipe**, clique em **+ Adicionar outro grupo da equipe** e escolha o grupo na lista. Dá para adicionar até 10. No Copiloto ele aparece com o nome do grupo no WhatsApp e vale tudo o que vale para os outros grupos da equipe, inclusive a resposta pelo Copiloto. Para tirar, escolha **Não usar (tira este grupo)**. Precisa da versão do Copiloto que aceita esses grupos (contrato v1.9).
- A linha **Grupos coletivos: N mensagens enviadas** conta os grupos da mentoria e os da equipe juntos.

## 5. O que significa a faixa de cima

A faixa no topo mostra como o SagaZap está.

| Como aparece | O que significa | O que fazer |
|---|---|---|
| ![Conectado](img/estado-conectado.png) | **Conectado**: tudo certo. "Tentar de novo" aparece só se algum áudio falhou. | Nada. |
| ![Pausado](img/estado-pausado.png) | **Pausado**: você (ou o SagaZap) parou os downloads. | Clique em **Retomar**. |
| ![Reconectando](img/estado-reconectando.png) | **Reconectando em …**: a internet caiu ou o WhatsApp oscilou. | Aguarde: o SagaZap tenta de novo sozinho, com esperas crescentes. |
| ![Pouco espaço](img/estado-pouco-espaco.png) | **Pouco espaço no disco**: menos de 1 GB livre; os downloads param. | Libere espaço e clique em **Retomar**. |
| ![Vincule novamente](img/estado-vincule-novamente.png) | **Desconectado — vincule novamente**: o WhatsApp foi desvinculado do celular. | Veja a seção abaixo. |

Outros avisos: **Desconectado — tente de novo** (clique em **Reconectar**); **Conta restrita pelo WhatsApp** (o WhatsApp limitou a conta: o SagaZap para tudo e mostra um aviso vermelho; use o WhatsApp só pelo celular por alguns dias e, quando quiser voltar, clique em **Reconectar**); **Conectado em outro lugar** (feche o outro aparelho ou programa e clique em **Reconectar**); **Versão do app desatualizada** (o WhatsApp recusou a conexão mesmo depois de o SagaZap buscar a versão mais nova do WhatsApp Web: clique em **Reconectar**; se continuar, instale a versão nova do SagaZap, veja "Atualizações"). Os avisos de conta restrita e de conectado em outro lugar continuam valendo mesmo se você fechar e abrir o SagaZap: ele só volta a se conectar quando você clicar em **Reconectar**. Já o de versão desatualizada some ao abrir o SagaZap de novo: ele busca a versão mais nova e tenta outra vez.

Também podem aparecer avisos sobre a transcrição dos áudios: **Transcrição pausada — confira a chave** (a chave não está configurada ou foi recusada: veja em **Configurações**), **Transcrição pausada — teto de gasto de hoje atingido** (só com a transcrição paga da OpenAI; volta sozinha no dia seguinte, ou aumente o teto em **Configurações**) e **Sem internet — transcrição volta em instantes**.

### "Mensagens em dia" (versão 0.20.0)

No alto da lista de conversas aparece se as mensagens do computador estão iguais às do WhatsApp:

- **Mensagens em dia · Última mensagem hoje às 14:42**: conectado, e o WhatsApp já entregou tudo o que estava pendente. Daqui em diante cada mensagem chega na hora.
- **Atualizando…**: acabou de conectar e está recebendo o que chegou enquanto estava desconectado.
- **Sem conexão · Última atualização ontem às 18:47**: até essa hora as mensagens estavam completas. Depois dela, o que chegou no WhatsApp ainda não está aqui.

O botão **Atualizar mensagens** reconecta na hora, e o WhatsApp entrega o que ficou pendente. Ele funciona no máximo uma vez por minuto, e não roda enquanto um envio estiver saindo, porque reconectar cancelaria esse envio. Se o SagaZap estiver parado (por exemplo, "Conectado em outro lugar"), o botão faz o mesmo que **Reconectar**. Se pedir QR Code, leia o QR primeiro. O celular precisa estar ligado e com internet.

### Mensagens recebidas atrasadas (correção na versão 0.20.1)

Em 14/12/2026 as respostas dos mentorados pararam de chegar ao SagaZap: só entravam aos poucos, a cada reconexão, com horas de atraso (o envio continuava normal). O registro mostrava "Stream Errored (ack)" várias vezes ao dia. A causa estava na biblioteca que conecta ao WhatsApp (Baileys 7.0.0-rc14): um erro ao ler uma mensagem podia parar a leitura das seguintes, e o WhatsApp, sem a confirmação, derrubava a conexão. A versão 0.20.1 usa a Baileys 7.0.2, que corrige isso (e traz correções de segurança). Nada muda na tela, e o vínculo com o celular continua o mesmo.

### Respostas das campanhas mais bem entendidas (versão 0.20.2)

Antes, um "beleza", "tá bem" ou "obrigado" em resposta a um aviso da campanha virava "dúvida". Agora conta como sinal positivo ("Toparam"), assim como quem manda o que foi pedido, diz que vai fazer ou responde a pergunta de acompanhamento sem pendência. Fica como dúvida só quando ainda falta você agir: pergunta em aberto, pedido de ajuda, problema, objeção, resposta automática ou outro assunto.

### IA do Claude no Opus 5.6 (versão 0.21.0)

Quando o SagaZap usa o Claude, ele passa a usar o modelo Opus 5.6, pelo mesmo preço do anterior. Se o Claude devolver uma resposta fora do formato esperado, o SagaZap trata como resposta inválida e tenta de novo, como já fazia nos outros casos. Os textos que a IA recebe não mudaram.

### Apareceu "vincule novamente"

Acontece quando o aparelho é removido em **WhatsApp › Aparelhos conectados** no celular. Clique em **Reconectar**: o SagaZap mostra um QR Code novo por cima das conversas. No celular, abra **WhatsApp › Aparelhos conectados › Conectar um aparelho** e aponte a câmera para o código. Se o código não aparecer ou expirar, clique em **Gerar novo QR Code**. As conversas já importadas continuam guardadas.

![QR Code para vincular de novo](img/estado-vincular-de-novo.png)

### QR Code não aparece

Se o passo do QR Code fica em "Preparando o QR Code…":

1. **Espere uns 30 segundos.** Na primeira vez o SagaZap confere a versão atual do WhatsApp Web antes de pedir o código.
2. Clique em **Tentar de novo** (ou em **Gerar novo QR Code**).
3. **Antivírus e firewall:** confira se eles permitem que o SagaZap acesse a internet. Alguns antivírus bloqueiam a conexão com o WhatsApp sem avisar; libere o `SagaZap.exe` (ou adicione o SagaZap às exceções) e clique em **Tentar de novo**. Em redes de empresa ou com proxy, teste em outra rede (por exemplo, o roteador do celular).
4. Se depois de 45 segundos ainda não aparecer, o SagaZap mostra "O QR Code está demorando". Clique em **Ver detalhes** e depois em **Copiar diagnóstico**, e cole o texto numa mensagem para o suporte. O diagnóstico traz só as versões do app e o registro da conexão: **nunca** as suas mensagens nem as chaves. O mesmo botão fica em **Configurações › Diagnóstico**, junto com **Abrir pasta de registros** (o arquivo `saga.log`).

### Botão Pausar

**Pausar tudo** interrompe os downloads de áudio e os envios na hora (útil se o computador ou a internet estiver lento). **Retomar** continua de onde parou; um envio que ficou mais de 10 minutos parado não sai mais sozinho e pede a sua confirmação de novo. O SagaZap também pausa sozinho quando o espaço em disco acaba.

## 6. Atualizações

> **Novo nome (versão 0.4.2):** o Saga agora se chama **SagaZap**, com ícone novo. A atualização é automática, como sempre: as conversas, a conexão com o WhatsApp, as chaves, a base de conhecimento e as configurações continuam como estavam (a pasta de dados é a mesma). O atalho **Saga** da área de trabalho e do menu Iniciar vira **SagaZap**; se você tinha o Saga fixado na barra de tarefas, ele continua lá e abre o SagaZap. O **Iniciar com o Windows** continua valendo. As cópias de segurança novas se chamam `SagaZap-copia-…`; as antigas `Saga-copia-…` continuam abrindo normalmente.

> **Importante (versão 0.2.3):** nas versões até a 0.2.2 o app quase nunca procurava atualizações (só uma vez ao iniciar e depois a cada 6 horas), por isso o aviso não aparecia. **Instale a 0.2.3 manualmente uma última vez** (baixe o `.exe` no link abaixo e instale por cima). A partir dela o aviso aparece sozinho.

O SagaZap procura uma versão nova **30 segundos depois de abrir**, **a cada hora** (mesmo fechado na bandeja), **sempre que você abre a janela** e quando o computador **volta da suspensão**. Quando existe uma versão nova, aparece na faixa de cima (e também no assistente de configuração, se você estiver nele):

![Aviso de atualização](img/estado-atualizacao.png)

Clique em **Atualizar**. O SagaZap baixa a versão nova e a instala **quando você fechar o SagaZap** (pelo ícone da bandeja › **Sair**). Se quiser instalar na hora, clique em **Reiniciar e atualizar**: o SagaZap fecha com cuidado, instala a versão nova e abre de novo. Se preferir, baixe o novo `.exe` em <https://github.com/caionorcia/saga/releases/latest> e instale por cima da versão antiga: suas conversas e configurações são mantidas.

Em **Configurações › Atualizações** você vê a versão instalada, quando o SagaZap procurou pela última vez e o resultado ("você já está na versão mais nova", "nova versão disponível" ou o motivo de não ter conseguido verificar, por exemplo sem internet). O botão **Verificar agora** procura na hora.

![Configurações › Atualizações](img/config-atualizacoes.png)

Se o aviso não aparecer mesmo com uma versão nova publicada, clique em **Configurações › Diagnóstico › Copiar diagnóstico** e mande para o suporte: o registro mostra cada procura (`update_checking`, `update_available`, `update_not_available`, `update_error` com o motivo).

## 7. Privacidade

- Suas conversas, áudios e configurações ficam **neste computador** (pasta de dados do SagaZap no seu usuário do Windows). Não existe servidor do SagaZap.
- A chave de acesso é guardada com a criptografia do Windows.
- Só saem do computador: o **texto das conversas** e os **áudios**, enviados para a IA que você escolheu (Groq e, se configurado, Claude ou OpenAI, e as reservas gratuitas Gemini e Mistral quando a principal está no limite) para transcrever e gerar sugestões, e, se você importou uma **base de conhecimento**, o resumo das regras e os trechos usados em cada sugestão.
- Com o **Copiloto da Saga** ligado (vem desligado), as conversas dos mentorados cadastrados lá também vão para o Copiloto (veja "Copiloto da Saga") — desde a versão 0.16.0, com os anexos (até 16 MB) e as mensagens dos grupos coletivos escolhidos em "Grupos da mentoria".
- O SagaZap lê conversas individuais e grupos. Ele só escreve no WhatsApp quando você confirma um envio (ou, com o envio automático do Copiloto ligado, quando sai uma mensagem do Copiloto marcada como automática) (a mensagem, o "digitando…" e marcar como lida aquela conversa) e nunca muda nada nos grupos. Status, canais e listas de transmissão são ignorados.

## 8. Desinstalar

**Configurações do Windows › Aplicativos › SagaZap › Desinstalar**. Depois, para apagar também os dados, apague a pasta `saga` dentro de `%APPDATA%` (cole `%APPDATA%\saga` na barra de endereços do Explorador de Arquivos). A pasta manteve o nome antigo de propósito, para a troca de nome para SagaZap não perder nada.
