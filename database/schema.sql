-- =====================================================================
-- GUIA TÉCNICO DE BANCO DE DADOS UNIFICADO E NORMALIZADO (3FN)
-- CLÍNICA IKIGAI
-- Arquivo: schema.sql
-- Descrição: Modelo Relacional Centralizado e Semântico
-- Atende simultaneamente:
--   1) Dashboard Gerencial de KPIs (Módulo Analítico)
--   2) Sistema de Grade de Agendamento, Cadastro e WhatsApp (Módulo Operacional)
-- Compatibilidade: MySQL 8.0+ / MySQL Workbench
-- Charset: utf8mb4 (Collation: utf8mb4_unicode_ci)
-- =====================================================================

CREATE DATABASE IF NOT EXISTS clinica_ikigai_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE clinica_ikigai_db;

SET @OLD_FOREIGN_KEY_CHECKS = @@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS = 0;

-- =====================================================================
-- 1. TABELA: especialidade (Categorias Clínicas e Terapêuticas)
-- =====================================================================
CREATE TABLE IF NOT EXISTS especialidade (
    id_especialidade INT AUTO_INCREMENT PRIMARY KEY,
    nome VARCHAR(100) NOT NULL UNIQUE,
    descricao TEXT NULL,
    ativo TINYINT(1) NOT NULL DEFAULT 1,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 2. TABELA: procedimento (Serviços e Tratamentos Oferecidos)
-- =====================================================================
CREATE TABLE IF NOT EXISTS procedimento (
    id_procedimento INT AUTO_INCREMENT PRIMARY KEY,
    id_especialidade INT NOT NULL,
    nome VARCHAR(150) NOT NULL,
    duracao_minutos INT NOT NULL DEFAULT 60,
    preco DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    preco_base DECIMAL(10,2) GENERATED ALWAYS AS (preco) VIRTUAL,
    ativo TINYINT(1) NOT NULL DEFAULT 1,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_procedimento_especialidade
        FOREIGN KEY (id_especialidade) REFERENCES especialidade (id_especialidade)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    INDEX idx_procedimento_especialidade (id_especialidade)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 3. TABELA: profissional (Médicos e Terapeutas da Clínica)
-- =====================================================================
CREATE TABLE IF NOT EXISTS profissional (
    id_profissional INT AUTO_INCREMENT PRIMARY KEY,
    nome VARCHAR(150) NOT NULL,
    registro_profissional VARCHAR(50) NULL,
    especialidade_principal VARCHAR(100) NULL,
    email VARCHAR(120) NULL,
    telefone VARCHAR(20) NULL,
    ativo TINYINT(1) NOT NULL DEFAULT 1,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_profissional_ativo (ativo)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 4. TABELA ASSOCIATIVA: profissional_especialidade (N:N)
-- =====================================================================
CREATE TABLE IF NOT EXISTS profissional_especialidade (
    id_profissional INT NOT NULL,
    id_especialidade INT NOT NULL,
    PRIMARY KEY (id_profissional, id_especialidade),
    CONSTRAINT fk_pe_profissional
        FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_pe_especialidade
        FOREIGN KEY (id_especialidade) REFERENCES especialidade (id_especialidade)
        ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 4b. TABELA ASSOCIATIVA: profissional_procedimento (N:N) (IK-80)
-- =====================================================================
CREATE TABLE IF NOT EXISTS profissional_procedimento (
    id_profissional INT NOT NULL,
    id_procedimento INT NOT NULL,
    duracao_minutos_profissional INT NULL,
    preco_profissional DECIMAL(10, 2) NULL,
    ativo_profissional TINYINT(1) NOT NULL DEFAULT 1,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id_profissional, id_procedimento),
    CONSTRAINT fk_pp_profissional
        FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional)
        ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_pp_procedimento
        FOREIGN KEY (id_procedimento) REFERENCES procedimento (id_procedimento)
        ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_pp_procedimento (id_procedimento)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 5. TABELA: paciente (Cadastro Unificado com UUID, Demografia e Contato)
-- =====================================================================
CREATE TABLE IF NOT EXISTS paciente (
    id_paciente INT AUTO_INCREMENT PRIMARY KEY,
    uuid VARCHAR(36) NOT NULL UNIQUE,
    versao INT NOT NULL DEFAULT 0,
    nome VARCHAR(150) NOT NULL,
    cpf VARCHAR(14) NULL UNIQUE,
    rg VARCHAR(30) NULL,
    data_nascimento DATE NULL DEFAULT NULL,
    sexo ENUM('Feminino', 'Masculino', 'Outro') NOT NULL DEFAULT 'Outro',
    filiacao VARCHAR(255) NULL,
    naturalidade VARCHAR(120) NULL,
    telefone VARCHAR(20) NULL,
    whatsapp VARCHAR(20) NULL,
    email VARCHAR(120) NULL,
    endereco TEXT NULL,
    etapa_tratamento VARCHAR(100) NOT NULL DEFAULT 'Avaliação',
    atendimento_status ENUM('IA', 'Humano') NOT NULL DEFAULT 'Humano',
    observacoes TEXT NULL,
    historico_clinico TEXT NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_paciente_nascimento (data_nascimento),
    INDEX idx_paciente_whatsapp (whatsapp),
    INDEX idx_paciente_telefone (telefone),
    INDEX idx_paciente_criado_em (criado_em)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 6. TABELA: sessao_chatbot (Funil de Conversão e Triagem IA WhatsApp)
-- =====================================================================
CREATE TABLE IF NOT EXISTS sessao_chatbot (
    id_sessao INT AUTO_INCREMENT PRIMARY KEY,
    identificador_chat VARCHAR(64) NOT NULL UNIQUE,
    data_hora_inicio DATETIME NOT NULL,
    data_hora_fim DATETIME NULL,
    status_sessao ENUM('Agendamento_Concluido', 'Abandonada', 'Duvida_Resolvida', 'Em_Andamento', 'Erro_Sistema') NOT NULL DEFAULT 'Em_Andamento',
    escalonado_humano TINYINT(1) NOT NULL DEFAULT 0,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_sessao_data_inicio (data_hora_inicio),
    INDEX idx_sessao_status (status_sessao),
    INDEX idx_sessao_escalonado (escalonado_humano)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 8. TABELA: agendamento (Entidade Central Integrada: Grade + KPIs)
-- =====================================================================
CREATE TABLE IF NOT EXISTS agendamento (
    id_agendamento INT AUTO_INCREMENT PRIMARY KEY,
    id_paciente INT NOT NULL DEFAULT 0,
    paciente_uuid VARCHAR(36) NOT NULL DEFAULT '',
    id_profissional INT NOT NULL,
    id_procedimento INT NOT NULL,
    id_sessao_chatbot INT NULL,
    id_agendamento_origem INT NULL,
    data DATE NOT NULL,
    horario_inicio TIME NOT NULL,
    horario_fim TIME NOT NULL,
    data_hora_agendamento DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    status ENUM('Agendado', 'Confirmado', 'Na Recepção', 'Em Atendimento', 'Concluído', 'Realizado', 'Cancelado', 'No_Show', 'Reagendado') NOT NULL DEFAULT 'Agendado',
    origem ENUM('Chatbot', 'Humano_Recepcao', 'Telefone', 'Outro') NOT NULL DEFAULT 'Chatbot',
    tipo_atendimento ENUM('Primeira_Consulta', 'Retorno') NOT NULL DEFAULT 'Primeira_Consulta',
    modalidade_pagamento ENUM('Particular', 'Convenio') NOT NULL DEFAULT 'Particular',
    data_hora_checkin DATETIME NULL,
    checkin_recepcao TINYINT(1) NOT NULL DEFAULT 0,
    reserva_excepcional TINYINT(1) NOT NULL DEFAULT 0,
    data_hora_inicio_atendimento DATETIME NULL,
    minutos_atraso INT NOT NULL DEFAULT 0,
    valor_cobrado DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    escalonado_humano TINYINT(1) NOT NULL DEFAULT 0,
    motivo_cancelamento VARCHAR(255) NULL,
    observacoes TEXT NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_agendamento_paciente
        FOREIGN KEY (id_paciente) REFERENCES paciente (id_paciente)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_agendamento_paciente_uuid
        FOREIGN KEY (paciente_uuid) REFERENCES paciente (uuid)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_agendamento_profissional
        FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_agendamento_procedimento
        FOREIGN KEY (id_procedimento) REFERENCES procedimento (id_procedimento)
        ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_agendamento_sessao_bot
        FOREIGN KEY (id_sessao_chatbot) REFERENCES sessao_chatbot (id_sessao)
        ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_agendamento_origem_reagendamento
        FOREIGN KEY (id_agendamento_origem) REFERENCES agendamento (id_agendamento)
        ON DELETE SET NULL ON UPDATE CASCADE,
    INDEX idx_agendamento_data_status (data_hora_agendamento, status),
    INDEX idx_agendamento_dia_status (data, status),
    INDEX idx_agendamento_grade (data, id_profissional, status),
    INDEX idx_agendamento_procedimento (id_procedimento),
    INDEX idx_agendamento_paciente (id_paciente),
    INDEX idx_agendamento_paciente_uuid (paciente_uuid),
    INDEX idx_agendamento_paciente_data_status (paciente_uuid, data, status),
    INDEX idx_agendamento_origem (origem),
    INDEX idx_agendamento_escalonado (escalonado_humano, data_hora_agendamento)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 9. TABELA: avaliacao_atendimento (NPS 0 a 10)
-- =====================================================================
CREATE TABLE IF NOT EXISTS comunicacao_agendamento (
    id INT AUTO_INCREMENT PRIMARY KEY,
    id_agendamento INT NOT NULL,
    ocorrencia DATETIME NOT NULL,
    tipo ENUM('CONFIRMACAO', 'LEMBRETE') NOT NULL,
    canal ENUM('WHATSAPP') NOT NULL DEFAULT 'WHATSAPP',
    provedor VARCHAR(40) NOT NULL,
    tentativa INT NOT NULL DEFAULT 1,
    estado ENUM('PENDENTE','SUBMETIDA','ENTREGUE','FALHA','INCERTA') NOT NULL DEFAULT 'PENDENTE',
    referencia_externa VARCHAR(120) NULL,
    erro VARCHAR(160) NULL,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_comunicacao_ocorrencia (id_agendamento, ocorrencia, tipo, tentativa),
    INDEX idx_comunicacao_pendentes (estado, id),
    CONSTRAINT fk_comunicacao_agendamento FOREIGN KEY (id_agendamento)
        REFERENCES agendamento(id_agendamento) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS avaliacao_atendimento (
    id_avaliacao INT AUTO_INCREMENT PRIMARY KEY,
    id_agendamento INT NOT NULL UNIQUE,
    nota_nps TINYINT NOT NULL,
    comentario TEXT NULL,
    data_resposta DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_nota_nps CHECK (nota_nps BETWEEN 0 AND 10),
    CONSTRAINT fk_avaliacao_agendamento
        FOREIGN KEY (id_agendamento) REFERENCES agendamento (id_agendamento)
        ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_avaliacao_nota (nota_nps),
    INDEX idx_avaliacao_data_resposta (data_resposta)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 10. TABELA: pagamento (Transações Financeiras)
-- =====================================================================
CREATE TABLE IF NOT EXISTS pagamento (
    id_pagamento INT AUTO_INCREMENT PRIMARY KEY,
    id_agendamento INT NOT NULL,
    valor DECIMAL(10,2) NOT NULL,
    forma_pagamento ENUM('Dinheiro', 'Cartao_Credito', 'Cartao_Debito', 'Pix', 'Guia_Convenio') NOT NULL,
    status_pagamento ENUM('Pago', 'Pendente', 'Cancelado', 'Estornado') NOT NULL DEFAULT 'Pendente',
    data_pagamento DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_pagamento_agendamento
        FOREIGN KEY (id_agendamento) REFERENCES agendamento (id_agendamento)
        ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_pagamento_agendamento (id_agendamento),
    INDEX idx_pagamento_data (data_pagamento)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 11. TABELA: historico_status_agendamento (Auditoria de Ciclo de Vida)
-- =====================================================================
CREATE TABLE IF NOT EXISTS historico_status_agendamento (
    id_historico INT AUTO_INCREMENT PRIMARY KEY,
    id_agendamento INT NOT NULL,
    status_anterior ENUM('Agendado', 'Confirmado', 'Na Recepção', 'Em Atendimento', 'Concluído', 'Realizado', 'Cancelado', 'No_Show', 'Reagendado') NULL,
    status_novo ENUM('Agendado', 'Confirmado', 'Na Recepção', 'Em Atendimento', 'Concluído', 'Realizado', 'Cancelado', 'No_Show', 'Reagendado') NOT NULL,
    motivo VARCHAR(255) NULL,
    alterado_por VARCHAR(150) NOT NULL DEFAULT 'Sistema',
    id_usuario INT NULL,
    tipo_evento ENUM('CRIACAO','REAGENDAMENTO','CANCELAMENTO','STATUS') NULL,
    ocorrencia_anterior DATETIME NULL,
    ocorrencia_nova DATETIME NULL,
    data_alteracao DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_historico_agendamento
        FOREIGN KEY (id_agendamento) REFERENCES agendamento (id_agendamento)
        ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_historico_agendamento (id_agendamento),
    INDEX idx_historico_ag_status_tipo (id_agendamento, status_novo, tipo_evento)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 12. TABELA: bloqueio_agenda (Bloqueio de Horários/Indisponibilidades)
-- =====================================================================
CREATE TABLE IF NOT EXISTS bloqueio_agenda (
    id_bloqueio INT AUTO_INCREMENT PRIMARY KEY,
    id_profissional INT NOT NULL,
    data DATE NOT NULL,
    horario_inicio TIME NOT NULL,
    horario_fim TIME NOT NULL,
    motivo VARCHAR(255) NOT NULL DEFAULT 'Horário Bloqueado',
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_bloqueio_profissional
        FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional)
        ON DELETE CASCADE ON UPDATE CASCADE,
    INDEX idx_bloqueio_data_prof (data, id_profissional)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- TRIGGERS DE INTEGRIDADE AUTOMÁTICA EM AGENDAMENTO
-- =====================================================================

-- Auto-resolução de campos cruzados na inserção
DROP TRIGGER IF EXISTS trg_agendamento_bi;
DELIMITER //
CREATE TRIGGER trg_agendamento_bi
BEFORE INSERT ON agendamento
FOR EACH ROW
BEGIN
    -- 1. Resolver paciente_id / id_paciente caso apenas um venha informado
    IF (NEW.id_paciente IS NULL OR NEW.id_paciente = 0) AND COALESCE(NEW.paciente_uuid, '') <> '' THEN
        SET NEW.id_paciente = (SELECT id_paciente FROM paciente WHERE uuid = NEW.paciente_uuid LIMIT 1);
    ELSEIF COALESCE(NEW.paciente_uuid, '') = '' AND NEW.id_paciente IS NOT NULL THEN
        SET NEW.paciente_uuid = (SELECT uuid FROM paciente WHERE id_paciente = NEW.id_paciente LIMIT 1);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM paciente WHERE id_paciente = NEW.id_paciente AND uuid = NEW.paciente_uuid) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Identificadores do paciente inconsistentes';
    END IF;

    -- 2. Resolver data_hora_agendamento ou data + horario_inicio
    IF NEW.data IS NOT NULL AND NEW.horario_inicio IS NOT NULL THEN
        SET NEW.data_hora_agendamento = TIMESTAMP(NEW.data, NEW.horario_inicio);
    ELSEIF NEW.data IS NULL AND NEW.data_hora_agendamento IS NOT NULL THEN
        SET NEW.data = DATE(NEW.data_hora_agendamento);
        SET NEW.horario_inicio = TIME(NEW.data_hora_agendamento);
    END IF;

    -- 3. Calcular horário de término padrão se não fornecido
    IF NEW.horario_fim IS NULL THEN
        SET NEW.horario_fim = ADDTIME(NEW.horario_inicio, SEC_TO_TIME(COALESCE(
            (SELECT duracao_minutos * 60 FROM procedimento WHERE id_procedimento = NEW.id_procedimento LIMIT 1),
            3600
        )));
    END IF;

    -- 4. Preço padrão do procedimento se valor_cobrado estiver zerado
    IF NEW.valor_cobrado IS NULL OR NEW.valor_cobrado = 0.00 THEN
        SET NEW.valor_cobrado = COALESCE(
            (SELECT preco FROM procedimento WHERE id_procedimento = NEW.id_procedimento LIMIT 1),
            200.00
        );
    END IF;
    IF NEW.horario_fim <= NEW.horario_inicio THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Intervalo de agendamento invalido';
    END IF;
END //
DELIMITER ;

-- Sincronia de data e hora em atualizações
DROP TRIGGER IF EXISTS trg_agendamento_bu;
DELIMITER //
CREATE TRIGGER trg_agendamento_bu
BEFORE UPDATE ON agendamento
FOR EACH ROW
BEGIN
    IF NOT EXISTS (SELECT 1 FROM paciente WHERE id_paciente = NEW.id_paciente AND uuid = NEW.paciente_uuid) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Identificadores do paciente inconsistentes';
    END IF;
    IF NEW.data != OLD.data OR NEW.horario_inicio != OLD.horario_inicio THEN
        SET NEW.data_hora_agendamento = TIMESTAMP(NEW.data, NEW.horario_inicio);
    ELSEIF NEW.data_hora_agendamento != OLD.data_hora_agendamento THEN
        SET NEW.data = DATE(NEW.data_hora_agendamento);
        SET NEW.horario_inicio = TIME(NEW.data_hora_agendamento);
    END IF;
    IF NEW.horario_fim <= NEW.horario_inicio THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Intervalo de agendamento invalido';
    END IF;
END //
DELIMITER ;

-- Histórico de status é gravado transacionalmente pela aplicação em gravarHistorico()
DROP TRIGGER IF EXISTS trg_agendamento_historico_status;

SET FOREIGN_KEY_CHECKS = @OLD_FOREIGN_KEY_CHECKS;


-- =====================================================================
-- 13. TABELA: jornada_profissional (Expediente e Intervalos - IK-14)
-- =====================================================================
CREATE TABLE IF NOT EXISTS jornada_profissional (
    id_jornada INT AUTO_INCREMENT PRIMARY KEY,
    id_profissional INT NOT NULL,
    dia_semana TINYINT NOT NULL COMMENT '0=Domingo, 1=Segunda, ..., 6=Sabado',
    ativo TINYINT(1) NOT NULL DEFAULT 1,
    horario_inicio TIME NOT NULL DEFAULT '08:00:00',
    horario_fim TIME NOT NULL DEFAULT '18:00:00',
    intervalo_inicio TIME NULL DEFAULT '12:00:00',
    intervalo_fim TIME NULL DEFAULT '13:00:00',
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_jornada_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE CASCADE,
    CONSTRAINT chk_jornada_dia CHECK (dia_semana BETWEEN 0 AND 6),
    UNIQUE KEY uq_jornada_prof_dia (id_profissional, dia_semana)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 14. TABELA: excecao_disponibilidade (Feriados e Horários Especiais - IK-83)
-- =====================================================================
CREATE TABLE IF NOT EXISTS excecao_disponibilidade (
    id_excecao INT AUTO_INCREMENT PRIMARY KEY,
    data DATE NOT NULL,
    id_profissional INT NULL,
    tipo_excecao ENUM('Fechado', 'Horario_Especial') NOT NULL DEFAULT 'Fechado',
    horario_inicio TIME NULL,
    horario_fim TIME NULL,
    motivo VARCHAR(255) NOT NULL DEFAULT 'Feriado / Recesso',
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_excecao_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE CASCADE,
    INDEX idx_excecao_data (data)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Alinhamento idempotente para bancos existentes criados por versões antigas da API.
ALTER TABLE agendamento ALTER COLUMN id_paciente SET DEFAULT 0;
SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE bloqueio_agenda ADD CONSTRAINT fk_bloqueio_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE CASCADE ON UPDATE CASCADE') FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bloqueio_agenda' AND COLUMN_NAME = 'id_profissional' AND REFERENCED_TABLE_NAME = 'profissional');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;
SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE profissional_procedimento ADD CONSTRAINT fk_pp_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE CASCADE ON UPDATE CASCADE') FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'profissional_procedimento' AND COLUMN_NAME = 'id_profissional' AND REFERENCED_TABLE_NAME = 'profissional');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;
SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE profissional_procedimento ADD CONSTRAINT fk_pp_procedimento FOREIGN KEY (id_procedimento) REFERENCES procedimento (id_procedimento) ON DELETE CASCADE ON UPDATE CASCADE') FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'profissional_procedimento' AND COLUMN_NAME = 'id_procedimento' AND REFERENCED_TABLE_NAME = 'procedimento');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

-- Fotografias diárias: capacidade passada não muda com novas jornadas.
CREATE TABLE IF NOT EXISTS agenda_capacidade_snapshot (
 data DATE NOT NULL, especialidade INT NOT NULL, minutos INT NOT NULL,
 atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY(data, especialidade)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS usuario (
    id_usuario INT AUTO_INCREMENT PRIMARY KEY,
    nome VARCHAR(150) NOT NULL,
    login VARCHAR(100) NULL UNIQUE,
    email VARCHAR(150) NOT NULL UNIQUE,
    email_verificado BOOLEAN NOT NULL DEFAULT FALSE,
    email_verificado_em DATETIME NULL,
    senha_hash VARCHAR(255) NULL,
    precisa_trocar_senha BOOLEAN NOT NULL DEFAULT FALSE,
    perfil ENUM('ADMIN', 'RECEPCAO', 'PROFISSIONAL') NOT NULL DEFAULT 'RECEPCAO',
    id_profissional INT NULL UNIQUE,
    ativo BOOLEAN NOT NULL DEFAULT TRUE,
    criado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_usuario_profissional
        FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE usuario ADD COLUMN id_profissional INT NULL UNIQUE AFTER perfil, ADD CONSTRAINT fk_usuario_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE SET NULL ON UPDATE CASCADE') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuario' AND COLUMN_NAME = 'id_profissional');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE usuario ADD COLUMN login VARCHAR(100) NULL UNIQUE AFTER nome') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuario' AND COLUMN_NAME = 'login');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE usuario ADD COLUMN email_verificado BOOLEAN NOT NULL DEFAULT FALSE AFTER email') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuario' AND COLUMN_NAME = 'email_verificado');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE usuario ADD COLUMN email_verificado_em DATETIME NULL AFTER email_verificado') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuario' AND COLUMN_NAME = 'email_verificado_em');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

ALTER TABLE usuario MODIFY COLUMN senha_hash VARCHAR(255) NULL;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE usuario ADD COLUMN precisa_trocar_senha BOOLEAN NOT NULL DEFAULT FALSE AFTER senha_hash') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'usuario' AND COLUMN_NAME = 'precisa_trocar_senha');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

CREATE TABLE IF NOT EXISTS token_acao_usuario (
    id_token INT AUTO_INCREMENT PRIMARY KEY,
    token_hash BINARY(32) NOT NULL UNIQUE,
    id_usuario INT NOT NULL,
    tipo ENUM('ATIVACAO_CONTA', 'REDEFINICAO_SENHA', 'CONFIRMACAO_EMAIL') NOT NULL,
    email_destino VARCHAR(150) NOT NULL,
    expira_em DATETIME NOT NULL,
    usado_em DATETIME NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    criado_por_id INT NULL,
    INDEX idx_token_usuario_tipo (id_usuario, tipo, usado_em, expira_em),
    INDEX idx_token_expira (expira_em),
    CONSTRAINT fk_token_acao_usuario
        FOREIGN KEY (id_usuario) REFERENCES usuario (id_usuario)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE paciente ADD COLUMN rg VARCHAR(30) NULL AFTER cpf') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'paciente' AND COLUMN_NAME = 'rg');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE paciente ADD COLUMN filiacao VARCHAR(255) NULL AFTER sexo') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'paciente' AND COLUMN_NAME = 'filiacao');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

SET @ikigai_ddl = (SELECT IF(COUNT(*) > 0, 'SELECT 1', 'ALTER TABLE paciente ADD COLUMN naturalidade VARCHAR(120) NULL AFTER filiacao') FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'paciente' AND COLUMN_NAME = 'naturalidade');
PREPARE ikigai_stmt FROM @ikigai_ddl;
EXECUTE ikigai_stmt;
DEALLOCATE PREPARE ikigai_stmt;

CREATE TABLE IF NOT EXISTS prontuario_consulta (
    id_prontuario INT AUTO_INCREMENT PRIMARY KEY,
    id_agendamento INT NOT NULL UNIQUE,
    paciente_uuid VARCHAR(36) NOT NULL,
    id_profissional INT NOT NULL,
    autor_id INT NULL,
    autor_nome VARCHAR(150) NULL,
    anamnese TEXT NULL,
    exame_fisico TEXT NULL,
    hipoteses_diagnosticas TEXT NULL,
    prescricoes TEXT NULL,
    evolucao TEXT NULL,
    exames_laudos TEXT NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_prontuario_agendamento FOREIGN KEY (id_agendamento) REFERENCES agendamento (id_agendamento) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_prontuario_paciente FOREIGN KEY (paciente_uuid) REFERENCES paciente (uuid) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_prontuario_profissional FOREIGN KEY (id_profissional) REFERENCES profissional (id_profissional) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_prontuario_autor FOREIGN KEY (autor_id) REFERENCES usuario (id_usuario) ON DELETE SET NULL ON UPDATE CASCADE,
    INDEX idx_prontuario_paciente_prof (paciente_uuid, id_profissional)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Trilha append-only de versões do prontuário por consulta (LGPD / imutabilidade clínica)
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Trilha append-only de auditoria de segurança e acessos sensíveis (LGPD)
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessao_usuario (
    identificador BINARY(32) PRIMARY KEY,
    id_usuario INT NOT NULL,
    expira_em DATETIME NOT NULL,
    KEY idx_sessao_usuario_expiracao (id_usuario, expira_em),
    KEY idx_sessao_usuario_expira (expira_em),
    CONSTRAINT fk_sessao_usuario FOREIGN KEY (id_usuario) REFERENCES usuario(id_usuario) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS expediente_clinica (
  dia_semana TINYINT PRIMARY KEY,
  ativo BOOLEAN NOT NULL,
  horario_inicio TIME NOT NULL,
  horario_fim TIME NOT NULL,
  intervalo_inicio TIME NULL,
  intervalo_fim TIME NULL
) ENGINE=InnoDB;

-- A evolução clínica é versionada na mesma transação que atualiza o paciente.
CREATE TABLE IF NOT EXISTS paciente_evolucao (
    paciente_uuid VARCHAR(36) NOT NULL,
    versao INT NOT NULL,
    autor_id INT NOT NULL,
    autor_nome VARCHAR(150) NOT NULL,
    anterior JSON NOT NULL,
    posterior JSON NOT NULL,
    registrado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (paciente_uuid, versao),
    CONSTRAINT fk_evolucao_paciente FOREIGN KEY (paciente_uuid) REFERENCES paciente (uuid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS revisao_clinica (
    recurso VARCHAR(32) PRIMARY KEY,
    revisao BIGINT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- =====================================================================
-- 15. TABELAS WHATSAPP ETAPA 2: SESSÃO CONVERSACIONAL E IDEMPOTÊNCIA DURÁVEL
-- =====================================================================
CREATE TABLE IF NOT EXISTS whatsapp_sessao_conversa (
    conversation_id VARCHAR(64) PRIMARY KEY,
    telefone_hash VARCHAR(64) NOT NULL,
    id_sessao_chatbot INT NULL,
    paciente_uuid VARCHAR(36) NULL,
    etapa VARCHAR(60) NOT NULL DEFAULT 'MENU_PRINCIPAL',
    intencao_atual VARCHAR(30) NOT NULL DEFAULT 'menu',
    contexto_json TEXT NULL,
    expira_em DATETIME NOT NULL,
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_whatsapp_sessao_expira (expira_em),
    INDEX idx_whatsapp_sessao_atualizado (atualizado_em),
    INDEX idx_whatsapp_sessao_paciente (paciente_uuid),
    CONSTRAINT fk_whatsapp_sessao_chatbot
        FOREIGN KEY (id_sessao_chatbot) REFERENCES sessao_chatbot (id_sessao)
        ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS whatsapp_evento_processado (
    message_id VARCHAR(100) PRIMARY KEY,
    conversation_id VARCHAR(64) NOT NULL,
    origem VARCHAR(40) NOT NULL,
    intencao VARCHAR(30) NOT NULL DEFAULT 'menu',
    resposta TEXT NULL,
    estado_envio ENUM('PROCESSANDO', 'ENVIADO', 'FALHA') NOT NULL DEFAULT 'PROCESSANDO',
    criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expira_em DATETIME NOT NULL,
    INDEX idx_whatsapp_evento_expira (expira_em),
    INDEX idx_whatsapp_evento_conversa (conversation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
