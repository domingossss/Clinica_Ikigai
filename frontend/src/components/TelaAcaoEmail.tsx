import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ativarContaPorToken,
  confirmarNovoEmailPorToken,
  redefinirSenhaPorToken,
  validarTokenAcao,
  type DadosTokenAcao,
  type UsuarioSessao,
} from '../services/auth';
import { avaliarSenhaForte } from '../utils/validacaoSenha';
import CampoSenha from './CampoSenha';
import ChecklistSenha from './ChecklistSenha';
import ModalRequisitos, { type DadosModalRequisitos } from './ModalRequisitos';

interface TelaAcaoEmailProps {
  rota: string;
  usuarioLogado?: UsuarioSessao | null;
  onContaAtivada: (usuario: UsuarioSessao) => void;
  onIrParaLogin: (mensagemSucesso?: string) => void;
}

export default function TelaAcaoEmail({
  rota,
  usuarioLogado,
  onContaAtivada,
  onIrParaLogin,
}: TelaAcaoEmailProps) {
  const chaveSessaoToken = `ikigai:token-acao:${rota}`;
  const [token] = useState<string>(() => {
    const hashRaw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
    const hashParams = new URLSearchParams(hashRaw);
    const searchParams = new URLSearchParams(window.location.search);
    const daUrl = (hashParams.get('token') || searchParams.get('token') || '').trim();
    if (daUrl) {
      try {
        sessionStorage.setItem(chaveSessaoToken, daUrl);
      } catch {
        // ignore storage errors
      }
      return daUrl;
    }
    try {
      return (sessionStorage.getItem(chaveSessaoToken) || '').trim();
    } catch {
      return '';
    }
  });
  const [validando, setValidando] = useState(() => Boolean(token));
  const [dadosToken, setDadosToken] = useState<DadosTokenAcao | null>(null);
  const [erroValidacao, setErroValidacao] = useState<string | null>(() =>
    token ? null : 'Link inválido ou incompleto. Solicite um novo envio à administração da clínica.'
  );
  const [tentativaValidacao, setTentativaValidacao] = useState(0);

  const [novaSenha, setNovaSenha] = useState('');
  const [confirmarSenha, setConfirmarSenha] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const [concluidoMensagem, setConcluidoMensagem] = useState<string | null>(null);
  const [modalRequisitos, setModalRequisitos] = useState<DadosModalRequisitos | null>(null);
  const envioRef = useRef(false);

  const limparTokenSessao = () => {
    try {
      sessionStorage.removeItem(chaveSessaoToken);
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    // Limpa o token da barra de endereço (query ou hash) assim que lido.
    if (window.location.search || window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname);
    }

    if (!token) return;

    let cancelado = false;
    void validarTokenAcao(token)
      .then(dados => {
        if (!cancelado) {
          setDadosToken(dados);
          setErroValidacao(null);
        }
      })
      .catch(err => {
        if (!cancelado) {
          setDadosToken(null);
          setErroValidacao(err instanceof Error ? err.message : 'Este link não é mais válido.');
        }
      })
      .finally(() => {
        if (!cancelado) setValidando(false);
      });

    return () => {
      cancelado = true;
    };
  }, [token, tentativaValidacao]);

  async function handleConfirmarSenha(e: FormEvent) {
    e.preventDefault();
    if (!dadosToken || enviando || envioRef.current) return;
    setErroEnvio(null);

    const avaliacao = avaliarSenhaForte(novaSenha, confirmarSenha);
    if (!avaliacao.valido) {
      setErroEnvio('Ajuste os requisitos pendentes da senha antes de continuar.');
      setModalRequisitos({
        titulo: 'Requisitos de senha não atendidos',
        subtitulo: 'Para proteger o acesso à Clínica Ikigai, sua senha precisa cumprir todas as exigências abaixo:',
        itens: avaliacao.requisitos.map(r => ({ texto: r.texto, atendido: r.atendido })),
        dica: 'Combine letras maiúsculas, minúsculas, números e símbolos (exemplo: Ikigai@2026).',
      });
      return;
    }

    envioRef.current = true;
    setEnviando(true);
    try {
      if (dadosToken.tipo === 'ATIVACAO_CONTA') {
        const usuario = await ativarContaPorToken(token, novaSenha, confirmarSenha);
        limparTokenSessao();
        onContaAtivada(usuario);
        return;
      }
      const msg = await redefinirSenhaPorToken(token, novaSenha, confirmarSenha);
      limparTokenSessao();
      setConcluidoMensagem(msg);
    } catch (err) {
      const mensagem = err instanceof Error ? err.message : 'Não foi possível concluir a operação.';
      setErroEnvio(mensagem);
      setModalRequisitos({
        titulo: 'Não foi possível salvar a senha',
        subtitulo: mensagem,
        itens: avaliacao.requisitos.map(r => ({ texto: r.texto, atendido: r.atendido })),
        dica: 'Se você estiver redefinindo a senha, escolha uma combinação diferente da senha anterior.',
      });
    } finally {
      envioRef.current = false;
      setEnviando(false);
    }
  }

  async function handleConfirmarEmail() {
    if (!dadosToken || enviando || envioRef.current) return;
    setErroEnvio(null);
    envioRef.current = true;
    setEnviando(true);
    try {
      const msg = await confirmarNovoEmailPorToken(token);
      limparTokenSessao();
      setConcluidoMensagem(msg);
    } catch (err) {
      setErroEnvio(err instanceof Error ? err.message : 'Não foi possível confirmar o e-mail.');
    } finally {
      envioRef.current = false;
      setEnviando(false);
    }
  }

  const tituloCabecalho =
    dadosToken?.tipo === 'REDEFINICAO_SENHA' || rota === '/redefinir-senha'
      ? 'Redefinição de Senha'
      : dadosToken?.tipo === 'CONFIRMACAO_EMAIL' || rota === '/confirmar-email'
        ? 'Confirmação de E-mail'
        : 'Ativação de Conta';

  return (
    <main className="min-h-screen bg-light-gray flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-gray/15 overflow-hidden">
        <div className="h-1 bg-secondary" />
        <div className="bg-dark text-white px-6 py-5 flex items-center gap-3">
          <img
            src="/logo.png"
            alt="Clínica Ikigai"
            className="w-10 h-10 rounded-xl object-cover bg-white/10 border border-secondary/40"
          />
          <div className="min-w-0">
            <h1 className="text-lg font-bold leading-tight">Clínica Ikigai</h1>
            <p className="text-xs text-white/75">{tituloCabecalho}</p>
          </div>
        </div>

        <div className="p-6 space-y-4">
          {validando && (
            <div className="py-8 text-center space-y-2">
              <p role="status" className="text-sm font-semibold text-dark">
                Verificando link de segurança…
              </p>
              <p className="text-xs text-gray">Aguarde um instante.</p>
            </div>
          )}

          {!validando && erroValidacao && (
            <div className="space-y-4">
              <div
                role="alert"
                className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl px-4 py-3.5 leading-relaxed font-medium"
              >
                {erroValidacao}
              </div>
              <div className="flex flex-col sm:flex-row gap-2.5">
                {token && (
                  <button
                    type="button"
                    onClick={() => {
                      setValidando(true);
                      setErroValidacao(null);
                      setTentativaValidacao(n => n + 1);
                    }}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-primary text-white text-sm font-bold hover:bg-primary-dark transition-colors cursor-pointer"
                  >
                    Tentar novamente
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    limparTokenSessao();
                    onIrParaLogin();
                  }}
                  className="flex-1 py-2.5 px-4 rounded-xl bg-dark text-white text-sm font-bold hover:opacity-90 transition-opacity cursor-pointer"
                >
                  {usuarioLogado ? 'Voltar ao sistema' : 'Ir para o login'}
                </button>
              </div>
            </div>
          )}

          {!validando && concluidoMensagem && (
            <div className="space-y-4">
              <div
                role="status"
                className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl px-4 py-3.5 leading-relaxed font-medium"
              >
                {concluidoMensagem}
              </div>
              <button
                type="button"
                onClick={() => onIrParaLogin(concluidoMensagem)}
                className="w-full py-2.5 px-4 rounded-xl bg-primary text-white text-sm font-bold hover:bg-primary-dark transition-colors cursor-pointer"
              >
                Entrar no sistema
              </button>
            </div>
          )}

          {!validando && !erroValidacao && !concluidoMensagem && dadosToken && (
            <>
              {usuarioLogado && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Você está conectado neste navegador como <strong>{usuarioLogado.nome}</strong>. Ao concluir esta ação, a sessão atual será encerrada.
                </div>
              )}

              <div className="p-3.5 rounded-xl bg-light-gray border border-gray/15 border-l-4 border-l-secondary space-y-1 text-xs">
                <p className="text-dark font-bold">Olá, {dadosToken.nome}!</p>
                {dadosToken.login && (
                  <p className="text-gray">
                    Usuário de acesso:{' '}
                    <strong className="font-mono text-primary">{dadosToken.login}</strong>
                  </p>
                )}
                <p className="text-gray">
                  E-mail confirmado:{' '}
                  <strong className="font-mono text-dark">{dadosToken.email_mascarado}</strong>
                </p>
              </div>

              {erroEnvio && (
                <div
                  role="alert"
                  className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl px-4 py-3 font-medium"
                >
                  {erroEnvio}
                </div>
              )}

              {dadosToken.tipo === 'CONFIRMACAO_EMAIL' ? (
                <div className="space-y-4">
                  <p className="text-xs text-gray leading-relaxed">
                    Clique no botão abaixo para confirmar que este endereço de e-mail pertence a você e reativar seu acesso ao sistema.
                  </p>
                  <button
                    type="button"
                    disabled={enviando}
                    onClick={() => void handleConfirmarEmail()}
                    className="w-full py-2.5 px-4 rounded-xl bg-primary text-white text-sm font-bold hover:bg-primary-dark transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {enviando ? 'Confirmando e-mail...' : 'Confirmar meu novo e-mail'}
                  </button>
                </div>
              ) : (
                <form onSubmit={handleConfirmarSenha} noValidate className="space-y-4">
                  <p className="text-xs text-gray leading-relaxed">
                    {dadosToken.tipo === 'ATIVACAO_CONTA'
                      ? 'Defina uma senha pessoal forte para concluir a confirmação do seu e-mail e acessar a Clínica Ikigai.'
                      : 'Escolha uma nova senha pessoal forte para sua conta. Todas as sessões anteriores foram encerradas.'}
                  </p>

                  <div>
                    <label htmlFor="acao-nova-senha" className="block text-xs font-bold text-dark mb-1.5">
                      Nova senha
                    </label>
                    <CampoSenha
                      id="acao-nova-senha"
                      required
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      value={novaSenha}
                      onChange={e => setNovaSenha(e.target.value)}
                      placeholder="Ex.: Ikigai@2026"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray/25 text-sm text-dark focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  </div>

                  <div>
                    <label htmlFor="acao-confirmar-senha" className="block text-xs font-bold text-dark mb-1.5">
                      Confirmar nova senha
                    </label>
                    <CampoSenha
                      id="acao-confirmar-senha"
                      required
                      minLength={8}
                      maxLength={128}
                      autoComplete="new-password"
                      value={confirmarSenha}
                      onChange={e => setConfirmarSenha(e.target.value)}
                      placeholder="Repita sua nova senha"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-gray/25 text-sm text-dark focus:outline-none focus:ring-2 focus:ring-primary/40"
                    />
                  </div>

                  <ChecklistSenha senha={novaSenha} confirmarSenha={confirmarSenha} />

                  <button
                    type="submit"
                    disabled={enviando}
                    className="w-full py-2.5 px-4 rounded-xl bg-primary text-white text-sm font-bold hover:bg-primary-dark transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {enviando
                      ? 'Salvando senha...'
                      : dadosToken.tipo === 'ATIVACAO_CONTA'
                        ? 'Confirmar e-mail e acessar sistema'
                        : 'Salvar nova senha'}
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => {
                  limparTokenSessao();
                  onIrParaLogin();
                }}
                className="w-full py-2 px-4 rounded-xl border border-gray/20 text-xs font-bold text-gray hover:text-dark hover:bg-light-gray transition-colors cursor-pointer"
              >
                {usuarioLogado ? 'Voltar ao sistema' : 'Voltar para o login'}
              </button>
            </>
          )}
        </div>
      </div>

      <ModalRequisitos dados={modalRequisitos} onFechar={() => setModalRequisitos(null)} />
    </main>
  );
}
