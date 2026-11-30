export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutos
export const DEFAULT_EVENT_TTL_MS = 24 * 60 * 60 * 1000; // 24 horas

export function normalizarDigitosTelefoneComparacao(valor: string | null | undefined): string {
  if (!valor) return '';
  const digitos = valor.replace(/\D/g, '');
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) {
    return digitos.slice(2);
  }
  return digitos;
}

export function telefonesEquivalentes(telefoneA: string | null | undefined, telefoneB: string | null | undefined): boolean {
  const normA = normalizarDigitosTelefoneComparacao(telefoneA);
  const normB = normalizarDigitosTelefoneComparacao(telefoneB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  // Suporte a variação do 9º dígito após DDD (10 vs 11 dígitos com mesmo DDD)
  if (normA.length === 11 && normB.length === 10 && normA.slice(0, 2) === normB.slice(0, 2) && normA[2] === '9') {
    return normA.slice(3) === normB.slice(2);
  }
  if (normB.length === 11 && normA.length === 10 && normA.slice(0, 2) === normB.slice(0, 2) && normB[2] === '9') {
    return normB.slice(3) === normA.slice(2);
  }
  return false;
}

export function extrairDigitosCpf(cpfInput: string): string | null {
  const trimmed = cpfInput.trim();
  // Aceita apenas dígitos, pontos, traços e espaços
  if (!/^[\d.\-\s]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length !== 4 && digits.length !== 11) return null;
  return digits;
}

export function adicionarDiasDataIso(dataIso: string, dias: number): string {
  const dt = new Date(`${dataIso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + dias);
  return dt.toISOString().slice(0, 10);
}

export function variantesTelefoneBr(valor: string | null | undefined): string[] {
  const base = normalizarDigitosTelefoneComparacao(valor);
  if (!base) return [];
  const variantes = new Set<string>([base, `55${base}`]);
  if (base.length === 11 && base[2] === '9') {
    const sem9 = `${base.slice(0, 2)}${base.slice(3)}`;
    variantes.add(sem9);
    variantes.add(`55${sem9}`);
  } else if (base.length === 10) {
    const com9 = `${base.slice(0, 2)}9${base.slice(2)}`;
    variantes.add(com9);
    variantes.add(`55${com9}`);
  }
  return [...variantes];
}

const formatadorDataHoraClinica = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function formatarDataHoraMySql(ms: number): string {
  return formatadorDataHoraClinica.format(new Date(ms));
}

