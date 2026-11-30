import { createRequire } from 'node:module';
import path from 'node:path';
import { PERFIS_E2E, SENHA_E2E } from './helpers.js';

// Cria (de forma idempotente) um profissional e usuários RECEPCAO/PROFISSIONAL no banco de TESTE.
// Só roda quando E2E_SEED=1 e o banco é explicitamente de teste (nunca contra o banco real por engano).
export default async function globalSetup() {
  if (process.env.E2E_SEED !== '1') return;
  const raiz = process.cwd();
  const requerer = createRequire(path.join(raiz, 'package.json'));
  const mysql = requerer('mysql2/promise');
  const { gerarHashSenha } = await import(new URL('file:///' + path.join(raiz, 'backend/dist/middleware/auth.js').replaceAll('\\', '/')));

  const banco = process.env.DB_NAME || 'clinica_ikigai_db';
  if (!/(e2e|test|ci)/i.test(banco) && process.env.CI !== 'true') {
    throw new Error(`E2E_SEED recusado: banco "${banco}" não parece ser de teste. Use um banco com "e2e"/"test" no nome.`);
  }
  const conexao = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_ADMIN_USER || process.env.DB_USER,
    password: process.env.DB_ADMIN_PASS || process.env.DB_PASS || process.env.DB_PASSWORD || '',
    database: banco,
  });
  try {
    await conexao.query(
      `INSERT INTO profissional (id_profissional, nome, especialidade_principal, ativo)
       VALUES (9001, 'Profissional E2E', 'Acupuntura', 1)
       ON DUPLICATE KEY UPDATE nome = VALUES(nome), ativo = 1`
    );
    const hash = await gerarHashSenha(SENHA_E2E);
    for (const perfil of [PERFIS_E2E.recepcao, PERFIS_E2E.profissional]) {
      await conexao.query(
        `INSERT INTO usuario (nome, login, email, email_verificado, email_verificado_em, senha_hash, precisa_trocar_senha, perfil, id_profissional, ativo)
         VALUES (?, ?, ?, 1, UTC_TIMESTAMP(), ?, 0, ?, ?, 1)
         ON DUPLICATE KEY UPDATE senha_hash = VALUES(senha_hash), ativo = 1, precisa_trocar_senha = 0, email_verificado = 1`,
        [perfil.nome, perfil.login, perfil.email, hash, perfil.perfil, perfil.idProfissional ?? null]
      );
    }
  } finally {
    await conexao.end();
  }
}
