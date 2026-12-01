---
title: Acesso pelo celular
description: Pareie seu celular pelo Tailscale pra acompanhar seus parças e responder as perguntas deles longe do Mac.
---

Seus parças rodam no seu Mac. O acesso pelo celular deixa um aparelho pareado chegar no ttyld do Mac pelo [Tailscale](https://tailscale.com), só pela sua própria conta do Tailscale. Ele vem **desligado** até você ligar.

> [!NOTE]
> O app do ttyl pra iPhone está a caminho. O pareamento e a API do celular descritos aqui já estão no app do Mac.

## Pareie um celular {#pair-a-phone}

1. Instale o Tailscale no Mac e no celular, logados na **mesma conta**.
2. Abra **Ajustes › Celular** (ou **Celular…** no menu da barra de menus) e marque **Acessar este Mac pelo celular**.
3. Clique em **Parear um celular…**. Aparecem um QR code e um código de 8 caracteres. Escaneie o QR, ou digite o código.

![Ajustes › Celular mostrando um QR code de pareamento e o código K7QM4XRP](/shots/guide/phone-qr.webp)

- Um código vale uma vez e dura cinco minutos; cinco tentativas erradas fecham ele. **Cancelar** tira ele antes.
- O QR guarda `ttyl://pair?host=<MagicDNS name>&ip=<tailnet IP>&port=37130&code=<code>&name=<Mac name>`.

## O que o celular pode fazer {#what-the-phone-can-do}

| Pode | Fica no Mac |
| --- | --- |
| Ler os parças e as mensagens deles | Workspaces, perfis, plugins, integrações, rotinas |
| Mandar mensagens | Criar ou arquivar parças |
| Responder perguntas, aprovações e cartões de merge | Login do GitHub |
| Parar ou reiniciar um parça | O próprio acesso pelo celular |
| Mandar agora / tirar mensagens da fila | |

![Ajustes › Celular com um iPhone pareado e um botão Remover](/shots/guide/phone-paired.webp)

**Remover…** ao lado de um aparelho esquece ele e corta a conexão na hora.

## Como fica trancado {#how-its-locked-down}

O ttyld só escuta nos endereços do Tailscale do Mac, porta **37130**, nunca em `0.0.0.0` nem na sua rede local. Ele acompanha o Tailscale subindo, caindo ou mudando de endereço. Toda requisição precisa passar por quatro verificações:

1. Chegou por um endereço do Tailscale (`100.64.0.0/10` ou `fd7a:115c:a1e0::/48`).
2. O `tailscale whois` diz que quem chama é a sua própria conta do Tailscale, não um nó com tag.
3. Ela traz o `Authorization: Bearer <token>` do aparelho. O ttyld guarda só um SHA-256 de cada token.
4. A rota está na lista de permitidas do celular, acima.

```http
POST /v1/pair   {"code": "K7QM4XRP", "name": "Meu iPhone"}   → {"token": "…"}
```

## Mantenha o Mac acordado {#keep-the-mac-awake}

Seu Mac precisa estar acordado. O ttyl impede que ele durma por inatividade enquanto um parça trabalha, mas fechar a tampa ainda faz ele dormir.
