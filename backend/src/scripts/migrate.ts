import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import { executarScriptSql } from '../utils/executarScriptSql.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
dotenv.config({ path: path.join(raiz, 'backend/.env') });
const esquema = process.env.DB_NAME || 'clinica_ikigai_db';
if (!/^[a-zA-Z0-9_]+$/.test(esquema)) throw new Error('Nome do banco inválido.');
const dbHost = (process.env.DB_HOST || '127.0.0.1').trim();
const isLoopback = !dbHost || dbHost === '127.0.0.1' || dbHost === 'localhost' || dbHost === '::1';
const exigirTls = process.env.DB_SSL === 'true' || (process.env.NODE_ENV === 'production' && !isLoopback && process.env.DB_SSL !== 'false');
const conexao = await mysql.createConnection({
  host: dbHost,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_ADMIN_USER || process.env.DB_USER,
  password: process.env.DB_ADMIN_PASS || process.env.DB_PASS || process.env.DB_PASSWORD,
  database: esquema,
  multipleStatements: true,
  ...(exigirTls ? { ssl: { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' } } : {}),
});

const versaoBase = '2026-11-22-comunicacoes';
const versaoAuditoria = '2026-11-23-auditoria-clinica-e-reagendamento';
const versaoRevisoes = '2026-11-23-revisoes-clinica';
const versaoCheckin = '2026-11-23-validacao-checkin-recepcao';
const versaoProntuarioELogin = '2026-11-24-prontuario-consulta-e-login-usuario';
const versaoWhatsAppEtapa2 = '2026-11-24-whatsapp-etapa-2';
const versaoAuditoriaHardening = '2026-11-24-auditoria-hardening-e-procedimentos-profissional';
const versaoRemocaoViews = '2026-11-27-remocao-views-compatibilidade';
const versaoConfirmacaoEmail = '2026-11-28-confirmacao-email-usuarios';
const versaoIntegridadeAuditoria = '2026-11-29-integridade-auditoria-hardening';
const trava = createHash('sha256').update(`ikigai:migracao:${esquema}`).digest('hex');

async function colunas(tabela: string) {
  const [linhas] = await conexao.query<mysql.RowDataPacket[]>(
    `SELECT COLUMN_NAME AS nome, CHARACTER_MAXIMUM_LENGTH AS tamanho, IS_NULLABLE AS aceita_nulo
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`, [esquema, tabela]);
  return new Map(linhas.map(coluna => [coluna.nome, coluna]));
}

async function aplicarVersao(versao: string, migrar: () => Promise<void>) {
  const [aplicada] = await conexao.query<mysql.RowDataPacket[]>('SELECT 1 FROM schema_migrations WHERE version = ?', [versao]);
  if (aplicada.length) return;
  await migrar();
  await conexao.query('INSERT INTO schema_migrations(version) VALUES (?)', [versao]);
}

async function migrarBase(schema: string) {
  const agendamento = await colunas('agendamento');
  if (!agendamento.has('observacoes')) await conexao.query('ALTER TABLE agendamento ADD COLUMN observacoes TEXT NULL');
  const paciente = await colunas('paciente');
  if (!paciente.has('versao')) await conexao.query('ALTER TABLE paciente ADD COLUMN versao INT NOT NULL DEFAULT 0');
  if (paciente.get('data_nascimento')?.aceita_nulo === 'NO') {
    await conexao.query('ALTER TABLE paciente MODIFY data_nascimento DATE NULL DEFAULT NULL');
  }
  await executarScriptSql(conexao, schema.replaceAll('clinica_ikigai_db', esquema));
  const historico = await colunas('historico_status_agendamento');
  if (!historico.has('tipo_evento')) {
    await conexao.query("ALTER TABLE historico_status_agendamento ADD COLUMN tipo_evento ENUM('CRIACAO','REAGENDAMENTO','CANCELAMENTO','STATUS') NULL");
  }
  if (!historico.has('id_usuario')) await conexao.query('ALTER TABLE historico_status_agendamento ADD COLUMN id_usuario INT NULL');
  if (Number(historico.get('alterado_por')?.tamanho) < 150) {
    await conexao.query("ALTER TABLE historico_status_agendamento MODIFY alterado_por VARCHAR(150) NOT NULL DEFAULT 'Sistema'");
  }
  await conexao.query('INSERT IGNORE INTO schema_migrations(version) VALUES ?', [[
    ['2026-11-22-historico-agendamento'], ['2026-11-13-integridade'], ['2026-11-22-usuarios-sessoes'],
  ]]);
}

async function criarTabelaDoSchema(
  schema: string,
  tabela: 'paciente_evolucao' | 'revisao_clinica' | 'prontuario_consulta' | 'whatsapp_sessao_conversa' | 'whatsapp_evento_processado' | 'token_acao_usuario'
) {
  const padrao = new RegExp(`^CREATE TABLE IF NOT EXISTS ${tabela} \\([\\s\\S]*?;\\r?$`, 'm');
  const definicao = schema.match(padrao)?.[0];
  if (!definicao) throw new Error(`Tabela ${tabela} ausente na definição do banco.`);
  await conexao.query(definicao);
}

async function migrarAuditoria(schema: string) {
  await criarTabelaDoSchema(schema, 'paciente_evolucao');
  const historico = await colunas('historico_status_agendamento');
  for (const coluna of ['ocorrencia_anterior', 'ocorrencia_nova']) {
    if (!historico.has(coluna)) {
      await conexao.query('ALTER TABLE historico_status_agendamento ADD COLUMN ?? DATETIME NULL', [coluna]);
    }
  }
}

try {
  const [[bloqueio]] = await conexao.query<mysql.RowDataPacket[]>('SELECT GET_LOCK(?, 30) AS obtido', [trava]);
  if (Number(bloqueio.obtido) !== 1) throw new Error('Outra migração está em execução para este banco.');
  await conexao.query('CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)');
  const schema = await fs.readFile(path.join(raiz, 'database/schema.sql'), 'utf8');
  await aplicarVersao(versaoBase, () => migrarBase(schema));
  await aplicarVersao(versaoAuditoria, () => migrarAuditoria(schema));
  await aplicarVersao(versaoRevisoes, () => criarTabelaDoSchema(schema, 'revisao_clinica'));
  await aplicarVersao(versaoCheckin, async () => {
    if (!(await colunas('agendamento')).has('checkin_recepcao')) {
      await conexao.query('ALTER TABLE agendamento ADD COLUMN checkin_recepcao TINYINT(1) NOT NULL DEFAULT 0');
    }
    // O perfil atual só comprova quem registrou a chegada se a conta não mudou desde o evento.
    await conexao.query(`UPDATE agendamento a SET checkin_recepcao = 1
      WHERE a.checkin_recepcao = 0
        AND a.status IN ('Na Recepção', 'Em Atendimento', 'Concluído', 'Realizado')
        AND a.data_hora_checkin IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM historico_status_agendamento h
          JOIN usuario u ON u.id_usuario = h.id_usuario
          WHERE h.id_agendamento = a.id_agendamento AND h.tipo_evento = 'STATUS'
            AND h.status_anterior IN ('Agendado', 'Confirmado', 'Reagendado')
            AND h.status_novo = 'Na Recepção' AND h.data_alteracao = a.data_hora_checkin
            AND u.perfil IN ('ADMIN', 'RECEPCAO') AND u.atualizado_em < h.data_alteracao
        )`);
  });
  await aplicarVersao(versaoProntuarioELogin, async () => {
    const usuarioCols = await colunas('usuario');
    if (!usuarioCols.has('login')) {
      await conexao.query('ALTER TABLE usuario ADD COLUMN login VARCHAR(100) NULL UNIQUE AFTER nome');
    }
    if (!usuarioCols.has('precisa_trocar_senha')) {
      await conexao.query('ALTER TABLE usuario ADD COLUMN precisa_trocar_senha BOOLEAN NOT NULL DEFAULT FALSE AFTER senha_hash');
    }
    const pacienteCols = await colunas('paciente');
    if (!pacienteCols.has('rg')) {
      await conexao.query('ALTER TABLE paciente ADD COLUMN rg VARCHAR(30) NULL AFTER cpf');
    }
    if (!pacienteCols.has('filiacao')) {
      await conexao.query('ALTER TABLE paciente ADD COLUMN filiacao VARCHAR(255) NULL AFTER sexo');
    }
    if (!pacienteCols.has('naturalidade')) {
      await conexao.query('ALTER TABLE paciente ADD COLUMN naturalidade VARCHAR(120) NULL AFTER filiacao');
    }
    await criarTabelaDoSchema(schema, 'prontuario_consulta');
  });
  await aplicarVersao(versaoWhatsAppEtapa2, async () => {
    await criarTabelaDoSchema(schema, 'whatsapp_sessao_conversa');
    await criarTabelaDoSchema(schema, 'whatsapp_evento_processado');
  });
  await aplicarVersao(versaoAuditoriaHardening, async () => {
    const ppCols = await colunas('profissional_procedimento');
    if (!ppCols.has('duracao_minutos_profissional')) {
      await conexao.query('ALTER TABLE profissional_procedimento ADD COLUMN duracao_minutos_profissional INT NULL AFTER id_procedimento');
    }
    if (!ppCols.has('preco_profissional')) {
      await conexao.query('ALTER TABLE profissional_procedimento ADD COLUMN preco_profissional DECIMAL(10, 2) NULL AFTER duracao_minutos_profissional');
    }
    if (!ppCols.has('ativo_profissional')) {
      await conexao.query('ALTER TABLE profissional_procedimento ADD COLUMN ativo_profissional TINYINT(1) NOT NULL DEFAULT 1 AFTER preco_profissional');
    }
    const prontCols = await colunas('prontuario_consulta');
    if (!prontCols.has('autor_id')) {
      await conexao.query('ALTER TABLE prontuario_consulta ADD COLUMN autor_id INT NULL AFTER id_profissional');
    }
    if (!prontCols.has('autor_nome')) {
      await conexao.query('ALTER TABLE prontuario_consulta ADD COLUMN autor_nome VARCHAR(150) NULL AFTER autor_id');
    }
    const indicesExistentes = async (tabela: string) => {
      const [rows] = await conexao.query<mysql.RowDataPacket[]>(
        'SELECT DISTINCT INDEX_NAME AS nome FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
        [esquema, tabela]
      );
      return new Set(rows.map(r => String(r.nome)));
    };
    const idxHist = await indicesExistentes('historico_status_agendamento');
    if (!idxHist.has('idx_historico_ag_status_tipo')) {
      await conexao.query('CREATE INDEX idx_historico_ag_status_tipo ON historico_status_agendamento (id_agendamento, status_novo, tipo_evento)');
    }
    const idxAg = await indicesExistentes('agendamento');
    if (!idxAg.has('idx_agendamento_paciente_data_status')) {
      await conexao.query('CREATE INDEX idx_agendamento_paciente_data_status ON agendamento (paciente_uuid, data, status)');
    }
    const idxSess = await indicesExistentes('sessao_chatbot');
    if (!idxSess.has('idx_sessao_escalonado')) {
      await conexao.query('CREATE INDEX idx_sessao_escalonado ON sessao_chatbot (escalonado_humano)');
    }
  });
  await aplicarVersao(versaoRemocaoViews, async () => {
    for (const view of ['agendamentos', 'bloqueios', 'categorias', 'pacientes', 'profissionais', 'servicos']) {
      await conexao.query(`DROP VIEW IF EXISTS ${view}`);
    }
  });
  await aplicarVersao(versaoConfirmacaoEmail, async () => {
    const usuarioCols = await colunas('usuario');
    if (!usuarioCols.has('email_verificado')) {
      await conexao.query('ALTER TABLE usuario ADD COLUMN email_verificado BOOLEAN NOT NULL DEFAULT FALSE AFTER email');
    }
    if (!usuarioCols.has('email_verificado_em')) {
      await conexao.query('ALTER TABLE usuario ADD COLUMN email_verificado_em DATETIME NULL AFTER email_verificado');
    }
    if (usuarioCols.get('senha_hash')?.aceita_nulo === 'NO') {
      await conexao.query('ALTER TABLE usuario MODIFY COLUMN senha_hash VARCHAR(255) NULL');
    }
    await criarTabelaDoSchema(schema, 'token_acao_usuario');
    // Contas legadas que já possuem senha definida passam a ser consideradas verificadas para preservar o acesso.
    await conexao.query(
      `UPDATE usuario
       SET email_verificado = 1,
           email_verificado_em = COALESCE(email_verificado_em, criado_em)
       WHERE senha_hash IS NOT NULL AND email_verificado = 0`
    );
  });
  await aplicarVersao(versaoIntegridadeAuditoria, async () => {
    // 1. Coluna explícita reserva_excepcional em agendamento + backfill
    const agCols = await colunas('agendamento');
    if (!agCols.has('reserva_excepcional')) {
      await conexao.query('ALTER TABLE agendamento ADD COLUMN reserva_excepcional TINYINT(1) NOT NULL DEFAULT 0 AFTER checkin_recepcao');
      await conexao.query(`
        UPDATE agendamento a
        SET a.reserva_excepcional = 1
        WHERE EXISTS (
          SELECT 1 FROM historico_status_agendamento criacao
          WHERE criacao.id_agendamento = a.id_agendamento
            AND criacao.tipo_evento = 'CRIACAO'
            AND criacao.motivo = 'Reserva confirmada pelo profissional em dia fechado'
            AND NOT EXISTS (
              SELECT 1 FROM historico_status_agendamento mudanca
              WHERE mudanca.id_agendamento = criacao.id_agendamento AND mudanca.tipo_evento = 'REAGENDAMENTO'
            )
        )
      `);
    }

    // 2. Remover trigger redundante de histórico de status (a aplicação já grava transacionalmente)
    await conexao.query('DROP TRIGGER IF EXISTS trg_agendamento_historico_status');

    // 3. Trocar fk_prontuario_agendamento de ON DELETE CASCADE para ON DELETE RESTRICT e adicionar FKs ausentes
    const [fksPront] = await conexao.query<mysql.RowDataPacket[]>(
      `SELECT CONSTRAINT_NAME AS nome, DELETE_RULE AS delete_rule
       FROM information_schema.REFERENTIAL_CONSTRAINTS
       WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = 'prontuario_consulta'`,
      [esquema]
    );
    const mapaFksPront = new Map(fksPront.map(r => [String(r.nome), String(r.delete_rule)]));
    if (mapaFksPront.get('fk_prontuario_agendamento') === 'CASCADE') {
      await conexao.query('ALTER TABLE prontuario_consulta DROP FOREIGN KEY fk_prontuario_agendamento');
      await conexao.query(
        'ALTER TABLE prontuario_consulta ADD CONSTRAINT fk_prontuario_agendamento FOREIGN KEY (id_agendamento) REFERENCES agendamento (id_agendamento) ON DELETE RESTRICT ON UPDATE CASCADE'
      );
    }
    if (!mapaFksPront.has('fk_prontuario_paciente')) {
      await conexao.query(
        'ALTER TABLE prontuario_consulta ADD CONSTRAINT fk_prontuario_paciente FOREIGN KEY (paciente_uuid) REFERENCES paciente (uuid) ON DELETE RESTRICT ON UPDATE CASCADE'
      );
    }
    if (!mapaFksPront.has('fk_prontuario_profissional')) {
      await conexao.query(
        'ALTER TABLE prontuario_consulta ADD CONSTRAINT fk_prontuario_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE RESTRICT ON UPDATE CASCADE'
      );
    }
    if (!mapaFksPront.has('fk_prontuario_autor')) {
      await conexao.query(
        'ALTER TABLE prontuario_consulta ADD CONSTRAINT fk_prontuario_autor FOREIGN KEY (autor_id) REFERENCES usuario (id_usuario) ON DELETE SET NULL ON UPDATE CASCADE'
      );
    }

    // 4. Tabelas append-only de histórico de prontuário por consulta e auditoria de segurança (LGPD)
    await conexao.query(`
      CREATE TABLE IF NOT EXISTS prontuario_consulta_historico (
        id_versao INT AUTO_INCREMENT PRIMARY KEY,
        id_prontuario INT NOT NULL,
        id_agendamento INT NOT NULL,
        paciente_uuid VARCHAR(36) NOT NULL,
        autor_id INT NULL,
        autor_nome VARCHAR(150) NULL,
        anterior JSON NULL,
        posterior JSON NOT NULL,
        registrado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_prontuario_hist_agendamento (id_agendamento, registrado_em),
        INDEX idx_prontuario_hist_paciente (paciente_uuid, registrado_em)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await conexao.query(`
      CREATE TABLE IF NOT EXISTS auditoria_seguranca (
        id_auditoria BIGINT AUTO_INCREMENT PRIMARY KEY,
        evento VARCHAR(60) NOT NULL,
        ator_id INT NULL,
        ator_perfil VARCHAR(20) NULL,
        alvo_tipo VARCHAR(40) NULL,
        alvo_id VARCHAR(64) NULL,
        detalhes JSON NULL,
        ip_origem VARCHAR(64) NULL,
        criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_auditoria_evento_data (evento, criado_em),
        INDEX idx_auditoria_ator (ator_id, criado_em)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // 5. Índices de desempenho faltantes (AUD-12)
    const indicesExistentes = async (tabela: string) => {
      const [rows] = await conexao.query<mysql.RowDataPacket[]>(
        'SELECT DISTINCT INDEX_NAME AS nome FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
        [esquema, tabela]
      );
      return new Set(rows.map(r => String(r.nome)));
    };
    if (!(await indicesExistentes('agendamento')).has('idx_agendamento_dia_status')) {
      await conexao.query('CREATE INDEX idx_agendamento_dia_status ON agendamento (data, status)');
    }
    if (!(await indicesExistentes('avaliacao_atendimento')).has('idx_avaliacao_data_resposta')) {
      await conexao.query('CREATE INDEX idx_avaliacao_data_resposta ON avaliacao_atendimento (data_resposta)');
    }
    if (!(await indicesExistentes('whatsapp_sessao_conversa')).has('idx_whatsapp_sessao_atualizado')) {
      await conexao.query('CREATE INDEX idx_whatsapp_sessao_atualizado ON whatsapp_sessao_conversa (atualizado_em)');
    }
    if (!(await indicesExistentes('sessao_usuario')).has('idx_sessao_usuario_expira')) {
      await conexao.query('CREATE INDEX idx_sessao_usuario_expira ON sessao_usuario (expira_em)');
    }
  });
  await aplicarVersao('2026-11-29-indices-performance-final', async () => {
    const indicesExistentes = async (tabela: string) => {
      const [rows] = await conexao.query<mysql.RowDataPacket[]>(
        'SELECT DISTINCT INDEX_NAME AS nome FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
        [esquema, tabela]
      );
      return new Set(rows.map(r => String(r.nome)));
    };
    const idxPaciente = await indicesExistentes('paciente');
    if (!idxPaciente.has('idx_paciente_telefone')) {
      await conexao.query('CREATE INDEX idx_paciente_telefone ON paciente (telefone)');
    }
    if (!idxPaciente.has('idx_paciente_criado_em')) {
      await conexao.query('CREATE INDEX idx_paciente_criado_em ON paciente (criado_em)');
    }
    const idxAgendamento = await indicesExistentes('agendamento');
    if (!idxAgendamento.has('idx_agendamento_escalonado')) {
      await conexao.query('CREATE INDEX idx_agendamento_escalonado ON agendamento (escalonado_humano, data_hora_agendamento)');
    }
  });
  console.log('Estrutura atualizada. Dados existentes preservados.');
} finally {
  await conexao.end();
}
