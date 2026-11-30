import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer, { type Transporter } from 'nodemailer';
import { registrarErro } from '../middleware/security.js';
import {
  gerarTemplateConfirmacaoNovoEmail,
  gerarTemplateConvite,
  gerarTemplateRedefinicaoSenha,
  type TemplateEmailRenderizado,
} from './emailTemplates.js';

export type ModoProvedorEmail = 'smtp' | 'resend' | 'console' | 'memoria';

export interface EmailEnviadoMemoria {
  para: string;
  assunto: string;
  html: string;
  texto: string;
  link: string;
  token: string;
  tipo: 'ATIVACAO_CONTA' | 'REDEFINICAO_SENHA' | 'CONFIRMACAO_EMAIL';
  enviadoEm: string;
}

export class ErroEnvioEmail extends Error {
  constructor(
    message: string,
    public readonly rejeitadoPeloDestino = false,
    public readonly codigoTecnico = 'ERRO_ENVIO_EMAIL'
  ) {
    super(message);
    this.name = 'ErroEnvioEmail';
  }
}

const emailsEmMemoria: EmailEnviadoMemoria[] = [];
const caminhoLogoClinica = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../frontend/public/logo.png'
);

export function obterEmailsEnviadosMemoria(): EmailEnviadoMemoria[] {
  return [...emailsEmMemoria];
}

export function limparEmailsMemoria(): void {
  emailsEmMemoria.length = 0;
}

export function resolverModoProvedorEmail(): ModoProvedorEmail {
  const bruto = (process.env.EMAIL_PROVEDOR || '').trim().toLowerCase();
  if (bruto === 'smtp' || bruto === 'resend' || bruto === 'console' || bruto === 'memoria') {
    return bruto;
  }
  if (process.env.NODE_ENV === 'test') return 'memoria';
  if (process.env.NODE_ENV === 'production') {
    if (process.env.SMTP_HOST?.trim()) return 'smtp';
    if (process.env.RESEND_API_KEY?.trim()) return 'resend';
  }
  return 'console';
}

/**
 * Sempre usa URL configurada no servidor (nunca o header Host/Origin da requisição)
 * para prevenir Host Header Injection em links de ativação e redefinição.
 */
export function obterUrlPublicaApp(): string {
  const explicita = process.env.APP_PUBLIC_URL?.trim();
  if (explicita) {
    let parsed: URL;
    try {
      parsed = new URL(explicita);
    } catch {
      throw new Error('APP_PUBLIC_URL inválida. Configure uma URL completa (ex.: https://sistema.clinicaikigai.com.br).');
    }
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new Error('Em produção, APP_PUBLIC_URL deve utilizar HTTPS.');
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error('Em produção, configure APP_PUBLIC_URL no arquivo .env para gerar links de confirmação por e-mail.');
  }

  const primeiraOrigemCors = (process.env.CORS_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map(item => item.trim())
    .find(Boolean);
  return (primeiraOrigemCors || 'http://localhost:5173').replace(/\/+$/, '');
}

function obterRemetente(): string {
  const remetente = process.env.EMAIL_FROM?.trim();
  if (remetente) return remetente;
  const smtpUser = process.env.SMTP_USER?.trim();
  if (smtpUser && smtpUser.includes('@')) {
    return `Clínica Ikigai <${smtpUser}>`;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Em produção, configure EMAIL_FROM no arquivo .env.');
  }
  return 'Clínica Ikigai <no-reply@clinicaikigai.local>';
}

export function validarConfiguracaoEmail(): void {
  const modo = resolverModoProvedorEmail();
  if (process.env.NODE_ENV !== 'production') return;

  if (modo !== 'smtp' && modo !== 'resend') {
    throw new Error(
      'Em produção, configure EMAIL_PROVEDOR=smtp ou EMAIL_PROVEDOR=resend (modo console/memoria não é permitido).'
    );
  }
  obterUrlPublicaApp();
  obterRemetente();
  if (modo === 'smtp') {
    if (!process.env.SMTP_HOST?.trim() || !process.env.SMTP_USER?.trim() || !process.env.SMTP_PASS) {
      throw new Error('Configure SMTP_HOST, SMTP_USER e SMTP_PASS para enviar e-mails em produção.');
    }
  } else if (modo === 'resend' && !process.env.RESEND_API_KEY?.trim()) {
    throw new Error('Configure RESEND_API_KEY para enviar e-mails via Resend em produção.');
  }
}

function montarLink(caminho: string, token: string): string {
  const base = obterUrlPublicaApp();
  const rota = caminho.startsWith('/') ? caminho : `/${caminho}`;
  return `${base}${rota}#token=${encodeURIComponent(token)}`;
}

let transporteSmtpCache: { chave: string; transporter: Transporter } | null = null;
let transporteSmtpOverrideTeste: Pick<Transporter, 'sendMail'> | null = null;

export function definirTransportadorSmtpTeste(mock: Pick<Transporter, 'sendMail'> | null): void {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('definirTransportadorSmtpTeste só é permitido em NODE_ENV=test.');
  }
  transporteSmtpOverrideTeste = mock;
}

export function fecharTransporteEmail(): void {
  if (transporteSmtpCache) {
    try {
      transporteSmtpCache.transporter.close();
    } catch {
      // ignora erro ao encerrar pool no shutdown
    }
    transporteSmtpCache = null;
  }
}

function obterTransporterSmtp(host: string, port: number, secure: boolean, user: string, pass: string): Pick<Transporter, 'sendMail'> {
  if (transporteSmtpOverrideTeste) return transporteSmtpOverrideTeste;
  const chave = `${host}|${port}|${secure}|${user}|${pass.length}`;
  if (transporteSmtpCache && transporteSmtpCache.chave === chave) {
    return transporteSmtpCache.transporter;
  }
  fecharTransporteEmail();
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS: !secure,
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  transporteSmtpCache = { chave, transporter };
  return transporter;
}

function isRejeicaoPermanenteSmtp(erro: unknown): boolean {
  const e = erro as { responseCode?: number; response?: string; code?: string };
  if (typeof e?.responseCode === 'number' && [550, 551, 553].includes(e.responseCode)) {
    return true;
  }
  if (typeof e?.response === 'string' && /\b(550|551|553)\b/.test(e.response)) {
    return true;
  }
  return false;
}

async function enviarViaSmtp(
  para: string,
  template: TemplateEmailRenderizado,
  usarCidLogo: boolean
): Promise<void> {
  const host = process.env.SMTP_HOST?.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const user = process.env.SMTP_USER?.trim();
  const rawPass = process.env.SMTP_PASS || '';
  // Senhas de app do Google costumam ser copiadas com espaços (ex.: "abcd efgh ijkl mnop").
  const pass = host?.toLowerCase() === 'smtp.gmail.com' ? rawPass.replace(/\s+/g, '') : rawPass;

  if (!transporteSmtpOverrideTeste && (!host || !user || !pass)) {
    throw new ErroEnvioEmail('Configuração SMTP incompleta no servidor.', false, 'SMTP_NAO_CONFIGURADO');
  }

  const transporter = obterTransporterSmtp(host || 'test-smtp', port, secure, user || 'test', pass || 'test');

  const attachments =
    usarCidLogo && fs.existsSync(caminhoLogoClinica)
      ? [
          {
            filename: 'logo.png',
            path: caminhoLogoClinica,
            cid: 'ikigai-logo',
            contentDisposition: 'inline' as const,
          },
        ]
      : [];

  try {
    await transporter.sendMail({
      from: obterRemetente(),
      to: para,
      subject: template.assunto,
      text: template.texto,
      html: template.html,
      attachments,
    });
  } catch (erro: unknown) {
    registrarErro('[Email/SMTP] Falha no envio de e-mail:', erro);
    const rejeitado = isRejeicaoPermanenteSmtp(erro);
    const codigo = String((erro as { code?: string; responseCode?: number })?.code || (erro as { responseCode?: number })?.responseCode || 'SMTP_ERRO');
    throw new ErroEnvioEmail(
      rejeitado
        ? 'O servidor de e-mail recusou o destinatário informado. Verifique se o endereço realmente existe.'
        : 'Não foi possível entregar o e-mail no momento. Você pode reenviar o convite pela lista de usuários.',
      rejeitado,
      codigo
    );
  }
}

async function enviarViaResend(para: string, template: TemplateEmailRenderizado): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new ErroEnvioEmail('RESEND_API_KEY não configurada no servidor.', false, 'RESEND_NAO_CONFIGURADO');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  timer.unref();

  try {
    const resposta = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: obterRemetente(),
        to: [para],
        subject: template.assunto,
        html: template.html,
        text: template.texto,
      }),
      signal: controller.signal,
    });

    if (!resposta.ok) {
      const rejeitado = resposta.status === 422;
      registrarErro('[Email/Resend] Provedor retornou status não-OK:', new Error(`HTTP ${resposta.status}`));
      throw new ErroEnvioEmail(
        rejeitado
          ? 'O provedor recusou o endereço de e-mail informado.'
          : 'Não foi possível enviar o e-mail pelo provedor no momento.',
        rejeitado,
        `RESEND_HTTP_${resposta.status}`
      );
    }
  } catch (erro: unknown) {
    if (erro instanceof ErroEnvioEmail) throw erro;
    registrarErro('[Email/Resend] Falha de conexão com o provedor:', erro);
    throw new ErroEnvioEmail(
      'Falha de conexão com o serviço de e-mail. Tente reenviar em instantes.',
      false,
      'RESEND_REDE'
    );
  } finally {
    clearTimeout(timer);
  }
}

async function despacharEmail(params: {
  para: string;
  tipo: 'ATIVACAO_CONTA' | 'REDEFINICAO_SENHA' | 'CONFIRMACAO_EMAIL';
  link: string;
  token: string;
  construirTemplate: (logoSrc: string | null) => TemplateEmailRenderizado;
}): Promise<{ modo: ModoProvedorEmail }> {
  const modo = resolverModoProvedorEmail();
  const usarCid = modo === 'smtp' && fs.existsSync(caminhoLogoClinica);
  const urlBase = obterUrlPublicaApp();
  const logoSrc = usarCid
    ? 'cid:ikigai-logo'
    : urlBase.startsWith('https://')
      ? `${urlBase}/logo.png`
      : null;

  const template = params.construirTemplate(logoSrc);

  if (modo === 'memoria') {
    if (process.env.NODE_ENV === 'production') {
      throw new ErroEnvioEmail('Modo de e-mail em memória bloqueado em produção.', false, 'MODO_INVALIDO');
    }
    emailsEmMemoria.push({
      para: params.para,
      assunto: template.assunto,
      html: template.html,
      texto: template.texto,
      link: params.link,
      token: params.token,
      tipo: params.tipo,
      enviadoEm: new Date().toISOString(),
    });
    return { modo };
  }

  if (modo === 'console') {
    if (process.env.NODE_ENV === 'production') {
      throw new ErroEnvioEmail('Provedor de e-mail não configurado para produção.', false, 'PROVEDOR_NAO_CONFIGURADO');
    }
    console.log(
      [
        '',
        '==================== [E-MAIL DEV - CLÍNICA IKIGAI] ====================',
        `Para:    ${params.para}`,
        `Assunto: ${template.assunto}`,
        `Link:    ${params.link}`,
        '=======================================================================',
        '',
      ].join('\n')
    );
    return { modo };
  }

  if (modo === 'smtp') {
    await enviarViaSmtp(params.para, template, usarCid);
    return { modo };
  }

  await enviarViaResend(params.para, template);
  return { modo };
}

export async function enviarConviteAtivacao(params: {
  nome: string;
  login?: string | null;
  email: string;
  token: string;
  expiraEmHoras: number;
}): Promise<{ modo: ModoProvedorEmail }> {
  const link = montarLink('/ativar-conta', params.token);
  return despacharEmail({
    para: params.email,
    tipo: 'ATIVACAO_CONTA',
    link,
    token: params.token,
    construirTemplate: logoSrc =>
      gerarTemplateConvite({
        nome: params.nome,
        login: params.login,
        link,
        expiraEmHoras: params.expiraEmHoras,
        logoSrc,
      }),
  });
}

export async function enviarLinkRedefinicaoSenha(params: {
  nome: string;
  login?: string | null;
  email: string;
  token: string;
  expiraEmMinutos: number;
  iniciadoPorAdmin?: boolean;
}): Promise<{ modo: ModoProvedorEmail }> {
  const link = montarLink('/redefinir-senha', params.token);
  return despacharEmail({
    para: params.email,
    tipo: 'REDEFINICAO_SENHA',
    link,
    token: params.token,
    construirTemplate: logoSrc =>
      gerarTemplateRedefinicaoSenha({
        nome: params.nome,
        login: params.login,
        link,
        expiraEmMinutos: params.expiraEmMinutos,
        iniciadoPorAdmin: params.iniciadoPorAdmin,
        logoSrc,
      }),
  });
}

export async function enviarConfirmacaoNovoEmail(params: {
  nome: string;
  login?: string | null;
  email: string;
  token: string;
  expiraEmHoras: number;
}): Promise<{ modo: ModoProvedorEmail }> {
  const link = montarLink('/confirmar-email', params.token);
  return despacharEmail({
    para: params.email,
    tipo: 'CONFIRMACAO_EMAIL',
    link,
    token: params.token,
    construirTemplate: logoSrc =>
      gerarTemplateConfirmacaoNovoEmail({
        nome: params.nome,
        login: params.login,
        link,
        expiraEmHoras: params.expiraEmHoras,
        logoSrc,
      }),
  });
}
