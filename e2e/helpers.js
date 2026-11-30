import { request } from '@playwright/test';

export const SENHA_E2E = 'E2e#Perfil2026Forte';

export const PERFIS_E2E = {
  admin: {
    perfil: 'ADMIN',
    login: process.env.E2E_ADMIN_EMAIL,
    email: process.env.E2E_ADMIN_EMAIL,
    senha: process.env.E2E_ADMIN_PASSWORD,
  },
  recepcao: {
    perfil: 'RECEPCAO', nome: 'Recepção E2E', login: 'recepcao.e2e',
    email: 'recepcao.e2e@example.test', senha: SENHA_E2E,
  },
  profissional: {
    perfil: 'PROFISSIONAL', nome: 'Profissional E2E', login: 'profissional.e2e',
    email: 'profissional.e2e@example.test', senha: SENHA_E2E, idProfissional: 9001,
  },
};

export const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';

export function perfisDisponiveis() {
  return Boolean(PERFIS_E2E.admin.login && PERFIS_E2E.admin.senha && process.env.E2E_SEED === '1');
}

/** Contexto de API autenticado (cookie HttpOnly de sessão fica no contexto). */
export async function apiAutenticada(perfil) {
  const contexto = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
  const resposta = await contexto.post('/api/auth/login', { data: { login: perfil.login, senha: perfil.senha } });
  if (resposta.status() !== 200) {
    throw new Error(`Login E2E falhou para ${perfil.perfil}: HTTP ${resposta.status()}`);
  }
  return contexto;
}

/** CPF válido sintético (dígitos verificadores calculados) para não colidir entre execuções. */
export function gerarCpfValido(seed = Date.now()) {
  const base = String(seed).replace(/\D/g, '').slice(-9).padStart(9, '1').split('').map(Number);
  if (new Set(base).size === 1) base[0] = (base[0] + 1) % 10;
  const dv = (digitos) => {
    const soma = digitos.reduce((acc, d, i) => acc + d * (digitos.length + 1 - i), 0);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  const d1 = dv(base);
  const d2 = dv([...base, d1]);
  return [...base, d1, d2].join('');
}
