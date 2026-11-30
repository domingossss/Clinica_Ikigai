import type { MxRecord } from 'node:dns';
import { resolveMx } from 'node:dns/promises';
import { domainToASCII } from 'node:url';

export interface OpcoesSintaxeEmail {
  permitirDominiosTeste?: boolean;
  bloquearDescartaveis?: boolean;
}

export interface ResultadoValidacaoSintaxe {
  valido: boolean;
  email?: string;
  local?: string;
  dominio?: string;
  codigo?:
    | 'OBRIGATORIO'
    | 'TAMANHO_EXCEDIDO'
    | 'FORMATO_INVALIDO'
    | 'DOMINIO_INVALIDO'
    | 'DOMINIO_RESERVADO'
    | 'DOMINIO_DESCARTAVEL';
  motivo?: string;
}

export interface ResultadoValidacaoDns {
  valido: boolean;
  codigo:
    | 'MX_VALIDO'
    | 'DOMINIO_INEXISTENTE'
    | 'DOMINIO_SEM_MX'
    | 'DOMINIO_SEM_EMAIL'
    | 'DNS_INDISPONIVEL_IGNORADO'
    | 'DNS_TIMEOUT';
  motivo?: string;
  avisoDns?: boolean;
}

export type DnsMxResolver = (dominio: string) => Promise<MxRecord[]>;

export interface OpcoesValidacaoEmailReal extends OpcoesSintaxeEmail {
  verificarDns?: boolean;
  timeoutDnsMs?: number;
  falharEmTimeoutDns?: boolean;
  resolverMx?: DnsMxResolver;
  ignorarCacheDns?: boolean;
}

export interface ResultadoValidacaoEmailReal {
  valido: boolean;
  email?: string;
  dominio?: string;
  codigo?: string;
  motivo?: string;
  avisoDns?: boolean;
}

const MAX_EMAIL_LENGTH = 150;
const MAX_LOCAL_LENGTH = 64;
const MAX_DOMAIN_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

const REGEX_LOCAL_RFC = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;
const REGEX_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const REGEX_TLD = /^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/i;
const REGEX_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const DOMINIOS_RESERVADOS_EXATOS = new Set([
  'example.com',
  'example.net',
  'example.org',
  'example.edu',
  'localhost',
  'localhost.localdomain',
]);

const TLDS_RESERVADOS = new Set(['test', 'example', 'invalid', 'localhost', 'local', 'internal', 'lan']);

const DOMINIOS_DESCARTAVEIS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  'burnermail.io',
  'dispostable.com',
  'dropmail.me',
  'emailondeck.com',
  'fakeinbox.com',
  'getairmail.com',
  'getnada.com',
  'grr.la',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'inboxkitten.com',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mintemail.com',
  'mohmal.com',
  'mytemp.email',
  'nada.email',
  'pokemail.net',
  'sharklasers.com',
  'spam4.me',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempmail.com',
  'tempmail.net',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.me',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

interface EntradaCacheDns {
  resultado: ResultadoValidacaoDns;
  expiraEm: number;
}

const CACHE_DNS_TTL_VALIDO_MS = 10 * 60_000;
const CACHE_DNS_TTL_INVALIDO_MS = 2 * 60_000;
const CACHE_DNS_MAX_ENTRADAS = 1000;
const cacheDns = new Map<string, EntradaCacheDns>();

export function limparCacheDnsEmail(): void {
  cacheDns.clear();
}

export function normalizarEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function isDominioReservado(dominio: string): boolean {
  if (DOMINIOS_RESERVADOS_EXATOS.has(dominio)) return true;
  const partes = dominio.split('.');
  const tld = partes[partes.length - 1] || '';
  return TLDS_RESERVADOS.has(tld);
}

function isDominioDescartavel(dominio: string): boolean {
  if (DOMINIOS_DESCARTAVEIS.has(dominio)) return true;
  const partes = dominio.split('.');
  if (partes.length > 2) {
    const raiz = partes.slice(-2).join('.');
    if (DOMINIOS_DESCARTAVEIS.has(raiz)) return true;
  }
  return false;
}

/**
 * Camada 1: Validação sintática estrita (RFC 5321/5322 prático), bloqueio de domínios
 * reservados (em produção) e bloqueio de provedores descartáveis/temporários.
 */
export function validarSintaxeEmail(
  emailRaw: unknown,
  opcoes: OpcoesSintaxeEmail = {}
): ResultadoValidacaoSintaxe {
  const email = normalizarEmail(emailRaw);
  if (!email) {
    return { valido: false, codigo: 'OBRIGATORIO', motivo: 'Informe um endereço de e-mail.' };
  }
  if (email.length > MAX_EMAIL_LENGTH) {
    return {
      valido: false,
      codigo: 'TAMANHO_EXCEDIDO',
      motivo: `O e-mail deve ter no máximo ${MAX_EMAIL_LENGTH} caracteres.`,
    };
  }
  // eslint-disable-next-line no-control-regex -- bloqueio intencional de caracteres de controle em e-mails
  if (/[\s\u0000-\u001F\u007F]/.test(email)) {
    return { valido: false, codigo: 'FORMATO_INVALIDO', motivo: 'O e-mail não pode conter espaços ou caracteres inválidos.' };
  }

  const partesArroba = email.split('@');
  if (partesArroba.length !== 2) {
    return { valido: false, codigo: 'FORMATO_INVALIDO', motivo: 'Informe um e-mail completo no formato nome@dominio.com.' };
  }

  const [local, dominioOriginal] = partesArroba;
  if (
    !local ||
    local.length > MAX_LOCAL_LENGTH ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !REGEX_LOCAL_RFC.test(local)
  ) {
    return { valido: false, codigo: 'FORMATO_INVALIDO', motivo: 'A parte anterior ao "@" do e-mail é inválida.' };
  }

  if (!dominioOriginal || dominioOriginal.startsWith('[') || dominioOriginal.endsWith(']')) {
    return { valido: false, codigo: 'DOMINIO_INVALIDO', motivo: 'O domínio do e-mail é inválido.' };
  }

  const dominioAscii = domainToASCII(dominioOriginal).toLowerCase();
  if (
    !dominioAscii ||
    dominioAscii.length > MAX_DOMAIN_LENGTH ||
    dominioAscii.startsWith('.') ||
    dominioAscii.endsWith('.') ||
    dominioAscii.includes('..') ||
    REGEX_IPV4.test(dominioAscii)
  ) {
    return { valido: false, codigo: 'DOMINIO_INVALIDO', motivo: 'Informe um domínio de e-mail válido (ex.: @gmail.com ou @clinicaikigai.com.br).' };
  }

  const labels = dominioAscii.split('.');
  if (labels.length < 2) {
    return { valido: false, codigo: 'DOMINIO_INVALIDO', motivo: 'Informe um domínio completo com extensão (ex.: .com, .com.br).' };
  }

  for (const label of labels) {
    if (!label || label.length > MAX_LABEL_LENGTH || !REGEX_LABEL.test(label)) {
      return { valido: false, codigo: 'DOMINIO_INVALIDO', motivo: 'O domínio do e-mail contém formato inválido.' };
    }
  }

  const tld = labels[labels.length - 1];
  if (!REGEX_TLD.test(tld)) {
    return { valido: false, codigo: 'DOMINIO_INVALIDO', motivo: 'A extensão do domínio do e-mail é inválida.' };
  }

  const permitirDominiosTeste = opcoes.permitirDominiosTeste ?? process.env.NODE_ENV === 'test';
  if (!permitirDominiosTeste && isDominioReservado(dominioAscii)) {
    return {
      valido: false,
      codigo: 'DOMINIO_RESERVADO',
      motivo: 'Informe um e-mail real e ativo. Domínios de teste ou locais não são aceitos.',
    };
  }

  const bloquearDescartaveis =
    opcoes.bloquearDescartaveis ?? process.env.EMAIL_BLOQUEAR_DESCARTAVEIS !== 'false';
  if (bloquearDescartaveis && isDominioDescartavel(dominioAscii)) {
    return {
      valido: false,
      codigo: 'DOMINIO_DESCARTAVEL',
      motivo: 'Endereços de e-mail temporários ou descartáveis não são permitidos.',
    };
  }

  return {
    valido: true,
    email: `${local}@${dominioAscii}`,
    local,
    dominio: dominioAscii,
  };
}

function consultarCacheDns(dominio: string): ResultadoValidacaoDns | null {
  const entrada = cacheDns.get(dominio);
  if (!entrada) return null;
  if (entrada.expiraEm <= Date.now()) {
    cacheDns.delete(dominio);
    return null;
  }
  return entrada.resultado;
}

function gravarCacheDns(dominio: string, resultado: ResultadoValidacaoDns): void {
  if (resultado.avisoDns || resultado.codigo === 'DNS_TIMEOUT') return;
  if (cacheDns.size >= CACHE_DNS_MAX_ENTRADAS) {
    const agora = Date.now();
    for (const [k, v] of cacheDns.entries()) {
      if (v.expiraEm <= agora) cacheDns.delete(k);
    }
    if (cacheDns.size >= CACHE_DNS_MAX_ENTRADAS) {
      const primeira = cacheDns.keys().next().value;
      if (primeira) cacheDns.delete(primeira);
    }
  }
  const ttl = resultado.valido ? CACHE_DNS_TTL_VALIDO_MS : CACHE_DNS_TTL_INVALIDO_MS;
  cacheDns.set(dominio, { resultado, expiraEm: Date.now() + ttl });
}

function resolverMxComTimeout(
  dominio: string,
  timeoutMs: number,
  resolver: DnsMxResolver
): Promise<MxRecord[]> {
  return new Promise<MxRecord[]>((resolve, reject) => {
    let concluido = false;
    const timer = setTimeout(() => {
      if (concluido) return;
      concluido = true;
      const erro = new Error('Tempo limite excedido na consulta DNS MX.') as NodeJS.ErrnoException;
      erro.code = 'ETIMEOUT';
      reject(erro);
    }, timeoutMs);
    timer.unref();

    resolver(dominio).then(
      registros => {
        if (concluido) return;
        concluido = true;
        clearTimeout(timer);
        resolve(registros);
      },
      erro => {
        if (concluido) return;
        concluido = true;
        clearTimeout(timer);
        reject(erro);
      }
    );
  });
}

/**
 * Camada 2: Consulta DNS MX para garantir que o domínio existe e aceita e-mails.
 * - Rejeita domínios inexistentes (ENOTFOUND/NXDOMAIN), sem MX (ENODATA) e Null MX (RFC 7505).
 * - Em falha transitória de rede/timeout DNS, aplica fail-open com aviso (pois a Camada 3
 *   exige confirmação real por link antes da ativação da conta), salvo se falharEmTimeout=true.
 */
export async function verificarDominioEmailDns(
  dominio: string,
  opcoes: {
    timeoutMs?: number;
    falharEmTimeout?: boolean;
    resolver?: DnsMxResolver;
    ignorarCache?: boolean;
  } = {}
): Promise<ResultadoValidacaoDns> {
  const dominioLimpo = dominio.trim().toLowerCase();
  const usarCache = !opcoes.ignorarCache && !opcoes.resolver;
  if (usarCache) {
    const emCache = consultarCacheDns(dominioLimpo);
    if (emCache) return emCache;
  }

  const timeoutMs = Math.max(500, Math.min(10_000, opcoes.timeoutMs ?? 3500));
  const resolver = opcoes.resolver ?? resolveMx;

  try {
    const registros = await resolverMxComTimeout(dominioLimpo, timeoutMs, resolver);
    if (!Array.isArray(registros) || registros.length === 0) {
      const resultado: ResultadoValidacaoDns = {
        valido: false,
        codigo: 'DOMINIO_SEM_MX',
        motivo: 'O domínio deste e-mail não possui servidor configurado para receber mensagens.',
      };
      if (usarCache) gravarCacheDns(dominioLimpo, resultado);
      return resultado;
    }

    // RFC 7505 (Null MX): prioridade 0 e exchange vazio ou '.' indica que o domínio NÃO recebe e-mails.
    const possuiNullMx = registros.some(
      r => Number(r.priority) === 0 && (!r.exchange || r.exchange.trim() === '' || r.exchange.trim() === '.')
    );
    if (possuiNullMx) {
      const resultado: ResultadoValidacaoDns = {
        valido: false,
        codigo: 'DOMINIO_SEM_EMAIL',
        motivo: 'O domínio deste e-mail não aceita o recebimento de mensagens.',
      };
      if (usarCache) gravarCacheDns(dominioLimpo, resultado);
      return resultado;
    }

    const possuiMxValido = registros.some(
      r => typeof r.exchange === 'string' && r.exchange.trim() !== '' && r.exchange.trim() !== '.'
    );
    if (!possuiMxValido) {
      const resultado: ResultadoValidacaoDns = {
        valido: false,
        codigo: 'DOMINIO_SEM_MX',
        motivo: 'O domínio deste e-mail não possui servidor de correio válido.',
      };
      if (usarCache) gravarCacheDns(dominioLimpo, resultado);
      return resultado;
    }

    const resultado: ResultadoValidacaoDns = { valido: true, codigo: 'MX_VALIDO' };
    if (usarCache) gravarCacheDns(dominioLimpo, resultado);
    return resultado;
  } catch (erro: unknown) {
    const codigo = String((erro as NodeJS.ErrnoException)?.code || '').toUpperCase();
    if (codigo === 'ENOTFOUND' || codigo === 'NXDOMAIN') {
      const resultado: ResultadoValidacaoDns = {
        valido: false,
        codigo: 'DOMINIO_INEXISTENTE',
        motivo: 'O domínio deste e-mail não existe. Verifique se há erro de digitação.',
      };
      if (usarCache) gravarCacheDns(dominioLimpo, resultado);
      return resultado;
    }
    if (codigo === 'ENODATA' || codigo === 'NODATA') {
      const resultado: ResultadoValidacaoDns = {
        valido: false,
        codigo: 'DOMINIO_SEM_MX',
        motivo: 'O domínio deste e-mail não está configurado para receber mensagens.',
      };
      if (usarCache) gravarCacheDns(dominioLimpo, resultado);
      return resultado;
    }

    // Falhas transitórias de rede/DNS (ETIMEOUT, SERVFAIL, EAI_AGAIN, REFUSED)
    if (opcoes.falharEmTimeout) {
      return {
        valido: false,
        codigo: 'DNS_TIMEOUT',
        motivo: 'Não foi possível validar o domínio do e-mail no momento. Tente novamente em instantes.',
      };
    }

    console.warn('[ValidacaoEmail] Consulta DNS MX indisponível temporariamente; prosseguindo para confirmação por link.', {
      codigo: codigo || 'DNS_ERRO',
    });
    return {
      valido: true,
      codigo: 'DNS_INDISPONIVEL_IGNORADO',
      avisoDns: true,
    };
  }
}

/**
 * Executa a validação completa (Camada 1 + Camada 2 DNS MX).
 */
export async function validarEmailReal(
  raw: unknown,
  opcoes: OpcoesValidacaoEmailReal = {}
): Promise<ResultadoValidacaoEmailReal> {
  const sintaxe = validarSintaxeEmail(raw, opcoes);
  if (!sintaxe.valido || !sintaxe.email || !sintaxe.dominio) {
    return {
      valido: false,
      codigo: sintaxe.codigo,
      motivo: sintaxe.motivo || 'E-mail inválido.',
    };
  }

  const verificarDns =
    opcoes.verificarDns ??
    (process.env.EMAIL_VALIDACAO_DNS !== 'false' && process.env.NODE_ENV !== 'test');

  if (!verificarDns) {
    return { valido: true, email: sintaxe.email, dominio: sintaxe.dominio };
  }

  const dnsRes = await verificarDominioEmailDns(sintaxe.dominio, {
    timeoutMs: opcoes.timeoutDnsMs,
    falharEmTimeout: opcoes.falharEmTimeoutDns,
    resolver: opcoes.resolverMx,
    ignorarCache: opcoes.ignorarCacheDns,
  });

  if (!dnsRes.valido) {
    return {
      valido: false,
      codigo: dnsRes.codigo,
      motivo: dnsRes.motivo || 'Domínio de e-mail inválido.',
    };
  }

  return {
    valido: true,
    email: sintaxe.email,
    dominio: sintaxe.dominio,
    avisoDns: dnsRes.avisoDns,
  };
}
