---
title: Voz
description: Fale com os parças segurando pra falar ou com microfone aberto, com transcrição no seu Mac, e deixe eles lerem as respostas em voz alta.
---

A fala é transcrita **no seu Mac** com o whisper.cpp. O áudio nunca é guardado nem mandado pra lugar nenhum. O modelo (uns 140 MB) baixa na primeira vez que você usa voz.

## Modos {#modes}

| Modo | Começa | Para | Envia |
| --- | --- | --- | --- |
| Desligado | – | – | – |
| Segurar para falar | Segure [[⌃⌥Space]] ou o botão do microfone | Soltar | 600 ms depois de soltar; [[Esc]] cancela |
| Microfone aberto | [[⌥⌘V]], a barra de menus, ou [[⌥]]-clique no microfone | Alternar de novo, bloquear a tela, ou 10 minutos de silêncio | Cada fala, depois de uma pausa de 700 ms |

Troque de modo em **Voz** no menu da barra de menus. Com o microfone ligado, a barra mostra uma bolinha pulsando e o ícone na barra de menus, um ponto vermelho.

## O fluxo {#the-flow}

1. **Ouvindo**: a bolinha pulsa com a sua voz.
2. **Transcrição parcial**: as palavras aparecem no campo, apagadas.
3. **Transcrição final**: o endereçamento é aplicado e as fichas de destino aparecem.
4. **Janela de envio**: uma contagem fininha na borda de baixo da barra. [[Esc]] cancela; qualquer tecla passa pra edição.
5. **Enviado**: rapidinho `→ #3 research`, depois o campo limpa.

## Endereçando por voz {#routing-by-voice}

A voz usa as mesmas regras de [digitar](/docs/talking-to-mates/), mais três pra fala:

```text
"research olha meus PRs"       um nome no começo funciona sem vírgula ("ei" / "ok" são ignorados)
"pessoal, daily"               "pessoal", "todo mundo" ou "todos os parças" quer dizer @all
"número três, roda os testes"  um número no começo quer dizer #3 (só parças abertos)
```

- **Continuações** (microfone aberto): por 20 segundos depois que uma fala vai pra um parça, as próximas vão pro mesmo parça sem precisar do nome. Um anel de contagem na ficha dele mostra a janela.
- **Fala sem destino** (microfone aberto): uma fala sem nome, fora de uma janela de continuação, nunca inicia um parça. Ela espera numa bandeja de revisão acima da barra; clique pra mandar, ou deixe sumir depois de 30 segundos. Conversa solta na sala nunca vira trabalho.

## Palavras pra reconhecer {#words-to-listen-for}

Antes de toda transcrição, o Whisper fica sabendo o que esperar: `ttyl`, os nomes dos seus parças abertos e a sua própria lista em **Ajustes › Voz e avisos › Palavras pra reconhecer** (separadas por vírgula, até 60):

```text
Tauri, ttyld, LIN-42, pstack, Kubernetes, Priya
```

É uma dica, não um filtro: qualquer outra coisa que você disser ainda passa.

## Respostas faladas {#spoken-replies}

| Modo | O que é lido em voz alta |
| --- | --- |
| Desligado | Nada sozinho. O `▶` numa resposta ainda lê ela. |
| Quando eu falar (padrão) | Respostas a algo que você *falou*, até uns 400 caracteres. Mensagens digitadas ganham respostas silenciosas. |
| Curto | Uma ou duas frases de cada resposta. Rotinas ficam quietas. |
| Tudo | Toda resposta, rotinas incluídas, até mais ou menos um minuto. |

- Blocos de código e tabelas viram "O código está na janela."; links leem as palavras deles.
- Com vários parças abertos, o nome vem primeiro: "research diz: …". Uma voz por vez.
- Começar a segurar para falar, ou **Parar de falar** na barra de menus, interrompe no meio da frase. O microfone aberto ignora o áudio enquanto um parça fala.
- Nada é falado com a tela bloqueada.

### Vozes {#voices}

- **Vozes do Mac** (padrão): faladas pelo macOS, nada sai do Mac. Cada parça ganha uma voz diferente, de preferência as Premium e Melhoradas.
- **OpenAI** ou **ElevenLabs** (se você escolher): vozes melhores, mas o texto falado vai pra esse provedor. As chaves ficam nas Chaves do macOS.
- Escolha uma voz por parça em **Ajustes › Voz e avisos**, com `▶` pra ouvir. As escolhas seguem o nome do parça.
