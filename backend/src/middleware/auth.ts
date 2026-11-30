import crypto from 'node:crypto';
import { promisify } from 'node:util';

import type { Request, Response, NextFunction } from 'express';
import type { RowDataPacket } from 'mysql2';
import pool from '../config/database.js';
import { registrarErro } from './security.js';

const scrypt = promisify(crypto.scrypt);

export type PerfilUsuario = 'ADMIN' | 'RECEPCAO' | 'PROFISSIONAL';
export interface UsuarioAutenticado {
  id: number;
  nome: string;
  login?: string | null;
  email: string;
  email_verificado?: boolean;
  perfil: PerfilUsuario;
  primeiro_acesso?: boolean;
  profissional_id?: number | null;
  profissional_nome?: string | null;
  profissional_especialidade?: string | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express Request augmentation padrão
  namespace Express {
    interface Request {
      usuario?: UsuarioAutenticado;
    }
  }
}

export const COOKIE_TOKEN_NAME = 'ikigai_token';
export const DURACAO_SESSAO_SEGUNDOS = 12 * 60 * 60;

export function validarConfiguracaoSessao(): void {
  const segredo = process.env.SESSION_SECRET || process.env.JWT_SECRET;
  if (!segredo || Buffer.byteLength(segredo.trim()) < 32) {
    throw new Error('Configure SESSION_SECRET com pelo menos 32 bytes no arquivo .env para executar a API.');
  }
}

export function identificarSessao(token: string): Buffer {
  validarConfiguracaoSessao();
  const segredo = (process.env.SESSION_SECRET || process.env.JWT_SECRET)!.trim();
  return crypto.createHmac('sha256', segredo).update(token).digest();
}

export async function gerarHashSenha(senha: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + ((await scrypt(senha, salt, 64)) as Buffer).toString('hex');
}

export async function verificarSenha(senha: string, hashArmazenado: string): Promise<boolean> {
  const [salt, hashHex] = hashArmazenado.split(':');
  if (!salt || !/^[a-f0-9]{128}$/i.test(hashHex || '')) return false;
  return crypto.timingSafeEqual(Buffer.from(hashHex, 'hex'), (await scrypt(senha, salt, 64)) as Buffer);
}

export function extrairToken(req: Request): string | null {
  const cookie = req.headers.cookie?.split(';').map(item => item.trim())
    .find(item => item.startsWith(COOKIE_TOKEN_NAME + '='));
  const token = cookie?.slice(COOKIE_TOKEN_NAME.length + 1);
  return token && /^[a-zA-Z0-9_-]{43}$/.test(token) ? token : null;
}

export async function consultarSessao(req: Request): Promise<UsuarioAutenticado | null> {
  const token = extrairToken(req);
  if (!token) return null;
  const [rows] = await pool.query<(RowDataPacket & UsuarioAutenticado)[]>(
    `SELECT u.id_usuario AS id, u.nome, u.login, u.email, u.email_verificado, u.perfil,
       u.precisa_trocar_senha, u.id_profissional AS profissional_id,
       p.nome AS profissional_nome, p.especialidade_principal AS profissional_especialidade
     FROM sessao_usuario s JOIN usuario u ON u.id_usuario = s.id_usuario
     LEFT JOIN profissional p ON p.id_profissional = u.id_profissional
     WHERE s.identificador = ? AND s.expira_em > UTC_TIMESTAMP() AND u.ativo = 1
       AND u.email_verificado = 1
       AND (u.perfil <> 'PROFISSIONAL' OR p.ativo = 1)`,
    [identificarSessao(token)]
  );
  if (!rows[0]) return null;
  return {
    ...rows[0],
    email_verificado: Boolean(rows[0].email_verificado),
    primeiro_acesso: Boolean(rows[0].precisa_trocar_senha),
  };
}

export async function exigirAutenticacao(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const usuario = await consultarSessao(req);
    if (!usuario) {
      res.status(401).json({ sucesso: false, erro: 'Autenticação necessária ou sessão expirada.' });
      return;
    }
    req.usuario = usuario;
    next();
  } catch (erro) {
    registrarErro('[Auth] Falha ao consultar sessão de autenticação:', erro);
    res.status(503).json({ sucesso: false, erro: 'Serviço de autenticação indisponível.' });
  }
}

/**
 * Bloqueia acesso às rotas de negócio enquanto a conta estiver pendente de troca obrigatória de senha.
 * Permite apenas /api/auth/me, /api/auth/trocar-senha e /api/auth/logout.
 */
export function exigirSenhaAtualizada(req: Request, res: Response, next: NextFunction): void {
  if (req.usuario?.primeiro_acesso) {
    res.status(403).json({
      sucesso: false,
      codigo: 'TROCA_SENHA_OBRIGATORIA',
      erro: 'É obrigatório definir uma nova senha pessoal no primeiro acesso antes de utilizar o sistema.',
    });
    return;
  }
  next();
}

export function exigirPerfil(...perfisPermitidos: PerfilUsuario[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.usuario) {
      res.status(401).json({ sucesso: false, erro: 'Autenticação necessária.' });
      return;
    }
    if (!perfisPermitidos.includes(req.usuario.perfil)) {
      res.status(403).json({ sucesso: false, erro: 'Você não tem permissão para realizar esta operação.' });
      return;
    }
    next();
  };
}
