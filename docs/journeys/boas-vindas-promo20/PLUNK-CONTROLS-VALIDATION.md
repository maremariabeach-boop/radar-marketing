# Validação local dos controles Plunk — 09/12/2026

Escopo: patch limitado em `codex/welcome-promo20-draft`, sem deploy, migration de produção, envio real ou reativação. Referência anterior homologada preservada; não foi repetida a suíte completa de 1.270 testes.

## Ambiente

- Windows: Node.js com dependências já instaladas no checkout da homologação, reutilizadas por junction local ignorada pelo Git.
- Vitest 4.1.0, projeto `plunk`, `maxWorkers=1`.
- PostgreSQL **18.3**, Valkey **9.0.3**, binários extraídos de pacotes oficiais Ubuntu em cache isolado no WSL. Nenhuma instalação global via apt install; execução como usuário `andre`, sem root.
- PostgreSQL somente loopback, porta **55439**; Valkey somente loopback, porta **56389**. Banco exclusivo `plunk_native_ops_test_w1`; nenhum acesso a dados de produção.
- Variáveis de teste fictícias. AWS SES/S3 mockados pelo setup existente; guard de rede externa mantido. O worker exercitado é o worker de teste com SES mockado, não um worker de produção.

## Execução e resultado

Com as URLs locais/fictícias de API, dashboard, banco e Redis configuradas exclusivamente no processo, e Yarn 4.9.1 já versionado disponibilizado por shim temporário no PATH:

```powershell
node node_modules/vitest/vitest.mjs run --project plunk --maxWorkers 1 apps/api/src/services/__tests__/ReputationControlService.test.ts apps/api/src/jobs/__tests__/email-processor.test.ts
node node_modules/typescript/bin/tsc --project apps/api/tsconfig.json --noEmit
git diff --check -- apps/api
```

Resultado observado: **2 suítes aprovadas; 35 testes aprovados; zero falhas; zero ignorados; duração 29,41 segundos**. A verificação de tipos da API e o diff check passaram. Foram acrescentados nove casos aos 26 testes relevantes existentes. As tentativas iniciais sem variáveis locais e sem Yarn no PATH falharam no setup; esses pré-requisitos foram corrigidos antes da execução aprovada, sem alterar asserções.

## Comportamentos cobertos pelo patch

- Campanha e workflow concorrentes disputando o último slot do mesmo lote: 100 admitidos, 101º adiado.
- Um novo lote somente a partir do limite exato de 60 minutos, sem reset por dia de calendário.
- Reserva liberada antes do despacho devolve capacidade; resultado UNKNOWN mantém capacidade.
- Registros legados `batchId=null` recentes entram conservadoramente no lote. O intervalo legado termina no corte exato de 60 minutos; UNKNOWN mais antigo continua consumindo a capacidade móvel de 24h pelo mecanismo existente.
- O identificador de lote utiliza a coluna `batchId` existente e o lock PostgreSQL por projeto já utilizado na reserva diária. Não há novo contador, tabela, Redis limiter ou migration.
- E-mail PENDING de workflow que se torna CANCELLED ou FAILED depois da reserva, mas antes do SES, termina FAILED e libera a reserva; o mock SES não é chamado.
- Execuções COMPLETED/EXITED podem manter um último e-mail enfileirado normalmente; esses casos legítimos continuam funcionando.
- A reserva global de 500 por 24h móveis, as supressões, a classificação comercial, a pausa por reputação e o controle de duplicidade existentes permanecem ativos.

## Limite comprovado

O novo guard final verifica a situação da execução e a assinatura nativa. Não foi implementado callback HTTP ao Radar nem uma segunda regra financeira/consentimento. A ponte ainda precisa refletir compra paga, autorização e validade da oferta com dados atuais; a corrida entre um evento comercial ainda não processado e o despacho SES não está resolvida por esta checagem de estado. Não apresentar o patch como uma garantia financeira de ponta a ponta.

## Encerramento

Após os testes e a consulta SQL isolada do agente principal, somente o PostgreSQL deste cluster foi encerrado com `pg_ctl -D <cache-isolado>/data -m fast -w stop`; somente o Valkey da porta 56389 recebeu `SHUTDOWN NOSAVE`. A consulta `ss -ltn` nas portas 55439/56389 retornou apenas o cabeçalho e a verificação Windows não encontrou listeners nessas portas. Nenhum serviço global, container anterior, dado ou backup existente foi removido.
