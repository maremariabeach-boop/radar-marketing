# Boas-vindas | PROMO20 — rascunho local

Atualização da integração operacional: consulte [OPERACIONAL.md](OPERACIONAL.md). O diagnóstico abaixo documenta o rascunho inicial; os patches posteriores e suas validações estão separados naquele relatório.

Preparação de 09/12/2026, na branch isolada `codex/welcome-promo20-draft`, baseada no commit homologado `bb97170054888687cceeee3d0b82adfd89abf600`. Nenhum código de aplicação foi alterado. Nenhuma automação, campanha ou template foi criado em produção. O projeto original deve permanecer `disabled=true`, `disabledReason=EMAIL_REPUTATION`.

Abra [preview.html](preview.html) para revisar os quatro HTMLs. O seletor desktop/mobile altera somente a prévia local. O link de descadastro é uma variável nativa não resolvida, não um endereço estático. Não há rotina de envio ou upload neste pacote. Os JSONs descrevem o rascunho; **não são payloads importáveis pela API do Plunk**.

## Sequência solicitada

| Etapa | Horário a partir do cadastro original | Conteúdo | Arquivo |
|---|---:|---|---|
| 1 | Imediatamente | Cupom PROMO20: R$ 20 em pedido a partir de R$ 100 | `templates/01-cupom.html` |
| 2 | +24 horas | Marca, peças e rotina | `templates/02-marca.html` |
| 3 | +72 horas | Vitrine de mais vendidos e comunidade oficial | `templates/03-favoritos.html` |
| 4 | +120 horas | Lembrete dos R$ 20 OFF | `templates/04-lembrete.html` |

O terceiro e-mail aponta para a ordenação de mais vendidos da coleção e para o Instagram oficial. Não foram inventados produtos campeões, avaliações, depoimentos ou números de clientes. Uma vitrine com fotos específicas poderá reutilizar o catálogo existente; os HTMLs atuais não congelam estoque, preços ou rankings não comprovados.

## Cupom efetivamente consultado

O código não foi encontrado nos descontos Shopify. O checkout publicado utiliza a integração Yampi; a consulta autenticada de leitura `GET /v2/{alias}/pricing/promocodes/5089604` confirmou:

| Campo | Resultado |
|---|---|
| Código / descrição | PROMO20 / Cupom Pop up |
| Situação | Ativo; não expirado na consulta |
| Desconto | Valor fixo de R$ 20,00 |
| Pedido mínimo | R$ 100,00 |
| Cumulatividade | `accumulate=true` |
| Uma vez por cliente | `once_per_customer=false` |
| Início | 17/09/2025 às 00h BRT |
| Término | **31/12/2026 às 00h BRT** — não significa o final desse dia |
| Restrição real à primeira compra | **Não comprovada pela resposta da API** |
| Link de aplicação automática Shopify → Yampi | Não validado; rascunhos mostram o código para usar no checkout |

A [documentação Yampi sobre cupons](https://help.yampi.com.br/pt-BR/articles/6067052-como-criar-um-cupom-de-desconto) explica a cumulatividade com promoções. A [regra de primeira compra](https://help.yampi.com.br/pt-BR/articles/6067088-como-criar-um-cupom-de-desconto-para-a-primeira-compra) é distinta do limite de uma utilização por cliente. Não inferir uma da outra. A API documenta `newsletter` como atributo de newsletter, não como prova daquela restrição. O acesso ao painel Yampi abriu a tela de login; nenhuma configuração foi alterada.

O texto foi preparado para uma jornada destinada a novos cadastros sem compra paga identificada. Não afirma que a Yampi impede tecnicamente toda reutilização. Antes da ativação futura será necessário confirmar a regra de primeira compra no painel e revalidar condições e validade. O término atual torna esta oferta inadequada para uma automação permanente sem revisão futura; não foi presumido prazo individual de cinco dias para o cupom.

## Diagnóstico da captura e da integração existente

**Loja correta:** varejo `z0k9jh-rk.myshopify.com`, domínio `maremaria.com.br`. Tema MAIN inspecionado: `195092840812`, “Maré Maria - Pausa 5 por 109,90 - 26nov”. Não foi utilizado o tema separado de Marias ao Vivo.

O pop-up Zest está habilitado na página inicial, para visitantes não autenticados, com atraso de 10 segundos e cookie diário `__foxtheme_popup`. O formulário é o `customer`/newsletter nativo da Shopify. Envia `contact[email]` e tags `newsletter, radar_capture_popup`. Não há uma chamada direta ao Plunk no script do pop-up. A oferta percentual antiga ainda aparece no tema publicado: **não foi alterada**. Há proposta de texto atualizada em `popup-copy.draft.json`.

No conteúdo inspecionado não há checkbox nem texto inequívoco de autorização comercial. Isso não permite afirmar ausência de consentimento em todos os cadastros: o que vale para a entrada são o estado e os metadados reais de consentimento. A tag identifica a origem; não prova consentimento nem fornece, sozinha, o momento do cadastro. `customer.created_at` também não é a data do cadastro no pop-up de uma cliente já existente.

O Radar já possui HMAC, identificação de webhook, captura de origem e projeções incrementais de clientes/pedidos/catálogo. Fontes existentes no código da PR #104:

- `customers/create` e `customers/update`: `/api/email/webhooks/shopify-customer`.
- `customers_email_marketing_consent/update`: `/api/email/webhooks/shopify-consent`.
- `orders/paid`: `/api/email/webhooks/shopify-order-paid`, com estado financeiro `PAID`.
- Atualizações/cancelamentos de pedidos, produtos e estoque: integração de catálogo existente.
- Yampi: `order.created`, `order.paid`, `order.status.updated` e `customer.created`, com reconciliação existente entre pedidos Shopify/Yampi.

Esses caminhos foram identificados no código/configuração existente; não houve teste real de cadastro nem emissão de webhook nesta tarefa. Cancelamento da jornada deve usar pagamento comprovado. Entrega, autorização, faturamento e uma palavra genérica “approved” não substituem confirmação financeira.

Consultas agregadas ao espelho do Radar nesta execução encontraram **zero** clientes com a tag de pop-up e **zero** registros com `capture_source=popup`. Isso não prova que nunca houve cadastros na loja; significa que não há uma coorte confirmada desse canal no espelho consultado. O estado de sincronização clientes/pedidos/produtos estava `ready`. A sincronização de contatos Plunk registrava `plunk_api_http_403`, atualizada em **09/12/2026 11:34:21.306218 UTC / 08:34:21.306218 BRT**. Não foi tentada escrita para contornar esse erro.

O Radar publicado em `codex/jt-prod-release`, commit `69aef1b3310b37480c1fa98003054c6119a20e4e`, ainda declara `EMAIL_PROVIDER=mautic`. A variável secreta `RADAR_PLUNK_SECRET_KEY` está presente; seu valor não foi exposto. A tabela de vínculos `radar_email_contacts` consultada continha 2.226 registros `mautic/synced`; não representa uma contagem dos contatos nativos do Plunk.

A [PR #104](https://github.com/maremariabeach-boop/rfm-crm-prototype/pull/104) está aberta como draft, não foi mesclada, e tem head `6b99782b2894d4a93580ba24fc5a676c598c5555`. Ela reúne templates, catálogo, rascunhos e sincronização/consentimentos Plunk. O runtime antigo de jornadas do Radar exige Mautic; não deve ser ativado como dependência desta jornada. Sua infraestrutura de outbox, relógio absoluto, origem e evidência financeira pode ser reaproveitada. Não é necessário construir outro motor de automações.

## Arquitetura recomendada

```mermaid
flowchart LR
  A[Pop-up nativo Shopify varejo] --> B[Webhooks e consentimento existentes no Radar]
  B --> C[Identidade canônica e outbox existentes]
  C --> D[Workflow nativo Plunk]
  C --> E[Vencimentos em T0 + 24 / 72 / 120h]
  E --> D
  P[Compra paga / descadastro / supressão] --> C
  D --> F[Reserva global e fila nativa de marketing]
  F --> G[SES e eventos nativos]
```

O Plunk fica responsável pelo editor, templates MARKETING, execução visual, fila, envio, rastreamento e descadastro. O Radar fornece eventos de entrada/vencimento, origem e compra comprovada a partir dos recursos que já possui. `journey.draft.json` contém a regra comercial; `plunk-editor-map.json` ilustra um único workflow com SEND_EMAIL e WAIT_FOR_EVENT. Nenhum dos eventos propostos está conectado ou foi emitido.

Diferenças técnicas comprovadas na referência homologada, a resolver pontualmente numa implementação futura autorizada:

1. DELAY soma tempo ao momento de execução. Esperar 24/48/48 horas em cadeia não garante T0+24/72/120 quando há atrasos. Reutilizar o agendamento absoluto da outbox Radar e entregar os vencimentos de forma durável quando a etapa nativa estiver pronta, evitando perda de evento antecipado.
2. `allowReentry=false` consulta a existência de execução antes de criá-la, sem unicidade atômica por workflow/contato. A entrada canônica deve reutilizar a deduplicação/outbox existente e ser serializada por contato, inclusive quando chegam webhooks diferentes sobre o mesmo cadastro.
3. O Plunk não conhece sozinho a compra Shopify/Yampi. Ligar pagamento comprovado à saída e aos vencimentos pendentes, com revalidação financeira imediatamente antes do despacho. A checagem nativa de `subscribed` permanece, mas não equivale à checagem de compra.
4. A reserva global de **500 por janela móvel de 24h** já alcança marketing de workflows. Contudo, na referência inspecionada `reserveNextBatchAt` é chamado pelas campanhas, não pelas etapas individuais de workflow. Reutilizar esse mesmo gate para cumprir também **até 100 por lote / mínimo de 60 minutos** nas automações. Não criar outro contador ou aumentar limites.
5. `EmailService.compile` acrescenta um rodapé automático de marketing na referência inspecionada. Os HTMLs já incluem o institucional com `{{unsubscribeUrl}}`; conferir a política de compilação antes de conectá-los, para manter apenas um rodapé e preservar cabeçalhos nativos. Não foi aplicado patch ao compilador nesta preparação.

Esses pontos não foram apresentados como funcionalidades prontas. A preparação de conteúdo está concluída; a jornada não está apta a ativar automaticamente com a configuração atual.

## Regras preservadas no rascunho

- Sem retroatividade: `activationAt=null` enquanto não houver ativação autorizada futura. Nenhum snapshot existente dispara entrada.
- Uma entrada por identidade canônica, com origem e timestamps verificáveis. Webhooks repetidos não produzem outra jornada.
- Reutilização do consentimento central: `SUBSCRIBED`, timestamp e nível de opt-in aceitos; supressões históricas prevalecem. Não criar aprovações individuais.
- Compra paga, descadastro, hard bounce, complaint e supressão impeditiva encerram a jornada e cancelam apenas as etapas ainda não despachadas.
- Revalidação antes de cada envio; envio sempre comercial, `MARKETING`/`WORKFLOW`.
- Controle compartilhado: 500/24h móveis, lotes até 100, intervalo mínimo 60 minutos, `automaticIncrease=false`, `AUTO_PROJECT_DISABLE=true`.
- Sem liberação automática de mensagens acumuladas após recuperação. O horário original do cadastro nunca é redefinido para mascarar atraso.
- Logo oficial, rodapé institucional, Instagram oficial e WhatsApp de atendimento informado pela proprietária, final 5034. A diferença em relação ao WhatsApp do tema não foi alterada na loja.

## Visibilidade operacional

| Informação | Recurso a reaproveitar |
|---|---|
| Contatos na jornada, etapa e saídas | WorkflowExecution/WorkflowStepExecution e painel nativo |
| Próximos envios | Vencimentos da outbox Radar, correlacionados à execução/etapa Plunk |
| Enviados, entregas, aberturas e cliques | Histórico e eventos nativos Plunk/SNS |
| Origem do cadastro | Tag e metadados de origem já capturados pelo Radar |
| Compras e receita | Eventos PAID existentes, deduplicação de pedido e vínculo de identidade Radar |

Não foi identificado relatório nativo Plunk de receita Shopify. Até definir uma regra explícita de atribuição, mostrar compra observada após o cadastro não equivale a atribuir causalmente receita ao e-mail. Preservar pedido canônico, momento do pagamento, execução/etapa e clique para permitir essa análise sem inventar conversões.

## Verificação local

O arquivo `validation.json` registra as verificações efetivamente realizadas. A prévia é HTML local, com tabelas, estilos inline, fontes de sistema, logo responsiva e CTA com alternativa VML para Outlook. Não houve envio Gmail/Outlook nem teste de renderização nesses clientes nesta tarefa. Não há credenciais, dados pessoais de clientes, SDK SES, rotina de importação ou comando de ativação nos arquivos preparados.

## Evidências de código consultadas

- Plunk: `apps/api/src/services/WorkflowExecutionService.ts`, `EventService.ts`, `ReputationControlService.ts`, `EmailService.ts`; `apps/api/src/jobs/email-processor.ts`; schemas de workflow em `packages/shared/src/schemas/index.ts`.
- Radar PR #104: `lib/shopify-email-consent.js`, `shopify-retail-contact-projection.js`, `plunk-contact-sync.js`, `email-journey-runtime.js`, `email-journeys.js`, `email-template-library.js`.
- Tema publicado, somente leitura: `sections/footer-group.json`, `sections/popup.liquid`, `snippets/newsletter-form.liquid`, `assets/popup-component.js`, `assets/global.js`, `snippets/YampiSnippet.liquid`, `layout/theme.liquid`.
- Dados operacionais consultados exclusivamente como agregados, sem lista de destinatários nem exportação de e-mails.
