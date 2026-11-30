import { useRef, useState, type FormEvent } from 'react';
import { trocarSenhaPrimeiroAcesso, type UsuarioSessao } from '../services/auth';
import { avaliarSenhaForte } from '../utils/validacaoSenha';
import CampoSenha from './CampoSenha';
import ChecklistSenha from './ChecklistSenha';
import ModalRequisitos, { type DadosModalRequisitos } from './ModalRequisitos';

interface Props {
  usuario: UsuarioSessao;
  onSenhaAlterada: () => void;
  onLogout: () => void;
}

export default function TelaPrimeiroAcesso({ usuario, onSenhaAlterada, onLogout }: Props) {
  const [novaSenha, setNovaSenha] = useState('');
  const [confirmarSenha, setConfirmarSenha] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [modalRequisitos, setModalRequisitos] = useState<DadosModalRequisitos | null>(null);
  const envioRef = useRef(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (salvando || envioRef.current) return;
    setErro(null);

    const avaliacao = avaliarSenhaForte(novaSenha, confirmarSenha);
    if (!avaliacao.valido) {
      setErro('Ajuste os requisitos pendentes da senha antes de continuar.');
      setModalRequisitos({
        titulo: 'Requisitos de senha não atendidos',
        subtitulo: 'Para sua segurança, a nova senha precisa cumprir todas as exigências abaixo:',
        itens: avaliacao.requisitos.map(r => ({ texto: r.texto, atendido: r.atendido })),
        dica: 'Use uma combinação com maiúscula, minúscula, número e símbolo (ex.: Ikigai@2026).',
      });
      return;
    }

    envioRef.current = true;
    setSalvando(true);
    try {
      await trocarSenhaPrimeiroAcesso(novaSenha, confirmarSenha);
      onSenhaAlterada();
    } catch (err) {
      const mensagem = err instanceof Error ? err.message : 'Erro ao definir nova senha.';
      setErro(mensagem);
      setModalRequisitos({
        titulo: 'Não foi possível salvar a senha',
        subtitulo: mensagem,
        itens: avaliacao.requisitos.map(r => ({ texto: r.texto, atendido: r.atendido })),
        dica: 'Escolha uma senha diferente da senha atual.',
      });
    } finally {
      envioRef.current = false;
      setSalvando(false);
    }
  }

  return (
    <main className="min-h-screen bg-light-gray flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl border border-gray/15 overflow-hidden">
        <div className="h-1 bg-secondary" />
        <div className="bg-primary text-white px-6 py-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/logo.png" alt="Clínica Ikigai" className="w-10 h-10 shrink-0 rounded-xl object-cover bg-white/10" />
            <div className="min-w-0">
              <h1 className="text-base font-bold leading-tight">Primeiro Acesso</h1>
              <p className="text-xs text-white/80 truncate">Olá, {usuario.nome}! Defina sua senha pessoal</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="text-xs font-bold px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white shrink-0 cursor-pointer"
          >
            Sair
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="p-6 space-y-4">
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
            Sua conta precisa definir uma <strong>nova senha pessoal forte</strong> antes de utilizar o sistema.
          </div>

          {erro && (
            <div role="alert" className="bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl px-4 py-3 font-medium">
              {erro}
            </div>
          )}

          <div>
            <label htmlFor="primeiro-acesso-nova" className="block text-xs font-bold text-dark mb-1.5">
              Nova senha
            </label>
            <CampoSenha
              id="primeiro-acesso-nova"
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
            <label htmlFor="primeiro-acesso-confirmar" className="block text-xs font-bold text-dark mb-1.5">
              Confirmar nova senha
            </label>
            <CampoSenha
              id="primeiro-acesso-confirmar"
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
            disabled={salvando}
            className="w-full py-2.5 px-4 rounded-xl bg-primary text-white text-sm font-bold hover:bg-primary-dark transition-all disabled:opacity-50 cursor-pointer"
          >
            {salvando ? 'Salvando nova senha...' : 'Salvar Senha e Acessar Sistema'}
          </button>
        </form>
      </div>

      <ModalRequisitos dados={modalRequisitos} onFechar={() => setModalRequisitos(null)} />
    </main>
  );
}
