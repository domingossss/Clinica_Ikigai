import { apiFetch, lerJsonSeguro } from '../api';
import { useCallback, useEffect, useRef, useState } from 'react';
import Chart from 'chart.js/auto';
import './styles.css';
import { initDashboard, type DadosPainelIndicadores, type EstadoNavegacaoIndicadores } from './app';
import { useClinicUpdates } from '../services/clinicUpdates';


export default function IndicadoresDashboard() {
  const containerRef = useRef<HTMLDivElement>(null);
  const consultaRef = useRef<AbortController | null>(null);
  const navStateRef = useRef<EstadoNavegacaoIndicadores>({ pan: null, cur: null, CMo: null, TR_TYPE: 'doughnut' });
  const dadosPendentesRef = useRef<DadosPainelIndicadores | null>(null);
  const pesquisaAlteradaRef = useRef(false);
  const diasCarregadosRef = useRef<number>(365);
  const [dashboardData, setDashboardData] = useState<DadosPainelIndicadores | null>(null);
  const [loading, setLoading] = useState(true);
  const [atualizando, setAtualizando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [avisoAtualizacao, setAvisoAtualizacao] = useState<string | null>(null);

  const usuarioEditandoPesquisa = (alvo?: EventTarget | null) => {
    const formulario = document.querySelector('#patient-survey');
    // Formulário ausente ou dentro de seção oculta (usuário voltou ao painel sem enviar): não há edição em andamento.
    if (!formulario || formulario.closest('[hidden]')) {
      pesquisaAlteradaRef.current = false;
      return false;
    }
    if (pesquisaAlteradaRef.current) return true;
    const refEl = alvo instanceof Node ? alvo : document.activeElement;
    return Boolean(refEl instanceof Element && refEl.closest('#patient-survey'));
  };

  // 1. Busca dados da API (inicial 365 dias + expansão sob demanda para 730 dias + SSE)
  const carregarDados = useCallback(async (silencioso = false, dias?: number) => {
    const janelaSolicitada = Math.max(dias ?? diasCarregadosRef.current, diasCarregadosRef.current);
    consultaRef.current?.abort();
    const controller = new AbortController();
    consultaRef.current = controller;
    if (silencioso) setAtualizando(true);
    else setErro(null);

    try {
      const response = await apiFetch(`/api/dashboard/dados-painel?dias=${janelaSolicitada}`, { signal: controller.signal });
      const data = await lerJsonSeguro<DadosPainelIndicadores>(response);
      if (controller.signal.aborted) return;
      if (!response.ok || !data) {
        throw new Error('Não foi possível obter os indicadores da clínica no momento.');
      }
      diasCarregadosRef.current = janelaSolicitada;
      if (silencioso && usuarioEditandoPesquisa()) {
        dadosPendentesRef.current = data;
      } else {
        dadosPendentesRef.current = null;
        setDashboardData(data);
      }
      setErro(null);
      setAvisoAtualizacao(null);
      setLoading(false);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error('[Dashboard] Erro na API:', err);
      const mensagem = err instanceof Error ? err.message : 'Falha ao conectar com o servidor da clínica.';
      if (silencioso) {
        setAvisoAtualizacao(`Não foi possível atualizar os indicadores em segundo plano: ${mensagem}`);
      } else {
        setErro(mensagem);
      }
      setLoading(false);
    } finally {
      if (!controller.signal.aborted) {
        setAtualizando(false);
      }
    }
  }, []);

  useEffect(() => {
    const inicio = window.setTimeout(() => { void carregarDados(false); }, 0);
    return () => {
      window.clearTimeout(inicio);
      consultaRef.current?.abort();
    };
  }, [carregarDados]);

  // Preserva respostas da pesquisa de satisfação durante SSE (evita perda em focusout/Tab entre campos)
  useEffect(() => {
    const aoInteragirPesquisa = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('#patient-survey')) {
        pesquisaAlteradaRef.current = true;
      }
    };
    const aoAlterarJanelaIndicadores = (e: Event) => {
      if (!(e.target instanceof HTMLSelectElement)) return;
      if (e.target.id === 'per' && Number(e.target.value) > 180 && diasCarregadosRef.current < 730) {
        void carregarDados(true, 730);
      } else if (e.target.id === 'cy') {
        const anoAtual = new Date().getFullYear();
        if (Number(e.target.value) < anoAtual && diasCarregadosRef.current < 730) {
          void carregarDados(true, 730);
        }
      }
    };
    const aoEnviarPesquisa = (e: Event) => {
      if (e.target instanceof Element && e.target.id === 'patient-survey') {
        pesquisaAlteradaRef.current = false;
        if (dadosPendentesRef.current) {
          const pendentes = dadosPendentesRef.current;
          dadosPendentesRef.current = null;
          window.setTimeout(() => setDashboardData(pendentes), 0);
        }
      }
    };
    const aoSairDoFormulario = (e: FocusEvent) => {
      if (pesquisaAlteradaRef.current) return;
      const proximo = e.relatedTarget;
      if (proximo instanceof Element && proximo.closest('#patient-survey')) return;
      if (dadosPendentesRef.current) {
        const pendentes = dadosPendentesRef.current;
        dadosPendentesRef.current = null;
        setDashboardData(pendentes);
      }
    };
    document.addEventListener('input', aoInteragirPesquisa, true);
    document.addEventListener('change', aoInteragirPesquisa, true);
    document.addEventListener('change', aoAlterarJanelaIndicadores, true);
    document.addEventListener('submit', aoEnviarPesquisa, true);
    document.addEventListener('focusout', aoSairDoFormulario);
    return () => {
      document.removeEventListener('input', aoInteragirPesquisa, true);
      document.removeEventListener('change', aoInteragirPesquisa, true);
      document.removeEventListener('change', aoAlterarJanelaIndicadores, true);
      document.removeEventListener('submit', aoEnviarPesquisa, true);
      document.removeEventListener('focusout', aoSairDoFormulario);
    };
  }, [carregarDados]);

  useClinicUpdates(
    () => { void carregarDados(true); },
    ['agendamentos', 'pacientes', 'profissionais', 'servicos', 'categorias', 'comunicacoes']
  );

  // 2. Inicializa o dashboard preservando estado de navegação (pan/cur/CMo)
  useEffect(() => {
    if (!dashboardData || !containerRef.current) return;

    const cleanup = initDashboard(dashboardData, containerRef.current, Chart, navStateRef.current);

    return () => {
      cleanup();
    };
  }, [dashboardData]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3 text-gray">
        <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
        <p className="text-sm font-semibold">Carregando métricas e indicadores da Clínica Ikigai...</p>
      </div>
    );
  }

  if (erro && !dashboardData) {
    return (
      <div className="max-w-2xl mx-auto my-12 p-6 bg-red-50 border border-red-200 rounded-2xl text-center">
        <h3 className="text-red-800 font-bold text-lg mb-2">Erro ao carregar Dashboard</h3>
        <p className="text-red-600 text-xs mb-4">{erro}</p>
        <button
          type="button"
          onClick={() => { setLoading(true); void carregarDados(false); }}
          className="px-4 py-2 bg-primary text-white text-xs font-bold rounded-xl hover:bg-primary-dark transition-all cursor-pointer"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="dashboard-wrapper bg-white rounded-2xl shadow-premium border border-gray/10 overflow-hidden">
      {avisoAtualizacao && (
        <div role="alert" className="px-6 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-3 text-xs text-amber-900">
          <span className="font-medium">{avisoAtualizacao}</span>
          <button
            type="button"
            onClick={() => void carregarDados(true)}
            className="px-3 py-1 rounded-lg bg-amber-200/70 hover:bg-amber-200 font-bold text-amber-950 cursor-pointer shrink-0"
          >
            Tentar novamente
          </button>
        </div>
      )}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-6 py-4 border-b border-gray/10 bg-light-gray/30">
        <div>
          <h2 className="text-base font-bold text-dark flex items-center gap-2">
            <span className="p-1.5 bg-primary/10 rounded-lg text-primary text-xs font-bold">
              KPIs
            </span>
            Indicadores e Métricas da Clínica
          </h2>
          <p className="text-xs text-gray mt-0.5">
            Acompanhamento operacional, ocupação, satisfação e agendamento por IA
          </p>
        </div>

        <div className="ctl flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-bold text-dark">
            <span>Período:</span>
            <select
              id="per"
              aria-label="Período"
              defaultValue="30"
              className="rounded-xl border border-gray/20 bg-white px-3 py-1.5 text-xs font-semibold text-dark focus:outline-none focus:ring-2 focus:ring-primary/30"
            >
              <option value="7">Últimos 7 dias</option>
              <option value="30">Últimos 30 dias</option>
              <option value="90">Últimos 90 dias</option>
              <option value="180">Últimos 6 meses</option>
              <option value="365">Últimos 12 meses</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs font-bold text-dark">
            <span>Especialidade:</span>
            <select
              id="esp"
              aria-label="Especialidade"
              className="rounded-xl border border-gray/20 bg-white px-3 py-1.5 text-xs font-semibold text-dark focus:outline-none focus:ring-2 focus:ring-primary/30"
            ></select>
          </label>
          <button
            type="button"
            disabled={atualizando}
            onClick={() => void carregarDados(true)}
            className="rounded-xl border border-gray/20 bg-white px-3 py-1.5 text-xs font-bold text-dark hover:bg-light-gray disabled:opacity-50 transition-colors cursor-pointer"
          >
            {atualizando ? 'Atualizando…' : 'Atualizar'}
          </button>
        </div>
      </div>

      <div className="wrap p-6">
        <p className="note">
          Dados operacionais reais calculados a partir dos registros de agendamentos da clínica; respostas da pesquisa são registradas neste navegador. Cada indicador informa sua fonte. As variações comparam com o período anterior de mesmo tamanho.
        </p>

        <div id="home">
          <div id="alerta"></div>
          <h2>Visão macro: 8 painéis</h2>
          <p className="leg">
            <b>Como ler:</b> cada painel reúne indicadores com peso. A nota do painel vai de 0 a 100 (indicador verde vale 100, amarelo 50 e vermelho 0, multiplicado pelo peso). Painel verde: nota de 75 ou mais. Amarelo: de 30 a 74. Vermelho: abaixo de 30. Um painel nunca fica verde se tiver indicador vermelho. Clique em um painel para ver só os indicadores dele. As metas são provisórias; a tabela completa está no fim da página.
          </p>
          <div className="tiles" id="tiles"></div>
          <details open>
            <summary>Metas, pesos, fórmulas e fonte de cada indicador</summary>
            <div className="tb"><table id="rt"></table></div>
          </details>
        </div>

        <section id="pan" hidden>
          <button className="bk" data-back id="bk2">← Todos os painéis</button>
          <div id="ph"></div>
          <div className="kpis kp panel-kpis" id="pk"></div>
          <div className="grid panel-charts" id="px"></div>
          <div id="calblk" hidden>
            <h2>Calendário de atendimentos</h2>
            <div className="cs">
              <label>Ano<select id="cy" aria-label="Ano"></select></label>
              <label>
                Colorir por
                <select id="cm" aria-label="Colorir por" defaultValue="NC">
                  <option value="NC">Não comparecimento (%)</option>
                  <option value="C">Cancelamentos (%)</option>
                  <option value="N">No-show (%)</option>
                  <option value="R">Atendimentos realizados</option>
                  <option value="A">Agendamentos</option>
                </select>
              </label>
            </div>
            <p className="h calendar-description">
              Não comparecimento = cancelamentos + no-show, em % dos agendamentos. Segue o filtro de especialidade; o filtro de período não se aplica aqui.
            </p>
            <div className="ins" id="ci"></div>
            <div className="chips" id="cc"></div>
            <div className="grid" id="cyr"></div>
            <h3 className="month-heading">Mês a mês</h3>
            <div className="cal" id="cal"></div>
            <div id="cd"></div>
          </div>
        </section>

        <section id="det" hidden aria-live="polite">
          <button className="bk" data-back id="bk">← Voltar ao painel</button>
          <div id="dh"></div>
          <div className="chips" id="ch"></div>
          <div className="grid" id="dg"></div>
        </section>
      </div>
    </div>
  );
}
