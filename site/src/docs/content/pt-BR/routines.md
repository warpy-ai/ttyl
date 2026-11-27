---
title: Rotinas
description: Mande um prompt pra um parça com nome em horário marcado, pro resumo da manhã ou a varredura de PRs já estar te esperando.
---

Uma rotina é um perfil, um nome de parça, um horário e um prompt. Quando ela dispara, o ttyl manda o prompt pro parça com aquele nome, iniciando ele no perfil da rotina se não estiver aberto. Como a rotina é dona do nome do parça, o `morning-brief` é o mesmo parça todo dia e continua de onde parou.

## Adicione uma {#add-one}

No app: **Rotinas…** no menu da barra de menus, ou **Ajustes › Rotinas**. Escolha o nome do parça, depois **Quando** (Dias úteis, Todo dia, Uma vez por semana, Toda hora ou um cron próprio); a linha embaixo lê o horário de volta em palavras.

Pela CLI:

```sh
ttyl routines add morning-brief "0 8 * * 1-5" "Resume minha caixa de entrada e minha agenda"
ttyl routines add pr-sweep @hourly "Quais dos meus PRs precisam de mim?" --profile code
ttyl routines                 # próxima execução e último resultado de cada uma
ttyl routines run <id>        # agora, ignorando o horário
ttyl routines off <id>        # pausa; `on` retoma
ttyl routines rm <id>
```

## Horários {#schedules}

Cron de cinco campos no **horário local** do seu Mac, ou um atalho:

```text
┌ minuto (0-59)
│ ┌ hora (0-23)
│ │ ┌ dia do mês (1-31)
│ │ │ ┌ mês (1-12)
│ │ │ │ ┌ dia da semana (0-6, domingo = 0)
0 8 * * 1-5        dias úteis às 08:00
30 17 * * 5        sextas às 17:30
*/15 9-18 * * *    a cada 15 minutos, 09:00-18:59
@hourly  @daily  @weekly  @monthly
```

## O que acontece numa execução {#what-happens-on-a-run}

- O prompt chega no parça marcado como `routine`. Se o parça estiver ocupado, ele espera na fila.
- A resposta cai na janela daquele parça e te avisa: `morning-brief terminou`.
- Uma resposta de rotina começa pelo resultado ("3 PRs precisam de você, 1 está travado no CI"), já que você lê sem contexto. Uma que não acha nada que valha seu tempo diz isso numa linha e não notifica.
- Rotinas nunca esperam por uma pergunta: fazem a parte segura, contam o que ficou faltando e terminam.

## Limites {#limits}

- Uma execução perdida por mais de **duas horas** (o Mac estava dormindo, ou o ttyld estava desligado) é pulada, não disparada atrasada.
- No máximo **30 execuções de rotina por dia por perfil**, pra um erro de digitação no horário não comer os limites do seu plano.
- Uma execução pulada diz o motivo no último resultado da rotina e numa notificação.
