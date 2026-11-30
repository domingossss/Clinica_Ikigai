export type Intent = 'menu' | 'agendar' | 'consultar' | 'confirmar' | 'reagendar' | 'avaliar' | 'invalida';

export type ConversationStep =
  | 'MENU_PRINCIPAL'
  | 'AGUARDANDO_CPF'
  | 'AGUARDANDO_NOME_CADASTRO'
  | 'AGUARDANDO_PROCEDIMENTO'
  | 'AGUARDANDO_PROFISSIONAL'
  | 'AGUARDANDO_DATA'
  | 'AGUARDANDO_HORARIO'
  | 'AGUARDANDO_CONFIRMACAO_AGENDAMENTO'
  | 'AGUARDANDO_SELECAO_CONFIRMACAO'
  | 'AGUARDANDO_SELECAO_REAGENDAMENTO'
  | 'AGUARDANDO_DATA_REAGENDAMENTO'
  | 'AGUARDANDO_HORARIO_REAGENDAMENTO'
  | 'AGUARDANDO_CONFIRMACAO_REAGENDAMENTO'
  | 'AGUARDANDO_SELECAO_AVALIACAO'
  | 'AGUARDANDO_NOTA_NPS'
  | 'AGUARDANDO_COMENTARIO_NPS';

export interface WhatsAppProcedimento {
  id: number;
  nome: string;
  duracao_minutos: number;
  preco: number;
  categoria_id: number;
  categoria_nome: string;
  ativo: number;
}

export interface WhatsAppProfissional {
  id: number;
  nome: string;
  especialidade: string;
  ativo: number;
}

export interface WhatsAppPaciente {
  id_paciente: number;
  uuid: string;
  nome_completo: string;
  cpf: string | null;
  telefone: string;
  whatsapp: string;
  etapa_tratamento: string;
  atendimento_status: 'IA' | 'Humano';
}

export interface WhatsAppAgendamentoResumo {
  id: number;
  data: string;
  horario_inicio: string;
  horario_fim: string;
  status: string;
  paciente_id: string;
  paciente_nome: string;
  profissional_id: number;
  profissional_nome: string;
  servico_id: number;
  servico_nome: string;
  duracao_minutos: number;
  valor_cobrado?: number;
  origem?: string;
}

export interface WhatsAppHistoricoStatus {
  id_agendamento: number;
  status_anterior: string | null;
  status_novo: string;
  tipo_evento: 'CRIACAO' | 'REAGENDAMENTO' | 'CANCELAMENTO' | 'STATUS';
  alterado_por: string;
  motivo: string;
}

export interface WhatsAppAvaliacaoNps {
  id_avaliacao: number;
  id_agendamento: number;
  nota_nps: number;
  comentario: string | null;
  data_resposta: string;
}

export interface ConversationContext {
  intencaoPendente?: 'agendar' | 'consultar' | 'confirmar' | 'reagendar' | 'avaliar';
  cpfValidadoParaCadastro?: string;
  tentativasAuth?: number;
  procedimentoId?: number;
  procedimentoNome?: string;
  duracaoMinutos?: number;
  preco?: number;
  profissionalId?: number;
  profissionalNome?: string;
  dataSelecionada?: string;
  horarioSelecionado?: string;
  horarioFimCalculado?: string;
  opcoesProcedimentos?: WhatsAppProcedimento[];
  opcoesProfissionais?: WhatsAppProfissional[];
  opcoesDatas?: string[];
  opcoesHorarios?: string[];
  opcoesConfirmacao?: WhatsAppAgendamentoResumo[];
  opcoesReagendamento?: WhatsAppAgendamentoResumo[];
  agendamentoReagendamento?: WhatsAppAgendamentoResumo;
  opcoesAvaliacao?: WhatsAppAgendamentoResumo[];
  agendamentoAvaliacao?: WhatsAppAgendamentoResumo;
  notaNpsSelecionada?: number;
  contatoFinal?: string;
  escalonadoEm?: string;
  escalonadoMotivo?: string;
  pacienteIdentificadoUuid?: string;
  pacienteIdentificadoNome?: string;
}

export interface WhatsAppConversationSession {
  conversationId: string;
  telefoneHash: string;
  idSessaoChatbot: number | null;
  pacienteUuid: string | null;
  pacienteNome?: string | null;
  etapa: ConversationStep;
  intencaoAtual: Intent;
  contexto: ConversationContext;
  expiraEmMs: number;
}

export interface WhatsAppProcessedEventRecord {
  messageId: string;
  conversationId: string;
  origin: string;
  intent: Intent;
  reply: string;
  step: ConversationStep;
  agendamentoId?: number;
  statusEnvio: 'PROCESSANDO' | 'ENVIADO' | 'FALHA';
}

export type ResultadoAutenticacaoPaciente =
  | { status: 'AUTENTICADO'; paciente: WhatsAppPaciente }
  | { status: 'NOVO_PACIENTE_CPF_VALIDO'; cpfLimpo: string }
  | { status: 'CPF_VINCULADO_OUTRO_TELEFONE' }
  | { status: 'CPF_AMBIGUO_EXIGE_COMPLETO' }
  | { status: 'NAO_ENCONTRADO' }
  | { status: 'CPF_INVALIDO' };

export interface WhatsAppClinicRepository {
  iniciarProcessamentoEvento(
    messageId: string,
    conversationId: string,
    origin: string,
    nowMs?: number
  ): Promise<
    | { status: 'NOVO' }
    | { status: 'DUPLICADO'; registro: WhatsAppProcessedEventRecord }
    | { status: 'EM_ANDAMENTO' }
  >;
  concluirProcessamentoEvento(registro: WhatsAppProcessedEventRecord, nowMs?: number): Promise<void>;
  cancelarProcessamentoEvento(messageId: string): Promise<void>;

  obterOuCriarSessao(
    conversationId: string,
    telefoneHash: string,
    nowMs?: number
  ): Promise<WhatsAppConversationSession>;
  salvarSessao(
    sessao: WhatsAppConversationSession,
    opcoes?: {
      statusSessaoChatbot?: 'Em_Andamento' | 'Agendamento_Concluido' | 'Duvida_Resolvida' | 'Abandonada' | 'Erro_Sistema';
      escalonadoHumano?: boolean;
    },
    nowMs?: number
  ): Promise<void>;

  autenticarPacientePorTelefoneECpf(
    phone: string,
    cpfInput: string
  ): Promise<ResultadoAutenticacaoPaciente>;
  identificarPacientePorTelefone?(phone: string): Promise<{ uuid: string; nome: string; totalMatches: number } | null>;
  obterPacientePorUuid(uuid: string): Promise<WhatsAppPaciente | null>;
  cadastrarPacienteRapidoWhatsApp(params: {
    nomeCompleto: string;
    cpf: string;
    whatsapp: string;
  }): Promise<WhatsAppPaciente>;

  listarProcedimentosAtivosComProfissionais(): Promise<WhatsAppProcedimento[]>;
  listarProfissionaisAtivosPorProcedimento(procedimentoId: number): Promise<WhatsAppProfissional[]>;
  listarDatasDisponiveis(
    profissionalId: number,
    procedimentoId: number,
    dataInicial: string,
    diasBusca?: number,
    limiteDatas?: number,
    pacienteUuid?: string | null,
    ignorarAgendamentoId?: number
  ): Promise<string[]>;
  listarHorariosDisponiveis(
    profissionalId: number,
    procedimentoId: number,
    data: string,
    pacienteUuid?: string | null,
    ignorarAgendamentoId?: number
  ): Promise<{ horarios: string[]; duracaoMinutos: number; preco: number }>;

  criarAgendamentoWhatsApp(params: {
    pacienteUuid: string;
    profissionalId: number;
    procedimentoId: number;
    data: string;
    horarioInicio: string;
    idSessaoChatbot?: number | null;
  }): Promise<WhatsAppAgendamentoResumo>;

  listarAgendamentosFuturosPaciente(
    pacienteUuid: string,
    dataReferencia: string
  ): Promise<WhatsAppAgendamentoResumo[]>;

  buscarAgendamentosPendentesConfirmacaoAtiva(
    phone: string,
    dataReferencia: string
  ): Promise<WhatsAppAgendamentoResumo[]>;

  confirmarPresencaWhatsApp(params: {
    agendamentoId: number;
    pacienteUuid: string;
    idSessaoChatbot?: number | null;
    origemConfirmacao?: 'menu' | 'lembrete_ativo';
  }): Promise<{
    agendamento: WhatsAppAgendamentoResumo;
    statusAnterior: string;
    statusNovo: string;
    jaEstavaConfirmado: boolean;
  }>;

  reagendarAgendamentoWhatsApp(params: {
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
  }>;

  listarAgendamentosElegiveisAvaliacao(
    pacienteUuid: string
  ): Promise<WhatsAppAgendamentoResumo[]>;

  registrarAvaliacaoNpsWhatsApp(params: {
    agendamentoId: number;
    pacienteUuid: string;
    notaNps: number;
    comentario?: string | null;
  }): Promise<{
    avaliacao: WhatsAppAvaliacaoNps;
    agendamento: WhatsAppAgendamentoResumo;
  }>;
}

