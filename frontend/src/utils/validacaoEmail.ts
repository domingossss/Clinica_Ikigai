const MAX_EMAIL_LENGTH = 150;
const MAX_LOCAL_LENGTH = 64;
const MAX_DOMAIN_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;

const REGEX_LOCAL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;
const REGEX_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const REGEX_TLD = /^(?:[a-z]{2,24}|xn--[a-z0-9-]{2,59})$/i;
const REGEX_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const TLDS_RESERVADOS = new Set(['test', 'example', 'invalid', 'localhost', 'local', 'internal', 'lan']);
const DOMINIOS_RESERVADOS = new Set(['example.com', 'example.net', 'example.org', 'example.edu', 'localhost', 'localhost.localdomain']);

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

const CORRECOES_DOMINIO: Record<string, string> = {
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'gmail.con': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.com.br': 'gmail.com',
  'hotmal.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'hotamil.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com',
  'hotmali.com': 'hotmail.com',
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'outloook.com': 'outlook.com',
  'outlook.con': 'outlook.com',
  'yaho.com': 'yahoo.com',
  'yaho.com.br': 'yahoo.com.br',
  'yahoo.con': 'yahoo.com',
  'yahoo.con.br': 'yahoo.com.br',
  'iclod.com': 'icloud.com',
  'icloud.con': 'icloud.com',
  'live.con': 'live.com',
  'uol.con.br': 'uol.com.br',
  'bol.con.br': 'bol.com.br',
  'terra.con.br': 'terra.com.br',
  'protonmal.com': 'protonmail.com',
};

export interface ResultadoValidacaoEmailFrontend {
  valido: boolean;
  emailNormalizado: string;
  erro?: string;
  sugestao?: string;
}

export interface RequisitoEmailItem {
  texto: string;
  atendido: boolean;
}

export function avaliarRequisitosEmail(
  emailRaw: string,
  erroServidor?: string | null
): {
  valido: boolean;
  emailNormalizado: string;
  erro?: string;
  sugestao?: string;
  itens: RequisitoEmailItem[];
} {
  const email = emailRaw.trim().toLowerCase();
  const res = validarEmailFrontend(email);
  const partes = email.split('@');
  const local = partes.length === 2 ? partes[0] : '';
  const dominio = partes.length === 2 ? partes[1] : '';
  const labels = dominio ? dominio.split('.') : [];
  const tld = labels.length >= 2 ? labels[labels.length - 1] : '';

  const semEspacosOk = email.length > 0 && !/\s/.test(email) && email.length <= MAX_EMAIL_LENGTH;
  const formatoBasicoOk =
    partes.length === 2 &&
    Boolean(local) &&
    local.length <= MAX_LOCAL_LENGTH &&
    !local.startsWith('.') &&
    !local.endsWith('.') &&
    !local.includes('..') &&
    REGEX_LOCAL.test(local);
  const dominioExtensaoOk =
    Boolean(dominio) &&
    dominio.length <= MAX_DOMAIN_LENGTH &&
    !dominio.startsWith('.') &&
    !dominio.endsWith('.') &&
    !dominio.includes('..') &&
    !REGEX_IPV4.test(dominio) &&
    labels.length >= 2 &&
    labels.every(l => Boolean(l) && l.length <= MAX_LABEL_LENGTH && REGEX_LABEL.test(l)) &&
    REGEX_TLD.test(tld);
  const raiz = labels.slice(-2).join('.');
  const realNaoDescartavelOk =
    dominioExtensaoOk &&
    !DOMINIOS_RESERVADOS.has(dominio) &&
    !TLDS_RESERVADOS.has(tld) &&
    !DOMINIOS_DESCARTAVEIS.has(dominio) &&
    !DOMINIOS_DESCARTAVEIS.has(raiz);
  const erroDnsServidor = Boolean(
    erroServidor && /dom[ií]nio|mx|receber mensagens|recusou|inexistente/i.test(erroServidor)
  );

  const itens: RequisitoEmailItem[] = [
    {
      texto: 'Informar endereço completo no formato nome@dominio.com (sem espaços)',
      atendido: semEspacosOk && formatoBasicoOk,
    },
    {
      texto: 'Conter domínio válido com extensão real (ex.: .com, .com.br, .org)',
      atendido: dominioExtensaoOk,
    },
    {
      texto: 'Não usar e-mail temporário/descartável nem domínio fictício de teste',
      atendido: realNaoDescartavelOk,
    },
    {
      texto: 'Domínio real existente e habilitado para receber e-mails (verificação DNS/MX)',
      atendido: res.valido && !erroDnsServidor,
    },
  ];

  return {
    ...res,
    itens,
  };
}

export function sugerirCorrecaoEmail(emailRaw: string): string | undefined {
  const email = emailRaw.trim().toLowerCase();
  const partes = email.split('@');
  if (partes.length !== 2) return undefined;
  const [local, dominio] = partes;
  if (!local || !dominio) return undefined;
  const corrigido = CORRECOES_DOMINIO[dominio];
  return corrigido ? `${local}@${corrigido}` : undefined;
}

export function validarEmailFrontend(emailRaw: string): ResultadoValidacaoEmailFrontend {
  const email = emailRaw.trim().toLowerCase();
  if (!email) {
    return { valido: false, emailNormalizado: '', erro: 'Informe um endereço de e-mail.' };
  }
  if (email.length > MAX_EMAIL_LENGTH) {
    return {
      valido: false,
      emailNormalizado: email,
      erro: `O e-mail deve ter no máximo ${MAX_EMAIL_LENGTH} caracteres.`,
    };
  }
  if (/\s/.test(email)) {
    return { valido: false, emailNormalizado: email, erro: 'O e-mail não pode conter espaços.' };
  }

  const partes = email.split('@');
  if (partes.length !== 2) {
    return {
      valido: false,
      emailNormalizado: email,
      erro: 'Digite um e-mail completo no formato nome@dominio.com.',
    };
  }

  const [local, dominio] = partes;
  if (
    !local ||
    local.length > MAX_LOCAL_LENGTH ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !REGEX_LOCAL.test(local)
  ) {
    return { valido: false, emailNormalizado: email, erro: 'A parte anterior ao "@" é inválida.' };
  }

  if (
    !dominio ||
    dominio.length > MAX_DOMAIN_LENGTH ||
    dominio.startsWith('.') ||
    dominio.endsWith('.') ||
    dominio.includes('..') ||
    REGEX_IPV4.test(dominio)
  ) {
    return {
      valido: false,
      emailNormalizado: email,
      erro: 'Informe um domínio válido (ex.: @gmail.com ou @clinicaikigai.com.br).',
    };
  }

  const labels = dominio.split('.');
  if (labels.length < 2) {
    return {
      valido: false,
      emailNormalizado: email,
      erro: 'Informe um domínio completo com extensão (ex.: .com, .com.br).',
    };
  }

  for (const label of labels) {
    if (!label || label.length > MAX_LABEL_LENGTH || !REGEX_LABEL.test(label)) {
      return { valido: false, emailNormalizado: email, erro: 'O domínio do e-mail possui formato inválido.' };
    }
  }

  const tld = labels[labels.length - 1];
  if (!REGEX_TLD.test(tld)) {
    return { valido: false, emailNormalizado: email, erro: 'A extensão do domínio do e-mail é inválida.' };
  }

  if (DOMINIOS_RESERVADOS.has(dominio) || TLDS_RESERVADOS.has(tld)) {
    return {
      valido: false,
      emailNormalizado: email,
      erro: 'Informe um e-mail real e ativo. Domínios de teste ou locais não são aceitos.',
    };
  }

  const raiz = labels.slice(-2).join('.');
  if (DOMINIOS_DESCARTAVEIS.has(dominio) || DOMINIOS_DESCARTAVEIS.has(raiz)) {
    return {
      valido: false,
      emailNormalizado: email,
      erro: 'Endereços de e-mail temporários ou descartáveis não são permitidos.',
    };
  }

  return {
    valido: true,
    emailNormalizado: email,
    sugestao: sugerirCorrecaoEmail(email),
  };
}
