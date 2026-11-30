import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch, lerJsonSeguro } from '../api';

interface Dia {
  dia_semana: number;
  ativo: boolean | number;
  horario_inicio: string;
  horario_fim: string;
  intervalo_inicio: string | null;
  intervalo_fim: string | null;
}

const nomes = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

export default function GradeClinica() {
  const [dias, setDias] = useState<Dia[]>([]);
  const [aviso, setAviso] = useState('');
  const [erro, setErro] = useState(false);
  const [dia, selecionar] = useState(1);
  const [pronto, setPronto] = useState(false);
  const [recarregarSeq, setRecarregarSeq] = useState(0);
  const [abertoEditado, setAbertoEditado] = useState<Record<number, boolean>>({});
  const [salvando, salvar] = useState(false);
  const salvandoRef = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    apiFetch('/api/expediente-clinica', { signal: abort.signal })
      .then(async res => {
        const json = await lerJsonSeguro<{ dados?: Dia[]; erro?: string }>(res);
        if (!res.ok || !json?.dados) throw new Error(json?.erro || 'Falha ao carregar o expediente.');
        setDias(json.dados);
        setErro(false);
        setAviso('');
        setPronto(true);
      })
      .catch(err => {
        if (!abort.signal.aborted) {
          setErro(true);
          setAviso(err instanceof Error ? err.message : 'Falha ao carregar o expediente.');
        }
      });
    return () => abort.abort();
  }, [recarregarSeq]);

  const atual = dias.find(d => d.dia_semana === dia);
  const diaAberto = abertoEditado[dia] ?? (atual ? !!atual.ativo : true);

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (salvandoRef.current) return;
    const campos = new FormData(e.currentTarget);
    const ativo = campos.has('ativo');
    const horario_inicio = String(campos.get('horario_inicio') || '08:00');
    const horario_fim = String(campos.get('horario_fim') || '18:00');
    const intervalo_inicio = String(campos.get('intervalo_inicio') || '') || null;
    const intervalo_fim = String(campos.get('intervalo_fim') || '') || null;

    if (ativo) {
      if (horario_inicio >= horario_fim) {
        setErro(true);
        setAviso('O horário de fechamento deve ser posterior ao de abertura.');
        return;
      }
      if ((intervalo_inicio && !intervalo_fim) || (!intervalo_inicio && intervalo_fim)) {
        setErro(true);
        setAviso('Preencha início e fim da pausa, ou deixe ambos em branco.');
        return;
      }
      if (intervalo_inicio && intervalo_fim && (intervalo_inicio >= intervalo_fim || intervalo_inicio <= horario_inicio || intervalo_fim >= horario_fim)) {
        setErro(true);
        setAviso('A pausa deve ocorrer dentro do horário de funcionamento com fim posterior ao início.');
        return;
      }
    }

    const registro: Dia = {
      dia_semana: dia,
      ativo,
      horario_inicio,
      horario_fim,
      intervalo_inicio,
      intervalo_fim,
    };

    salvandoRef.current = true;
    salvar(true);
    setErro(false);
    setAviso('');
    try {
      const res = await apiFetch('/api/expediente-clinica', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(registro),
      });
      const json = await lerJsonSeguro<{ erro?: string }>(res);
      if (!res.ok) throw new Error(json?.erro || 'Falha ao salvar expediente.');
      setDias(anterior => [...anterior.filter(d => d.dia_semana !== dia), registro]);
      setErro(false);
      setAviso('Expediente salvo com sucesso.');
    } catch (err) {
      setErro(true);
      setAviso(err instanceof Error ? err.message : 'Falha ao salvar expediente.');
    } finally {
      salvandoRef.current = false;
      salvar(false);
    }
  }

  return (
    <section className="max-w-7xl mx-auto bg-white p-6 rounded-2xl shadow-premium border border-gray/10 mb-6 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-dark">Expediente semanal da clínica</h2>
          <p className="text-xs text-gray">Defina os horários padrão de abertura, fechamento e pausa por dia da semana.</p>
        </div>
        <label htmlFor="grade-clinica-dia" className="flex items-center gap-2 text-xs font-bold text-dark">
          <span>Dia da semana:</span>
          <select
            id="grade-clinica-dia"
            disabled={salvando}
            value={dia}
            onChange={e => {
              selecionar(Number(e.target.value));
              setAviso('');
            }}
            className="px-3 py-2 border border-gray/20 rounded-xl text-xs font-semibold text-dark bg-light-gray/50 focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-50"
          >
            {nomes.map((nome, i) => (
              <option key={nome} value={i}>{nome}</option>
            ))}
          </select>
        </label>
      </div>

      {pronto && (
        <form key={dia} onSubmit={enviar} className="flex flex-wrap items-end gap-4 pt-2 border-t border-gray/10">
          <label className="flex items-center gap-2 text-xs font-bold text-dark cursor-pointer py-2">
            <input
              name="ativo"
              type="checkbox"
              checked={diaAberto}
              onChange={e => setAbertoEditado(prev => ({ ...prev, [dia]: e.target.checked }))}
              className="w-4 h-4 rounded border-gray/30 accent-primary"
            />
            <span>Clínica aberta</span>
          </label>
          {(
            [
              ['horario_inicio', 'Abertura'],
              ['horario_fim', 'Fechamento'],
              ['intervalo_inicio', 'Início da pausa'],
              ['intervalo_fim', 'Fim da pausa'],
            ] as const
          ).map(([campo, rotulo]) => (
            <label key={campo} className="flex flex-col gap-1 text-xs font-bold text-dark">
              <span>{rotulo}</span>
              <input
                type="time"
                name={campo}
                disabled={!diaAberto || salvando}
                defaultValue={
                  atual?.[campo]?.slice(0, 5) ??
                  (campo === 'horario_inicio' ? '08:00' : campo === 'horario_fim' ? '18:00' : '')
                }
                className="px-3 py-1.5 border border-gray/20 rounded-xl text-xs bg-light-gray/50 focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
          ))}
          <button
            type="submit"
            disabled={salvando}
            className="px-4 py-2 rounded-xl bg-primary hover:bg-primary-dark text-white text-xs font-bold shadow-xs transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {salvando ? 'Salvando…' : 'Salvar dia'}
          </button>
        </form>
      )}

      {!atual && pronto && (
        <p className="text-xs text-gray">Dia sem grade global configurada. Vale a jornada de cada profissional.</p>
      )}
      {aviso && (
        <div
          role={erro ? 'alert' : 'status'}
          className={`flex flex-wrap items-center justify-between gap-2 text-xs font-semibold ${erro ? 'text-red-700' : 'text-emerald-700'}`}
        >
          <span>{aviso}</span>
          {!pronto && erro && (
            <button
              type="button"
              onClick={() => { setErro(false); setAviso(''); setRecarregarSeq(seq => seq + 1); }}
              className="px-3 py-1 rounded-lg bg-red-600 text-white font-bold hover:bg-red-700 cursor-pointer"
            >
              Tentar novamente
            </button>
          )}
        </div>
      )}
    </section>
  );
}
