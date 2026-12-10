# PROMO20 — restrição de primeira compra na Yampi

Consulta documental: 09/12/2026. Nenhum acesso ao cupom ou alteração de configuração foi realizado nesta etapa.

Para configurar futuramente o PROMO20 existente, mediante autorização, abrir **Yampi → Marketing → Cupons → PROMO20 → Regras** e conferir/marcar **Cupom de 1º compra**. A documentação oficial orienta essa regra para primeira compra. A opção **Uso único (1 vez) por cliente** é um controle separado por CPF; não substitui a regra de primeira compra. [Guia de primeira compra](https://help.yampi.com.br/pt-BR/articles/6067088-como-criar-um-cupom-de-desconto-para-a-primeira-compra), [regras gerais de cupom](https://help.yampi.com.br/pt-BR/articles/6067052-como-criar-um-cupom-de-desconto).

O snapshot anterior da API trouxe `once_per_customer=false`, mas não comprovou o estado da regra de primeira compra. Portanto, permanece **não verificada**, sem inferir que está habilitada ou desabilitada. Não presumir que a regra consulte compras antigas fora do histórico reconhecido pela Yampi; a documentação consultada não comprova essa cobertura para todos os pedidos Shopify.

Preservar o valor fixo de **R$ 20**, **mínimo de R$ 100**, cumulatividade e término de **31/12/2026 às 00h BRT**. A data é o início do dia 31, não seu encerramento. Revalidar a oferta antes de cada envio.

O pop-up Zest da Shopify e o pop-up do checkout Yampi são componentes distintos. Não é necessário ativar o segundo para esta jornada. O guia Yampi informa uma incompatibilidade específica entre o pop-up do checkout e a aplicação automática do cupom; isso não autoriza modificar nenhuma dessas opções.

Próxima ação necessária: conferir a regra de primeira compra no painel autenticado e, somente com autorização para alterar o cupom, habilitá-la e verificar a persistência da configuração. A elegibilidade e a saída da jornada por compra paga continuam necessárias, pois uma regra promocional não substitui consentimento nem supressões.
