# Biblioteca de modelos Maré Maria

A biblioteca apresenta quatro modelos iniciais mantidos em `apps/web/src/lib/mareMariaTemplates.ts`: Editorial, Vitrine, Ofertas e Mais vendidos. Eles são HTML completo e ficam disponíveis no painel de Modelos sem alterar campanhas ou registros existentes.

## Uso pelo painel

- **Usar em campanha** abre a criação nativa do Plunk com o HTML, assunto e remetente carregados. O operador continua escolhendo a audiência e salvando a campanha como rascunho.
- **Editar e salvar** abre a criação nativa de modelo com o conteúdo pré-carregado. Ao salvar, o Plunk passa a armazenar a cópia na biblioteca; ela pode ser editada, duplicada e escolhida pela seleção nativa de modelos.
- O editor nativo inicia no modo HTML para esses documentos completos. A prévia oferece larguras desktop, tablet e celular; o editor visual do Plunk permanece disponível para HTML compatível.

## Compatibilidade e descadastro

O HTML usa tabelas de apresentação, estilos inline e uma regra mobile de empilhamento. O rodapé preto usa os dados institucionais e os links oficiais da Maré Maria. Os modelos são `HEADLESS`: assim, o compilador do Plunk não acrescenta um segundo rodapé. O link `{{unsubscribeUrl}}` é resolvido pelo Plunk para cada contato; a presença dele também ativa os cabeçalhos `List-Unsubscribe` e `List-Unsubscribe-Post` nativos. A classe `HEADLESS` continua sujeita à audiência de contatos inscritos do Plunk.

Os botões usam a coleção varejo `/collections/moda-fitness`; o modelo Mais vendidos usa `/collections/best-sellers`. As fotografias e a logo vêm dos arquivos/CDN oficiais da Shopify e podem ser substituídas pelo upload e pelo editor nativos.

## Operação

Os modelos são apenas pontos de partida. Atualize a imagem, oferta, textos, links de produto e UTMs para a campanha vigente antes de salvar ou enviar. Nenhum disparo é iniciado ao abrir ou salvar um modelo.
