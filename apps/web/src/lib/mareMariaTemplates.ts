export type MareMariaTemplateKey = 'editorial' | 'vitrine' | 'ofertas' | 'mais-vendidos';

export interface MareMariaStarterTemplate {
  key: MareMariaTemplateKey;
  name: string;
  description: string;
  subject: string;
  body: string;
}

const logoUrl =
  'https://cdn.shopify.com/s/files/1/0926/6007/2812/files/Design_sem_nome_f66b4680-bba4-4129-935e-28a415950797.png?v=1775180387';
const storeUrl = 'https://maremaria.com.br';
const collectionUrl = `${storeUrl}/collections/moda-fitness`;
const instagramUrl = 'https://www.instagram.com/maremariaoficial/';
const whatsappUrl = 'https://wa.me/+5527988985034';

const productImages = {
  top: 'https://maremaria.com.br/cdn/shop/files/Topfitnesscomsustentacao.jpg?v=1774037289&width=533',
  short: 'https://maremaria.com.br/cdn/shop/files/Short_fitness_sem_empina_bumbum_2.jpg?v=1758660007&width=533',
  legging: 'https://maremaria.com.br/cdn/shop/files/CALCA_BRANCA_SEM_TRANSPARENCIA.jpg?v=1769469435&width=533',
  bestSellerTop: 'https://maremaria.com.br/cdn/shop/files/4c67e4019632a636b4e21a65809d011a.jpg?v=1758661223&width=533',
  bestSellerShort: 'https://maremaria.com.br/cdn/shop/files/d793705a521f1b835cf9840d2a791afa.jpg?v=1758660021&width=533',
  bestSellerLegging: 'https://maremaria.com.br/cdn/shop/files/29d65a02e46c9c960d48e040a30c9e3b.jpg?v=1775169023&width=533',
};

function emailShell(content: string): string {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="x-apple-disable-message-reformatting">
  <title>Maré Maria • Moda Fitness</title>
  <style>
    html,body{margin:0!important;padding:0!important;width:100%!important;background:#f5f2ef}
    table,td{border-collapse:collapse!important;mso-table-lspace:0pt;mso-table-rspace:0pt}
    img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}
    a{color:inherit}
    @media screen and (max-width:620px){
      .email-shell{width:100%!important}
      .mobile-pad{padding-left:20px!important;padding-right:20px!important}
      .mobile-stack{display:block!important;width:100%!important;max-width:100%!important;padding-left:0!important;padding-right:0!important}
      .mobile-image{width:100%!important;height:auto!important}
      .mobile-title{font-size:30px!important;line-height:1.15!important}
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f5f2ef;font-family:Arial,Helvetica,sans-serif;color:#242120;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%">
  <center role="article" aria-roledescription="email" lang="pt-BR" style="width:100%;background-color:#f5f2ef">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#f5f2ef">
      <tr><td align="center" style="padding:24px 12px">
        <table class="email-shell" role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background-color:#ffffff">
          <tr><td align="center" style="padding:24px 20px 18px;background-color:#ffffff">
            <a href="${storeUrl}/?utm_source=email&amp;utm_medium=campaign&amp;utm_campaign=mare_maria_template&amp;utm_content=logo" target="_blank" style="text-decoration:none">
              <img src="${logoUrl}" width="160" alt="Maré Maria Moda Fitness" style="display:block;width:160px;max-width:100%;height:auto;margin:0 auto">
            </a>
          </td></tr>
          ${content}
          <tr><td align="center" style="padding:0;background-color:#111111">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#111111">
              <tr><td align="center" style="padding:27px 24px 8px;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:21px;font-weight:bold">
                Maré Maria <span style="color:#c7c3c1">•</span> Moda Fitness
              </td></tr>
              <tr><td align="center" style="padding:0 24px 14px;color:#d3d0cf;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:19px">
                Rua Engenheiro Inácio de Carvalho, 121<br>Vale Encantado, Vila Velha - ES
              </td></tr>
              <tr><td align="center" style="padding:0 24px 15px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px">
                <a href="${instagramUrl}" target="_blank" style="color:#ffffff;text-decoration:underline">Instagram</a>
                <span style="color:#777777">&nbsp;&nbsp;•&nbsp;&nbsp;</span>
                <a href="${whatsappUrl}" target="_blank" style="color:#ffffff;text-decoration:underline">WhatsApp</a>
              </td></tr>
              <tr><td align="center" style="padding:0 24px 14px;color:#b9b5b3;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:17px">
                Você está recebendo este e-mail porque se cadastrou ou autorizou receber novidades da Maré Maria.
              </td></tr>
              <tr><td align="center" style="padding:0 24px 25px;color:#b9b5b3;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:17px">
                Se não quiser mais receber nossas novidades, <a href="{{unsubscribeUrl}}" target="_blank" style="color:#ffffff;text-decoration:underline">clique aqui para se descadastrar</a>.
              </td></tr>
            </table>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </center>
</body>
</html>`;
}

function button(label: string, href = collectionUrl): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto"><tr><td align="center" bgcolor="#111111" style="border-radius:2px;background-color:#111111">
    <a href="${href}?utm_source=email&amp;utm_medium=campaign&amp;utm_campaign=mare_maria_template&amp;utm_content=cta" target="_blank" style="display:inline-block;padding:15px 27px;border:1px solid #111111;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:16px;font-weight:bold;letter-spacing:1px;text-decoration:none;text-transform:uppercase">${label}</a>
  </td></tr></table>`;
}

function productCard(name: string, image: string, target = collectionUrl): string {
  return `<td class="mobile-stack" width="33.33%" valign="top" style="width:33.33%;padding:8px">
    <a href="${target}?utm_source=email&amp;utm_medium=campaign&amp;utm_campaign=mare_maria_template&amp;utm_content=produto" target="_blank" style="color:#242120;text-decoration:none">
      <img class="mobile-image" src="${image}" width="168" alt="${name} — Maré Maria" style="display:block;width:168px;max-width:100%;height:auto;margin:0 auto 12px">
      <span style="display:block;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#242120">${name}</span>
    </a>
  </td>`;
}

const templates: Record<MareMariaTemplateKey, MareMariaStarterTemplate> = {
  editorial: {
    key: 'editorial',
    name: 'Maré Maria — Editorial',
    description: 'Uma história de marca com imagem de destaque e chamada para a coleção.',
    subject: 'Movimento com leveza | Maré Maria',
    body: emailShell(`<tr><td class="mobile-pad" align="center" style="padding:28px 48px 20px;background-color:#f7f3ef">
      <p style="margin:0 0 12px;color:#8d6a61;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;letter-spacing:2px;text-transform:uppercase">Feita para acompanhar você</p>
      <h1 class="mobile-title" style="margin:0;color:#25211f;font-family:Georgia,'Times New Roman',serif;font-size:38px;line-height:44px;font-weight:normal">Seu ritmo, seu momento</h1>
    </td></tr>
    <tr><td style="padding:0;background-color:#f7f3ef"><a href="${collectionUrl}?utm_source=email&amp;utm_medium=campaign&amp;utm_campaign=mare_maria_editorial&amp;utm_content=hero" target="_blank"><img src="${productImages.top}" width="600" alt="Moda fitness Maré Maria" style="display:block;width:100%;max-width:600px;height:auto"></a></td></tr>
    <tr><td class="mobile-pad" align="center" style="padding:27px 58px 12px;background-color:#ffffff">
      <p style="margin:0;color:#514a46;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:25px">Peças que unem conforto, confiança e liberdade para você viver cada movimento do seu jeito.</p>
    </td></tr>
    <tr><td align="center" style="padding:12px 24px 34px;background-color:#ffffff">${button('Descubra a coleção')}</td></tr>`),
  },
  vitrine: {
    key: 'vitrine',
    name: 'Maré Maria — Vitrine',
    description: 'Uma vitrine simples para apresentar fotografias e levar direto à loja.',
    subject: 'Escolhas para acompanhar seu movimento',
    body: emailShell(`<tr><td class="mobile-pad" align="center" style="padding:28px 36px 18px;background-color:#ffffff">
      <p style="margin:0 0 10px;color:#8d6a61;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;letter-spacing:2px;text-transform:uppercase">Vitrine Maré Maria</p>
      <h1 class="mobile-title" style="margin:0;color:#25211f;font-family:Georgia,'Times New Roman',serif;font-size:32px;line-height:39px;font-weight:normal">Encontre seu próximo favorito</h1>
    </td></tr>
    <tr><td style="padding:0 18px 18px;background-color:#ffffff"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      ${productCard('Top fitness', productImages.top)}${productCard('Short fitness', productImages.short)}${productCard('Legging fitness', productImages.legging)}
    </tr></table></td></tr>
    <tr><td class="mobile-pad" align="center" style="padding:0 42px 20px;background-color:#ffffff"><p style="margin:0;color:#625b57;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:23px">Conforto e estilo para estar com você antes, durante e depois do treino.</p></td></tr>
    <tr><td align="center" style="padding:0 24px 34px;background-color:#ffffff">${button('Ver moda fitness')}</td></tr>`),
  },
  ofertas: {
    key: 'ofertas',
    name: 'Maré Maria — Ofertas',
    description: 'Destaque para uma condição promocional que pode ser atualizada em cada campanha.',
    subject: 'Uma novidade especial para você | Maré Maria',
    body: emailShell(`<tr><td class="mobile-pad" align="center" style="padding:30px 42px 18px;background-color:#f7f3ef">
      <p style="margin:0 0 11px;color:#8d6a61;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;letter-spacing:2px;text-transform:uppercase">Uma seleção especial</p>
      <h1 class="mobile-title" style="margin:0;color:#25211f;font-family:Georgia,'Times New Roman',serif;font-size:36px;line-height:42px;font-weight:normal">Um motivo a mais para se cuidar</h1>
    </td></tr>
    <tr><td style="padding:0;background-color:#f7f3ef"><a href="${collectionUrl}?utm_source=email&amp;utm_medium=campaign&amp;utm_campaign=mare_maria_ofertas&amp;utm_content=hero" target="_blank"><img src="${productImages.short}" width="600" alt="Seleção de moda fitness Maré Maria" style="display:block;width:100%;max-width:600px;height:auto"></a></td></tr>
    <tr><td class="mobile-pad" align="center" style="padding:24px 48px 10px;background-color:#ffffff">
      <h2 style="margin:0 0 10px;color:#25211f;font-family:Georgia,'Times New Roman',serif;font-size:24px;line-height:30px;font-weight:normal">Seu próximo look começa aqui</h2>
      <p style="margin:0;color:#625b57;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:23px">Atualize este espaço com a condição da campanha, o cupom e o período válido antes de enviar.</p>
    </td></tr>
    <tr><td align="center" style="padding:17px 24px 34px;background-color:#ffffff">${button('Ver seleção especial')}</td></tr>`),
  },
  'mais-vendidos': {
    key: 'mais-vendidos',
    name: 'Maré Maria — Mais vendidos',
    description: 'Uma seleção de produtos populares com fotografias e chamada para comprar.',
    subject: 'Os queridinhos da Maré Maria',
    body: emailShell(`<tr><td class="mobile-pad" align="center" style="padding:29px 36px 18px;background-color:#ffffff">
      <p style="margin:0 0 10px;color:#8d6a61;font-family:Arial,Helvetica,sans-serif;font-size:11px;line-height:16px;letter-spacing:2px;text-transform:uppercase">Favoritos de vocês</p>
      <h1 class="mobile-title" style="margin:0;color:#25211f;font-family:Georgia,'Times New Roman',serif;font-size:34px;line-height:41px;font-weight:normal">Os mais amados</h1>
    </td></tr>
    <tr><td class="mobile-pad" align="center" style="padding:0 30px 12px;background-color:#ffffff"><p style="margin:0;color:#625b57;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:23px">Peças que já conquistaram espaço na rotina das nossas Marias.</p></td></tr>
    <tr><td style="padding:8px 18px 16px;background-color:#ffffff"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      ${productCard('Top Fitness Frente Única Nala Preto', productImages.bestSellerTop, `${storeUrl}/collections/best-sellers`)}
      ${productCard('Short Fitness Classic Preto', productImages.bestSellerShort, `${storeUrl}/collections/best-sellers`)}
      ${productCard('Calça Fitness Classic Duo Super Black com Off White', productImages.bestSellerLegging, `${storeUrl}/collections/best-sellers`)}
    </tr></table></td></tr>
    <tr><td align="center" style="padding:0 24px 34px;background-color:#ffffff">${button('Conheça os mais vendidos', `${storeUrl}/collections/best-sellers`)}</td></tr>`),
  },
};

export const mareMariaStarterTemplates = Object.values(templates);

export function getMareMariaStarterTemplate(key: string | string[] | undefined): MareMariaStarterTemplate | undefined {
  if (typeof key !== 'string') return undefined;
  return templates[key as MareMariaTemplateKey];
}
