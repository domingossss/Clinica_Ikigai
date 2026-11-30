import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdir, open, rename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
dotenv.config({ path: path.join(raiz, 'backend/.env') });

const MAGIC_IKG2 = Buffer.from('IKG2', 'ascii');
const SCRYPT_OPCOES = { N: 16384, r: 8, p: 1 };

export function criptografarBackupBuffer(conteudo: Buffer, encryptionKey: string): Buffer {
  const salt = randomBytes(16);
  const chave32 = scryptSync(encryptionKey, salt, 32, SCRYPT_OPCOES);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', chave32, iv);
  cipher.setAAD(MAGIC_IKG2);
  const ciphertext = Buffer.concat([cipher.update(conteudo), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([MAGIC_IKG2, salt, iv, ciphertext, authTag]);
}

export function descriptografarBackupBuffer(conteudo: Buffer, encryptionKey: string): Buffer {
  const headerLen = 4 + 16 + 12; // magic(4) + salt(16) + iv(12)
  if (conteudo.length < headerLen + 16) {
    throw new Error('Arquivo de backup criptografado inválido ou truncado.');
  }
  const magic = conteudo.subarray(0, 4);
  if (!magic.equals(MAGIC_IKG2)) {
    throw new Error('Formato de cabeçalho de backup não suportado.');
  }
  const salt = conteudo.subarray(4, 20);
  const iv = conteudo.subarray(20, 32);
  const authTag = conteudo.subarray(conteudo.length - 16);
  const ciphertext = conteudo.subarray(32, conteudo.length - 16);
  const chave32 = scryptSync(encryptionKey, salt, 32, SCRYPT_OPCOES);
  const decipher = createDecipheriv('aes-256-gcm', chave32, iv);
  decipher.setAAD(MAGIC_IKG2);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export interface OpcoesBackup {
  dbName?: string;
  dbHost?: string;
  dbPort?: string;
  dbUser?: string;
  dbPass?: string;
  backupDir?: string;
  encryptionKey?: string;
  mysqldumpPath?: string;
  nodeEnv?: string;
  sslRequired?: boolean;
}

export function validarParametrosBackup(opcoes: OpcoesBackup) {
  const dbName = (opcoes.dbName ?? process.env.DB_NAME ?? 'clinica_ikigai_db').trim();
  const dbHost = (opcoes.dbHost ?? process.env.DB_HOST ?? '127.0.0.1').trim();
  const dbPort = (opcoes.dbPort ?? process.env.DB_PORT ?? '3306').trim();
  const dbUser = (opcoes.dbUser ?? process.env.DB_ADMIN_USER ?? process.env.DB_USER ?? '').trim();
  const dbPass = opcoes.dbPass ?? process.env.DB_ADMIN_PASS ?? process.env.DB_PASS ?? process.env.DB_PASSWORD ?? '';
  const nodeEnv = (opcoes.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase();
  const ehDevOuTeste = nodeEnv === 'development' || nodeEnv === 'test';
  const ehLoopback = !dbHost || dbHost === '127.0.0.1' || dbHost === 'localhost' || dbHost === '::1';
  const encryptionKey = (opcoes.encryptionKey ?? process.env.BACKUP_ENCRYPTION_KEY ?? '').trim();
  const diretorioPadrao = path.join(os.homedir(), 'ikigai-backups');
  const backupDir = path.resolve(opcoes.backupDir ?? process.env.BACKUP_DIR ?? diretorioPadrao);
  const mysqldumpPath = (opcoes.mysqldumpPath ?? process.env.MYSQLDUMP_PATH ?? 'mysqldump').trim();
  const sslRequired = opcoes.sslRequired ?? (process.env.DB_SSL === 'true' || (!ehDevOuTeste && !ehLoopback && process.env.DB_SSL !== 'false'));

  if (!/^[a-zA-Z0-9_]+$/.test(dbName)) throw new Error('DB_NAME inválido.');
  if (!/^[a-zA-Z0-9._:-]+$/.test(dbHost)) throw new Error('DB_HOST inválido.');
  if (!/^\d{1,5}$/.test(dbPort)) throw new Error('DB_PORT inválido.');
  if (!dbUser) throw new Error('Usuário de banco não configurado para backup.');
  if (!ehDevOuTeste && encryptionKey.length < 32) {
    throw new Error(
      'Em produção (ou sem NODE_ENV=development/test explícito), configure BACKUP_ENCRYPTION_KEY (mínimo 32 caracteres) para criptografar o backup em trânsito.'
    );
  }
  if (encryptionKey && encryptionKey.length < 16) {
    throw new Error('BACKUP_ENCRYPTION_KEY deve ter ao menos 16 caracteres (recomendado 32+).');
  }

  return { dbName, dbHost, dbPort, dbUser, dbPass, nodeEnv, encryptionKey, backupDir, mysqldumpPath, sslRequired };
}

export async function executarBackup(opcoes: OpcoesBackup = {}): Promise<{ destino: string; criptografado: boolean }> {
  const cfg = validarParametrosBackup(opcoes);
  const criptografado = cfg.encryptionKey.length > 0;
  const data = new Date().toISOString().replace(/[:.]/g, '-');
  const extensao = criptografado ? '.sql.enc' : '.sql';
  const destino = path.join(cfg.backupDir, `ikigai-${data}${extensao}`);
  const arquivoParcial = `${destino}.partial`;

  const argumentos = [
    `--host=${cfg.dbHost}`,
    `--port=${cfg.dbPort}`,
    `--user=${cfg.dbUser}`,
    ...(cfg.sslRequired ? ['--ssl-mode=REQUIRED'] : []),
    '--single-transaction',
    '--routines',
    '--triggers',
    '--events',
    '--hex-blob',
    '--no-tablespaces',
    '--',
    cfg.dbName,
  ];

  await mkdir(cfg.backupDir, { recursive: true });
  const arquivo = await open(arquivoParcial, 'wx', 0o600);
  try {
    // Passa senha via MYSQL_PWD exclusivamente no env do processo filho (evita arquivo .cnf em disco/NTFS)
    const envFilho: NodeJS.ProcessEnv = { ...process.env };
    if (cfg.dbPass) {
      envFilho.MYSQL_PWD = cfg.dbPass;
    }

    const processo = spawn(cfg.mysqldumpPath, argumentos, {
      env: envFilho,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stderrChunks: Buffer[] = [];
    processo.stderr.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 32) stderrChunks.push(chunk);
    });

    const terminou = new Promise<void>((resolve, reject) => {
      processo.once('error', reject);
      processo.once('close', codigo => {
        if (codigo === 0) resolve();
        else {
          const detalheStderr = Buffer.concat(stderrChunks).toString('utf8').trim().slice(0, 300);
          reject(
            new Error(
              detalheStderr
                ? `Backup não concluído (mysqldump código ${codigo}): ${detalheStderr}`
                : `Backup não concluído (mysqldump código ${codigo}). Verifique a configuração do MySQL.`
            )
          );
        }
      });
    });

    const destinoStream = arquivo.createWriteStream();
    let gravou: Promise<void>;

    if (criptografado) {
      const salt = randomBytes(16);
      const chave32 = scryptSync(cfg.encryptionKey, salt, 32, SCRYPT_OPCOES);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', chave32, iv);
      cipher.setAAD(MAGIC_IKG2);
      // Cabeçalho: "IKG2" (4 bytes) + salt (16 bytes) + IV (12 bytes) + ciphertext + AuthTag (16 bytes ao final)
      destinoStream.write(Buffer.concat([MAGIC_IKG2, salt, iv]));
      gravou = (async () => {
        await pipeline(processo.stdout, cipher, destinoStream, { end: false });
        const authTag = cipher.getAuthTag();
        await new Promise<void>((res, rej) => {
          destinoStream.end(authTag, (err?: Error | null) => (err ? rej(err) : res()));
        });
      })();
    } else {
      gravou = pipeline(processo.stdout, destinoStream);
    }

    try {
      await Promise.all([terminou, gravou]);
    } catch (erro) {
      processo.kill();
      await Promise.allSettled([terminou, gravou]);
      throw erro;
    }

    await arquivo.close().catch(() => {});
    await rename(arquivoParcial, destino);
    return { destino, criptografado };
  } catch (erro) {
    await arquivo.close().catch(() => {});
    await unlink(arquivoParcial).catch(() => {
      console.error('[Backup] Não foi possível remover o arquivo de backup incompleto.');
    });
    throw erro;
  }
}

const executadoDiretamente =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (executadoDiretamente) {
  executarBackup()
    .then(({ destino, criptografado }) => {
      console.log(
        criptografado
          ? `[Backup] Concluído e criptografado (AES-256-GCM) em: ${destino}`
          : `[Backup] Concluído em: ${destino}. Recomendação: configure BACKUP_ENCRYPTION_KEY para criptografia automática.`
      );
    })
    .catch(erro => {
      console.error('[Backup] Falha:', erro instanceof Error ? erro.message : 'Erro desconhecido');
      process.exit(1);
    });
}
