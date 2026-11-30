const PREFIXO_RASCUNHO = 'ikigai:rascunho-prontuario:';
const TTL_RASCUNHO_MS = 4 * 60 * 60 * 1000; // 4 horas

export function chaveRascunhoProntuario(
  usuarioId: number | string | null | undefined,
  pacienteId: string,
  consultaId: number | null
): string {
  const escopoUsuario = usuarioId != null ? String(usuarioId) : 'anon';
  return `${PREFIXO_RASCUNHO}${escopoUsuario}:${pacienteId}:${consultaId ?? 'geral'}`;
}

export function lerRascunhoProntuario<T extends object>(chave: string): Partial<T> | null {
  try {
    const bruto = sessionStorage.getItem(chave);
    if (!bruto) return null;
    const parsed = JSON.parse(bruto) as { salvoEm?: number; dados?: Partial<T> };
    if (!parsed || typeof parsed !== 'object' || !parsed.dados) {
      sessionStorage.removeItem(chave);
      return null;
    }
    if (typeof parsed.salvoEm !== 'number' || !Number.isFinite(parsed.salvoEm) || Date.now() - parsed.salvoEm > TTL_RASCUNHO_MS) {
      sessionStorage.removeItem(chave);
      return null;
    }
    return parsed.dados;
  } catch {
    try {
      sessionStorage.removeItem(chave);
    } catch {
      /* ignora */
    }
    return null;
  }
}

export function salvarRascunhoProntuario<T extends object>(chave: string, dados: T): void {
  try {
    sessionStorage.setItem(chave, JSON.stringify({ salvoEm: Date.now(), dados }));
  } catch {
    // ignore storage quota errors
  }
}

export function limparRascunhoProntuario(chave: string): void {
  try {
    sessionStorage.removeItem(chave);
  } catch {
    // ignore storage errors
  }
}

export function limparTodosRascunhosProntuario(): void {
  try {
    const chaves: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(PREFIXO_RASCUNHO)) {
        chaves.push(k);
      }
    }
    for (const k of chaves) {
      sessionStorage.removeItem(k);
    }
  } catch {
    // ignore storage errors
  }
}
