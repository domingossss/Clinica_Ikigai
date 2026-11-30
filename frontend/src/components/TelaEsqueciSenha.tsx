import { useRef, useState, type FormEvent } from 'react';
import { solicitarRedefinicaoSenha } from '../services/auth';
import { avaliarRequisitosEmail } from '../utils/validacaoEmail';
import ModalRequisitos, { type DadosModalRequisitos } from './ModalRequisitos';

interface TelaEsqueciSenhaProps {
  onVoltarLogin: () => void;
}

export default function TelaEsqueciSenha({ onVoltarLogin }: TelaEsqueciSenhaProps) {
  const [email, setEmail] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [mensagemEnviada, setMensagemEnviada] = useState<string | null>(null);
  const [modalRequisitos, setModalRequisitos] = useState<DadosModalRequisitos | null>(null);
  const envioRef = useRef(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (envioRef.current) return;
    setErro(null);

    const avaliacao = avaliarRequisitosEmail(email);
    if (!avaliacao.valido || avaliacao.sugestao) {
      const mensagem = !avaliacao.valido
        ? (avaliacao.erro || 'Informe um endereço de e-mail válido.')
        : `O domínio parece conter um erro de digitação. Você quis dizer ${avaliacao.sugestao}?`;
      setErro(mensagem);
      setModalRequisitos({
        titulo: !avaliacao.valido ? 'E-mail fora dos padrões aceitos' : 'Confira o endereço de e-mail',
        subtitulo: mensagem,
        itens: avaliacao.itens.slice(0, 3),
        dica: 'Use o mesmo e-mail real cadastrado na sua conta (ex.: nome@gmail.com).',
        acaoExtra: avaliacao.sugestao
          ? {
              rotulo: `Corrigir para ${avaliacao.sugestao}`,
              onClick: () => {
                setEmail(avaliacao.sugestao!);
                setErro(null);
              },
            }
          : undefined,
      });
      return;
    }

    envioRef.current = true;
    setEnviando(true);
    try {
      const mensagem = await solicitarRedefinicaoSenha(avaliacao.emailNormalizado);
      setMensagemEnviada(mensagem);
    } catch (err) {
      setErro(err instanceof Error ? err.message : 'Não foi possível processar sua solicitação.');
    } finally {
      envioRef.current = false;
      setEnviando(false);
    }
  }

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
          <div>
            <h1 className="text-lg font-bold leading-tight">Clínica Ikigai</h1>
            <p className="text-xs text-white/75">Recuperação de Acesso</p>
          </div>
        </div>

        <div className="p-6 space-y-4">
          {mensagemEnviada ? (
            <div className="space-y-4">
              <div
                role="status"
                className="bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl px-4 py-3.5 leading-relaxed font-medium"
              >
                {mensagemEnviada}
              </div>
              <button
                type="button"
                onClick={onVoltarLogin}
                className="w-full py-2.5 px-4 rounded-xl bg-dark text-white text-sm font-bold hover:opacity-90 transition-opacity cursor-pointer"
              >
                Voltar para o login
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <p className="text-xs text-gray leading-relaxed">
                Informe o e-mail cadastrado na sua conta. Se estiver ativo, enviaremos um link seguro de uso único para redefinir sua senha.
              </p>

              {erro && (
                <div
                  role="alert"
                  className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl px-4 py-3 font-medium"
                >
                  {erro}
                </div>
              )}

              <div>
                <label htmlFor="esqueci-email" className="block text-xs font-bold text-dark mb-1.5">
                  E-mail cadastrado
                </label>
                <input
                  id="esqueci-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="voce@clinicaikigai.com.br"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-gray/25 text-sm text-dark focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
              </div>

              <button
                type="submit"
                disabled={enviando}
                className="w-full py-2.5 px-4 rounded-xl bg-primary text-white text-sm font-bold hover:bg-primary-dark transition-colors disabled:opacity-50 cursor-pointer"
              >
                {enviando ? 'Enviando...' : 'Enviar link de redefinição'}
              </button>

              <button
                type="button"
                onClick={onVoltarLogin}
                className="w-full py-2 px-4 rounded-xl border border-gray/20 text-xs font-bold text-gray hover:text-dark hover:bg-light-gray transition-colors cursor-pointer"
              >
                Voltar para o login
              </button>
            </form>
          )}
        </div>
      </div>

      <ModalRequisitos dados={modalRequisitos} onFechar={() => setModalRequisitos(null)} />
    </main>
  );
}
