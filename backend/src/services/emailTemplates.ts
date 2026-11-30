export interface TemplateEmailRenderizado {
  assunto: string;
  html: string;
  texto: string;
}

interface LayoutEmailOpcoes {
  preheader: string;
  selo: string;
  titulo: string;
  saudacao: string;
  paragrafos: string[];
  login?: string | null;
  validadeTexto: string;
  ctaTexto: string;
  ctaUrl: string;
  avisoSeguranca: string;
  logoSrc?: string | null;
}

function escaparHtml(valor: string): string {
  return valor
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderizarLayoutIkigai(opcoes: LayoutEmailOpcoes): string {
  const preheader = escaparHtml(opcoes.preheader);
  const selo = escaparHtml(opcoes.selo);
  const titulo = escaparHtml(opcoes.titulo);
  const saudacao = escaparHtml(opcoes.saudacao);
  const ctaTexto = escaparHtml(opcoes.ctaTexto);
  const ctaUrl = escaparHtml(opcoes.ctaUrl);
  const validadeTexto = escaparHtml(opcoes.validadeTexto);
  const avisoSeguranca = escaparHtml(opcoes.avisoSeguranca);
  const loginSeguro = opcoes.login ? escaparHtml(opcoes.login) : null;
  const logoSrc = opcoes.logoSrc ? escaparHtml(opcoes.logoSrc) : null;

  const blocoLogo = logoSrc
    ? `<img src="${logoSrc}" alt="Clínica Ikigai" width="44" height="44" style="display:block;width:44px;height:44px;border-radius:12px;object-fit:cover;border:1px solid rgba(191,161,95,0.45);background-color:#262B6B;" />`
    : `<div style="width:44px;height:44px;border-radius:12px;background-color:#262B6B;border:1px solid #BFA15F;color:#EFE6D2;font-family:'Figtree','Inter',Arial,sans-serif;font-size:18px;font-weight:700;line-height:44px;text-align:center;">IK</div>`;

  const paragrafosHtml = opcoes.paragrafos
    .map(
      p =>
        `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#374151;font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">${escaparHtml(p)}</p>`
    )
    .join('');

  const blocoResumo = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 24px 0;background-color:#F5F6FA;border:1px solid #E5E7EB;border-left:4px solid #BFA15F;border-radius:12px;">
      <tr>
        <td style="padding:14px 18px;font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
          ${
            loginSeguro
              ? `<p style="margin:0 0 6px 0;font-size:13px;color:#6B7280;">Usuário de acesso:<br/><strong style="font-family:Consolas,'Courier New',monospace;font-size:15px;color:#262B6B;letter-spacing:0.2px;">${loginSeguro}</strong></p>`
              : ''
          }
          <p style="margin:0;font-size:13px;color:#6B7280;">Validade do link: <strong style="color:#181924;">${validadeTexto}</strong></p>
        </td>
      </tr>
    </table>`;

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${titulo} — Clínica Ikigai</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F6FA;-webkit-font-smoothing:antialiased;color:#181924;">
  <!-- Preheader invisível para resumo na caixa de entrada -->
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#F5F6FA;">
    ${preheader}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#F5F6FA;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#FFFFFF;border-radius:16px;border:1px solid #E5E7EB;overflow:hidden;box-shadow:0 8px 30px rgba(24,25,36,0.06);">
          <!-- Faixa dourada institucional -->
          <tr>
            <td style="height:4px;background-color:#BFA15F;font-size:0;line-height:0;">&nbsp;</td>
          </tr>

          <!-- Cabeçalho escuro alinhado à TelaLogin -->
          <tr>
            <td style="background-color:#181924;padding:22px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="56" valign="middle" style="padding-right:14px;">
                    ${blocoLogo}
                  </td>
                  <td valign="middle">
                    <div style="font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:19px;font-weight:700;color:#FFFFFF;line-height:1.2;letter-spacing:-0.2px;">
                      Clínica Ikigai
                    </div>
                    <div style="font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:12px;color:#D1D5DB;margin-top:3px;">
                      Sistema de Gestão da Clínica
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Corpo principal -->
          <tr>
            <td style="padding:30px 28px 26px 28px;font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              <!-- Selo de categoria -->
              <div style="display:inline-block;padding:5px 12px;border-radius:9999px;background-color:#EFE6D2;border:1px solid rgba(191,161,95,0.45);color:#1E2255;font-size:11px;font-weight:700;letter-spacing:0.4px;text-transform:uppercase;margin-bottom:16px;">
                ${selo}
              </div>

              <h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;font-weight:700;color:#181924;letter-spacing:-0.3px;">
                ${titulo}
              </h1>

              <p style="margin:0 0 14px 0;font-size:15px;line-height:1.65;color:#181924;font-weight:600;">
                ${saudacao}
              </p>

              ${paragrafosHtml}
              ${blocoResumo}

              <!-- Botão CTA compatível com Gmail, Outlook e Apple Mail -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 24px 0;">
                <tr>
                  <td align="center">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td align="center" bgcolor="#262B6B" style="border-radius:12px;background-color:#262B6B;">
                          <a href="${ctaUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:14px 28px;font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:12px;border:1px solid #1E2255;">
                            ${ctaTexto}
                          </a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Link copiável de contingência -->
              <div style="padding:14px 16px;background-color:#F9FAFB;border:1px solid #E5E7EB;border-radius:10px;margin-bottom:20px;">
                <p style="margin:0 0 6px 0;font-size:12px;font-weight:600;color:#6B7280;">
                  Se o botão não abrir automaticamente, copie e cole o endereço abaixo no navegador:
                </p>
                <p style="margin:0;font-size:12px;line-height:1.5;word-break:break-all;font-family:Consolas,'Courier New',monospace;color:#262B6B;">
                  <a href="${ctaUrl}" target="_blank" rel="noopener noreferrer" style="color:#262B6B;text-decoration:underline;">${ctaUrl}</a>
                </p>
              </div>

              <!-- Aviso de segurança -->
              <p style="margin:0;font-size:12px;line-height:1.6;color:#6B7280;">
                ${avisoSeguranca}
              </p>
            </td>
          </tr>

          <!-- Rodapé -->
          <tr>
            <td style="background-color:#F5F6FA;border-top:1px solid #E5E7EB;padding:16px 28px;text-align:center;font-family:'Figtree','Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              <p style="margin:0 0 4px 0;font-size:12px;font-weight:600;color:#262B6B;">
                Clínica Ikigai
              </p>
              <p style="margin:0;font-size:11px;color:#6B7280;">
                Esta é uma mensagem automática de segurança. Não responda a este e-mail.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function gerarTemplateConvite(params: {
  nome: string;
  login?: string | null;
  link: string;
  expiraEmHoras: number;
  logoSrc?: string | null;
}): TemplateEmailRenderizado {
  const validade = params.expiraEmHoras === 1 ? '1 hora' : `${params.expiraEmHoras} horas`;
  const assunto = 'Clínica Ikigai — Confirme seu e-mail e crie sua senha de acesso';
  const html = renderizarLayoutIkigai({
    preheader: 'Confirme seu e-mail e crie sua senha pessoal para acessar o sistema da Clínica Ikigai.',
    selo: 'Convite de Acesso',
    titulo: 'Bem-vindo(a) à Clínica Ikigai',
    saudacao: `Olá, ${params.nome}!`,
    paragrafos: [
      'A administração da Clínica Ikigai criou a sua conta no sistema de gestão.',
      'Para confirmar que este endereço de e-mail é seu e definir uma senha pessoal segura, clique no botão abaixo:',
    ],
    login: params.login,
    validadeTexto: `${validade} (uso único)`,
    ctaTexto: 'Confirmar e-mail e criar senha',
    ctaUrl: params.link,
    avisoSeguranca:
      'Por segurança, nenhuma senha temporária foi criada. Este link é pessoal, de uso único e expira automaticamente. Se você não esperava este convite, ignore esta mensagem.',
    logoSrc: params.logoSrc,
  });

  const texto = [
    'CLÍNICA IKIGAI — Sistema de Gestão da Clínica',
    '',
    `Olá, ${params.nome}!`,
    '',
    'A administração da Clínica Ikigai criou a sua conta no sistema de gestão.',
    'Para confirmar seu e-mail e definir sua senha pessoal, acesse o link abaixo:',
    '',
    params.link,
    '',
    params.login ? `Usuário de acesso: ${params.login}` : '',
    `Validade do link: ${validade} (uso único)`,
    '',
    'Se você não esperava este convite, pode ignorar esta mensagem com segurança.',
  ]
    .filter(Boolean)
    .join('\n');

  return { assunto, html, texto };
}

export function gerarTemplateRedefinicaoSenha(params: {
  nome: string;
  login?: string | null;
  link: string;
  expiraEmMinutos: number;
  iniciadoPorAdmin?: boolean;
  logoSrc?: string | null;
}): TemplateEmailRenderizado {
  const validade =
    params.expiraEmMinutos % 60 === 0
      ? params.expiraEmMinutos === 60
        ? '1 hora'
        : `${params.expiraEmMinutos / 60} horas`
      : `${params.expiraEmMinutos} minutos`;

  const assunto = 'Clínica Ikigai — Redefinição de senha';
  const origemTexto = params.iniciadoPorAdmin
    ? 'A administração da Clínica Ikigai solicitou a redefinição da senha da sua conta e encerrou as sessões anteriores por segurança.'
    : 'Recebemos uma solicitação para redefinir a senha da sua conta na Clínica Ikigai.';

  const html = renderizarLayoutIkigai({
    preheader: 'Use este link seguro para definir uma nova senha na Clínica Ikigai.',
    selo: 'Segurança da Conta',
    titulo: 'Redefinição de senha',
    saudacao: `Olá, ${params.nome}!`,
    paragrafos: [
      origemTexto,
      'Clique no botão abaixo para escolher uma nova senha pessoal:',
    ],
    login: params.login,
    validadeTexto: `${validade} (uso único)`,
    ctaTexto: 'Criar nova senha',
    ctaUrl: params.link,
    avisoSeguranca:
      'Este link é pessoal, de uso único e expira automaticamente. Se você não solicitou esta redefinição, ignore este e-mail — sua conta permanece protegida.',
    logoSrc: params.logoSrc,
  });

  const texto = [
    'CLÍNICA IKIGAI — Redefinição de Senha',
    '',
    `Olá, ${params.nome}!`,
    '',
    origemTexto,
    'Acesse o link abaixo para definir uma nova senha pessoal:',
    '',
    params.link,
    '',
    params.login ? `Usuário de acesso: ${params.login}` : '',
    `Validade do link: ${validade} (uso único)`,
    '',
    'Se você não solicitou esta redefinição, ignore este e-mail.',
  ]
    .filter(Boolean)
    .join('\n');

  return { assunto, html, texto };
}

export function gerarTemplateConfirmacaoNovoEmail(params: {
  nome: string;
  login?: string | null;
  link: string;
  expiraEmHoras: number;
  logoSrc?: string | null;
}): TemplateEmailRenderizado {
  const validade = params.expiraEmHoras === 1 ? '1 hora' : `${params.expiraEmHoras} horas`;
  const assunto = 'Clínica Ikigai — Confirme seu novo endereço de e-mail';
  const html = renderizarLayoutIkigai({
    preheader: 'Confirme seu novo endereço de e-mail para liberar o acesso à Clínica Ikigai.',
    selo: 'Confirmação de E-mail',
    titulo: 'Confirme seu novo e-mail',
    saudacao: `Olá, ${params.nome}!`,
    paragrafos: [
      'O endereço de e-mail associado à sua conta na Clínica Ikigai foi atualizado pela administração.',
      'Para confirmar que este novo endereço existe e pertence a você, clique no botão abaixo e reative seu acesso:',
    ],
    login: params.login,
    validadeTexto: `${validade} (uso único)`,
    ctaTexto: 'Confirmar novo e-mail',
    ctaUrl: params.link,
    avisoSeguranca:
      'Enquanto este novo endereço não for confirmado, o acesso à conta permanece suspenso por segurança. Caso não reconheça esta alteração, entre em contato com a administração.',
    logoSrc: params.logoSrc,
  });

  const texto = [
    'CLÍNICA IKIGAI — Confirmação de Novo E-mail',
    '',
    `Olá, ${params.nome}!`,
    '',
    'O e-mail da sua conta na Clínica Ikigai foi atualizado pela administração.',
    'Confirme este novo endereço acessando o link abaixo:',
    '',
    params.link,
    '',
    params.login ? `Usuário de acesso: ${params.login}` : '',
    `Validade do link: ${validade} (uso único)`,
    '',
    'Caso não reconheça esta alteração, entre em contato com a administração da clínica.',
  ]
    .filter(Boolean)
    .join('\n');

  return { assunto, html, texto };
}
