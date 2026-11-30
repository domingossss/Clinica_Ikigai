import { randomUUID } from 'node:crypto';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import poolPadrao, { ErroOperacao } from '../../config/database.js';
import { carregarJanelasAgenda, obterJanelasAgenda } from '../janelasAgenda.js';
import { publicarAlteracao } from '../alteracoesClinica.js';
import { transacaoAgenda } from '../reservasAgenda.js';
import { sanitizarTexto, validarCPF, validarFormatoData } from '../../middleware/security.js';
import {
  converterHorarioParaMinutos,
  converterMinutosParaHorario,
  horarioCabeNasJanelas,
} from '../../utils/validation.js';
import {
  DEFAULT_EVENT_TTL_MS,
  DEFAULT_SESSION_TTL_MS,
  adicionarDiasDataIso,
  extrairDigitosCpf,
  formatarDataHoraMySql,
  telefonesEquivalentes,
  variantesTelefoneBr,
} from './helpers.js';
import type {
  ConversationContext,
  ConversationStep,
  Intent,
  ResultadoAutenticacaoPaciente,
  WhatsAppAgendamentoResumo,
  WhatsAppAvaliacaoNps,
  WhatsAppClinicRepository,
  WhatsAppConversationSession,
  WhatsAppPaciente,
  WhatsAppProcedimento,
  WhatsAppProcessedEventRecord,
  WhatsAppProfissional,
} from './types.js';

/**
 * Implementação MySQL real transacional, conectada diretamente às tabelas oficiais:
 * `agendamento`, `paciente`, `profissional`, `procedimento`, `profissional_procedimento`,
 * `bloqueio_agenda`, `jornada_profissional`, `excecao_disponibilidade`, `expediente_clinica`,
 * `historico_status_agendamento`, `comunicacao_agendamento`, `sessao_chatbot`,
 * `whatsapp_sessao_conversa` e `whatsapp_evento_processado`.
 */
export class MySqlWhatsAppClinicRepository implements WhatsAppClinicRepository {
  private tabelasVerificadas = false;

  constructor(
    private readonly dbPool: Pool = poolPadrao,
    private readonly sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    private readonly eventTtlMs = DEFAULT_EVENT_TTL_MS
  ) {}

  private async garantirTabelasConversacao(): Promise<void> {
    if (this.tabelasVerificadas) return;
    // Em produção, as tabelas devem ser criadas via db:migrate (menor privilégio de banco).
    if (process.env.NODE_ENV === 'production') {
      this.tabelasVerificadas = true;
      return;
    }
    try {
      // Verifica via SELECT (compatível com usuário de menor privilégio sem GRANT CREATE)
      await this.dbPool.query('SELECT 1 FROM whatsapp_sessao_conversa LIMIT 1');
      await this.dbPool.query('SELECT 1 FROM whatsapp_evento_processado LIMIT 1');
      this.tabelasVerificadas = true;
      return;
    } catch (err: unknown) {
      if ((err as { code?: string })?.code !== 'ER_NO_SUCH_TABLE') {
        throw err;
      }
      throw new ErroOperacao(
        503,
        'Tabelas operacionais do WhatsApp não encontradas. Execute "npm run db:migrate" com conta administrativa.'
      );
    }
  }

  private async executarTransacaoAgenda<T>(
    ids: number[],
    executar: (conexao: PoolConnection) => Promise<T>
  ): Promise<T> {
    if (this.dbPool === poolPadrao) {
      return transacaoAgenda(ids, executar);
    }
    const conexao = await this.dbPool.getConnection();
    let descartar = false;
    try {
      await conexao.beginTransaction();
      for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
        const [rows] = await conexao.query<RowDataPacket[]>(
          'SELECT id_profissional FROM profissional WHERE id_profissional = ? FOR UPDATE',
          [id]
        );
        if (!rows.length) throw new ErroOperacao(404, 'Profissional não encontrado.');
      }
      const resultado = await executar(conexao);
      await conexao.commit();
      return resultado;
    } catch (error) {
      try {
        await conexao.rollback();
      } catch {
        descartar = true;
        conexao.destroy();
      }
      throw error;
    } finally {
      if (!descartar) conexao.release();
    }
  }

  async iniciarProcessamentoEvento(
    messageId: string,
    conversationId: string,
    origin: string,
    nowMs = Date.now()
  ): Promise<
    | { status: 'NOVO' }
    | { status: 'DUPLICADO'; registro: WhatsAppProcessedEventRecord }
    | { status: 'EM_ANDAMENTO' }
  > {
    await this.garantirTabelasConversacao();
    const agoraSql = formatarDataHoraMySql(nowMs);
    const expiraSql = formatarDataHoraMySql(nowMs + this.eventTtlMs);

    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT message_id, conversation_id, origem, intencao, resposta, estado_envio,
              DATE_FORMAT(expira_em, '%Y-%m-%d %H:%i:%s') AS expira_em
       FROM whatsapp_evento_processado
       WHERE message_id = ? LIMIT 1`,
      [messageId]
    );

    if (rows.length > 0) {
      const atual = rows[0];
      if (atual.estado_envio === 'ENVIADO' && atual.expira_em > agoraSql) {
        return {
          status: 'DUPLICADO',
          registro: {
            messageId: atual.message_id,
            conversationId: atual.conversation_id,
            origin: atual.origem,
            intent: atual.intencao as Intent,
            reply: atual.resposta || '',
            step: 'MENU_PRINCIPAL',
            statusEnvio: 'ENVIADO'
          }
        };
      }
      if (atual.estado_envio === 'PROCESSANDO' && atual.expira_em > agoraSql) {
        return { status: 'EM_ANDAMENTO' };
      }
      // Aquisição condicional atômica (evita TOCTOU quando dois workers disputam evento expirado)
      const [resUpdate] = await this.dbPool.query<ResultSetHeader>(
        `UPDATE whatsapp_evento_processado
         SET estado_envio = 'PROCESSANDO', conversation_id = ?, origem = ?, expira_em = ?
         WHERE message_id = ? AND (expira_em <= ? OR estado_envio = 'FALHA')`,
        [conversationId, origin, expiraSql, messageId, agoraSql]
      );
      if (resUpdate && typeof resUpdate.affectedRows === 'number' && resUpdate.affectedRows === 0) {
        return { status: 'EM_ANDAMENTO' };
      }
      return { status: 'NOVO' };
    }

    try {
      await this.dbPool.query(
        `INSERT INTO whatsapp_evento_processado
         (message_id, conversation_id, origem, intencao, resposta, estado_envio, expira_em)
         VALUES (?, ?, ?, 'menu', NULL, 'PROCESSANDO', ?)`,
        [messageId, conversationId, origin, expiraSql]
      );
      return { status: 'NOVO' };
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === 'ER_DUP_ENTRY') {
        return { status: 'EM_ANDAMENTO' };
      }
      throw error;
    }
  }

  async concluirProcessamentoEvento(
    registro: WhatsAppProcessedEventRecord,
    nowMs = Date.now()
  ): Promise<void> {
    await this.garantirTabelasConversacao();
    const expiraSql = formatarDataHoraMySql(nowMs + this.eventTtlMs);
    await this.dbPool.query(
      `UPDATE whatsapp_evento_processado
       SET intencao = ?, resposta = ?, estado_envio = 'ENVIADO', expira_em = ?
       WHERE message_id = ?`,
      [registro.intent, registro.reply, expiraSql, registro.messageId]
    );
  }

  async cancelarProcessamentoEvento(messageId: string): Promise<void> {
    await this.garantirTabelasConversacao();
    await this.dbPool.query('DELETE FROM whatsapp_evento_processado WHERE message_id = ?', [messageId]);
  }

  async obterOuCriarSessao(
    conversationId: string,
    telefoneHash: string,
    nowMs = Date.now()
  ): Promise<WhatsAppConversationSession> {
    await this.garantirTabelasConversacao();
    const agoraSql = formatarDataHoraMySql(nowMs);
    const expiraEmMs = nowMs + this.sessionTtlMs;
    const expiraSql = formatarDataHoraMySql(expiraEmMs);

    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT s.conversation_id, s.telefone_hash, s.id_sessao_chatbot, s.paciente_uuid,
              s.etapa, s.intencao_atual, s.contexto_json,
              DATE_FORMAT(s.expira_em, '%Y-%m-%d %H:%i:%s') AS expira_em,
              p.nome AS paciente_nome
       FROM whatsapp_sessao_conversa s
       LEFT JOIN paciente p ON p.uuid = s.paciente_uuid
       WHERE s.conversation_id = ? LIMIT 1`,
      [conversationId]
    );

    if (rows.length > 0 && rows[0].expira_em > agoraSql) {
      const r = rows[0];
      let contexto: ConversationContext = {};
      if (r.contexto_json) {
        try {
          contexto = JSON.parse(r.contexto_json);
        } catch {
          contexto = {};
        }
      }
      return {
        conversationId: r.conversation_id,
        telefoneHash: r.telefone_hash,
        idSessaoChatbot: r.id_sessao_chatbot ? Number(r.id_sessao_chatbot) : null,
        pacienteUuid: r.paciente_uuid || null,
        pacienteNome: r.paciente_nome || null,
        etapa: (r.etapa as ConversationStep) || 'MENU_PRINCIPAL',
        intencaoAtual: (r.intencao_atual as Intent) || 'menu',
        contexto,
        expiraEmMs
      };
    }

    // Se havia sessão anterior expirada em andamento (sem transbordo humano pendente), marcar como Abandonada no funil
    if (rows.length > 0 && rows[0].id_sessao_chatbot) {
      await this.dbPool.query(
        `UPDATE sessao_chatbot
         SET status_sessao = 'Abandonada', data_hora_fim = COALESCE(data_hora_fim, ?)
         WHERE id_sessao = ? AND status_sessao = 'Em_Andamento' AND escalonado_humano = 0`,
        [agoraSql, rows[0].id_sessao_chatbot]
      );
    }

    const identificadorChat = `WA-${conversationId.slice(0, 18)}-${nowMs}`;
    const [chatInsert] = await this.dbPool.query<ResultSetHeader>(
      `INSERT INTO sessao_chatbot (identificador_chat, data_hora_inicio, status_sessao, escalonado_humano)
       VALUES (?, ?, 'Em_Andamento', 0)`,
      [identificadorChat, agoraSql]
    );
    const idSessaoChatbot = chatInsert.insertId || null;

    const novaSessao: WhatsAppConversationSession = {
      conversationId,
      telefoneHash,
      idSessaoChatbot,
      pacienteUuid: null,
      pacienteNome: null,
      etapa: 'MENU_PRINCIPAL',
      intencaoAtual: 'menu',
      contexto: {},
      expiraEmMs
    };

    await this.dbPool.query(
      `INSERT INTO whatsapp_sessao_conversa
       (conversation_id, telefone_hash, id_sessao_chatbot, paciente_uuid, etapa, intencao_atual, contexto_json, expira_em)
       VALUES (?, ?, ?, NULL, 'MENU_PRINCIPAL', 'menu', '{}', ?)
       ON DUPLICATE KEY UPDATE
         telefone_hash = VALUES(telefone_hash),
         id_sessao_chatbot = VALUES(id_sessao_chatbot),
         paciente_uuid = NULL,
         etapa = 'MENU_PRINCIPAL',
         intencao_atual = 'menu',
         contexto_json = '{}',
         expira_em = VALUES(expira_em)`,
      [conversationId, telefoneHash, idSessaoChatbot, expiraSql]
    );

    return novaSessao;
  }

  async salvarSessao(
    sessao: WhatsAppConversationSession,
    opcoes?: {
      statusSessaoChatbot?: 'Em_Andamento' | 'Agendamento_Concluido' | 'Duvida_Resolvida' | 'Abandonada' | 'Erro_Sistema';
      escalonadoHumano?: boolean;
    },
    nowMs = Date.now()
  ): Promise<void> {
    await this.garantirTabelasConversacao();
    const expiraSql = formatarDataHoraMySql(nowMs + this.sessionTtlMs);
    const agoraSql = formatarDataHoraMySql(nowMs);

    await this.dbPool.query(
      `INSERT INTO whatsapp_sessao_conversa
       (conversation_id, telefone_hash, id_sessao_chatbot, paciente_uuid, etapa, intencao_atual, contexto_json, expira_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         id_sessao_chatbot = VALUES(id_sessao_chatbot),
         paciente_uuid = VALUES(paciente_uuid),
         etapa = VALUES(etapa),
         intencao_atual = VALUES(intencao_atual),
         contexto_json = VALUES(contexto_json),
         expira_em = VALUES(expira_em)`,
      [
        sessao.conversationId,
        sessao.telefoneHash,
        sessao.idSessaoChatbot,
        sessao.pacienteUuid,
        sessao.etapa,
        sessao.intencaoAtual,
        JSON.stringify(sessao.contexto || {}),
        expiraSql
      ]
    );

    if (sessao.idSessaoChatbot && opcoes) {
      if (opcoes.statusSessaoChatbot) {
        const finalizar = opcoes.statusSessaoChatbot !== 'Em_Andamento';
        await this.dbPool.query(
          `UPDATE sessao_chatbot
           SET status_sessao = ?,
               data_hora_fim = IF(?, ?, NULL),
               escalonado_humano = IF(? IS NOT NULL, ?, escalonado_humano)
           WHERE id_sessao = ?`,
          [
            opcoes.statusSessaoChatbot,
            finalizar,
            agoraSql,
            opcoes.escalonadoHumano !== undefined ? 1 : null,
            opcoes.escalonadoHumano ? 1 : 0,
            sessao.idSessaoChatbot
          ]
        );
      } else if (opcoes.escalonadoHumano === true) {
        await this.dbPool.query(
          `UPDATE sessao_chatbot
           SET escalonado_humano = 1,
               status_sessao = 'Em_Andamento',
               data_hora_fim = NULL
           WHERE id_sessao = ?`,
          [sessao.idSessaoChatbot]
        );
      } else if (opcoes.escalonadoHumano === false) {
        await this.dbPool.query(
          `UPDATE sessao_chatbot SET escalonado_humano = 0 WHERE id_sessao = ?`,
          [sessao.idSessaoChatbot]
        );
      }

      if (opcoes.escalonadoHumano === true && this.dbPool === poolPadrao) {
        void publicarAlteracao('comunicacoes');
      }
    }
  }

  private mapRowPaciente(row: RowDataPacket): WhatsAppPaciente {
    return {
      id_paciente: Number(row.id_paciente),
      uuid: String(row.uuid),
      nome_completo: String(row.nome),
      cpf: row.cpf ? String(row.cpf).replace(/\D/g, '') : null,
      telefone: String(row.telefone || ''),
      whatsapp: String(row.whatsapp || ''),
      etapa_tratamento: String(row.etapa_tratamento || 'Avaliação'),
      atendimento_status: row.atendimento_status === 'IA' ? 'IA' : 'Humano'
    };
  }

  async identificarPacientePorTelefone(
    phone: string
  ): Promise<{ uuid: string; nome: string; totalMatches: number } | null> {
    const variantes = variantesTelefoneBr(phone);
    if (!variantes.length) return null;
    const placeholders = variantes.map(() => '?').join(', ');
    let [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT uuid, nome
       FROM paciente
       WHERE whatsapp IN (${placeholders}) OR telefone IN (${placeholders})
       ORDER BY id_paciente DESC
       LIMIT 5`,
      [...variantes, ...variantes]
    );
    if (!rows.length) {
      [rows] = await this.dbPool.query<RowDataPacket[]>(
        `SELECT uuid, nome
         FROM paciente
         WHERE REGEXP_REPLACE(COALESCE(whatsapp, ''), '[^0-9]', '') IN (${placeholders})
            OR REGEXP_REPLACE(COALESCE(telefone, ''), '[^0-9]', '') IN (${placeholders})
         ORDER BY id_paciente DESC
         LIMIT 5`,
        [...variantes, ...variantes]
      );
    }
    if (!rows.length) return null;
    const principal = rows[0];
    return {
      uuid: String(principal.uuid),
      nome: rows.length === 1 ? String(principal.nome) : `${String(principal.nome)} (+${rows.length - 1})`,
      totalMatches: rows.length
    };
  }

  async autenticarPacientePorTelefoneECpf(
    phone: string,
    cpfInput: string
  ): Promise<ResultadoAutenticacaoPaciente> {
    const cpfDigitos = extrairDigitosCpf(cpfInput);
    if (!cpfDigitos) {
      return { status: 'CPF_INVALIDO' };
    }

    const variantes = variantesTelefoneBr(phone);
    if (!variantes.length) {
      return { status: 'NAO_ENCONTRADO' };
    }
    const placeholders = variantes.map(() => '?').join(', ');

    let [rowsTelefone] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT id_paciente, uuid, nome, cpf, telefone, whatsapp, etapa_tratamento, atendimento_status
       FROM paciente
       WHERE whatsapp IN (${placeholders}) OR telefone IN (${placeholders})`,
      [...variantes, ...variantes]
    );
    if (!rowsTelefone.length) {
      [rowsTelefone] = await this.dbPool.query<RowDataPacket[]>(
        `SELECT id_paciente, uuid, nome, cpf, telefone, whatsapp, etapa_tratamento, atendimento_status
         FROM paciente
         WHERE REGEXP_REPLACE(COALESCE(whatsapp, ''), '[^0-9]', '') IN (${placeholders})
            OR REGEXP_REPLACE(COALESCE(telefone, ''), '[^0-9]', '') IN (${placeholders})`,
        [...variantes, ...variantes]
      );
    }

    const vinculados = rowsTelefone.map(r => this.mapRowPaciente(r));

    if (cpfDigitos.length === 4) {
      const matches = vinculados.filter(p => p.cpf && p.cpf.endsWith(cpfDigitos));
      if (matches.length === 1) {
        return { status: 'AUTENTICADO', paciente: matches[0] };
      }
      if (matches.length > 1) {
        return { status: 'CPF_AMBIGUO_EXIGE_COMPLETO' };
      }
      return { status: 'NAO_ENCONTRADO' };
    }

    const matchMesmoTel = vinculados.find(p => p.cpf === cpfDigitos);
    if (matchMesmoTel) {
      return { status: 'AUTENTICADO', paciente: matchMesmoTel };
    }

    const cpfFormatado = `${cpfDigitos.slice(0, 3)}.${cpfDigitos.slice(3, 6)}.${cpfDigitos.slice(6, 9)}-${cpfDigitos.slice(9, 11)}`;
    const [rowsCpf] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT id_paciente, uuid, nome, cpf, telefone, whatsapp, etapa_tratamento, atendimento_status
       FROM paciente
       WHERE cpf IN (?, ?) LIMIT 1`,
      [cpfDigitos, cpfFormatado]
    );

    if (rowsCpf.length > 0) {
      const p = this.mapRowPaciente(rowsCpf[0]);
      if (telefonesEquivalentes(p.whatsapp, phone) || telefonesEquivalentes(p.telefone, phone)) {
        return { status: 'AUTENTICADO', paciente: p };
      }
      return { status: 'CPF_VINCULADO_OUTRO_TELEFONE' };
    }

    if (!validarCPF(cpfDigitos)) {
      return { status: 'CPF_INVALIDO' };
    }

    return { status: 'NOVO_PACIENTE_CPF_VALIDO', cpfLimpo: cpfDigitos };
  }

  async obterPacientePorUuid(uuid: string): Promise<WhatsAppPaciente | null> {
    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT id_paciente, uuid, nome, cpf, telefone, whatsapp, etapa_tratamento, atendimento_status
       FROM paciente WHERE uuid = ? LIMIT 1`,
      [uuid]
    );
    if (!rows.length) return null;
    return this.mapRowPaciente(rows[0]);
  }

  async cadastrarPacienteRapidoWhatsApp(params: {
    nomeCompleto: string;
    cpf: string;
    whatsapp: string;
  }): Promise<WhatsAppPaciente> {
    const nomeSanitizado = sanitizarTexto(params.nomeCompleto);
    if (!nomeSanitizado || nomeSanitizado.length < 3 || nomeSanitizado.length > 150) {
      throw new ErroOperacao(400, 'Informe um nome completo válido.');
    }
    const cpfLimpo = params.cpf.replace(/\D/g, '');
    if (!validarCPF(cpfLimpo)) {
      throw new ErroOperacao(400, 'CPF inválido.');
    }
    const whatsappLimpo = params.whatsapp.replace(/\D/g, '');
    const uuid = randomUUID();

    const [res] = await this.dbPool.query<ResultSetHeader>(
      `INSERT INTO paciente (uuid, nome, cpf, telefone, whatsapp, endereco, etapa_tratamento, atendimento_status)
       VALUES (?, ?, ?, ?, ?, 'Pré-cadastro via WhatsApp - Aguardando dados completos na recepção', 'Avaliação', 'IA')`,
      [uuid, nomeSanitizado, cpfLimpo, whatsappLimpo, whatsappLimpo]
    );

    return {
      id_paciente: res.insertId,
      uuid,
      nome_completo: nomeSanitizado,
      cpf: cpfLimpo,
      telefone: whatsappLimpo,
      whatsapp: whatsappLimpo,
      etapa_tratamento: 'Avaliação',
      atendimento_status: 'IA'
    };
  }

  async listarProcedimentosAtivosComProfissionais(): Promise<WhatsAppProcedimento[]> {
    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT DISTINCT
         p.id_procedimento AS id,
         p.nome,
         p.duracao_minutos,
         p.preco,
         p.id_especialidade AS categoria_id,
         COALESCE(e.nome, 'Geral') AS categoria_nome,
         p.ativo
       FROM procedimento p
       LEFT JOIN especialidade e ON e.id_especialidade = p.id_especialidade
       INNER JOIN profissional_procedimento pp ON pp.id_procedimento = p.id_procedimento
       INNER JOIN profissional pr ON pr.id_profissional = pp.id_profissional
       WHERE p.ativo = 1 AND pr.ativo = 1 AND pp.ativo_profissional = 1
       ORDER BY p.id_procedimento ASC`
    );

    return rows.map(r => ({
      id: Number(r.id),
      nome: String(r.nome),
      duracao_minutos: Number(r.duracao_minutos),
      preco: Number(r.preco),
      categoria_id: Number(r.categoria_id),
      categoria_nome: String(r.categoria_nome),
      ativo: Number(r.ativo)
    }));
  }

  async listarProfissionaisAtivosPorProcedimento(procedimentoId: number): Promise<WhatsAppProfissional[]> {
    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT pr.id_profissional AS id,
              pr.nome,
              COALESCE(pr.especialidade_principal, 'Especialista') AS especialidade,
              pr.ativo
       FROM profissional pr
       INNER JOIN profissional_procedimento pp ON pp.id_profissional = pr.id_profissional
       INNER JOIN procedimento p ON p.id_procedimento = pp.id_procedimento
       WHERE pp.id_procedimento = ? AND pr.ativo = 1 AND p.ativo = 1 AND pp.ativo_profissional = 1
       ORDER BY pr.id_profissional ASC`,
      [procedimentoId]
    );

    return rows.map(r => ({
      id: Number(r.id),
      nome: String(r.nome),
      especialidade: String(r.especialidade),
      ativo: Number(r.ativo)
    }));
  }

  async listarHorariosDisponiveis(
    profissionalId: number,
    procedimentoId: number,
    data: string,
    pacienteUuid?: string | null,
    ignorarAgendamentoId = 0
  ): Promise<{ horarios: string[]; duracaoMinutos: number; preco: number }> {
    if (!validarFormatoData(data)) {
      throw new ErroOperacao(400, 'Data inválida. Use YYYY-MM-DD.');
    }

    const [servicos] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT duracao_minutos, preco, ativo FROM procedimento WHERE id_procedimento = ?',
      [procedimentoId]
    );
    if (!servicos.length || (!servicos[0].ativo && ignorarAgendamentoId === 0)) {
      throw new ErroOperacao(400, 'Procedimento inativo ou não cadastrado.');
    }

    const [profs] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT ativo FROM profissional WHERE id_profissional = ?',
      [profissionalId]
    );
    const [vinculos] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT duracao_minutos_profissional, preco_profissional, ativo_profissional
       FROM profissional_procedimento
       WHERE id_profissional = ? AND id_procedimento = ?`,
      [profissionalId, procedimentoId]
    );
    if (
      !profs.length ||
      !profs[0].ativo ||
      !vinculos.length ||
      (Number(vinculos[0].ativo_profissional ?? 1) === 0 && ignorarAgendamentoId === 0)
    ) {
      throw new ErroOperacao(400, 'Profissional inativo ou não habilitado.');
    }

    const janelas = await obterJanelasAgenda(this.dbPool, profissionalId, data, false);
    const [agendamentos] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
              TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
       FROM agendamento
       WHERE id_profissional = ? AND data = ? AND id_agendamento <> ? AND status <> 'Cancelado'`,
      [profissionalId, data, ignorarAgendamentoId]
    );
    const [bloqueios] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
              TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
       FROM bloqueio_agenda
       WHERE id_profissional = ? AND data = ?`,
      [profissionalId, data]
    );

    let agendamentosPaciente: RowDataPacket[] = [];
    if (pacienteUuid) {
      const [agPac] = await this.dbPool.query<RowDataPacket[]>(
        `SELECT TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
         FROM agendamento
         WHERE paciente_uuid = ? AND data = ? AND id_agendamento <> ? AND status <> 'Cancelado'`,
        [pacienteUuid, data, ignorarAgendamentoId]
      );
      agendamentosPaciente = agPac;
    }

    const duracaoMinutos = Number(vinculos[0].duracao_minutos_profissional ?? servicos[0].duracao_minutos);
    const precoEfetivo = Number(vinculos[0].preco_profissional ?? servicos[0].preco);
    const duracaoComRespiro = duracaoMinutos + 15;
    const ocupados = [...agendamentos, ...bloqueios, ...agendamentosPaciente];

    const horarios: string[] = [];
    for (const [inicio, fim] of janelas) {
      for (let minuto = inicio; minuto + duracaoComRespiro <= fim; minuto += 30) {
        const disponivel = !ocupados.some(
          a =>
            minuto < converterHorarioParaMinutos(a.horario_fim) &&
            converterHorarioParaMinutos(a.horario_inicio) < minuto + duracaoComRespiro
        );
        if (disponivel) {
          horarios.push(converterMinutosParaHorario(minuto).slice(0, 5));
        }
      }
    }

    return {
      horarios,
      duracaoMinutos,
      preco: precoEfetivo
    };
  }

  async listarDatasDisponiveis(
    profissionalId: number,
    procedimentoId: number,
    dataInicial: string,
    diasBusca = 14,
    limiteDatas = 5,
    pacienteUuid?: string | null,
    ignorarAgendamentoId = 0
  ): Promise<string[]> {
    if (!validarFormatoData(dataInicial)) {
      throw new ErroOperacao(400, 'Data inválida. Use YYYY-MM-DD.');
    }
    const datasCandidatas = Array.from({ length: Math.max(0, diasBusca) }, (_, i) =>
      adicionarDiasDataIso(dataInicial, i)
    );
    if (!datasCandidatas.length || limiteDatas <= 0) return [];

    // Consulta em lote (~6 queries totais em vez de até 126 queries N+1 sequenciais)
    const [servicos] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT duracao_minutos, preco, ativo FROM procedimento WHERE id_procedimento = ?',
      [procedimentoId]
    );
    if (!servicos.length || (!servicos[0].ativo && ignorarAgendamentoId === 0)) {
      throw new ErroOperacao(400, 'Procedimento inativo ou não cadastrado.');
    }
    const [profs] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT ativo FROM profissional WHERE id_profissional = ?',
      [profissionalId]
    );
    const [vinculos] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT duracao_minutos_profissional, ativo_profissional FROM profissional_procedimento WHERE id_profissional = ? AND id_procedimento = ?',
      [profissionalId, procedimentoId]
    );
    if (
      !profs.length ||
      !profs[0].ativo ||
      !vinculos.length ||
      (Number(vinculos[0].ativo_profissional ?? 1) === 0 && ignorarAgendamentoId === 0)
    ) {
      throw new ErroOperacao(400, 'Profissional inativo ou não habilitado.');
    }

    const duracaoMinutos = Number(vinculos[0].duracao_minutos_profissional ?? servicos[0].duracao_minutos);
    const duracaoComRespiro = duracaoMinutos + 15;
    const dataFim = datasCandidatas[datasCandidatas.length - 1];

    const [resolverJanelas, [agendamentos], [bloqueios], [agendamentosPaciente]] = await Promise.all([
      carregarJanelasAgenda(this.dbPool, [profissionalId], datasCandidatas),
      this.dbPool.query<RowDataPacket[]>(
        `SELECT DATE_FORMAT(data, '%Y-%m-%d') AS data,
                TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
         FROM agendamento
         WHERE id_profissional = ? AND data BETWEEN ? AND ? AND id_agendamento <> ? AND status <> 'Cancelado'`,
        [profissionalId, dataInicial, dataFim, ignorarAgendamentoId]
      ),
      this.dbPool.query<RowDataPacket[]>(
        `SELECT DATE_FORMAT(data, '%Y-%m-%d') AS data,
                TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
         FROM bloqueio_agenda
         WHERE id_profissional = ? AND data BETWEEN ? AND ?`,
        [profissionalId, dataInicial, dataFim]
      ),
      pacienteUuid
        ? this.dbPool.query<RowDataPacket[]>(
            `SELECT DATE_FORMAT(data, '%Y-%m-%d') AS data,
                    TIME_FORMAT(horario_inicio, '%H:%i') AS horario_inicio,
                    TIME_FORMAT(horario_fim, '%H:%i') AS horario_fim
             FROM agendamento
             WHERE paciente_uuid = ? AND data BETWEEN ? AND ? AND id_agendamento <> ? AND status <> 'Cancelado'`,
            [pacienteUuid, dataInicial, dataFim, ignorarAgendamentoId]
          )
        : Promise.resolve([[] as RowDataPacket[]]),
    ]);

    const ocupadosPorData = new Map<string, Array<{ inicio: number; fim: number }>>();
    for (const item of [...agendamentos, ...bloqueios, ...agendamentosPaciente]) {
      const chave = String(item.data || '');
      if (!chave) continue;
      const lista = ocupadosPorData.get(chave) ?? [];
      lista.push({
        inicio: converterHorarioParaMinutos(String(item.horario_inicio)),
        fim: converterHorarioParaMinutos(String(item.horario_fim)),
      });
      ocupadosPorData.set(chave, lista);
    }

    const datas: string[] = [];
    for (const dataCandidata of datasCandidatas) {
      if (datas.length >= limiteDatas) break;
      const janelas = resolverJanelas(profissionalId, dataCandidata, false);
      const ocupados = ocupadosPorData.get(dataCandidata) ?? [];
      let temSlotLivre = false;
      for (const [inicio, fim] of janelas) {
        for (let minuto = inicio; minuto + duracaoComRespiro <= fim; minuto += 30) {
          const conflito = ocupados.some(o => minuto < o.fim && o.inicio < minuto + duracaoComRespiro);
          if (!conflito) {
            temSlotLivre = true;
            break;
          }
        }
        if (temSlotLivre) break;
      }
      if (temSlotLivre) datas.push(dataCandidata);
    }
    return datas;
  }

  async criarAgendamentoWhatsApp(params: {
    pacienteUuid: string;
    profissionalId: number;
    procedimentoId: number;
    data: string;
    horarioInicio: string;
    idSessaoChatbot?: number | null;
  }): Promise<WhatsAppAgendamentoResumo> {
    const { pacienteUuid, profissionalId, procedimentoId, data, horarioInicio, idSessaoChatbot } = params;
    if (!validarFormatoData(data)) throw new ErroOperacao(400, 'Data inválida. Use YYYY-MM-DD.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(horarioInicio)) throw new ErroOperacao(400, 'Horário inválido. Use HH:MM.');

    const resumoCriado = await this.executarTransacaoAgenda([profissionalId], async (conexao: PoolConnection) => {
      const [profissionais] = await conexao.query<RowDataPacket[]>(
        'SELECT nome, ativo FROM profissional WHERE id_profissional = ?',
        [profissionalId]
      );
      if (!profissionais.length || !profissionais[0].ativo) {
        throw new ErroOperacao(400, 'Profissional inativo ou não cadastrado.');
      }

      const [servicos] = await conexao.query<RowDataPacket[]>(
        'SELECT nome, duracao_minutos, preco, ativo FROM procedimento WHERE id_procedimento = ? FOR SHARE',
        [procedimentoId]
      );
      if (!servicos.length || !servicos[0].ativo) {
        throw new ErroOperacao(400, 'Procedimento inativo ou não cadastrado.');
      }

      const [vinculos] = await conexao.query<RowDataPacket[]>(
        `SELECT duracao_minutos_profissional, preco_profissional, ativo_profissional
         FROM profissional_procedimento
         WHERE id_profissional = ? AND id_procedimento = ?`,
        [profissionalId, procedimentoId]
      );
      if (!vinculos.length || Number(vinculos[0].ativo_profissional ?? 1) === 0) {
        throw new ErroOperacao(400, 'Profissional não habilitado ou com procedimento pausado.');
      }

      const duracao = Number(vinculos[0].duracao_minutos_profissional ?? servicos[0].duracao_minutos);
      const precoEfetivo = Number(vinculos[0].preco_profissional ?? servicos[0].preco);
      const fim = converterMinutosParaHorario(converterHorarioParaMinutos(horarioInicio) + duracao + 15);
      const janelas = await obterJanelasAgenda(conexao, profissionalId, data, false);
      if (!horarioCabeNasJanelas(horarioInicio, fim, janelas)) {
        throw new ErroOperacao(
          409,
          'Horário fora da jornada disponível, intervalo ou exceção da data (incluindo 15 minutos de respiro).'
        );
      }

      const [conflitos] = await conexao.query<RowDataPacket[]>(
        `SELECT id_agendamento FROM agendamento
         WHERE id_profissional = ? AND data = ? AND status <> 'Cancelado'
           AND ? < horario_fim AND horario_inicio < ?`,
        [profissionalId, data, horarioInicio, fim]
      );
      if (conflitos.length) {
        throw new ErroOperacao(409, 'Conflito de agenda. O horário já está reservado.');
      }

      const [bloqueios] = await conexao.query<RowDataPacket[]>(
        `SELECT id_bloqueio FROM bloqueio_agenda
         WHERE id_profissional = ? AND data = ?
           AND ? < horario_fim AND horario_inicio < ?`,
        [profissionalId, data, horarioInicio, fim]
      );
      if (bloqueios.length) {
        throw new ErroOperacao(409, 'Horário bloqueado na agenda.');
      }

      const [pacientes] = await conexao.query<RowDataPacket[]>(
        'SELECT id_paciente, uuid, nome, etapa_tratamento FROM paciente WHERE uuid = ? FOR UPDATE',
        [pacienteUuid]
      );
      if (!pacientes.length) {
        throw new ErroOperacao(404, 'Paciente não cadastrado.');
      }

      const [ocupadoPaciente] = await conexao.query<RowDataPacket[]>(
        `SELECT id_agendamento FROM agendamento
         WHERE paciente_uuid = ? AND data = ? AND status <> 'Cancelado'
           AND ? < horario_fim AND horario_inicio < ? FOR UPDATE`,
        [pacienteUuid, data, horarioInicio, fim]
      );
      if (ocupadoPaciente.length) {
        throw new ErroOperacao(409, 'Paciente já possui atendimento neste horário.');
      }

      const tipoAtendimento = ['Retorno', 'Manutenção'].includes(String(pacientes[0].etapa_tratamento))
        ? 'Retorno'
        : 'Primeira_Consulta';
      const preco = precoEfetivo;

      const [resultado] = await conexao.query<ResultSetHeader>(
        `INSERT INTO agendamento
         (id_paciente, paciente_uuid, id_profissional, id_procedimento, id_sessao_chatbot,
          data, horario_inicio, horario_fim, data_hora_agendamento, valor_cobrado,
          observacoes, tipo_atendimento, origem, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, TIMESTAMP(?, ?), ?, 'Autoagendamento via WhatsApp', ?, 'Chatbot', 'Agendado')`,
        [
          pacientes[0].id_paciente,
          pacienteUuid,
          profissionalId,
          procedimentoId,
          idSessaoChatbot ?? null,
          data,
          horarioInicio,
          fim,
          data,
          horarioInicio,
          preco,
          tipoAtendimento
        ]
      );

      await conexao.query(
        `INSERT INTO historico_status_agendamento
         (id_agendamento, status_novo, tipo_evento, alterado_por, id_usuario, motivo)
         VALUES (?, 'Agendado', 'CRIACAO', 'WhatsApp Bot', NULL, 'Autoagendamento concluído pelo paciente via WhatsApp')`,
        [resultado.insertId]
      );

      return {
        id: resultado.insertId,
        data,
        horario_inicio: horarioInicio.slice(0, 5),
        horario_fim: fim.slice(0, 5),
        status: 'Agendado',
        paciente_id: pacienteUuid,
        paciente_nome: String(pacientes[0].nome),
        profissional_id: profissionalId,
        profissional_nome: String(profissionais[0].nome),
        servico_id: procedimentoId,
        servico_nome: String(servicos[0].nome),
        duracao_minutos: duracao,
        valor_cobrado: preco,
        origem: 'Chatbot'
      };
    });
    if (this.dbPool === poolPadrao) void publicarAlteracao('agendamentos');
    return resumoCriado;
  }

  async listarAgendamentosFuturosPaciente(
    pacienteUuid: string,
    dataReferencia: string
  ): Promise<WhatsAppAgendamentoResumo[]> {
    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT a.id_agendamento AS id,
              DATE_FORMAT(a.data, '%Y-%m-%d') AS data,
              TIME_FORMAT(a.horario_inicio, '%H:%i') AS horario_inicio,
              TIME_FORMAT(a.horario_fim, '%H:%i') AS horario_fim,
              a.status,
              a.paciente_uuid AS paciente_id,
              p.nome AS paciente_nome,
              a.id_profissional AS profissional_id,
              pr.nome AS profissional_nome,
              a.id_procedimento AS servico_id,
              s.nome AS servico_nome,
              s.duracao_minutos,
              a.valor_cobrado,
              a.origem
       FROM agendamento a
       INNER JOIN paciente p ON p.uuid = a.paciente_uuid
       INNER JOIN profissional pr ON pr.id_profissional = a.id_profissional
       INNER JOIN procedimento s ON s.id_procedimento = a.id_procedimento
       WHERE a.paciente_uuid = ?
         AND a.data >= ?
         AND a.status NOT IN ('Cancelado', 'No_Show', 'Concluído', 'Realizado')
       ORDER BY a.data ASC, a.horario_inicio ASC`,
      [pacienteUuid, dataReferencia]
    );

    return rows.map(r => ({
      id: Number(r.id),
      data: String(r.data),
      horario_inicio: String(r.horario_inicio),
      horario_fim: String(r.horario_fim),
      status: String(r.status),
      paciente_id: String(r.paciente_id),
      paciente_nome: String(r.paciente_nome),
      profissional_id: Number(r.profissional_id),
      profissional_nome: String(r.profissional_nome),
      servico_id: Number(r.servico_id),
      servico_nome: String(r.servico_nome),
      duracao_minutos: Number(r.duracao_minutos),
      valor_cobrado: Number(r.valor_cobrado),
      origem: String(r.origem)
    }));
  }

  async buscarAgendamentosPendentesConfirmacaoAtiva(
    phone: string,
    dataReferencia: string
  ): Promise<WhatsAppAgendamentoResumo[]> {
    const variantes = variantesTelefoneBr(phone);
    if (!variantes.length) return [];
    const placeholders = variantes.map(() => '?').join(', ');

    const consultaBase = `SELECT a.id_agendamento AS id,
              DATE_FORMAT(a.data, '%Y-%m-%d') AS data,
              TIME_FORMAT(a.horario_inicio, '%H:%i') AS horario_inicio,
              TIME_FORMAT(a.horario_fim, '%H:%i') AS horario_fim,
              a.status,
              a.paciente_uuid AS paciente_id,
              p.nome AS paciente_nome,
              a.id_profissional AS profissional_id,
              pr.nome AS profissional_nome,
              a.id_procedimento AS servico_id,
              s.nome AS servico_nome,
              s.duracao_minutos,
              a.valor_cobrado,
              a.origem
       FROM agendamento a
       INNER JOIN paciente p ON p.uuid = a.paciente_uuid
       INNER JOIN profissional pr ON pr.id_profissional = a.id_profissional
       INNER JOIN procedimento s ON s.id_procedimento = a.id_procedimento
       WHERE a.data >= ?
         AND a.status IN ('Agendado', 'Reagendado')
         AND EXISTS (
           SELECT 1 FROM comunicacao_agendamento c
           WHERE c.id_agendamento = a.id_agendamento
             AND c.ocorrencia = a.data_hora_agendamento
             AND c.tipo IN ('LEMBRETE', 'CONFIRMACAO')
             AND c.estado IN ('SUBMETIDA', 'ENTREGUE')
         )`;

    // Primeiro tenta busca indexada exata por p.whatsapp / p.telefone
    const [rowsIndexadas] = await this.dbPool.query<RowDataPacket[]>(
      `${consultaBase}
         AND (
           p.whatsapp IN (${placeholders})
           OR p.telefone IN (${placeholders})
         )
       ORDER BY a.data ASC, a.horario_inicio ASC`,
      [dataReferencia, ...variantes, ...variantes]
    );

    const rows = rowsIndexadas.length > 0
      ? rowsIndexadas
      : (await this.dbPool.query<RowDataPacket[]>(
          `${consultaBase}
             AND (
               REGEXP_REPLACE(COALESCE(p.whatsapp, ''), '[^0-9]', '') IN (${placeholders})
               OR REGEXP_REPLACE(COALESCE(p.telefone, ''), '[^0-9]', '') IN (${placeholders})
             )
           ORDER BY a.data ASC, a.horario_inicio ASC`,
          [dataReferencia, ...variantes, ...variantes]
        ))[0];

    return rows.map(r => ({
      id: Number(r.id),
      data: String(r.data),
      horario_inicio: String(r.horario_inicio),
      horario_fim: String(r.horario_fim),
      status: String(r.status),
      paciente_id: String(r.paciente_id),
      paciente_nome: String(r.paciente_nome),
      profissional_id: Number(r.profissional_id),
      profissional_nome: String(r.profissional_nome),
      servico_id: Number(r.servico_id),
      servico_nome: String(r.servico_nome),
      duracao_minutos: Number(r.duracao_minutos),
      valor_cobrado: Number(r.valor_cobrado),
      origem: String(r.origem)
    }));
  }

  async confirmarPresencaWhatsApp(params: {
    agendamentoId: number;
    pacienteUuid: string;
    idSessaoChatbot?: number | null;
    origemConfirmacao?: 'menu' | 'lembrete_ativo';
  }): Promise<{
    agendamento: WhatsAppAgendamentoResumo;
    statusAnterior: string;
    statusNovo: string;
    jaEstavaConfirmado: boolean;
  }> {
    const { agendamentoId, pacienteUuid } = params;
    const [profRows] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT id_profissional FROM agendamento WHERE id_agendamento = ? AND paciente_uuid = ?',
      [agendamentoId, pacienteUuid]
    );
    if (!profRows.length) {
      throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
    }
    const profissionalId = Number(profRows[0].id_profissional);

    const resultadoConfirmacao = await this.executarTransacaoAgenda([profissionalId], async (conexao: PoolConnection) => {
      const [rows] = await conexao.query<RowDataPacket[]>(
        `SELECT a.id_agendamento AS id,
                DATE_FORMAT(a.data, '%Y-%m-%d') AS data,
                TIME_FORMAT(a.horario_inicio, '%H:%i') AS horario_inicio,
                TIME_FORMAT(a.horario_fim, '%H:%i') AS horario_fim,
                DATE_FORMAT(a.data_hora_agendamento, '%Y-%m-%d %H:%i:%s') AS ocorrencia,
                a.status,
                a.paciente_uuid AS paciente_id,
                p.nome AS paciente_nome,
                a.id_profissional AS profissional_id,
                pr.nome AS profissional_nome,
                a.id_procedimento AS servico_id,
                s.nome AS servico_nome,
                s.duracao_minutos
         FROM agendamento a
         INNER JOIN paciente p ON p.uuid = a.paciente_uuid
         INNER JOIN profissional pr ON pr.id_profissional = a.id_profissional
         INNER JOIN procedimento s ON s.id_procedimento = a.id_procedimento
         WHERE a.id_agendamento = ? AND a.paciente_uuid = ?
         FOR UPDATE`,
        [agendamentoId, pacienteUuid]
      );

      if (!rows.length) {
        throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
      }

      const atual = rows[0];
      const resumo: WhatsAppAgendamentoResumo = {
        id: Number(atual.id),
        data: String(atual.data),
        horario_inicio: String(atual.horario_inicio),
        horario_fim: String(atual.horario_fim),
        status: 'Confirmado',
        paciente_id: String(atual.paciente_id),
        paciente_nome: String(atual.paciente_nome),
        profissional_id: Number(atual.profissional_id),
        profissional_nome: String(atual.profissional_nome),
        servico_id: Number(atual.servico_id),
        servico_nome: String(atual.servico_nome),
        duracao_minutos: Number(atual.duracao_minutos)
      };

      if (atual.status === 'Confirmado') {
        return {
          agendamento: resumo,
          statusAnterior: 'Confirmado',
          statusNovo: 'Confirmado',
          jaEstavaConfirmado: true
        };
      }

      if (!['Agendado', 'Reagendado'].includes(atual.status)) {
        throw new ErroOperacao(
          409,
          `Mudança de status não permitida para atendimento em status "${atual.status}".`
        );
      }

      const statusAnterior = String(atual.status);
      const motivo =
        params.origemConfirmacao === 'lembrete_ativo'
          ? 'Presença confirmada pelo paciente em resposta ao lembrete via WhatsApp'
          : 'Presença confirmada pelo paciente via WhatsApp';
      const autor = 'Paciente via WhatsApp';

      const [anteriores] = await conexao.query<RowDataPacket[]>(
        'SELECT COALESCE(MAX(id_historico), 0) AS ultimo FROM historico_status_agendamento WHERE id_agendamento = ?',
        [agendamentoId]
      );

      await conexao.query(
        "UPDATE agendamento SET status = 'Confirmado' WHERE id_agendamento = ?",
        [agendamentoId]
      );

      const [novos] = await conexao.query<RowDataPacket[]>(
        `SELECT id_historico FROM historico_status_agendamento
         WHERE id_agendamento = ? AND id_historico > ?
         ORDER BY id_historico DESC LIMIT 1`,
        [agendamentoId, anteriores[0]?.ultimo ?? 0]
      );

      if (novos.length) {
        await conexao.query(
          `UPDATE historico_status_agendamento
           SET motivo = ?, tipo_evento = 'STATUS', alterado_por = ?, id_usuario = NULL
           WHERE id_historico = ?`,
          [motivo, autor, novos[0].id_historico]
        );
      } else {
        await conexao.query(
          `INSERT INTO historico_status_agendamento
           (id_agendamento, status_anterior, status_novo, motivo, tipo_evento, alterado_por, id_usuario)
           VALUES (?, ?, 'Confirmado', ?, 'STATUS', ?, NULL)`,
          [agendamentoId, statusAnterior, motivo, autor]
        );
      }

      if (atual.ocorrencia) {
        if (params.origemConfirmacao === 'lembrete_ativo') {
          await conexao.query(
            `UPDATE comunicacao_agendamento
             SET estado = 'ENTREGUE'
             WHERE id_agendamento = ? AND ocorrencia = ? AND estado = 'SUBMETIDA'`,
            [agendamentoId, atual.ocorrencia]
          );
        }

        const [ultimasCom] = await conexao.query<RowDataPacket[]>(
          `SELECT COALESCE(MAX(tentativa), 0) AS ultima
           FROM comunicacao_agendamento
           WHERE id_agendamento = ? AND ocorrencia = ? AND tipo = 'CONFIRMACAO'`,
          [agendamentoId, atual.ocorrencia]
        );
        const novaTentativa = Number(ultimasCom[0]?.ultima ?? 0) + 1;
        await conexao.query(
          `INSERT INTO comunicacao_agendamento
           (id_agendamento, ocorrencia, tipo, canal, provedor, tentativa, estado, referencia_externa)
           VALUES (?, ?, 'CONFIRMACAO', 'WHATSAPP', 'whatsapp-bot', ?, 'ENTREGUE', ?)`,
          [agendamentoId, atual.ocorrencia, novaTentativa, `whatsapp-confirm-${agendamentoId}-${novaTentativa}`]
        );
      }

      return {
        agendamento: resumo,
        statusAnterior,
        statusNovo: 'Confirmado',
        jaEstavaConfirmado: false
      };
    });
    if (!resultadoConfirmacao.jaEstavaConfirmado && this.dbPool === poolPadrao) {
      void publicarAlteracao('agendamentos');
      void publicarAlteracao('comunicacoes');
    }
    return resultadoConfirmacao;
  }

  async reagendarAgendamentoWhatsApp(params: {
    agendamentoId: number;
    pacienteUuid: string;
    novaData: string;
    novoHorarioInicio: string;
    motivo?: string;
  }): Promise<{
    agendamento: WhatsAppAgendamentoResumo;
    dataAnterior: string;
    horarioAnterior: string;
    statusAnterior: string;
  }> {
    const { agendamentoId, pacienteUuid, novaData, novoHorarioInicio } = params;
    if (!validarFormatoData(novaData)) throw new ErroOperacao(400, 'Data inválida. Use YYYY-MM-DD.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(novoHorarioInicio)) throw new ErroOperacao(400, 'Horário inválido. Use HH:MM.');

    const [profRows] = await this.dbPool.query<RowDataPacket[]>(
      'SELECT id_profissional FROM agendamento WHERE id_agendamento = ? AND paciente_uuid = ?',
      [agendamentoId, pacienteUuid]
    );
    if (!profRows.length) {
      throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
    }
    const profissionalId = Number(profRows[0].id_profissional);

    const resultadoReagendamento = await this.executarTransacaoAgenda([profissionalId], async (conexao: PoolConnection) => {
      const [rows] = await conexao.query<RowDataPacket[]>(
        `SELECT a.id_agendamento AS id,
                DATE_FORMAT(a.data, '%Y-%m-%d') AS data,
                TIME_FORMAT(a.horario_inicio, '%H:%i') AS horario_inicio,
                TIME_FORMAT(a.horario_fim, '%H:%i') AS horario_fim,
                a.status,
                a.paciente_uuid AS paciente_id,
                p.nome AS paciente_nome,
                a.id_profissional AS profissional_id,
                pr.nome AS profissional_nome,
                pr.ativo AS profissional_ativo,
                a.id_procedimento AS servico_id,
                s.nome AS servico_nome,
                s.duracao_minutos,
                s.ativo AS procedimento_ativo
         FROM agendamento a
         INNER JOIN paciente p ON p.uuid = a.paciente_uuid
         INNER JOIN profissional pr ON pr.id_profissional = a.id_profissional
         INNER JOIN procedimento s ON s.id_procedimento = a.id_procedimento
         WHERE a.id_agendamento = ? AND a.paciente_uuid = ?
         FOR UPDATE`,
        [agendamentoId, pacienteUuid]
      );

      if (!rows.length) {
        throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
      }

      const atual = rows[0];
      if (['Cancelado', 'No_Show', 'Concluído', 'Realizado', 'Em Atendimento'].includes(String(atual.status))) {
        throw new ErroOperacao(409, 'Este atendimento não pode ser reagendado no status atual.');
      }
      if (!atual.profissional_ativo) {
        throw new ErroOperacao(400, 'Profissional inativo ou não cadastrado.');
      }

      const [vinculos] = await conexao.query<RowDataPacket[]>(
        'SELECT duracao_minutos_profissional, ativo_profissional FROM profissional_procedimento WHERE id_profissional = ? AND id_procedimento = ?',
        [profissionalId, Number(atual.servico_id)]
      );
      if (!vinculos.length || vinculos[0].ativo_profissional === 0 || vinculos[0].ativo_profissional === false) {
        throw new ErroOperacao(400, 'Profissional não habilitado para este procedimento.');
      }

      const duracao = Number(vinculos[0].duracao_minutos_profissional ?? atual.duracao_minutos);
      const fim = converterMinutosParaHorario(converterHorarioParaMinutos(novoHorarioInicio) + duracao + 15);
      const janelas = await obterJanelasAgenda(conexao, profissionalId, novaData, false);
      if (!horarioCabeNasJanelas(novoHorarioInicio, fim, janelas)) {
        throw new ErroOperacao(
          409,
          'Horário fora da jornada disponível, intervalo ou exceção da data (incluindo 15 minutos de respiro).'
        );
      }

      const [conflitos] = await conexao.query<RowDataPacket[]>(
        `SELECT id_agendamento FROM agendamento
         WHERE id_profissional = ? AND data = ? AND id_agendamento <> ? AND status <> 'Cancelado'
           AND ? < horario_fim AND horario_inicio < ?`,
        [profissionalId, novaData, agendamentoId, novoHorarioInicio, fim]
      );
      if (conflitos.length) {
        throw new ErroOperacao(409, 'Conflito de agenda. O horário já está reservado.');
      }

      const [bloqueios] = await conexao.query<RowDataPacket[]>(
        `SELECT id_bloqueio FROM bloqueio_agenda
         WHERE id_profissional = ? AND data = ?
           AND ? < horario_fim AND horario_inicio < ?`,
        [profissionalId, novaData, novoHorarioInicio, fim]
      );
      if (bloqueios.length) {
        throw new ErroOperacao(409, 'Horário bloqueado na agenda.');
      }

      await conexao.query('SELECT id_paciente FROM paciente WHERE uuid = ? FOR UPDATE', [pacienteUuid]);
      const [ocupadoPaciente] = await conexao.query<RowDataPacket[]>(
        `SELECT id_agendamento FROM agendamento
         WHERE paciente_uuid = ? AND data = ? AND id_agendamento <> ? AND status <> 'Cancelado'
           AND ? < horario_fim AND horario_inicio < ? FOR UPDATE`,
        [pacienteUuid, novaData, agendamentoId, novoHorarioInicio, fim]
      );
      if (ocupadoPaciente.length) {
        throw new ErroOperacao(409, 'Paciente já possui atendimento neste horário.');
      }

      const dataAnterior = String(atual.data);
      const horarioAnterior = String(atual.horario_inicio);
      const statusAnterior = String(atual.status);
      const motivoTexto =
        sanitizarTexto(params.motivo || '') ||
        `Reagendado pelo paciente via WhatsApp (de ${dataAnterior} ${horarioAnterior} para ${novaData} ${novoHorarioInicio})`;
      const autor = 'Paciente via WhatsApp';

      const [anteriores] = await conexao.query<RowDataPacket[]>(
        'SELECT COALESCE(MAX(id_historico), 0) AS ultimo FROM historico_status_agendamento WHERE id_agendamento = ?',
        [agendamentoId]
      );

      const ocorrenciaAnterior = `${dataAnterior} ${horarioAnterior.length === 5 ? `${horarioAnterior}:00` : horarioAnterior}`;
      const ocorrenciaNova = `${novaData} ${novoHorarioInicio.length === 5 ? `${novoHorarioInicio}:00` : novoHorarioInicio}`;

      await conexao.query(
        `UPDATE agendamento
         SET data = ?, horario_inicio = ?, horario_fim = ?,
             data_hora_agendamento = TIMESTAMP(?, ?), status = 'Reagendado',
             data_hora_checkin = NULL, checkin_recepcao = 0, reserva_excepcional = 0
         WHERE id_agendamento = ?`,
        [novaData, novoHorarioInicio, fim, novaData, novoHorarioInicio, agendamentoId]
      );

      const [novos] = await conexao.query<RowDataPacket[]>(
        `SELECT id_historico FROM historico_status_agendamento
         WHERE id_agendamento = ? AND id_historico > ?
         ORDER BY id_historico DESC LIMIT 1`,
        [agendamentoId, anteriores[0]?.ultimo ?? 0]
      );

      if (novos.length) {
        await conexao.query(
          `UPDATE historico_status_agendamento
           SET motivo = ?, tipo_evento = 'REAGENDAMENTO', alterado_por = ?, id_usuario = NULL,
               ocorrencia_anterior = ?, ocorrencia_nova = ?
           WHERE id_historico = ?`,
          [motivoTexto, autor, ocorrenciaAnterior, ocorrenciaNova, novos[0].id_historico]
        );
      } else {
        await conexao.query(
          `INSERT INTO historico_status_agendamento
           (id_agendamento, status_anterior, status_novo, motivo, tipo_evento, alterado_por, id_usuario, ocorrencia_anterior, ocorrencia_nova)
           VALUES (?, ?, 'Reagendado', ?, 'REAGENDAMENTO', ?, NULL, ?, ?)`,
          [agendamentoId, statusAnterior, motivoTexto, autor, ocorrenciaAnterior, ocorrenciaNova]
        );
      }

      return {
        agendamento: {
          id: agendamentoId,
          data: novaData,
          horario_inicio: novoHorarioInicio.slice(0, 5),
          horario_fim: fim.slice(0, 5),
          status: 'Reagendado',
          paciente_id: String(atual.paciente_id),
          paciente_nome: String(atual.paciente_nome),
          profissional_id: profissionalId,
          profissional_nome: String(atual.profissional_nome),
          servico_id: Number(atual.servico_id),
          servico_nome: String(atual.servico_nome),
          duracao_minutos: duracao
        },
        dataAnterior,
        horarioAnterior,
        statusAnterior
      };
    });
    if (this.dbPool === poolPadrao) {
      void publicarAlteracao('agendamentos');
    }
    return resultadoReagendamento;
  }

  async listarAgendamentosElegiveisAvaliacao(pacienteUuid: string): Promise<WhatsAppAgendamentoResumo[]> {
    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT a.id_agendamento AS id,
              DATE_FORMAT(a.data, '%Y-%m-%d') AS data,
              TIME_FORMAT(a.horario_inicio, '%H:%i') AS horario_inicio,
              TIME_FORMAT(a.horario_fim, '%H:%i') AS horario_fim,
              a.status,
              a.paciente_uuid AS paciente_id,
              p.nome AS paciente_nome,
              a.id_profissional AS profissional_id,
              pr.nome AS profissional_nome,
              a.id_procedimento AS servico_id,
              s.nome AS servico_nome,
              s.duracao_minutos,
              a.valor_cobrado,
              a.origem
       FROM agendamento a
       INNER JOIN paciente p ON p.uuid = a.paciente_uuid
       INNER JOIN profissional pr ON pr.id_profissional = a.id_profissional
       INNER JOIN procedimento s ON s.id_procedimento = a.id_procedimento
       LEFT JOIN avaliacao_atendimento av ON av.id_agendamento = a.id_agendamento
       WHERE a.paciente_uuid = ?
         AND a.status IN ('Concluído', 'Realizado')
         AND av.id_avaliacao IS NULL
       ORDER BY a.data DESC, a.horario_inicio DESC
       LIMIT 5`,
      [pacienteUuid]
    );

    return rows.map(r => ({
      id: Number(r.id),
      data: String(r.data),
      horario_inicio: String(r.horario_inicio),
      horario_fim: String(r.horario_fim),
      status: String(r.status),
      paciente_id: String(r.paciente_id),
      paciente_nome: String(r.paciente_nome),
      profissional_id: Number(r.profissional_id),
      profissional_nome: String(r.profissional_nome),
      servico_id: Number(r.servico_id),
      servico_nome: String(r.servico_nome),
      duracao_minutos: Number(r.duracao_minutos),
      valor_cobrado: Number(r.valor_cobrado),
      origem: String(r.origem)
    }));
  }

  async registrarAvaliacaoNpsWhatsApp(params: {
    agendamentoId: number;
    pacienteUuid: string;
    notaNps: number;
    comentario?: string | null;
  }): Promise<{
    avaliacao: WhatsAppAvaliacaoNps;
    agendamento: WhatsAppAgendamentoResumo;
  }> {
    const { agendamentoId, pacienteUuid, notaNps } = params;
    if (!Number.isInteger(notaNps) || notaNps < 0 || notaNps > 10) {
      throw new ErroOperacao(400, 'Informe uma nota de 0 a 10.');
    }

    const [rows] = await this.dbPool.query<RowDataPacket[]>(
      `SELECT a.id_agendamento AS id,
              DATE_FORMAT(a.data, '%Y-%m-%d') AS data,
              TIME_FORMAT(a.horario_inicio, '%H:%i') AS horario_inicio,
              TIME_FORMAT(a.horario_fim, '%H:%i') AS horario_fim,
              a.status,
              a.paciente_uuid AS paciente_id,
              p.nome AS paciente_nome,
              a.id_profissional AS profissional_id,
              pr.nome AS profissional_nome,
              a.id_procedimento AS servico_id,
              s.nome AS servico_nome,
              s.duracao_minutos
       FROM agendamento a
       INNER JOIN paciente p ON p.uuid = a.paciente_uuid
       INNER JOIN profissional pr ON pr.id_profissional = a.id_profissional
       INNER JOIN procedimento s ON s.id_procedimento = a.id_procedimento
       WHERE a.id_agendamento = ? AND a.paciente_uuid = ?
       LIMIT 1`,
      [agendamentoId, pacienteUuid]
    );

    if (!rows.length) {
      throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
    }

    const ag = rows[0];
    if (!['Concluído', 'Realizado'].includes(String(ag.status))) {
      throw new ErroOperacao(409, 'Apenas atendimentos concluídos podem ser avaliados.');
    }

    const comentarioLimpo = params.comentario ? sanitizarTexto(params.comentario).slice(0, 500) || null : null;
    const dataResposta = formatarDataHoraMySql(Date.now());

    try {
      const [insert] = await this.dbPool.query<ResultSetHeader>(
        `INSERT INTO avaliacao_atendimento (id_agendamento, nota_nps, comentario, data_resposta)
         VALUES (?, ?, ?, ?)`,
        [agendamentoId, notaNps, comentarioLimpo, dataResposta]
      );

      return {
        avaliacao: {
          id_avaliacao: insert.insertId,
          id_agendamento: agendamentoId,
          nota_nps: notaNps,
          comentario: comentarioLimpo,
          data_resposta: dataResposta
        },
        agendamento: {
          id: Number(ag.id),
          data: String(ag.data),
          horario_inicio: String(ag.horario_inicio),
          horario_fim: String(ag.horario_fim),
          status: String(ag.status),
          paciente_id: String(ag.paciente_id),
          paciente_nome: String(ag.paciente_nome),
          profissional_id: Number(ag.profissional_id),
          profissional_nome: String(ag.profissional_nome),
          servico_id: Number(ag.servico_id),
          servico_nome: String(ag.servico_nome),
          duracao_minutos: Number(ag.duracao_minutos)
        }
      };
    } catch (error: unknown) {
      if ((error as { code?: string })?.code === 'ER_DUP_ENTRY') {
        throw new ErroOperacao(409, 'Este atendimento já foi avaliado.');
      }
      throw error;
    }
  }
}
