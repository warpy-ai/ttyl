---
title: Barra de entrada
description: Anexos, colagens longas, citações e notas, um rascunho por parça, os guardados, o histórico de prompts, e quando usar fila ou redirecionar.
---

## Anexe arquivos e imagens {#attach-files-and-images}

Tudo que dá pra arrastar do Finder ou copiar pra área de transferência pode ir junto com uma mensagem. Fica esperando numa faixa acima da barra até você mandar.

| Entrada | Faz |
| --- | --- |
| Arrastar do Finder | Solte arquivos, pastas ou imagens. Eles vão **pelo caminho**, então o parça lê o arquivo de verdade. |
| [[⌘V]] | Cola uma captura de tela ou um arquivo copiado. O ttyl salva primeiro, depois anexa. |
| `×` numa ficha | Tira aquele anexo. |
| [[⏎]] | Manda. A mensagem pode estar vazia, só com anexos. Até 20 por mensagem. |

Imagens aparecem como prévia na faixa e de novo na janela do parça, e chegam no Claude como imagens.

![A prévia de uma captura de tela e crash-log.txt esperando numa faixa acima da barra de entrada](/shots/guide/input-attach.webp)

## Colagens longas viram arquivo {#long-pastes-become-a-file}

Uma colagem com mais de **16.000 caracteres ou 300 linhas** é anexada como `Pasted text ….txt` em vez de inundar o campo. [[⌘⇧V]] cola direto no campo mesmo assim.

## Cite uma resposta {#quote-a-reply}

Selecione um texto na resposta de um parça e aparece um botão **Citar**. Ele coloca a seleção na barra como citação em Markdown, chama aquele parça e deixa o cursor depois:

```md
research disse:
> a chave do cache ignora o idioma
por que isso importaria pro /pricing?
```

## Deixe notas numa resposta {#leave-notes-on-a-reply}

Ao lado de **Citar** fica **Nota**. Selecione, clique em **Nota**, escreva o que pensou e aperte [[⏎]]. As notas esperam numa faixa e vão todas com a sua próxima mensagem pra aquele parça, cada uma como citação com a sua nota embaixo, antes do que você digitou. Bom pra revisar uma resposta longa de uma vez.

![Uma nota no #1 research esperando acima da barra de entrada](/shots/guide/input-notes.webp)

## Um rascunho por parça, e os guardados {#a-draft-per-mate-and-a-stash}

Trocar de parça nunca perde o que você digitou. Cada parça guarda o próprio rascunho, e os rascunhos sobrevivem a reiniciar o app.

| Teclas | Faz |
| --- | --- |
| [[⌘S]] | Guarda o campo (texto e anexos) e limpa. |
| [[⌘S]] com o campo vazio | Traz de volta o guardado mais novo, pro parça em que você estiver. |
| `2 guardados` | Clique pra listar: escolha um pra restaurar, `×` pra apagar. Ficam até 20. |

Escreveu um prompt pro parça errado? [[⌘S]], troca, [[⌘S]].

## Dê a um parça o trabalho de outro {#give-a-mate-another-mates-work}

Arraste o ícone de um parça da fileira do workspace pra barra. Uma ficha `Contexto: #2 code` entra na faixa, e a sua próxima mensagem diz pro parça ler aquela janela primeiro (com `read_box`). Ótimo pra "revisa o que o code acabou de fazer".

![Uma ficha Contexto: #2 code acima da barra de entrada chamando o #1 research](/shots/guide/input-context.webp)

## Prompts anteriores {#earlier-prompts}

Igual num shell. Com o campo vazio, [[↑]] traz de volta o seu último prompt pro parça chamado, de novo pro anterior, e [[↓]] vai pra frente. Editar um prompt recuperado transforma ele num rascunho novo.

## Fila ou redirecionar {#queue-or-steer}

Uma mensagem pra um parça ocupado **entra na fila** atrás do turno atual. Às vezes você quer mudar o trabalho em andamento: isso é **redirecionar**. O campo vazio lembra: `⏎ entra na fila, ⌥⏎ redireciona o turno atual`.

| Teclas | Faz |
| --- | --- |
| [[⏎]] | Fila. Na janela, uma mensagem na fila tem borda tracejada até o parça começar nela. |
| [[⌥⏎]] | Redirecionar: entrega pro turno em andamento sem parar ele (`usa bun, não npm`). |
| **Enviar agora** | Numa mensagem na fila: para o turno atual e roda esta em seguida. |
| **Redirecionar** | Numa mensagem na fila: entrega pro turno atual. |
| **Editar** / [[⌥↑]] | Traz uma mensagem da fila de volta pro campo. |
| `■` / [[⌘.]] / `/stop` | Para o turno atual. O que estiver na fila ainda roda. |

Quando a barra chama um parça ocupado, uma faixa acima dela lista o que está esperando, do mais antigo pro mais novo.

![Duas mensagens na fila acima da barra, cada uma com Enviar agora, Redirecionar, Editar e ×](/shots/guide/input-queue.webp)

## Mande pro segundo plano {#send-to-the-background}

[[⌘⏎]] manda sem abrir nada, pra você disparar a próxima tarefa na hora. Veja [caixa de entrada › mande pro segundo plano](/docs/inbox/#send-to-the-background).

## Comandos de barra e a paleta {#slash-commands-and-the-palette}

Uma linha que começa com `/` é um comando; [[⌘K]] abre a paleta de comandos acima da barra. Veja [comandos](/docs/commands/).
