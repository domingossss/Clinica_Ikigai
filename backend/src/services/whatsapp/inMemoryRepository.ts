import { randomUUID } from 'node:crypto';
import { ErroOperacao } from '../../config/database.js';
import { sanitizarTexto, validarCPF, validarFormatoData } from '../../middleware/security.js';
import {
  calcularHorarioTermino,
  converterMinutosParaHorario,
  horarioCabeNasJanelas,
  type JanelaAgenda,
  type JornadaDia,
  resolverJanelasAgenda,
  verificarSobreposicao,
} from '../../utils/validation.js';
import { mockStore } from '../../utils/mock-store.js';
import {
  DEFAULT_SESSION_TTL_MS,
  adicionarDiasDataIso,
  extrairDigitosCpf,
  formatarDataHoraMySql,
  telefonesEquivalentes,
} from './helpers.js';
import type {
  ResultadoAutenticacaoPaciente,
  WhatsAppAgendamentoResumo,
  WhatsAppAvaliacaoNps,
  WhatsAppClinicRepository,
  WhatsAppConversationSession,
  WhatsAppHistoricoStatus,
  WhatsAppPaciente,
  WhatsAppProcedimento,
  WhatsAppProcessedEventRecord,
  WhatsAppProfissional,
} from './types.js';

/**
 * Implementação em memória (compatível com mockStore para simulação, laboratório sem MySQL e testes unitários),
 * aplicando rigorosamente todas as regras reais de agendamento, disponibilidade, buffer de 15 min,
 * conflitos, bloqueios, jornada, exceções, autenticação por CPF e auditoria de confirmação.
 */
export class InMemoryWhatsAppClinicRepository implements WhatsAppClinicRepository {
  readonly eventosProcessados = new Map<string, WhatsAppProcessedEventRecord>();
  readonly eventosEmAndamento = new Set<string>();
  readonly sessoesConversa = new Map<string, WhatsAppConversationSession>();
  readonly sessoesChatbot: Array<{
    id_sessao: number;
    identificador_chat: string;
    data_hora_inicio: string;
    data_hora_fim: string | null;
    status_sessao: string;
    escalonado_humano: number;
  }> = [];
  readonly historicoStatus: WhatsAppHistoricoStatus[] = [];
  readonly comunicacoesRegistradas: Array<{
    id: number;
    id_agendamento: number;
    ocorrencia: string;
    tipo: 'CONFIRMACAO' | 'LEMBRETE';
    canal: 'WHATSAPP';
    estado: 'PENDENTE' | 'SUBMETIDA' | 'ENTREGUE' | 'FALHA' | 'INCERTA';
    provedor: string;
    referencia_externa?: string;
  }> = [];
  readonly avaliacoesNps: WhatsAppAvaliacaoNps[] = [];

  readonly jornadasProfissional = new Map<string, JornadaDia>(); // chave: `${profissionalId}:${diaSemana}`
  readonly excecoesDisponibilidade: Array<{
    id: number;
    data: string;
    id_profissional: number | null;
    tipo_excecao: 'Fechado' | 'Horario_Especial';
    horario_inicio?: string | null;
    horario_fim?: string | null;
    motivo: string;
  }> = [];
  readonly expedienteClinica = new Map<number, JornadaDia>();

  private nextSessaoChatbotId = 1;
  private nextComunicacaoId = 1;
  private nextAvaliacaoId = 1;

  constructor(
    private readonly store = mockStore,
    private readonly sessionTtlMs = DEFAULT_SESSION_TTL_MS
  ) {}

  async iniciarProcessamentoEvento(
    messageId: string,
    _conversationId: string,
    _origin: string,
    _nowMs = Date.now()
  ): Promise<
    | { status: 'NOVO' }
    | { status: 'DUPLICADO'; registro: WhatsAppProcessedEventRecord }
    | { status: 'EM_ANDAMENTO' }
  > {
    const existente = this.eventosProcessados.get(messageId);
    if (existente && existente.statusEnvio === 'ENVIADO') {
      return { status: 'DUPLICADO', registro: existente };
    }
    if (this.eventosEmAndamento.has(messageId)) {
      return { status: 'EM_ANDAMENTO' };
    }
    this.eventosEmAndamento.add(messageId);
    return { status: 'NOVO' };
  }

  async concluirProcessamentoEvento(registro: WhatsAppProcessedEventRecord): Promise<void> {
    this.eventosEmAndamento.delete(registro.messageId);
    this.eventosProcessados.set(registro.messageId, { ...registro, statusEnvio: 'ENVIADO' });
    if (this.eventosProcessados.size > 2000) {
      const oldest = this.eventosProcessados.keys().next().value;
      if (oldest) this.eventosProcessados.delete(oldest);
    }
  }

  async cancelarProcessamentoEvento(messageId: string): Promise<void> {
    this.eventosEmAndamento.delete(messageId);
  }

  async obterOuCriarSessao(
    conversationId: string,
    telefoneHash: string,
    nowMs = Date.now()
  ): Promise<WhatsAppConversationSession> {
    const atual = this.sessoesConversa.get(conversationId);
    if (atual && atual.expiraEmMs > nowMs) {
      return {
        ...atual,
        contexto: { ...atual.contexto },
        expiraEmMs: nowMs + this.sessionTtlMs
      };
    }

    if (atual && atual.idSessaoChatbot) {
      const sb = this.sessoesChatbot.find(s => s.id_sessao === atual.idSessaoChatbot);
      if (sb && sb.status_sessao === 'Em_Andamento' && sb.escalonado_humano === 0) {
        sb.status_sessao = 'Abandonada';
        sb.data_hora_fim = formatarDataHoraMySql(nowMs);
      }
    }

    const idSessao = this.nextSessaoChatbotId++;
    this.sessoesChatbot.push({
      id_sessao: idSessao,
      identificador_chat: `WA-${conversationId.slice(0, 16)}-${idSessao}`,
      data_hora_inicio: formatarDataHoraMySql(nowMs),
      data_hora_fim: null,
      status_sessao: 'Em_Andamento',
      escalonado_humano: 0
    });

    const nova: WhatsAppConversationSession = {
      conversationId,
      telefoneHash,
      idSessaoChatbot: idSessao,
      pacienteUuid: null,
      pacienteNome: null,
      etapa: 'MENU_PRINCIPAL',
      intencaoAtual: 'menu',
      contexto: {},
      expiraEmMs: nowMs + this.sessionTtlMs
    };
    this.sessoesConversa.set(conversationId, nova);
    return { ...nova, contexto: {} };
  }

  async salvarSessao(
    sessao: WhatsAppConversationSession,
    opcoes?: {
      statusSessaoChatbot?: 'Em_Andamento' | 'Agendamento_Concluido' | 'Duvida_Resolvida' | 'Abandonada' | 'Erro_Sistema';
      escalonadoHumano?: boolean;
    },
    nowMs = Date.now()
  ): Promise<void> {
    const atualizada: WhatsAppConversationSession = {
      ...sessao,
      contexto: { ...sessao.contexto },
      expiraEmMs: nowMs + this.sessionTtlMs
    };
    this.sessoesConversa.set(sessao.conversationId, atualizada);

    if (sessao.idSessaoChatbot && opcoes) {
      const sb = this.sessoesChatbot.find(s => s.id_sessao === sessao.idSessaoChatbot);
      if (sb) {
        if (opcoes.statusSessaoChatbot) {
          sb.status_sessao = opcoes.statusSessaoChatbot;
          sb.data_hora_fim = opcoes.statusSessaoChatbot !== 'Em_Andamento' ? formatarDataHoraMySql(nowMs) : null;
        } else if (opcoes.escalonadoHumano === true) {
          sb.status_sessao = 'Em_Andamento';
          sb.data_hora_fim = null;
        }
        if (opcoes.escalonadoHumano !== undefined) {
          sb.escalonado_humano = opcoes.escalonadoHumano ? 1 : 0;
        }
      }
    }
  }

  private mapMockPaciente(p: typeof mockStore.pacientes[number], index: number): WhatsAppPaciente {
    return {
      id_paciente: index + 1,
      uuid: p.id,
      nome_completo: p.nome_completo,
      cpf: p.cpf ? p.cpf.replace(/\D/g, '') : null,
      telefone: p.telefone,
      whatsapp: p.whatsapp,
      etapa_tratamento: p.etapa_tratamento || 'Avaliação',
      atendimento_status: 'IA'
    };
  }

  async identificarPacientePorTelefone(
    phone: string
  ): Promise<{ uuid: string; nome: string; totalMatches: number } | null> {
    const matches = this.store.pacientes
      .map((p, idx) => this.mapMockPaciente(p, idx))
      .filter(p => telefonesEquivalentes(p.whatsapp, phone) || telefonesEquivalentes(p.telefone, phone));
    if (matches.length === 0) return null;
    return {
      uuid: matches[0].uuid,
      nome: matches.length === 1 ? matches[0].nome_completo : `${matches[0].nome_completo} (+${matches.length - 1})`,
      totalMatches: matches.length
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

    const todosPacientes = this.store.pacientes.map((p, idx) => this.mapMockPaciente(p, idx));
    const vinculadosAoTelefone = todosPacientes.filter(
      p => telefonesEquivalentes(p.whatsapp, phone) || telefonesEquivalentes(p.telefone, phone)
    );

    if (cpfDigitos.length === 4) {
      const matches = vinculadosAoTelefone.filter(p => p.cpf && p.cpf.endsWith(cpfDigitos));
      if (matches.length === 1) {
        return { status: 'AUTENTICADO', paciente: matches[0] };
      }
      if (matches.length > 1) {
        return { status: 'CPF_AMBIGUO_EXIGE_COMPLETO' };
      }
      return { status: 'NAO_ENCONTRADO' };
    }

    // CPF completo (11 dígitos)
    const matchMesmoTelefone = vinculadosAoTelefone.find(p => p.cpf === cpfDigitos);
    if (matchMesmoTelefone) {
      return { status: 'AUTENTICADO', paciente: matchMesmoTelefone };
    }

    const matchOutroTelefone = todosPacientes.find(p => p.cpf === cpfDigitos);
    if (matchOutroTelefone) {
      return { status: 'CPF_VINCULADO_OUTRO_TELEFONE' };
    }

    // Não existe no cadastro: validar algoritmo oficial da Receita Federal para permitir novo pré-cadastro
    if (!validarCPF(cpfDigitos)) {
      return { status: 'CPF_INVALIDO' };
    }

    return { status: 'NOVO_PACIENTE_CPF_VALIDO', cpfLimpo: cpfDigitos };
  }

  async obterPacientePorUuid(uuid: string): Promise<WhatsAppPaciente | null> {
    const idx = this.store.pacientes.findIndex(p => p.id === uuid);
    if (idx === -1) return null;
    return this.mapMockPaciente(this.store.pacientes[idx], idx);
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
    const telefoneLimpo = params.whatsapp.replace(/\D/g, '');
    const duplicado = this.store.pacientes.find(p => (p.cpf || '').replace(/\D/g, '') === cpfLimpo);
    if (duplicado) {
      throw new ErroOperacao(409, 'CPF já cadastrado.');
    }

    const id = randomUUID();
    const novo = {
      id,
      nome_completo: nomeSanitizado,
      cpf: cpfLimpo,
      telefone: telefoneLimpo,
      whatsapp: telefoneLimpo,
      etapa_tratamento: 'Avaliação'
    };
    this.store.pacientes.push(novo);
    return this.mapMockPaciente(novo, this.store.pacientes.length - 1);
  }

  async listarProcedimentosAtivosComProfissionais(): Promise<WhatsAppProcedimento[]> {
    const profsAtivos = new Set(this.store.profissionais.filter(p => p.ativo === 1).map(p => p.id));
    const procsComProfAtivo = new Set(
      this.store.profissionalProcedimentos
        .filter(v => profsAtivos.has(v.profissional_id))
        .map(v => v.procedimento_id)
    );

    return this.store.servicos
      .filter(s => ((s as { ativo?: number }).ativo ?? 1) === 1 && procsComProfAtivo.has(s.id))
      .map(s => ({
        id: s.id,
        nome: s.nome,
        duracao_minutos: s.duracao_minutos,
        preco: s.preco,
        categoria_id: s.categoria_id,
        categoria_nome: s.categoria_nome,
        ativo: (s as { ativo?: number }).ativo ?? 1
      }))
      .sort((a, b) => a.id - b.id);
  }

  async listarProfissionaisAtivosPorProcedimento(procedimentoId: number): Promise<WhatsAppProfissional[]> {
    const proc = this.store.servicos.find(
      s => s.id === Number(procedimentoId) && ((s as { ativo?: number }).ativo ?? 1) === 1
    );
    if (!proc) return [];

    const profIds = new Set(
      this.store.profissionalProcedimentos
        .filter(v => v.procedimento_id === Number(procedimentoId))
        .map(v => v.profissional_id)
    );

    return this.store.profissionais
      .filter(p => p.ativo === 1 && profIds.has(p.id))
      .map(p => ({
        id: p.id,
        nome: p.nome,
        especialidade: p.especialidade,
        ativo: p.ativo
      }))
      .sort((a, b) => a.id - b.id);
  }

  private obterJanelasMemoria(profissionalId: number, data: string): JanelaAgenda[] {
    const dia = new Date(`${data}T12:00:00Z`).getUTCDay();
    const jornada = this.jornadasProfissional.get(`${profissionalId}:${dia}`);
    const excecoesData = this.excecoesDisponibilidade
      .filter(e => e.data === data && (e.id_profissional === null || e.id_profissional === profissionalId))
      .sort((a, b) => b.id - a.id);
    const local = excecoesData.find(e => e.id_profissional === null);
    const individual = excecoesData.find(e => e.id_profissional !== null);
    const grade = this.expedienteClinica.get(dia);

    const janelasProf = resolverJanelasAgenda(data, jornada, individual);
    if (!grade && !local) return janelasProf;
    const janelasClinica = resolverJanelasAgenda(data, grade, local);
    return janelasProf.flatMap(([a, b]) =>
      janelasClinica
        .map(([c, d]): JanelaAgenda => [Math.max(a, c), Math.min(b, d)])
        .filter(([i, f]) => i < f)
    );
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

    const prof = this.store.profissionais.find(p => p.id === Number(profissionalId) && p.ativo === 1);
    if (!prof) throw new ErroOperacao(400, 'Profissional inativo ou não cadastrado.');

    const servico = this.store.servicos.find(
      s => s.id === Number(procedimentoId) && ((s as { ativo?: number }).ativo ?? 1) === 1
    );
    if (!servico) throw new ErroOperacao(400, 'Procedimento inativo ou não cadastrado.');

    if (!this.store.verificarVinculo(prof.id, servico.id)) {
      throw new ErroOperacao(400, 'Profissional não habilitado para este procedimento.');
    }

    const duracaoComRespiro = Number(servico.duracao_minutos) + 15;
    const janelas = this.obterJanelasMemoria(prof.id, data);
    const agendamentosProf = this.store.agendamentos.filter(
      a =>
        a.profissional_id === prof.id &&
        a.data === data &&
        a.id !== ignorarAgendamentoId &&
        a.status !== 'Cancelado'
    );
    const agendamentosPaciente = pacienteUuid
      ? this.store.agendamentos.filter(
          a =>
            a.paciente_id === pacienteUuid &&
            a.data === data &&
            a.id !== ignorarAgendamentoId &&
            a.status !== 'Cancelado'
        )
      : [];
    const bloqueiosProf = this.store.bloqueios.filter(
      b => b.profissional_id === prof.id && b.data === data
    );

    const horarios: string[] = [];
    for (const [inicioJanela, fimJanela] of janelas) {
      for (let minuto = inicioJanela; minuto + duracaoComRespiro <= fimJanela; minuto += 30) {
        const slotInicio = converterMinutosParaHorario(minuto).slice(0, 5);
        const slotFim = converterMinutosParaHorario(minuto + duracaoComRespiro).slice(0, 5);

        const ocupado = [...agendamentosProf, ...agendamentosPaciente, ...bloqueiosProf].some(item =>
          verificarSobreposicao(slotInicio, slotFim, item.horario_inicio.slice(0, 5), item.horario_fim.slice(0, 5))
        );

        if (!ocupado) {
          horarios.push(slotInicio);
        }
      }
    }

    return {
      horarios,
      duracaoMinutos: Number(servico.duracao_minutos),
      preco: Number(servico.preco)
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
    const datas: string[] = [];
    for (let i = 0; i < diasBusca && datas.length < limiteDatas; i++) {
      const dataCandidata = adicionarDiasDataIso(dataInicial, i);
      const { horarios } = await this.listarHorariosDisponiveis(
        profissionalId,
        procedimentoId,
        dataCandidata,
        pacienteUuid,
        ignorarAgendamentoId
      );
      if (horarios.length > 0) {
        datas.push(dataCandidata);
      }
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
    const { pacienteUuid, profissionalId, procedimentoId, data, horarioInicio } = params;
    if (!validarFormatoData(data)) throw new ErroOperacao(400, 'Data inválida.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(horarioInicio)) throw new ErroOperacao(400, 'Horário inválido.');

    const prof = this.store.profissionais.find(p => p.id === Number(profissionalId) && p.ativo === 1);
    if (!prof) throw new ErroOperacao(400, 'Profissional inativo ou não cadastrado.');

    const servico = this.store.servicos.find(
      s => s.id === Number(procedimentoId) && ((s as { ativo?: number }).ativo ?? 1) === 1
    );
    if (!servico) throw new ErroOperacao(400, 'Procedimento inativo ou não cadastrado.');

    if (!this.store.verificarVinculo(prof.id, servico.id)) {
      throw new ErroOperacao(400, 'Profissional não habilitado para este procedimento.');
    }

    const paciente = this.store.pacientes.find(p => p.id === pacienteUuid);
    if (!paciente) throw new ErroOperacao(404, 'Paciente não cadastrado.');

    const fimComRespiro = calcularHorarioTermino(horarioInicio, servico.duracao_minutos, 15).slice(0, 5);
    const janelas = this.obterJanelasMemoria(prof.id, data);
    if (!horarioCabeNasJanelas(horarioInicio, fimComRespiro, janelas)) {
      throw new ErroOperacao(
        409,
        'Horário fora da jornada disponível, intervalo ou exceção da data (incluindo 15 minutos de respiro).'
      );
    }

    const conflitoProf = this.store.agendamentos.find(
      a =>
        a.profissional_id === prof.id &&
        a.data === data &&
        a.status !== 'Cancelado' &&
        verificarSobreposicao(horarioInicio, fimComRespiro, a.horario_inicio.slice(0, 5), a.horario_fim.slice(0, 5))
    );
    if (conflitoProf) {
      throw new ErroOperacao(409, 'Conflito de agenda. O horário já está reservado.');
    }

    const conflitoBloqueio = this.store.bloqueios.find(
      b =>
        b.profissional_id === prof.id &&
        b.data === data &&
        verificarSobreposicao(horarioInicio, fimComRespiro, b.horario_inicio.slice(0, 5), b.horario_fim.slice(0, 5))
    );
    if (conflitoBloqueio) {
      throw new ErroOperacao(409, 'Horário bloqueado na agenda.');
    }

    const conflitoPaciente = this.store.agendamentos.find(
      a =>
        a.paciente_id === pacienteUuid &&
        a.data === data &&
        a.status !== 'Cancelado' &&
        verificarSobreposicao(horarioInicio, fimComRespiro, a.horario_inicio.slice(0, 5), a.horario_fim.slice(0, 5))
    );
    if (conflitoPaciente) {
      throw new ErroOperacao(409, 'Paciente já possui atendimento neste horário.');
    }

    const novoId = ++this.store.nextAgendamentoId;
    const novoAgendamento = {
      id: novoId,
      data,
      horario_inicio: horarioInicio,
      horario_fim: fimComRespiro,
      status: 'Agendado',
      paciente_id: paciente.id,
      paciente_nome: paciente.nome_completo,
      paciente_whatsapp: paciente.whatsapp,
      profissional_id: prof.id,
      profissional_nome: prof.nome,
      servico_id: servico.id,
      servico_nome: servico.nome,
      duracao_minutos: servico.duracao_minutos
    };
    this.store.agendamentos.push(novoAgendamento);

    this.historicoStatus.push({
      id_agendamento: novoId,
      status_anterior: null,
      status_novo: 'Agendado',
      tipo_evento: 'CRIACAO',
      alterado_por: 'WhatsApp Bot',
      motivo: 'Autoagendamento concluído pelo paciente via WhatsApp'
    });

    return {
      ...novoAgendamento,
      valor_cobrado: servico.preco,
      origem: 'Chatbot'
    };
  }

  async listarAgendamentosFuturosPaciente(
    pacienteUuid: string,
    dataReferencia: string
  ): Promise<WhatsAppAgendamentoResumo[]> {
    return this.store.agendamentos
      .filter(
        a =>
          a.paciente_id === pacienteUuid &&
          a.data >= dataReferencia &&
          !['Cancelado', 'No_Show', 'Concluído', 'Realizado'].includes(a.status)
      )
      .sort((a, b) => `${a.data} ${a.horario_inicio}`.localeCompare(`${b.data} ${b.horario_inicio}`))
      .map(a => ({
        ...a,
        horario_inicio: a.horario_inicio.slice(0, 5),
        horario_fim: a.horario_fim.slice(0, 5)
      }));
  }

  async buscarAgendamentosPendentesConfirmacaoAtiva(
    phone: string,
    dataReferencia: string
  ): Promise<WhatsAppAgendamentoResumo[]> {
    const pacientesVinculados = new Set(
      this.store.pacientes
        .filter(p => telefonesEquivalentes(p.whatsapp, phone) || telefonesEquivalentes(p.telefone, phone))
        .map(p => p.id)
    );
    if (pacientesVinculados.size === 0) return [];

    return this.store.agendamentos
      .filter(a => {
        if (!pacientesVinculados.has(a.paciente_id)) return false;
        if (a.data < dataReferencia) return false;
        if (!['Agendado', 'Reagendado'].includes(a.status)) return false;
        const ocorrencia = `${a.data} ${a.horario_inicio.slice(0, 5)}:00`;
        return this.comunicacoesRegistradas.some(
          c =>
            c.id_agendamento === a.id &&
            c.ocorrencia === ocorrencia &&
            (c.tipo === 'LEMBRETE' || c.tipo === 'CONFIRMACAO') &&
            (c.estado === 'SUBMETIDA' || c.estado === 'ENTREGUE')
        );
      })
      .sort((a, b) => `${a.data} ${a.horario_inicio}`.localeCompare(`${b.data} ${b.horario_inicio}`))
      .map(a => ({
        ...a,
        horario_inicio: a.horario_inicio.slice(0, 5),
        horario_fim: a.horario_fim.slice(0, 5)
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
    const ag = this.store.agendamentos.find(
      a => a.id === Number(params.agendamentoId) && a.paciente_id === params.pacienteUuid
    );
    if (!ag) {
      throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
    }

    if (ag.status === 'Confirmado') {
      return {
        agendamento: {
          ...ag,
          horario_inicio: ag.horario_inicio.slice(0, 5),
          horario_fim: ag.horario_fim.slice(0, 5)
        },
        statusAnterior: 'Confirmado',
        statusNovo: 'Confirmado',
        jaEstavaConfirmado: true
      };
    }

    if (!['Agendado', 'Reagendado'].includes(ag.status)) {
      throw new ErroOperacao(409, `Não é possível confirmar presença de um atendimento com status "${ag.status}".`);
    }

    const statusAnterior = ag.status;
    ag.status = 'Confirmado';

    const motivo =
      params.origemConfirmacao === 'lembrete_ativo'
        ? 'Presença confirmada pelo paciente em resposta ao lembrete via WhatsApp'
        : 'Presença confirmada pelo paciente via WhatsApp';

    this.historicoStatus.push({
      id_agendamento: ag.id,
      status_anterior: statusAnterior,
      status_novo: 'Confirmado',
      tipo_evento: 'STATUS',
      alterado_por: 'Paciente via WhatsApp',
      motivo
    });

    const ocorrencia = `${ag.data} ${ag.horario_inicio.slice(0, 5)}:00`;
    if (params.origemConfirmacao === 'lembrete_ativo') {
      for (const com of this.comunicacoesRegistradas) {
        if (com.id_agendamento === ag.id && com.ocorrencia === ocorrencia && com.estado === 'SUBMETIDA') {
          com.estado = 'ENTREGUE';
        }
      }
    }

    this.comunicacoesRegistradas.push({
      id: this.nextComunicacaoId++,
      id_agendamento: ag.id,
      ocorrencia,
      tipo: 'CONFIRMACAO',
      canal: 'WHATSAPP',
      estado: 'ENTREGUE',
      provedor: 'whatsapp-bot'
    });

    return {
      agendamento: {
        ...ag,
        horario_inicio: ag.horario_inicio.slice(0, 5),
        horario_fim: ag.horario_fim.slice(0, 5)
      },
      statusAnterior,
      statusNovo: 'Confirmado',
      jaEstavaConfirmado: false
    };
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
    if (!validarFormatoData(novaData)) throw new ErroOperacao(400, 'Data inválida.');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(novoHorarioInicio)) throw new ErroOperacao(400, 'Horário inválido.');

    const ag = this.store.agendamentos.find(
      a => a.id === Number(agendamentoId) && a.paciente_id === pacienteUuid
    );
    if (!ag) {
      throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
    }
    if (['Cancelado', 'No_Show', 'Concluído', 'Realizado', 'Em Atendimento'].includes(ag.status)) {
      throw new ErroOperacao(409, 'Este atendimento não pode ser reagendado no status atual.');
    }

    const prof = this.store.profissionais.find(p => p.id === ag.profissional_id && p.ativo === 1);
    if (!prof) throw new ErroOperacao(400, 'Profissional inativo ou não cadastrado.');

    const servico = this.store.servicos.find(
      s => s.id === ag.servico_id && ((s as { ativo?: number }).ativo ?? 1) === 1
    );
    if (!servico) throw new ErroOperacao(400, 'Procedimento inativo ou não cadastrado.');

    if (!this.store.verificarVinculo(prof.id, servico.id)) {
      throw new ErroOperacao(400, 'Profissional não habilitado para este procedimento.');
    }

    const fimComRespiro = calcularHorarioTermino(novoHorarioInicio, servico.duracao_minutos, 15).slice(0, 5);
    const janelas = this.obterJanelasMemoria(prof.id, novaData);
    if (!horarioCabeNasJanelas(novoHorarioInicio, fimComRespiro, janelas)) {
      throw new ErroOperacao(
        409,
        'Horário fora da jornada disponível, intervalo ou exceção da data (incluindo 15 minutos de respiro).'
      );
    }

    const conflitoProf = this.store.agendamentos.find(
      a =>
        a.id !== ag.id &&
        a.profissional_id === prof.id &&
        a.data === novaData &&
        a.status !== 'Cancelado' &&
        verificarSobreposicao(novoHorarioInicio, fimComRespiro, a.horario_inicio.slice(0, 5), a.horario_fim.slice(0, 5))
    );
    if (conflitoProf) {
      throw new ErroOperacao(409, 'Conflito de agenda. O horário já está reservado.');
    }

    const conflitoBloqueio = this.store.bloqueios.find(
      b =>
        b.profissional_id === prof.id &&
        b.data === novaData &&
        verificarSobreposicao(novoHorarioInicio, fimComRespiro, b.horario_inicio.slice(0, 5), b.horario_fim.slice(0, 5))
    );
    if (conflitoBloqueio) {
      throw new ErroOperacao(409, 'Horário bloqueado na agenda.');
    }

    const conflitoPaciente = this.store.agendamentos.find(
      a =>
        a.id !== ag.id &&
        a.paciente_id === pacienteUuid &&
        a.data === novaData &&
        a.status !== 'Cancelado' &&
        verificarSobreposicao(novoHorarioInicio, fimComRespiro, a.horario_inicio.slice(0, 5), a.horario_fim.slice(0, 5))
    );
    if (conflitoPaciente) {
      throw new ErroOperacao(409, 'Paciente já possui atendimento neste horário.');
    }

    const dataAnterior = ag.data;
    const horarioAnterior = ag.horario_inicio.slice(0, 5);
    const statusAnterior = ag.status;

    ag.data = novaData;
    ag.horario_inicio = novoHorarioInicio;
    ag.horario_fim = fimComRespiro;
    ag.status = 'Reagendado';

    const motivoTexto =
      sanitizarTexto(params.motivo || '') ||
      `Reagendado pelo paciente via WhatsApp (de ${dataAnterior} ${horarioAnterior} para ${novaData} ${novoHorarioInicio})`;

    this.historicoStatus.push({
      id_agendamento: ag.id,
      status_anterior: statusAnterior,
      status_novo: 'Reagendado',
      tipo_evento: 'REAGENDAMENTO',
      alterado_por: 'Paciente via WhatsApp',
      motivo: motivoTexto
    });

    return {
      agendamento: {
        ...ag,
        horario_inicio: ag.horario_inicio.slice(0, 5),
        horario_fim: ag.horario_fim.slice(0, 5)
      },
      dataAnterior,
      horarioAnterior,
      statusAnterior
    };
  }

  async listarAgendamentosElegiveisAvaliacao(pacienteUuid: string): Promise<WhatsAppAgendamentoResumo[]> {
    const avaliados = new Set(this.avaliacoesNps.map(av => av.id_agendamento));
    return this.store.agendamentos
      .filter(
        a =>
          a.paciente_id === pacienteUuid &&
          ['Concluído', 'Realizado'].includes(a.status) &&
          !avaliados.has(a.id)
      )
      .sort((a, b) => `${b.data} ${b.horario_inicio}`.localeCompare(`${a.data} ${a.horario_inicio}`))
      .slice(0, 5)
      .map(a => ({
        ...a,
        horario_inicio: a.horario_inicio.slice(0, 5),
        horario_fim: a.horario_fim.slice(0, 5)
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

    const ag = this.store.agendamentos.find(
      a => a.id === Number(agendamentoId) && a.paciente_id === pacienteUuid
    );
    if (!ag) {
      throw new ErroOperacao(404, 'Agendamento não encontrado para este paciente.');
    }
    if (!['Concluído', 'Realizado'].includes(ag.status)) {
      throw new ErroOperacao(409, 'Apenas atendimentos concluídos podem ser avaliados.');
    }
    if (this.avaliacoesNps.some(av => av.id_agendamento === ag.id)) {
      throw new ErroOperacao(409, 'Este atendimento já foi avaliado.');
    }

    const comentarioLimpo = params.comentario ? sanitizarTexto(params.comentario).slice(0, 500) || null : null;
    const avaliacao: WhatsAppAvaliacaoNps = {
      id_avaliacao: this.nextAvaliacaoId++,
      id_agendamento: ag.id,
      nota_nps: notaNps,
      comentario: comentarioLimpo,
      data_resposta: formatarDataHoraMySql(Date.now())
    };
    this.avaliacoesNps.push(avaliacao);

    return {
      avaliacao,
      agendamento: {
        ...ag,
        horario_inicio: ag.horario_inicio.slice(0, 5),
        horario_fim: ag.horario_fim.slice(0, 5)
      }
    };
  }
}
