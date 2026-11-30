import type { FormEvent, RefObject } from 'react';

interface AgendamentoResumo {
  paciente_nome: string;
  profissional_nome: string;
  servico_nome: string;
  duracao_minutos: number;
  horario_inicio: string;
  horario_fim: string;
}

interface ModalReagendarAgendamentoProps {
  dialogoRef: RefObject<HTMLDivElement | null>;
  agendamento: AgendamentoResumo;
  reagendarErro: string | null;
  reagendarData: string;
  onChangeData: (valor: string) => void;
  slotsReagendamento: string[];
  horarioReagendamentoEfetivo: string;
  onChangeHorario: (valor: string) => void;
  janelasReagendamento: [number, number][] | null;
  reagendarMotivo: string;
  onChangeMotivo: (valor: string) => void;
  reagendando: boolean;
  onFechar: () => void;
  onSubmit: (e: FormEvent) => void;
}

export default function ModalReagendarAgendamento({
  dialogoRef,
  agendamento,
  reagendarErro,
  reagendarData,
  onChangeData,
  slotsReagendamento,
  horarioReagendamentoEfetivo,
  onChangeHorario,
  janelasReagendamento,
  reagendarMotivo,
  onChangeMotivo,
  reagendando,
  onFechar,
  onSubmit,
}: ModalReagendarAgendamentoProps) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={e => {
        if (e.target === e.currentTarget && !reagendando) onFechar();
      }}
    >
      <div
        ref={dialogoRef}
        role="dialog"
        aria-modal="true"
        aria-label="Reagendar Atendimento"
        tabIndex={-1}
        className="bg-white rounded-2xl max-w-md w-full max-h-[90vh] overflow-y-auto shadow-2xl border border-gray/10 animate-in fade-in zoom-in-95 duration-200 focus:outline-none"
      >
        <div className="bg-primary text-white px-6 py-4 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold">Reagendar Atendimento</h3>
            <p className="text-xs text-white/80 mt-0.5">Selecione nova data e horário para a consulta</p>
          </div>
          <button
            type="button"
            disabled={reagendando}
            aria-label="Fechar reagendamento"
            onClick={() => { if (!reagendando) onFechar(); }}
            className="text-white/80 hover:text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={onSubmit} className="p-6 space-y-4">
          {reagendarErro && (
            <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
              {reagendarErro}
            </div>
          )}

          <div className="bg-light-gray rounded-xl p-3 text-xs space-y-1">
            <p><span className="text-gray">Paciente:</span> <strong>{agendamento.paciente_nome}</strong></p>
            <p><span className="text-gray">Profissional:</span> <strong>{agendamento.profissional_nome}</strong></p>
            <p><span className="text-gray">Serviço:</span> <strong>{agendamento.servico_nome}</strong> ({agendamento.duracao_minutos} min)</p>
            <p><span className="text-gray">Horário Atual:</span> <strong>{agendamento.horario_inicio} às {agendamento.horario_fim}</strong></p>
          </div>

          <div>
            <label htmlFor="reagendar-nova-data" className="block text-xs font-bold text-dark mb-1">Nova Data</label>
            <input
              id="reagendar-nova-data"
              type="date"
              required
              value={reagendarData}
              onChange={e => onChangeData(e.target.value)}
              className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary/40 bg-white"
            />
            <span className="text-[10px] text-gray mt-1 block">Conforme jornada e exceções cadastradas</span>
          </div>

          <div>
            <label htmlFor="reagendar-novo-horario" className="block text-xs font-bold text-dark mb-1">Novo Horário de Início</label>
            <select
              id="reagendar-novo-horario"
              disabled={slotsReagendamento.length === 0}
              value={horarioReagendamentoEfetivo}
              onChange={e => onChangeHorario(e.target.value)}
              className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary/40 bg-white disabled:bg-gray-100 disabled:text-gray-500"
            >
              {slotsReagendamento.length === 0 ? (
                <option value="">Sem horários disponíveis nesta data</option>
              ) : (
                slotsReagendamento.map(s => (
                  <option key={s} value={s}>{s}</option>
                ))
              )}
            </select>
            <span className="text-[10px] text-gray mt-1 block">
              {janelasReagendamento && janelasReagendamento.length === 0
                ? 'Atenção: não há expediente configurado para este profissional nesta data.'
                : 'Conforme jornada e exceções cadastradas'}
            </span>
          </div>

          <div>
            <label htmlFor="reagendar-motivo" className="block text-xs font-bold text-dark mb-1">Motivo do Reagendamento (Opcional)</label>
            <input
              id="reagendar-motivo"
              type="text"
              maxLength={255}
              placeholder="Ex: Pedido do paciente, imprevisto..."
              value={reagendarMotivo}
              onChange={e => onChangeMotivo(e.target.value)}
              className="w-full text-xs border border-gray/20 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-primary/40 bg-white"
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              disabled={reagendando}
              onClick={() => { if (!reagendando) onFechar(); }}
              className="flex-1 py-2.5 px-4 rounded-xl border border-gray/20 text-xs font-bold text-gray hover:bg-light-gray cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={reagendando || !horarioReagendamentoEfetivo}
              className="flex-1 py-2.5 px-4 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary-dark transition-all disabled:opacity-50 cursor-pointer"
            >
              {reagendando ? 'Validando...' : 'Confirmar Reagendamento'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
