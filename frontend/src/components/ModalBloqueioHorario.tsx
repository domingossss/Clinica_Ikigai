import type { FormEvent, RefObject } from 'react';
import type { UsuarioSessao } from '../services/auth';

interface ProfissionalOpcao {
  id: number;
  nome: string;
  especialidade?: string;
}

interface ModalBloqueioHorarioProps {
  dialogoRef: RefObject<HTMLDivElement | null>;
  usuarioLogado?: UsuarioSessao;
  profissionais: ProfissionalOpcao[];
  bloqueioErro: string | null;
  bloqueioProfissionalId: number;
  onChangeProfissionalId: (id: number) => void;
  bloqueioData: string;
  onChangeData: (data: string) => void;
  bloqueioInicio: string;
  onChangeInicio: (inicio: string) => void;
  bloqueioFim: string;
  onChangeFim: (fim: string) => void;
  slotsInicio: string[];
  slotsFimBloqueio: string[];
  bloqueioMotivo: string;
  onChangeMotivo: (motivo: string) => void;
  bloqueando: boolean;
  onFechar: () => void;
  onSubmit: (e: FormEvent) => void;
}

export default function ModalBloqueioHorario({
  dialogoRef,
  usuarioLogado,
  profissionais,
  bloqueioErro,
  bloqueioProfissionalId,
  onChangeProfissionalId,
  bloqueioData,
  onChangeData,
  bloqueioInicio,
  onChangeInicio,
  bloqueioFim,
  onChangeFim,
  slotsInicio,
  slotsFimBloqueio,
  bloqueioMotivo,
  onChangeMotivo,
  bloqueando,
  onFechar,
  onSubmit,
}: ModalBloqueioHorarioProps) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={e => {
        if (e.target === e.currentTarget && !bloqueando) onFechar();
      }}
    >
      <div
        ref={dialogoRef}
        role="dialog"
        aria-modal="true"
        aria-label="Bloquear Horário na Agenda"
        tabIndex={-1}
        className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-gray/10 animate-in fade-in zoom-in-95 duration-200 focus:outline-none"
      >
        <div className="bg-gray-800 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-lg" aria-hidden="true">🔒</span>
            <div>
              <h3 className="text-base font-bold">Bloquear Horário na Agenda</h3>
              <p className="text-xs text-white/80 mt-0.5">Impede novos atendimentos no intervalo selecionado</p>
            </div>
          </div>
          <button
            type="button"
            disabled={bloqueando}
            aria-label="Fechar bloqueio de horário"
            onClick={() => { if (!bloqueando) onFechar(); }}
            className="text-white/80 hover:text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={onSubmit} className="p-6 space-y-4">
          {bloqueioErro && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
              {bloqueioErro}
            </div>
          )}

          <div>
            <label htmlFor="bloqueio-profissional" className="block text-xs font-bold text-dark mb-1">Profissional</label>
            <select
              id="bloqueio-profissional"
              required
              disabled={usuarioLogado?.perfil === 'PROFISSIONAL' && Boolean(usuarioLogado.profissional_id)}
              value={bloqueioProfissionalId}
              onChange={e => onChangeProfissionalId(Number(e.target.value))}
              className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-gray-400 bg-white disabled:bg-gray-100 disabled:text-gray-600"
            >
              {profissionais.map(p => (
                <option key={p.id} value={p.id}>{p.nome} {p.especialidade ? `(${p.especialidade})` : ''}</option>
              ))}
            </select>
            {usuarioLogado?.perfil === 'PROFISSIONAL' && (
              <span className="text-[10px] text-gray mt-1 block">
                Vinculado automaticamente à sua própria agenda profissional.
              </span>
            )}
          </div>

          <div>
            <label htmlFor="bloqueio-data" className="block text-xs font-bold text-dark mb-1">Data</label>
            <input
              id="bloqueio-data"
              type="date"
              required
              value={bloqueioData}
              onChange={e => onChangeData(e.target.value)}
              className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-gray-400 bg-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="bloqueio-horario-inicio" className="block text-xs font-bold text-dark mb-1">Horário Início</label>
              <select
                id="bloqueio-horario-inicio"
                value={bloqueioInicio}
                onChange={e => onChangeInicio(e.target.value)}
                className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-gray-400 bg-white"
              >
                {slotsInicio.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="bloqueio-horario-fim" className="block text-xs font-bold text-dark mb-1">Horário Término</label>
              <select
                id="bloqueio-horario-fim"
                value={slotsFimBloqueio.includes(bloqueioFim) ? bloqueioFim : (slotsFimBloqueio[0] || bloqueioFim)}
                onChange={e => onChangeFim(e.target.value)}
                className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-gray-400 bg-white"
              >
                {slotsFimBloqueio.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="bloqueio-motivo" className="block text-xs font-bold text-dark mb-1">Motivo do Bloqueio</label>
            <input
              id="bloqueio-motivo"
              type="text"
              required
              maxLength={200}
              placeholder="Ex: Almoço, Reunião de Equipe, Manutenção..."
              value={bloqueioMotivo}
              onChange={e => onChangeMotivo(e.target.value)}
              className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-gray-400 bg-white"
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={bloqueando}
              onClick={() => { if (!bloqueando) onFechar(); }}
              className="flex-1 py-2.5 px-4 rounded-xl border border-gray/20 text-xs font-bold text-gray hover:bg-light-gray cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={bloqueando}
              className="flex-1 py-2.5 px-4 rounded-xl bg-gray-800 text-white text-xs font-bold hover:bg-gray-700 transition-all disabled:opacity-50 cursor-pointer"
            >
              {bloqueando ? 'Criando Bloqueio...' : 'Confirmar Bloqueio'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
