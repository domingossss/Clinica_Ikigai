import { useDialogAcessivel } from '../hooks/useDialogAcessivel';

export interface ItemRequisitoModal {
  texto: string;
  atendido: boolean;
}

export interface DadosModalRequisitos {
  titulo: string;
  subtitulo: string;
  itens: ItemRequisitoModal[];
  dica?: string;
  acaoExtra?: {
    rotulo: string;
    onClick: () => void;
  };
}

interface ModalRequisitosProps {
  dados: DadosModalRequisitos | null;
  onFechar: () => void;
}

export default function ModalRequisitos({ dados, onFechar }: ModalRequisitosProps) {
  const dialogoRef = useDialogAcessivel(Boolean(dados), onFechar);

  if (!dados) return null;

  const pendentes = dados.itens.filter(i => !i.atendido).length;

  return (
    <div
      onClick={onFechar}
      className="fixed inset-0 z-50 bg-dark/55 backdrop-blur-[2px] flex items-center justify-center p-4"
    >
      <div
        ref={dialogoRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-requisitos-titulo"
        tabIndex={-1}
        onClick={e => e.stopPropagation()}
        className="w-full max-w-md max-h-[90vh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-gray/15 focus:outline-none"
      >
        <div className="h-1 bg-secondary" />
        <div className="bg-dark text-white px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span
              aria-hidden="true"
              className="w-9 h-9 shrink-0 rounded-xl bg-secondary/20 border border-secondary/50 text-secondary-light flex items-center justify-center text-base font-extrabold"
            >
              !
            </span>
            <div className="min-w-0">
              <h2 id="modal-requisitos-titulo" className="text-sm font-bold leading-tight">
                {dados.titulo}
              </h2>
              <p className="text-[11px] text-white/75 mt-0.5">
                {pendentes > 0
                  ? `${pendentes} requisito(s) pendente(s) para prosseguir`
                  : 'Confira os detalhes abaixo'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onFechar}
            aria-label="Fechar janela de requisitos"
            className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 text-white text-sm font-bold flex items-center justify-center cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-gray leading-relaxed">{dados.subtitulo}</p>

          <ul className="space-y-2">
            {dados.itens.map((item, idx) => (
              <li
                key={`${idx}-${item.texto}`}
                className={`flex items-start gap-2.5 px-3 py-2 rounded-xl border text-xs ${
                  item.atendido
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                    : 'bg-red-50/70 border-red-200 text-red-900'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`mt-0.5 inline-flex items-center justify-center w-4 h-4 shrink-0 rounded-full text-[10px] font-extrabold ${
                    item.atendido
                      ? 'bg-emerald-600 text-white'
                      : 'bg-red-600 text-white'
                  }`}
                >
                  {item.atendido ? '✓' : '✕'}
                </span>
                <span className={item.atendido ? 'font-medium' : 'font-semibold'}>
                  {item.texto}
                </span>
              </li>
            ))}
          </ul>

          {dados.dica && (
            <div className="p-3 rounded-xl bg-secondary-light/45 border border-secondary/40 text-[11px] text-primary-dark leading-relaxed">
              <strong className="font-bold">Dica:</strong> {dados.dica}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            {dados.acaoExtra && (
              <button
                type="button"
                onClick={() => {
                  dados.acaoExtra?.onClick();
                  onFechar();
                }}
                className="flex-1 py-2.5 px-4 rounded-xl bg-secondary text-dark text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer"
              >
                {dados.acaoExtra.rotulo}
              </button>
            )}
            <button
              type="button"
              onClick={onFechar}
              className="flex-1 py-2.5 px-4 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary-dark transition-colors cursor-pointer"
            >
              Entendi, vou ajustar
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
