# Integração operacional Radar → Plunk — preparação local

Data: 09/12/2026. A estrutura de conteúdo continua em rascunho. Nenhuma ativação, envio, mudança de cupom/tema, migration ou deploy foi realizado.

## Causa exata do HTTP403

**Projeto Plunk desativado.** Não é uma conclusão baseada apenas no status HTTP:

- A mesma chave do Radar foi aceita nos GETs /events/stats e /workflows, ambos HTTP200 em09/12 às11:26 BRT.
- A URL configurada é https://marketing-api.maremaria.com.br. O endpoint /contacts/import existe e a chamada é POST.
- O log HTTP existente registra POST /contacts/import→403 às11:19:27 BRT. O log da aplicação registra, na mesma tentativa, “This project has been disabled. Please contact support for assistance.”
- O middleware valida a chave antes de bloquear escritas de um projeto disabled. A resposta correspondente é PROJECT_DISABLED. Chave inválida teria produzido401.
- EMAIL_PROVIDER=mautic continua configurado no Radar, mas o sincronizador em lib/plunk-contact-sync.js tem cliente próprio, usa RADAR_PLUNK_SECRET_KEY e não depende dessa escolha de provider.

Não foi feita uma escrita de diagnóstico. Nenhuma credencial foi trocada e nenhuma proteção foi contornada. A sincronização publicada continua tentando a operação bloqueada a cada15min; sua configuração não foi alterada. operational-evidence.json contém somente evidências técnicas, sem endereços de clientes ou credenciais.

Correção local: conservar payload.error.code no cliente Plunk e lastRunProviderCode no estado da sincronização, mantendo o código HTTP legado e todos os cursores. Isso permite distinguir suspensão, credencial inválida e permissão recusada sem inventar um novo mecanismo de aprovação.

## Caminho mais simples para aproveitar a PR104

A [PR104](https://github.com/maremariabeach-boop/rfm-crm-prototype/pull/104) permanece aberta em draft, head6b99782. Reutilizar provider, templates, contatos/consentimentos, catálogo e outbox. A branch de produção avançou de46e6e9a para69aef1b com uma correção de cashback em server.js. Esse patch já publicado foi aplicado também no checkout local de integração, sem alterar a branch remota.

A interface operacional deve ser o painel nativo Plunk. Não se deve ativar o runtime antigo de jornadas Mautic para esta finalidade. Não há editor novo no Radar. A ponte genérica é parametrizada por journeyKey, workflowId, origem, etapas/eventos e política de oferta/compra; não fica restrita a PROMO20. Carrinho, checkout, pós-compra, reposição, segunda compra, reativação e VIP permanecem fora desta implementação.

## Implementação local

Checkout Radar: C:/Users/andre/.codex/worktrees/radar-native-automations/rfm-crm-prototype, branch codex/plunk-native-automation-bridge.

- Adapter PlunkNativeJourneyBridge, com definições de jornada e eventos do workflow nativo; sem implementação de editor ou motor alternativo.
- Entrada posterior ao cutoff explícito de ativação, origem popup comprovada, consentimento atual positivo exato, identidade canônica e consulta à elegibilidade central.
- Chaves estáveis por jornada/contato/etapa, preservando o primeiro cadastro e sem reenrolar um contato por repetição de webhook.
- Mesma outbox PostgreSQL já existente, com available_at em T0, T0+24h, T0+72h e T0+120h; não há banco ou serviço novo.
- Reconsulta de consentimento, supressões, compra paga e oferta antes de emitir cada evento nativo. Projeto disabled não admite entrada nem libera os eventos acumulados após recuperação.
- WAIT_FOR_EVENT só recebe o vencimento quando a execução nativa já estiver esperando o evento certo. Espera ainda não alcançada é adiada automaticamente pela outbox; resultado remoto ambíguo é UNKNOWN e não é reenviado automaticamente.
- Cancelamento pela API nativa de execuções, preservando o consentimento geral do contato. PAID Shopify/orders/paid e Yampi/order.paid exigem evidência de origem e pedido canônico; authorized, delivered, invoiced e approved genérico não provam pagamento.
- Os quatro HTMLs incluem PROMO20, R$20, mínimoR$100 e término31/12/2026 00hBRT. A regra técnica da primeira compra está documentada em YAMPI-PRIMEIRA-COMPRA.md e não foi alterada.

## Estado real e pendências de publicação

O adapter NÃO foi instanciado no server, conectado aos webhooks ou registrado no consumidor da outbox. Nenhum workflow/template foi criado no Plunk. A configuração está desligada por padrão; workflowId não está preenchido. Portanto não apresentar esta preparação como automação operacional pronta.

Antes de publicar/ativar, concluir pontualmente:

1. Ligar resolveState às consultas existentes de identidade, consentimento, ledger de supressões, pagamentos e condições da oferta; correlacionar a execução nativa e sua etapa WAITING.
2. Encaminhar as operações native_workflow_event no consumidor existente, evitando que o dispatcher legado tente processá-las como operação desconhecida. Conectar somente cadastros futuros confirmados e cancelamentos financeiros/supressões; sem replay da base.
3. Concluir a revalidação financeira e de oferta imediatamente no limite do despacho SES. A checagem na ponte precede uma fila assíncrona; ela sozinha não elimina compra/expiração ocorrida depois do evento. O patch de execução CANCELLED resolve cancelamento persistido, mas não substitui essa ligação de dados.
4. Garantir um único rodapé na compilação final, mantendo o link dinâmico e List-Unsubscribe/List-Unsubscribe-Post. Os HTMLs isolados contêm um rodapé; o compilador de referência acrescenta automaticamente outro.
5. Confirmar a opção Cupom de1ºcompra na Yampi; eventual alteração exige autorização específica. Revalidar prazo e condições antes de qualquer ativação futura.
6. Publicar somente após validar a integração local completa e mediante a etapa de publicação autorizada. Recuperação administrativa do projeto original continua separada. Não liberar mensagens antigas nem os registros FAILED.

A operação não exige aprovações manuais por contato. As pendências são ligações técnicas concretas, sem nova camada de elegibilidade, assinatura ou infraestrutura.

## Reputação e validação

A reserva500/24h móveis existente permanece a autoridade compartilhada. O ajuste local do gate100/60 usa o campo batchId já existente e a mesma transação/lock de reserva; não altera limites, AUTO_PROJECT_DISABLE ou automaticIncrease. Radar: 113 testes focados aprovados, zero falhas e zero ignorados, Node24.22.3, fetch/banco simulados. Incluem provider, sync/consentimentos, outbox, jornadas legadas e adapter novo. node --check e git diff --check aprovados. Além disso, seis verificações no PostgreSQL18 descartável comprovaram o método real da outbox: default legado, available_at absoluto, preservação do primeiro payload, duas conexões concorrentes admitindo apenas uma intenção de despacho, bloqueio de replay e defer sem mudar dueAt. O banco temporário foi removido. Plunk: 35 testes focados aprovados, zero falhas/ignorados, com PostgreSQL18 e Valkey9 isolados; checagem de tipos da API aprovada. Esses testes usam SES mock e não representam envio real nem homologação ponta a ponta dos webhooks comerciais. Consulte PLUNK-CONTROLS-VALIDATION.md.
