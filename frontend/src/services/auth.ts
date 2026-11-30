import { apiFetch, lerJsonSeguro } from '../api';

export type PerfilUsuario = 'ADMIN' | 'RECEPCAO' | 'PROFISSIONAL';
export type TipoTokenAcao = 'ATIVACAO_CONTA' | 'REDEFINICAO_SENHA' | 'CONFIRMACAO_EMAIL';

export interface UsuarioSessao {
  id: number;
  nome: string;
  login?: string | null;
  email: string;
  email_verificado?: boolean;
  perfil: PerfilUsuario;
  primeiro_acesso?: boolean;
  precisa_trocar_senha?: boolean;
  profissional_id?: number | null;
  profissional_nome?: string | null;
  profissional_especialidade?: string | null;
}

export interface DadosTokenAcao {
  valido: true;
  tipo: TipoTokenAcao;
  nome: string;
  login?: string | null;
  email_mascarado: string;
  expira_em: string;
}

export function gerarLoginPreview(nome: string): string {
  const ignorar = new Set(['dr', 'dra', 'dr.', 'dra.', 'terapeuta', 'prof', 'prof.', 'de', 'da', 'do', 'dos', 'das', 'e']);
  const partes = nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(p => p.length > 0 && !ignorar.has(p));

  if (partes.length === 0) return '';
  if (partes.length === 1) return partes[0];
  return `${partes[0]}.${partes[partes.length - 1]}`;
}

export const PERFIL_LABELS: Record<PerfilUsuario, string> = {
  ADMIN: 'Administrador',
  RECEPCAO: 'Recepção',
  PROFISSIONAL: 'Profissional',
};

export async function buscarSessao(): Promise<UsuarioSessao | null> {
  const res = await apiFetch('/api/auth/me');
  if (res.status === 401) return null;
  const json = await lerJsonSeguro<{ dados?: UsuarioSessao }>(res);
  if (!res.ok || !json?.dados) throw new Error('Não foi possível verificar sua sessão.');
  return json.dados;
}

export async function efetuarLogin(identificador: string, senha: string): Promise<UsuarioSessao> {
  const res = await apiFetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ login: identificador.trim(), email: identificador.trim(), senha }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; dados?: { usuario?: UsuarioSessao } }>(res);
  if (!res.ok || !json?.sucesso || !json.dados?.usuario) {
    throw new Error(json?.erro || 'Não foi possível entrar no sistema. Verifique sua conexão e tente novamente.');
  }
  return json.dados.usuario;
}

export async function trocarSenhaPrimeiroAcesso(novaSenha: string, confirmarSenha: string): Promise<void> {
  const res = await apiFetch('/api/auth/primeiro-acesso/senha', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ nova_senha: novaSenha, confirmar_senha: confirmarSenha }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string }>(res);
  if (!res.ok || !json?.sucesso) {
    throw new Error(json?.erro || 'Não foi possível alterar a senha. Tente novamente.');
  }
}

export async function validarTokenAcao(token: string): Promise<DadosTokenAcao> {
  const res = await apiFetch('/api/auth/token/validar', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ token }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; dados?: DadosTokenAcao }>(res);
  if (!res.ok || !json?.sucesso || !json.dados) {
    throw new Error(json?.erro || 'Este link é inválido ou expirou.');
  }
  return json.dados;
}

export async function ativarContaPorToken(
  token: string,
  novaSenha: string,
  confirmarSenha: string
): Promise<UsuarioSessao> {
  const res = await apiFetch('/api/auth/ativar-conta', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ token, nova_senha: novaSenha, confirmar_senha: confirmarSenha }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; dados?: { usuario?: UsuarioSessao } }>(res);
  if (!res.ok || !json?.sucesso || !json.dados?.usuario) {
    throw new Error(json?.erro || 'Não foi possível ativar sua conta.');
  }
  return json.dados.usuario;
}

export async function confirmarNovoEmailPorToken(token: string): Promise<string> {
  const res = await apiFetch('/api/auth/confirmar-email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ token }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; mensagem?: string }>(res);
  if (!res.ok || !json?.sucesso) {
    throw new Error(json?.erro || 'Não foi possível confirmar seu novo e-mail.');
  }
  return json.mensagem || 'E-mail confirmado com sucesso!';
}

export async function redefinirSenhaPorToken(
  token: string,
  novaSenha: string,
  confirmarSenha: string
): Promise<string> {
  const res = await apiFetch('/api/auth/redefinir-senha', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ token, nova_senha: novaSenha, confirmar_senha: confirmarSenha }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; mensagem?: string }>(res);
  if (!res.ok || !json?.sucesso) {
    throw new Error(json?.erro || 'Não foi possível redefinir sua senha.');
  }
  return json.mensagem || 'Senha redefinida com sucesso!';
}

export async function solicitarRedefinicaoSenha(email: string): Promise<string> {
  const res = await apiFetch('/api/auth/esqueci-senha', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ email: email.trim() }),
  });
  const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; mensagem?: string }>(res);
  if (!res.ok || !json?.sucesso) {
    throw new Error(json?.erro || 'Não foi possível processar sua solicitação.');
  }
  return (
    json.mensagem ||
    'Se o e-mail estiver cadastrado e ativo, enviaremos em instantes as instruções para redefinir sua senha.'
  );
}

export async function encerrarSessao(): Promise<void> {
  const res = await apiFetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok && res.status !== 401) throw new Error('Não foi possível encerrar sua sessão. Tente novamente.');
}
