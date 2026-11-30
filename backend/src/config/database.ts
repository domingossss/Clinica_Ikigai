import mysql, { type PoolConnection, type PoolOptions } from 'mysql2/promise';
import { registrarErro } from '../middleware/security.js';
import { isHostLoopback, isModoProducao } from './ambiente.js';

const dbHost = (process.env.DB_HOST || '127.0.0.1').trim();
const dbUser = (process.env.DB_USER || 'root').trim();
const dbPass = process.env.DB_PASS || process.env.DB_PASSWORD || '';

const exigirTlsMySql =
  process.env.DB_SSL === 'true' ||
  (isModoProducao() && !isHostLoopback(dbHost) && process.env.DB_SSL !== 'false');

export function validarConfiguracaoBancoProducao(): void {
  if (!isModoProducao()) return;
  if (!dbUser || dbUser.toLowerCase() === 'root' || !dbPass) {
    throw new Error('Em produção, configure explicitamente DB_USER e DB_PASS com uma conta dedicada (nunca root).');
  }
  if (!isHostLoopback(dbHost) && !exigirTlsMySql && process.env.DB_SSL_ALLOW_INSECURE !== 'true') {
    throw new Error('Em produção com banco remoto, TLS (DB_SSL=true) é obrigatório.');
  }
}

validarConfiguracaoBancoProducao();

// Criar o pool de conexões com o MySQL
const opcoesPool: PoolOptions = {
  host: dbHost,
  port: parseInt(process.env.DB_PORT || '3306', 10),
  user: dbUser,
  password: dbPass,
  database: process.env.DB_NAME || 'clinica_ikigai_db',
  charset: 'utf8mb4',
  waitForConnections: true,
  connectionLimit: 10,
  maxIdle: 10, // número máximo de conexões ociosas
  idleTimeout: 60000, // conexões ociosas expiram após 60 segundos
  queueLimit: 100,
  enableKeepAlive: true,
  keepAliveInitialDelay: 0,
  ...(exigirTlsMySql
    ? {
        ssl: {
          rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
        },
      }
    : {}),
};

const pool = mysql.createPool(opcoesPool);

// Helper de teste rápido para validar a conexão no boot
export async function testarConexao(): Promise<boolean> {
  try {
    const connection = await pool.getConnection();
    console.log('[MySQL] Conexão com o banco de dados estabelecida com sucesso!');
    connection.release();
    return true;
  } catch (error) {
    registrarErro('[MySQL] Falha ao conectar ao banco:', error);
    return false;
  }
}

export class ErroOperacao extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type ConsultaBanco = Pick<PoolConnection, 'query'>;

export async function executarTransacao<T>(operacao: (conexao: PoolConnection) => Promise<T>): Promise<T> {
  const conexao = await pool.getConnection();
  let reutilizavel = true;
  try {
    await conexao.beginTransaction();
    const resultado = await operacao(conexao);
    await conexao.commit();
    return resultado;
  } catch (erro) {
    try {
      await conexao.rollback();
    } catch {
      reutilizavel = false;
      conexao.destroy();
    }
    throw erro;
  } finally {
    if (reutilizavel) conexao.release();
  }
}

export default pool;
