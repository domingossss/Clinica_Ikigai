export interface RegistroCapacidade {
  d: number;
  sp: number;
  minutos: number;
}

export interface RegistroConversa {
  d: number;
  iniciadas: number;
  agendadas: number;
  resolvidas: number;
}

export interface ResultadoOcupacao {
  ocupados: number;
  capacidade: number | null;
  ociosos: number | null;
  taxa: number | null;
  porDiaDaSemana: (number | null)[];
}

export interface ResumoConversas {
  iniciadas: number;
  agendadas: number;
  resolvidas: number;
  abandonadas: number;
  conversao: number | null;
  resolucao: number | null;
}

export function indexarCapacidade(registros: RegistroCapacidade[]): Map<number, Map<number, number>>;
export function contarDiasDeFuncionamento(
  inicio: number,
  fim: number,
  capacidadeDiaria: Map<number, number> | undefined,
  datasComAgendamentos: Set<number>,
  diaDaSemana: (diasAtras: number) => number
): number;
export function calcularOcupacao<T extends { d: number; s: string; minutos: number }>(
  agendamentos: T[],
  capacidadeDiaria: Map<number, number> | undefined,
  inicio: number,
  fim: number,
  diaDaSemana: (diasAtras: number) => number
): ResultadoOcupacao;
export function atendimentosComAtrasoRegistrado<T extends { s: string; atraso_registrado?: number | boolean; dl: number }>(
  agendamentos: T[]
): T[];
export function resumirConversas(
  registros: RegistroConversa[],
  abandonosPorDia: number[],
  inicio: number,
  fim: number
): ResumoConversas;
