import type { Request } from 'express';
import pool from '../config/database.js';
import { registrarErro } from '../middleware/security.js';

export interface EventoAuditoriaSeguranca {
  evento: string;
  atorId?: number | null;
  atorPerfil?: string | null;
  alvoTipo?: string | null;
  alvoId?: string | number | null;
  detalhes?: Record<string, unknown> | null;
  req?: Request;
}

export async function registrarAuditoriaSeguranca(params: EventoAuditoriaSeguranca): Promise<void> {
  try {
    const ipBruto = params.req?.ip || params.req?.socket?.remoteAddress || null;
    const ipOrigem = ipBruto ? String(ipBruto).slice(0, 64) : null;
    const detalhesJson = params.detalhes ? JSON.stringify(params.detalhes) : null;
    await pool.query(
      `INSERT INTO auditoria_seguranca
        (evento, ator_id, ator_perfil, alvo_tipo, alvo_id, detalhes, ip_origem)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        params.evento.slice(0, 60),
        params.atorId ?? params.req?.usuario?.id ?? null,
        params.atorPerfil ?? params.req?.usuario?.perfil ?? null,
        params.alvoTipo ? params.alvoTipo.slice(0, 40) : null,
        params.alvoId != null ? String(params.alvoId).slice(0, 64) : null,
        detalhesJson,
        ipOrigem,
      ]
    );
  } catch (erro: unknown) {
    if ((erro as { code?: string })?.code !== 'ER_NO_SUCH_TABLE') {
      registrarErro('[AuditoriaSeguranca] Falha ao gravar evento de auditoria:', erro);
    }
  }
}
