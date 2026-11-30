/**
 * Faz parsing seguro de valores monetários em formato brasileiro ("1.200,50", "250,00")
 * ou internacional ("1200.50", "250"). Retorna null para strings vazias, negativas ou inválidas.
 */
export function parsePrecoBrl(valorBruto: string): number | null {
  const limpo = valorBruto.trim().replace(/^R\$\s*/i, '').replace(/\s+/g, '');
  if (!limpo) return null;

  let normalizado = limpo;
  if (limpo.includes(',')) {
    // Formato PT-BR: pontos são separadores de milhar e vírgula é decimal
    normalizado = limpo.replace(/\./g, '').replace(',', '.');
  } else {
    // Se tiver múltiplos pontos, rejeita como formato ambíguo
    const pontos = (limpo.match(/\./g) || []).length;
    if (pontos > 1) return null;
  }

  if (!/^\d+(\.\d{1,2})?$/.test(normalizado)) return null;
  const numero = Number(normalizado);
  if (!Number.isFinite(numero) || numero < 0 || numero > 99_999_999.99) return null;
  return numero;
}
