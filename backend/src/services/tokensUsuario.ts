import crypto from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import pool from '../config/database.js';
import { validarConfiguracaoSessao, type PerfilUsuario } from '../middleware/auth.js';

export type TipoTokenAcao = 'ATIVACAO_CONTA' | 'REDEFINICAO_SENHA' | 'CONFIRMACAO_EMAIL';

export interface DadosTokenValido {
  valido: true;
  tipo: TipoTokenAcao;
  nome: string;
  login: string | null;
  emailMascarado: string;
  expiraEm: string;
}

export interface ResultadoTokenInvalido {
  valido: false;
  codigo: 'INVALIDO' | 'EXPIRADO' | 'USADO';
  erro: string;
}

export interface TokenConsumido {
  id_token: number;
  id_usuario: number;
  tipo: TipoTokenAcao;
  nome: string;
  login: string | null;
  email: string;
  perfil: PerfilUsuario;
  profissional_id: number | null;
  profissional_nome: string | null;
  profissional_especialidade: string | null;
}

const REGEX_TOKEN = /^[a-zA-Z0-9_-]{43}$/;

export function formatoTokenAcaoValido(token: unknown): token is string {
  return typeof token === 'string' && REGEX_TOKEN.test(token.trim());
}

export function hashTokenAcao(token: string): Buffer {
  validarConfiguracaoSessao();
  const segredo = (process.env.SESSION_SECRET || process.env.JWT_SECRET)!.trim();
  return crypto
    .createHmac('sha256', segredo)
    .update(`ikigai:token-acao:${token.trim()}`)
    .digest();
}

export function obterTtlConviteHoras(): number {
  const bruto = Number(process.env.EMAIL_CONVITE_TTL_HORAS ?? 24);
  if (!Number.isFinite(bruto)) return 24;
  return Math.max(1, Math.min(168, Math.round(bruto)));
}

export function obterTtlResetMinutos(): number {
  const bruto = Number(process.env.EMAIL_RESET_TTL_MINUTOS ?? 60);
  if (!Number.isFinite(bruto)) return 60;
  return Math.max(10, Math.min(1440, Math.round(bruto)));
}

export function mascararEmail(email: string): string {
  const limpo = email.trim().toLowerCase();
  const [local, dominio] = limpo.split('@');
  if (!local || !dominio) return '***';
  if (local.length <= 2) return `${local[0]}***@${dominio}`;
  if (local.length <= 4) return `${local.slice(0, 1)}***${local.slice(-1)}@${dominio}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${dominio}`;
}

/**
 * Invalida tokens ainda abertos de um usuário (todos os tipos ou apenas os especificados).
 */
export async function invalidarTokensUsuario(
  conexao: PoolConnection,
  usuarioId: number,
  tipos?: TipoTokenAcao[]
): Promise<void> {
  if (tipos && tipos.length > 0) {
    await conexao.query(
      'UPDATE token_acao_usuario SET usado_em = UTC_TIMESTAMP() WHERE id_usuario = ? AND tipo IN (?) AND usado_em IS NULL',
      [usuarioId, tipos]
    );
    return;
  }
  await conexao.query(
    'UPDATE token_acao_usuario SET usado_em = UTC_TIMESTAMP() WHERE id_usuario = ? AND usado_em IS NULL',
    [usuarioId]
  );
}

/**
 * Gera um token aleatório de 256 bits, salva apenas seu HMAC-SHA256 no banco
 * e invalida tokens abertos anteriores do mesmo tipo para o usuário.
 */
export async function gerarTokenAcao(
  conexao: PoolConnection,
  params: {
    usuarioId: number;
    tipo: TipoTokenAcao;
    emailDestino: string;
    ttlMinutos: number;
    criadoPorId?: number | null;
  }
): Promise<{ token: string; ttlMinutos: number }> {
  await invalidarTokensUsuario(conexao, params.usuarioId, [params.tipo]);

  const token = crypto.randomBytes(32).toString('base64url');
  const hash = hashTokenAcao(token);
  const ttlMinutos = Math.max(5, Math.min(10_080, Math.round(params.ttlMinutos)));

  await conexao.query(
    `INSERT INTO token_acao_usuario
       (token_hash, id_usuario, tipo, email_destino, expira_em, criado_por_id)
     VALUES (?, ?, ?, ?, TIMESTAMPADD(MINUTE, ?, UTC_TIMESTAMP()), ?)`,
    [hash, params.usuarioId, params.tipo, params.emailDestino.trim().toLowerCase(), ttlMinutos, params.criadoPorId ?? null]
  );

  return { token, ttlMinutos };
}

interface TokenUsuarioRow extends RowDataPacket {
  id_token: number;
  id_usuario: number;
  tipo: TipoTokenAcao;
  email_destino: string;
  usado_em: Date | string | null;
  expirado: number;
  expira_em_iso: string;
  nome: string;
  login: string | null;
  email: string;
  perfil: PerfilUsuario;
  ativo: number;
  profissional_id: number | null;
  profissional_nome: string | null;
  profissional_especialidade: string | null;
  profissional_ativo: number | null;
}

/**
 * Valida um token sem consumi-lo, retornando apenas dados públicos mínimos para a tela SPA.
 */
export async function consultarTokenAcaoPublico(
  tokenBruto: unknown,
  tiposPermitidos?: TipoTokenAcao[]
): Promise<DadosTokenValido | ResultadoTokenInvalido> {
  if (!formatoTokenAcaoValido(tokenBruto)) {
    return {
      valido: false,
      codigo: 'INVALIDO',
      erro: 'Link inválido ou incompleto. Solicite um novo link à administração da clínica.',
    };
  }

  const hash = hashTokenAcao(tokenBruto);
  const [rows] = await pool.query<TokenUsuarioRow[]>(
    `SELECT t.id_token, t.id_usuario, t.tipo, t.email_destino, t.usado_em,
            (t.expira_em <= UTC_TIMESTAMP()) AS expirado,
            DATE_FORMAT(t.expira_em, '%Y-%m-%dT%H:%i:%sZ') AS expira_em_iso,
            u.nome, u.login, u.email, u.perfil, u.ativo,
            u.id_profissional AS profissional_id,
            p.nome AS profissional_nome,
            p.especialidade_principal AS profissional_especialidade,
            p.ativo AS profissional_ativo
     FROM token_acao_usuario t
     INNER JOIN usuario u ON u.id_usuario = t.id_usuario
     LEFT JOIN profissional p ON p.id_profissional = u.id_profissional
     WHERE t.token_hash = ?
     LIMIT 1`,
    [hash]
  );

  const row = rows[0];
  if (!row) {
    return {
      valido: false,
      codigo: 'INVALIDO',
      erro: 'Este link não é válido. Solicite um novo convite ou redefinição.',
    };
  }

  if (tiposPermitidos && !tiposPermitidos.includes(row.tipo)) {
    return {
      valido: false,
      codigo: 'INVALIDO',
      erro: 'Este link não corresponde à operação solicitada.',
    };
  }

  if (row.usado_em !== null) {
    return {
      valido: false,
      codigo: 'USADO',
      erro: 'Este link já foi utilizado ou substituído por um mais recente.',
    };
  }

  if (Number(row.expirado) === 1) {
    return {
      valido: false,
      codigo: 'EXPIRADO',
      erro: 'Este link expirou. Solicite um novo envio para continuar.',
    };
  }

  if (
    !row.ativo ||
    (row.perfil === 'PROFISSIONAL' && row.profissional_ativo !== 1) ||
    row.email_destino.trim().toLowerCase() !== row.email.trim().toLowerCase()
  ) {
    return {
      valido: false,
      codigo: 'INVALIDO',
      erro: 'Este link não está mais disponível para esta conta.',
    };
  }

  return {
    valido: true,
    tipo: row.tipo,
    nome: row.nome,
    login: row.login,
    emailMascarado: mascararEmail(row.email),
    expiraEm: row.expira_em_iso,
  };
}

/**
 * Consome o token atomicamente dentro de uma transação usando SELECT ... FOR UPDATE.
 */
export async function consumirTokenAcao(
  conexao: PoolConnection,
  tokenBruto: unknown,
  tiposPermitidos: TipoTokenAcao[],
  antesDeConsumir?: (
    dados: TokenConsumido
  ) => Promise<{ ok: true } | { ok: false; status: number; codigo: string; erro: string }>
): Promise<{ ok: true; dados: TokenConsumido } | { ok: false; status: number; codigo: string; erro: string }> {
  if (!formatoTokenAcaoValido(tokenBruto)) {
    return { ok: false, status: 400, codigo: 'TOKEN_INVALIDO', erro: 'Link inválido ou incompleto.' };
  }

  const hash = hashTokenAcao(tokenBruto);
  const [rows] = await conexao.query<TokenUsuarioRow[]>(
    `SELECT t.id_token, t.id_usuario, t.tipo, t.email_destino, t.usado_em,
            (t.expira_em <= UTC_TIMESTAMP()) AS expirado,
            u.nome, u.login, u.email, u.perfil, u.ativo,
            u.id_profissional AS profissional_id,
            p.nome AS profissional_nome,
            p.especialidade_principal AS profissional_especialidade,
            p.ativo AS profissional_ativo
     FROM token_acao_usuario t
     INNER JOIN usuario u ON u.id_usuario = t.id_usuario
     LEFT JOIN profissional p ON p.id_profissional = u.id_profissional
     WHERE t.token_hash = ?
     FOR UPDATE`,
    [hash]
  );

  const row = rows[0];
  if (!row || !tiposPermitidos.includes(row.tipo)) {
    return { ok: false, status: 400, codigo: 'TOKEN_INVALIDO', erro: 'Este link não é válido.' };
  }

  if (row.usado_em !== null) {
    return {
      ok: false,
      status: 410,
      codigo: 'TOKEN_USADO',
      erro: 'Este link já foi utilizado ou substituído por um envio mais recente.',
    };
  }

  if (Number(row.expirado) === 1) {
    return {
      ok: false,
      status: 410,
      codigo: 'TOKEN_EXPIRADO',
      erro: 'Este link expirou. Solicite um novo link para continuar.',
    };
  }

  if (
    !row.ativo ||
    (row.perfil === 'PROFISSIONAL' && row.profissional_ativo !== 1) ||
    row.email_destino.trim().toLowerCase() !== row.email.trim().toLowerCase()
  ) {
    return {
      ok: false,
      status: 400,
      codigo: 'TOKEN_INVALIDO',
      erro: 'Este link não está mais disponível para esta conta.',
    };
  }

  const dados: TokenConsumido = {
    id_token: Number(row.id_token),
    id_usuario: Number(row.id_usuario),
    tipo: row.tipo,
    nome: row.nome,
    login: row.login,
    email: row.email,
    perfil: row.perfil,
    profissional_id: row.profissional_id !== null ? Number(row.profissional_id) : null,
    profissional_nome: row.profissional_nome,
    profissional_especialidade: row.profissional_especialidade,
  };

  if (antesDeConsumir) {
    const validacaoExtra = await antesDeConsumir(dados);
    if (!validacaoExtra.ok) return validacaoExtra;
  }

  await conexao.query(
    'UPDATE token_acao_usuario SET usado_em = UTC_TIMESTAMP() WHERE id_usuario = ? AND tipo = ? AND usado_em IS NULL',
    [row.id_usuario, row.tipo]
  );

  return { ok: true, dados };
}

/**
 * Remove tokens expirados ou usados há mais de 30 dias para evitar crescimento indefinido da tabela.
 */
export async function limparTokensExpirados(): Promise<void> {
  await pool.query(
    `DELETE FROM token_acao_usuario
     WHERE expira_em < TIMESTAMPADD(DAY, -30, UTC_TIMESTAMP())
        OR (usado_em IS NOT NULL AND usado_em < TIMESTAMPADD(DAY, -30, UTC_TIMESTAMP()))`
  );
}
