import { avaliarSenhaForte } from '../utils/validacaoSenha';

interface ChecklistSenhaProps {
  senha: string;
  confirmarSenha?: string;
}

const ROTULOS_FORCA = ['Informe uma senha', 'Muito fraca', 'Fraca', 'Média', 'Quase lá', 'Senha forte'];

export default function ChecklistSenha({ senha, confirmarSenha }: ChecklistSenhaProps) {
  const { requisitos, forca } = avaliarSenhaForte(senha, confirmarSenha);
  const temTexto = senha.length > 0;

  const corBarra =
    forca <= 1
      ? 'bg-red-500'
      : forca === 2
        ? 'bg-orange-500'
        : forca === 3
          ? 'bg-amber-500'
          : forca === 4
            ? 'bg-primary'
            : 'bg-emerald-600';

  return (
    <div className="p-3.5 rounded-xl bg-light-gray/80 border border-gray/15 space-y-2.5">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-bold text-dark">Requisitos de segurança da senha</span>
        <span
          className={`font-bold ${
            !temTexto
              ? 'text-gray'
              : forca === 5
                ? 'text-emerald-700'
                : forca >= 3
                  ? 'text-amber-700'
                  : 'text-red-600'
          }`}
        >
          {temTexto ? ROTULOS_FORCA[forca] : ROTULOS_FORCA[0]}
        </span>
      </div>

      <div className="grid grid-cols-5 gap-1" aria-hidden="true">
        {[1, 2, 3, 4, 5].map(nivel => (
          <div
            key={nivel}
            className={`h-1.5 rounded-full transition-colors ${
              temTexto && forca >= nivel ? corBarra : 'bg-gray/20'
            }`}
          />
        ))}
      </div>

      <ul className="space-y-1.5">
        {requisitos.map(req => (
          <li
            key={req.id}
            className={`flex items-center gap-2 text-[11px] ${
              req.atendido ? 'text-emerald-700 font-semibold' : 'text-gray font-medium'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-flex items-center justify-center w-4 h-4 shrink-0 rounded-full text-[10px] font-bold ${
                req.atendido
                  ? 'bg-emerald-600 text-white'
                  : 'bg-white border border-gray/35 text-gray'
              }`}
            >
              {req.atendido ? '✓' : '•'}
            </span>
            <span>{req.texto}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
