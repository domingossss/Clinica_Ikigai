export const SURVEY_STORAGE_KEY: string;
export const SURVEY_SOURCES: string[];

export interface RespostaPesquisaLocal {
  submittedAt: string;
  schedulingEase: number;
  waitAcceptability: number;
  receptionAttention: number;
  professionalClarity: number;
  safeComfort: number;
  priceFairness: number;
  aiResolution: boolean;
  wouldReturn: boolean;
  recommendation: number;
  discovery: string;
}

export function carregarRespostasPesquisa(): { respostas: RespostaPesquisaLocal[]; erro: string };
export function lerRespostaPesquisa(dados: FormData): RespostaPesquisaLocal | null;
export function salvarRespostasPesquisa(respostas: RespostaPesquisaLocal[]): string;
export function apagarRespostasPesquisa(): string;
export function surveyFormHtml(params: {
  erro: string;
  aviso: { texto: string; falha: boolean } | null;
  total: number;
}): string;
