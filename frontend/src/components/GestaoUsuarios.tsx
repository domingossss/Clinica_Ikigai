import Swal from 'sweetalert2';
import { apiFetch, lerJsonSeguro } from '../api';
import { useState, useEffect, useCallback, useRef, type FormEvent } from 'react';
import { gerarLoginPreview, PERFIL_LABELS, type PerfilUsuario } from '../services/auth';
import { avaliarRequisitosEmail, validarEmailFrontend } from '../utils/validacaoEmail';
import ModalRequisitos, { type DadosModalRequisitos, type ItemRequisitoModal } from './ModalRequisitos';

type StatusConvite = 'VERIFICADO' | 'PENDENTE' | 'EXPIRADO';

interface UsuarioItem {
  id: number;
  nome: string;
  login?: string | null;
  email: string;
  email_verificado?: boolean;
  email_verificado_em?: string | null;
  status_convite?: StatusConvite;
  convite_expira_em?: string | null;
  perfil: PerfilUsuario;
  primeiro_acesso?: boolean;
  precisa_trocar_senha?: boolean;
  profissional_id?: number | null;
  profissional_nome?: string | null;
  profissional_especialidade?: string | null;
  profissional_ativo?: number | boolean | null;
  ativo: number | boolean;
  criado_em?: string;
}

interface CategoriaEspecialidade {
  id: number;
  nome: string;
}

interface GestaoUsuariosProps {
  usuarioLogadoId: number;
  onNotify?: (message: string, type?: 'success' | 'error' | 'info') => void;
  onProfissionaisChange?: () => void;
}

function formatarExpiracaoCurta(iso?: string | null): string | null {
  if (!iso) return null;
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return null;
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(data);
}

export default function GestaoUsuarios({ usuarioLogadoId, onNotify, onProfissionaisChange }: GestaoUsuariosProps) {
  const [usuarios, setUsuarios] = useState<UsuarioItem[]>([]);
  const [especialidades, setEspecialidades] = useState<CategoriaEspecialidade[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [busca, setBusca] = useState('');

  // Formulário de criação/edição
  const [editandoId, setEditandoId] = useState<number | null>(null);
  const [emailOriginalEdicao, setEmailOriginalEdicao] = useState('');
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [emailTocado, setEmailTocado] = useState(false);
  const [perfil, setPerfil] = useState<PerfilUsuario>('PROFISSIONAL');
  const [especialidade, setEspecialidade] = useState('');
  const [criandoNovaEspecialidade, setCriandoNovaEspecialidade] = useState(false);
  const [novaEspecialidadeNome, setNovaEspecialidadeNome] = useState('');
  const [salvandoEspecialidade, setSalvandoEspecialidade] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [processandoId, setProcessandoId] = useState<number | null>(null);
  const [modalRequisitos, setModalRequisitos] = useState<DadosModalRequisitos | null>(null);
  const envioRef = useRef(false);
  const processandoRef = useRef<number | null>(null);
  const salvandoEspecialidadeRef = useRef(false);

  const carregarDados = useCallback(async (signal?: AbortSignal) => {
    try {
      const [resUsers, resCats] = await Promise.all([
        apiFetch('/api/usuarios', { signal }),
        apiFetch('/api/categorias', { signal }),
      ]);
      if (signal?.aborted) return;
      const jsonUsers = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; dados?: UsuarioItem[] }>(resUsers);
      if (!resUsers.ok || !jsonUsers?.sucesso) {
        throw new Error(jsonUsers?.erro || 'Não foi possível carregar usuários.');
      }
      setErro(null);
      setUsuarios(jsonUsers.dados || []);

      if (resCats.ok) {
        const jsonCats = await lerJsonSeguro<{ sucesso?: boolean; dados?: CategoriaEspecialidade[] }>(resCats);
        if (jsonCats?.sucesso && Array.isArray(jsonCats.dados)) {
          setEspecialidades(jsonCats.dados);
        }
      }
    } catch (err: unknown) {
      if (signal?.aborted) return;
      setErro(err instanceof Error ? err.message : 'Erro ao buscar usuários.');
    } finally {
      if (!signal?.aborted) setCarregando(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void carregarDados(controller.signal);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [carregarDados]);

  function limparFormulario() {
    setEditandoId(null);
    setEmailOriginalEdicao('');
    setNome('');
    setEmail('');
    setEmailTocado(false);
    setPerfil('PROFISSIONAL');
    setEspecialidade('');
    setCriandoNovaEspecialidade(false);
    setNovaEspecialidadeNome('');
  }

  function iniciarEdicao(u: UsuarioItem) {
    setEditandoId(u.id);
    setEmailOriginalEdicao(u.email.trim().toLowerCase());
    setNome(u.nome);
    setEmail(u.email);
    setEmailTocado(false);
    setPerfil(u.perfil);
    setEspecialidade(u.profissional_especialidade || '');
    setCriandoNovaEspecialidade(false);
    setNovaEspecialidadeNome('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function handleCriarNovaEspecialidade() {
    const nomeLimpo = novaEspecialidadeNome.trim();
    if (!nomeLimpo) {
      onNotify?.('Digite o nome da nova especialidade.', 'error');
      return;
    }
    if (salvandoEspecialidadeRef.current) return;
    salvandoEspecialidadeRef.current = true;
    setSalvandoEspecialidade(true);
    try {
      const res = await apiFetch('/api/categorias', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome: nomeLimpo }),
      });
      const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; dados?: { nome?: string } }>(res);
      if (!res.ok || !json?.sucesso) {
        throw new Error(json?.erro || 'Não foi possível criar a especialidade.');
      }
      await carregarDados();
      setEspecialidade(json.dados?.nome || nomeLimpo);
      setNovaEspecialidadeNome('');
      setCriandoNovaEspecialidade(false);
      onNotify?.(`Especialidade "${nomeLimpo}" criada com sucesso!`, 'success');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Erro ao criar especialidade.', 'error');
    } finally {
      salvandoEspecialidadeRef.current = false;
      setSalvandoEspecialidade(false);
    }
  }

  const validacaoEmail = validarEmailFrontend(email);
  const emailAlteradoNaEdicao = Boolean(editandoId && email.trim().toLowerCase() !== emailOriginalEdicao);

  async function handleSalvar(e: FormEvent) {
    e.preventDefault();
    if (envioRef.current) return;
    setEmailTocado(true);

    const nomeOk = nome.trim().length >= 2 && nome.trim().length <= 150;
    const espFinal = criandoNovaEspecialidade ? novaEspecialidadeNome.trim() : especialidade.trim();
    const espOk = perfil !== 'PROFISSIONAL' || espFinal.length > 0;
    const avaliacaoEmail = avaliarRequisitosEmail(email);

    if (!nomeOk || !avaliacaoEmail.valido || !espOk) {
      const itens: ItemRequisitoModal[] = [
        { texto: 'Nome completo entre 2 e 150 caracteres', atendido: nomeOk },
        ...avaliacaoEmail.itens,
      ];
      if (perfil === 'PROFISSIONAL') {
        itens.push({ texto: 'Selecionar ou informar a especialidade do profissional', atendido: espOk });
      }
      setModalRequisitos({
        titulo: 'Ajuste os dados para cadastrar',
        subtitulo:
          !avaliacaoEmail.valido && avaliacaoEmail.erro
            ? avaliacaoEmail.erro
            : 'Para enviar o convite de confirmação por e-mail, confira os requisitos pendentes abaixo:',
        itens,
        dica: 'O usuário receberá um link de uso único nesse endereço para confirmar o e-mail e criar a primeira senha.',
        acaoExtra: avaliacaoEmail.sugestao
          ? {
              rotulo: `Corrigir para ${avaliacaoEmail.sugestao}`,
              onClick: () => setEmail(avaliacaoEmail.sugestao!),
            }
          : undefined,
      });
      return;
    }

    if (avaliacaoEmail.sugestao) {
      setModalRequisitos({
        titulo: 'Confira o endereço de e-mail',
        subtitulo: `O domínio informado parece conter um erro de digitação. Verifique se o endereço correto é ${avaliacaoEmail.sugestao}.`,
        itens: avaliacaoEmail.itens,
        dica: 'Um e-mail digitado errado impede a chegada do convite de ativação na caixa de entrada do usuário.',
        acaoExtra: {
          rotulo: `Corrigir para ${avaliacaoEmail.sugestao}`,
          onClick: () => setEmail(avaliacaoEmail.sugestao!),
        },
      });
      return;
    }

    envioRef.current = true;
    setSalvando(true);
    try {
      const url = editandoId ? `/api/usuarios/${editandoId}` : `/api/usuarios`;
      const method = editandoId ? 'PUT' : 'POST';
      const body: Record<string, string | number | boolean | null> = {
        nome: nome.trim(),
        email: avaliacaoEmail.emailNormalizado,
        perfil,
      };
      if (perfil === 'PROFISSIONAL') {
        body.especialidade = espFinal;
      }

      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const json = await lerJsonSeguro<{
        sucesso?: boolean;
        erro?: string;
        mensagem?: string;
        dados?: { login?: string; convite_enviado?: boolean; aviso_envio?: string };
      }>(res);
      if (!res.ok || !json?.sucesso) {
        const erroServidor = json?.erro || 'Falha ao salvar usuário.';
        const erroEhEmail = /e-mail|email|domínio|dominio|mx|descart/i.test(erroServidor);
        const avaliacaoComErro = avaliarRequisitosEmail(email, erroServidor);
        setModalRequisitos({
          titulo: 'Não foi possível concluir o cadastro',
          subtitulo: erroServidor,
          itens: erroEhEmail
            ? avaliacaoComErro.itens
            : [{ texto: erroServidor, atendido: false }],
          dica: erroEhEmail
            ? 'Verifique se o domínio do e-mail realmente existe e se o endereço ainda não pertence a outro usuário.'
            : 'Corrija o campo apontado acima e tente salvar novamente.',
        });
        return;
      }

      const loginGerado = json.dados?.login || gerarLoginPreview(nome);
      if (json.dados?.convite_enviado === false) {
        setModalRequisitos({
          titulo: 'Usuário salvo, mas o e-mail não foi entregue',
          subtitulo:
            json.dados.aviso_envio ||
            `A conta (${loginGerado}) foi criada, porém houve falha ao entregar o e-mail de confirmação.`,
          itens: [
            { texto: `Usuário "${loginGerado}" salvo na lista como Convite pendente`, atendido: true },
            { texto: 'Entrega do e-mail de confirmação na caixa de entrada do destinatário', atendido: false },
          ],
          dica: 'Verifique se o endereço está correto (ou as credenciais SMTP no servidor) e clique em "Reenviar convite" na lista ao lado.',
        });
      } else {
        onNotify?.(
          json.mensagem ||
            (editandoId
              ? `Usuário atualizado! Login: ${loginGerado}`
              : `Convite enviado para ${avaliacaoEmail.emailNormalizado}! Login: "${loginGerado}"`),
          'success'
        );
      }

      limparFormulario();
      await carregarDados();
      onProfissionaisChange?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Erro ao salvar usuário.', 'error');
    } finally {
      envioRef.current = false;
      setSalvando(false);
    }
  }

  async function reenviarConvite(u: UsuarioItem) {
    if (processandoRef.current !== null || processandoId !== null) return;
    processandoRef.current = u.id;
    setProcessandoId(u.id);
    try {
      const res = await apiFetch(`/api/usuarios/${u.id}/reenviar-convite`, {
        method: 'POST',
        credentials: 'include',
      });
      const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; mensagem?: string }>(res);
      if (!res.ok || !json?.sucesso) {
        throw new Error(json?.erro || 'Não foi possível reenviar o convite.');
      }
      onNotify?.(json.mensagem || `Novo convite enviado para ${u.email}.`, 'success');
      await carregarDados();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Erro ao reenviar convite.', 'error');
    } finally {
      processandoRef.current = null;
      setProcessandoId(null);
    }
  }

  async function enviarRedefinicaoSenha(u: UsuarioItem) {
    if (processandoRef.current !== null || processandoId !== null) return;
    processandoRef.current = u.id;
    try {
      const confirmacao = await Swal.fire({
        titleText: 'Enviar redefinição de senha?',
        text: `Todas as sessões ativas de ${u.nome} serão encerradas e um link seguro de uso único será enviado para ${u.email}.`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Enviar link por e-mail',
        cancelButtonText: 'Cancelar',
        confirmButtonColor: '#262B6B',
        focusCancel: true,
      });
      if (!confirmacao.isConfirmed) return;

      setProcessandoId(u.id);
      const res = await apiFetch(`/api/usuarios/${u.id}/enviar-redefinicao`, {
        method: 'POST',
        credentials: 'include',
      });
      const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string; mensagem?: string }>(res);
      if (!res.ok || !json?.sucesso) {
        throw new Error(json?.erro || 'Não foi possível enviar o link de redefinição.');
      }
      onNotify?.(json.mensagem || `Link de redefinição enviado para ${u.email}.`, 'success');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Erro ao enviar redefinição.', 'error');
    } finally {
      processandoRef.current = null;
      setProcessandoId(null);
    }
  }

  async function alternarStatus(u: UsuarioItem) {
    if (processandoRef.current !== null || processandoId !== null) return;
    processandoRef.current = u.id;
    try {
      const novoAtivo = !u.ativo;
      if (!novoAtivo) {
        const confirmacao = await Swal.fire({
          titleText: 'Inativar usuário?',
          text: `${u.nome} perderá imediatamente o acesso ao sistema e todas as sessões ativas serão encerradas.`,
          icon: 'warning',
          showCancelButton: true,
          confirmButtonText: 'Inativar acesso',
          cancelButtonText: 'Cancelar',
          confirmButtonColor: '#b91c1c',
          focusCancel: true,
        });
        if (!confirmacao.isConfirmed) return;
      }
      setProcessandoId(u.id);
      const res = await apiFetch(`/api/usuarios/${u.id}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ativo: novoAtivo }),
      });
      const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string }>(res);
      if (!res.ok || !json?.sucesso) {
        throw new Error(json?.erro || 'Falha ao alterar status.');
      }
      onNotify?.(novoAtivo ? 'Usuário ativado.' : 'Usuário inativado.', 'success');
      await carregarDados();
      onProfissionaisChange?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Erro ao alterar status.', 'error');
    } finally {
      processandoRef.current = null;
      setProcessandoId(null);
    }
  }

  async function excluirUsuario(u: UsuarioItem) {
    if (processandoRef.current !== null || processandoId !== null) return;
    processandoRef.current = u.id;
    try {
      const confirmacao = await Swal.fire({
        titleText: 'Excluir usuário?',
        text: `O acesso de ${u.nome} (${u.email}) será removido definitivamente.`,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Excluir usuário',
        cancelButtonText: 'Voltar',
        confirmButtonColor: '#b91c1c',
        focusCancel: true,
      });
      if (!confirmacao.isConfirmed) return;
      setProcessandoId(u.id);
      const res = await apiFetch(`/api/usuarios/${u.id}`, { method: 'DELETE' });
      const json = await lerJsonSeguro<{ sucesso?: boolean; erro?: string }>(res);
      if (!res.ok || !json?.sucesso) throw new Error(json?.erro || 'Falha ao excluir usuário.');
      if (editandoId === u.id) limparFormulario();
      onNotify?.('Usuário excluído.', 'success');
      await carregarDados();
      onProfissionaisChange?.();
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : 'Falha ao excluir usuário.', 'error');
    } finally {
      processandoRef.current = null;
      setProcessandoId(null);
    }
  }

  const loginPreview = gerarLoginPreview(nome);

  const filtrados = usuarios.filter(u => {
    const q = busca.trim().toLowerCase();
    if (!q) return true;
    return (
      u.nome.toLowerCase().includes(q) ||
      (u.login || '').toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      u.perfil.toLowerCase().includes(q) ||
      (u.profissional_especialidade || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Formulário */}
      <div className="bg-white rounded-2xl border border-gray/15 shadow-sm p-6 h-fit">
        <h2 className="text-base font-bold text-dark mb-1">
          {editandoId ? 'Editar Usuário' : 'Novo Usuário'}
        </h2>
        <p className="text-xs text-gray mb-4">
          O usuário de login é gerado automaticamente no formato <strong>nome.ultimonome</strong>.
        </p>

        <form onSubmit={handleSalvar} autoComplete="off" noValidate className="space-y-3.5">
          <div>
            <label htmlFor="usuario-perfil" className="block text-xs font-bold text-dark mb-1">Perfil de acesso</label>
            <select
              id="usuario-perfil"
              value={perfil}
              onChange={e => setPerfil(e.target.value as PerfilUsuario)}
              className="w-full px-3 py-2 rounded-xl border border-gray/25 text-sm text-dark bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
            >
              <option value="PROFISSIONAL">Profissional (agenda clínica individual)</option>
              <option value="RECEPCAO">Recepção (agenda, pacientes e painel)</option>
              <option value="ADMIN">Administrador (acesso total)</option>
            </select>
          </div>

          <div>
            <label htmlFor="usuario-nome" className="block text-xs font-bold text-dark mb-1">Nome completo</label>
            <input
              id="usuario-nome"
              type="text"
              required
              minLength={2}
              value={nome}
              onChange={e => setNome(e.target.value)}
              placeholder={perfil === 'PROFISSIONAL' ? 'Ex.: Dr. Ulisses Higo' : 'Ex.: Maria Oliveira'}
              className="w-full px-3 py-2 rounded-xl border border-gray/25 text-sm text-dark focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            {loginPreview && (
              <div className="mt-1.5 px-3 py-1.5 rounded-lg bg-primary/5 border border-primary/20 flex items-center justify-between text-xs">
                <span className="text-gray font-medium">Usuário de login:</span>
                <strong className="font-mono text-primary">{loginPreview}</strong>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="usuario-email" className="block text-xs font-bold text-dark mb-1">E-mail real e ativo</label>
            <input
              id="usuario-email"
              type="email"
              name="novo-usuario-email"
              autoComplete="off"
              required
              value={email}
              onChange={e => setEmail(e.target.value)}
              onBlur={() => setEmailTocado(true)}
              placeholder="usuario@clinicaikigai.com.br"
              className={`w-full px-3 py-2 rounded-xl border text-sm text-dark focus:outline-none focus:ring-2 ${
                emailTocado && !validacaoEmail.valido
                  ? 'border-red-400 focus:ring-red-200'
                  : 'border-gray/25 focus:ring-primary/40'
              }`}
            />
            {emailTocado && !validacaoEmail.valido && (
              <p role="alert" className="mt-1 text-[11px] font-medium text-red-600">
                {validacaoEmail.erro}
              </p>
            )}
            {validacaoEmail.valido && validacaoEmail.sugestao && (
              <div className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900 flex items-center justify-between gap-2">
                <span>
                  Possível erro de digitação. Você quis dizer <strong>{validacaoEmail.sugestao}</strong>?
                </span>
                <button
                  type="button"
                  onClick={() => setEmail(validacaoEmail.sugestao!)}
                  className="shrink-0 font-bold text-primary hover:underline cursor-pointer"
                >
                  Corrigir
                </button>
              </div>
            )}
          </div>

          {perfil === 'PROFISSIONAL' && (
            <div className="p-3.5 rounded-xl bg-secondary/10 border border-secondary/30 space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="usuario-especialidade" className="block text-xs font-bold text-primary-dark">
                    Especialidade *
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setCriandoNovaEspecialidade(prev => !prev);
                      setNovaEspecialidadeNome('');
                    }}
                    className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                  >
                    {criandoNovaEspecialidade ? 'Selecionar existente' : '+ Nova especialidade'}
                  </button>
                </div>

                {!criandoNovaEspecialidade ? (
                  <select
                    id="usuario-especialidade"
                    required
                    value={especialidade}
                    onChange={e => {
                      if (e.target.value === '__nova__') {
                        setCriandoNovaEspecialidade(true);
                      } else {
                        setEspecialidade(e.target.value);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-gray/25 text-sm text-dark bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
                  >
                    <option value="">Selecione a especialidade...</option>
                    {especialidades.map(esp => (
                      <option key={esp.id} value={esp.nome}>
                        {esp.nome}
                      </option>
                    ))}
                    {especialidade && !especialidades.some(e => e.nome === especialidade) && (
                      <option value={especialidade}>{especialidade}</option>
                    )}
                    <option value="__nova__">+ Criar nova especialidade...</option>
                  </select>
                ) : (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        id="usuario-especialidade"
                        type="text"
                        value={novaEspecialidadeNome}
                        onChange={e => setNovaEspecialidadeNome(e.target.value)}
                        placeholder="Nome da nova especialidade..."
                        className="flex-1 px-3 py-2 rounded-xl border border-gray/25 text-xs text-dark bg-white focus:outline-none focus:ring-2 focus:ring-primary/40"
                      />
                      <button
                        type="button"
                        disabled={salvandoEspecialidade}
                        onClick={() => void handleCriarNovaEspecialidade()}
                        className="px-3 py-2 rounded-xl bg-primary text-white text-xs font-bold hover:bg-primary-dark cursor-pointer disabled:opacity-50"
                      >
                        {salvandoEspecialidade ? '...' : 'Criar'}
                      </button>
                    </div>
                    <span className="text-[10px] text-gray block">
                      Você pode clicar em "Criar" agora ou salvar o usuário diretamente com o nome digitado.
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {!editandoId ? (
            <div className="p-3 rounded-xl bg-light-gray/70 border border-gray/15 border-l-4 border-l-secondary text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-dark">Convite seguro por e-mail</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-gray/20 text-primary">
                  Link válido por 24h
                </span>
              </div>
              <p className="text-[11px] text-gray leading-relaxed">
                O sistema valida o domínio do e-mail e envia um link exclusivo de uso único para que o usuário confirme o endereço e crie sua própria senha pessoal.
              </p>
            </div>
          ) : (
            <div className="p-3 rounded-xl bg-light-gray/70 border border-gray/15 text-xs space-y-1">
              <p className="font-bold text-dark">Segurança de acesso</p>
              <p className="text-[11px] text-gray leading-relaxed">
                {emailAlteradoNaEdicao
                  ? 'Ao alterar o e-mail, as sessões ativas serão encerradas e um novo link de confirmação será enviado ao novo endereço.'
                  : 'Para redefinir a senha deste usuário, utilize o botão "Redefinir senha" na lista ao lado — um link seguro será enviado diretamente ao e-mail dele.'}
              </p>
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              disabled={salvando}
              className="flex-1 py-2.5 px-4 rounded-xl bg-dark text-white text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {salvando ? 'Enviando...' : editandoId ? 'Salvar alterações' : 'Cadastrar e enviar convite'}
            </button>
            {editandoId && (
              <button
                type="button"
                disabled={salvando}
                onClick={limparFormulario}
                className="px-4 py-2.5 rounded-xl border border-gray/25 text-xs font-bold text-dark hover:bg-light-gray cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Lista de usuários */}
      <div className="lg:col-span-2 bg-white rounded-2xl border border-gray/15 shadow-sm p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-dark">Usuários e Profissionais Cadastrados</h2>
            <p className="text-xs text-gray">{usuarios.length} usuário(s) registrado(s)</p>
          </div>
          <input
            type="search"
            aria-label="Buscar usuários"
            value={busca}
            onChange={e => setBusca(e.target.value)}
            placeholder="Buscar por nome, usuário, e-mail ou especialidade..."
            className="px-3.5 py-2 rounded-xl border border-gray/25 text-xs text-dark w-full sm:w-72 focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>

        {carregando && <p role="status" className="text-sm text-gray py-6 text-center">Carregando usuários...</p>}
        {!carregando && erro && (
          <div role="alert" className="p-4 rounded-xl bg-red-50 border border-red-200 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs font-semibold text-red-700">{erro}</p>
            <button
              type="button"
              onClick={() => { setCarregando(true); setErro(null); void carregarDados(); }}
              className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold hover:bg-red-700 cursor-pointer"
            >
              Tentar novamente
            </button>
          </div>
        )}

        {!carregando && !erro && (
          <div className="divide-y divide-gray/15">
            {filtrados.map(u => {
              const ativo = Boolean(u.ativo);
              const verificado = Boolean(u.email_verificado);
              const statusConvite: StatusConvite =
                u.status_convite || (verificado ? 'VERIFICADO' : 'EXPIRADO');
              const expiraFormatado = formatarExpiracaoCurta(u.convite_expira_em);
              const loginExibicao = u.login || gerarLoginPreview(u.nome);

              return (
                <div key={u.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-dark">{u.nome}</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary-dark border border-primary/25">
                        {PERFIL_LABELS[u.perfil] || u.perfil}
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                          ativo
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-zinc-100 text-zinc-600 border-zinc-300'
                        }`}
                      >
                        {ativo ? 'Ativo' : 'Inativo'}
                      </span>

                      {statusConvite === 'VERIFICADO' ? (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-secondary-light/60 text-primary-dark border border-secondary/40">
                          E-mail confirmado
                        </span>
                      ) : statusConvite === 'PENDENTE' ? (
                        <span
                          title={expiraFormatado ? `Link válido até ${expiraFormatado}` : undefined}
                          className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200"
                        >
                          Convite pendente{expiraFormatado ? ` (até ${expiraFormatado})` : ''}
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                          Convite expirado
                        </span>
                      )}

                      {verificado && (u.primeiro_acesso || u.precisa_trocar_senha) && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                          Troca de senha pendente
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-gray">
                      <span className="inline-flex items-center gap-1 font-mono bg-light-gray px-2 py-0.5 rounded-md text-dark font-semibold">
                        👤 {loginExibicao}
                      </span>
                      <span>•</span>
                      <span className="font-mono">{u.email}</span>
                    </div>
                    {u.perfil === 'PROFISSIONAL' && u.profissional_especialidade && (
                      <div className="flex items-center gap-1.5 pt-0.5">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary-dark bg-secondary/20 px-2.5 py-0.5 rounded-lg border border-secondary/40">
                          <span>🩺</span>
                          <span>
                            Especialidade: <strong>{u.profissional_especialidade}</strong>
                          </span>
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {ativo && !verificado && (
                      <button
                        type="button"
                        disabled={processandoId === u.id}
                        onClick={() => void reenviarConvite(u)}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold border border-primary/30 text-primary bg-primary/5 hover:bg-primary/10 cursor-pointer disabled:opacity-50"
                      >
                        Reenviar convite
                      </button>
                    )}
                    {ativo && verificado && u.id !== usuarioLogadoId && (
                      <button
                        type="button"
                        disabled={processandoId === u.id}
                        onClick={() => void enviarRedefinicaoSenha(u)}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold border border-secondary/50 text-primary-dark bg-secondary-light/50 hover:bg-secondary-light cursor-pointer disabled:opacity-50"
                      >
                        Redefinir senha
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => iniciarEdicao(u)}
                      className="px-3 py-1.5 rounded-lg text-xs font-bold border border-gray/25 text-dark hover:bg-light-gray cursor-pointer"
                    >
                      Editar
                    </button>
                    {u.id !== usuarioLogadoId && (
                      <button
                        type="button"
                        disabled={processandoId === u.id}
                        onClick={() => void alternarStatus(u)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer disabled:opacity-50 ${
                          ativo
                            ? 'border-red-200 text-red-700 bg-red-50 hover:bg-red-100'
                            : 'border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                        }`}
                      >
                        {ativo ? 'Inativar' : 'Ativar'}
                      </button>
                    )}
                    {u.id !== usuarioLogadoId && (
                      <button
                        type="button"
                        disabled={processandoId === u.id}
                        onClick={() => void excluirUsuario(u)}
                        className="rounded-lg px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 cursor-pointer disabled:opacity-50"
                      >
                        Excluir
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {filtrados.length === 0 && (
              <p className="text-xs text-gray text-center py-6">Nenhum usuário encontrado.</p>
            )}
          </div>
        )}
      </div>

      <ModalRequisitos dados={modalRequisitos} onFechar={() => setModalRequisitos(null)} />
    </div>
  );
}
