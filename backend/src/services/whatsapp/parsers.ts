import { obterNomeDiaSemana } from '../../utils/validation.js';
import type { ConversationStep, Intent, WhatsAppClinicRepository } from './types.js';

export const MENU =
  'Olá! Bem-vindo à Clínica IKIGAI.\n\nComo podemos ajudar?\n\n' +
  '1 - Agendar consulta\n' +
  '2 - Consultar agendamento\n' +
  '3 - Confirmar presença\n' +
  '4 - Reagendar consulta\n' +
  '5 - Avaliar atendimento (NPS)\n' +
  '6 - Falar com a recepção / atendente';

export function ehSolicitacaoTransbordoHumano(raw: string, etapa: ConversationStep): boolean {
  const normalizado = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[!?.,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  if (!normalizado) return false;

  // Em etapas de texto livre (nome ou comentário NPS), aceita apenas comandos diretos
  if (etapa === 'AGUARDANDO_NOME_CADASTRO' || etapa === 'AGUARDANDO_COMENTARIO_NPS') {
    return /^(atendente|humano|secretaria|recepcao|falar com (o |a |um |uma )?(atendente|humano|recepcao|secretaria))$/.test(normalizado);
  }

  if (normalizado === '6' && (etapa === 'MENU_PRINCIPAL' || etapa === 'AGUARDANDO_CPF')) {
    return true;
  }

  if (/\b(atendente|atendimento humano|suporte humano|ajuda humana|pessoa real|recepcao|recepcionista|secretaria)\b/.test(normalizado)) {
    return true;
  }

  if (/^(humano|suporte|ajuda|preciso de ajuda|quero ajuda)$/.test(normalizado)) {
    return true;
  }

  if (/(falar|conversar|transferir|chamar|passar)\s+(com\s+|para\s+)?(um\s+|uma\s+|o\s+|a\s+)?(atendente|humano|alguem|pessoa|recepcao|recepcionista|secretaria|equipe|clinica|suporte)/.test(normalizado)) {
    return true;
  }

  return false;
}

export type { Intent, ConversationStep };
export type MessageOrigin = 'n8n-local-simulation' | 'baileys-local';

export interface IncomingMessage {
  messageId: string;
  phone: string;
  text: string;
  origin: MessageOrigin;
}

export interface OutgoingMessage {
  messageId: string;
  conversationId: string;
  intent: Intent;
  reply: string;
  simulated: true;
  duplicate: boolean;
  step?: ConversationStep;
  authenticated?: boolean;
  agendamentoId?: number;
}

export interface MessageProvider {
  send(phone: string, text: string): Promise<void>;
}

export interface WhatsAppServiceOptions {
  repository?: WhatsAppClinicRepository;
  now?: () => Date;
}

export class SimulatedMessageProvider implements MessageProvider {
  readonly outbox: Array<{ phone: string; text: string }> = [];
  async send(phone: string, text: string): Promise<void> {
    this.outbox.push({ phone, text });
  }
}

export function isClinicRepository(obj: unknown): obj is WhatsAppClinicRepository {
  return Boolean(obj && typeof obj === 'object' && 'iniciarProcessamentoEvento' in obj);
}

export function formatarDataIsoLocal(date: Date): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function formatarDataBr(dataIso: string): string {
  const [y, m, d] = dataIso.split('-');
  return `${d}/${m}/${y}`;
}

export function formatarDataBrComDiaSemana(dataIso: string): string {
  const dt = new Date(`${dataIso}T12:00:00Z`);
  const diaNome = obterNomeDiaSemana(dt.getUTCDay());
  return `${formatarDataBr(dataIso)} (${diaNome})`;
}

export function formatarMoedaBr(valor: number): string {
  return valor.toFixed(2).replace('.', ',');
}

export function converterEntradaDataParaIso(raw: string): string | null {
  const texto = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    return texto;
  }
  const matchBr = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (matchBr) {
    return `${matchBr[3]}-${matchBr[2]}-${matchBr[1]}`;
  }
  return null;
}
