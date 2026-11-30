import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { enviarConviteAtivacao, resolverModoProvedorEmail } from '../services/emailService.js';
import { validarEmailReal } from '../services/validacaoEmail.js';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
dotenv.config({ path: path.join(raiz, 'backend/.env') });

async function main() {
  const destino = (process.argv[2] || process.env.SMTP_USER || '').trim();
  if (!destino) {
    console.error('Uso: npm run email:testar -- seuemail@dominio.com');
    console.error('Ou preencha SMTP_USER no arquivo backend/.env.');
    process.exitCode = 1;
    return;
  }

  const validacao = await validarEmailReal(destino);
  if (!validacao.valido || !validacao.email) {
    console.error(`[Teste E-mail] E-mail rejeitado na validação: ${validacao.motivo}`);
    process.exitCode = 1;
    return;
  }

  const modo = resolverModoProvedorEmail();
  console.log(`[Teste E-mail] Provedor ativo: ${modo} | Destino: ${validacao.email}`);

  const tokenFicticio = randomBytes(32).toString('base64url');
  await enviarConviteAtivacao({
    nome: 'Teste Clínica Ikigai',
    login: 'teste.ikigai',
    email: validacao.email,
    token: tokenFicticio,
    expiraEmHoras: 24,
  });

  console.log('[Teste E-mail] Envio concluído! Verifique sua caixa de entrada (e spam).');
}

main().catch(erro => {
  const msg = erro instanceof Error ? erro.message : 'Falha ao enviar e-mail de teste.';
  const codigo = typeof erro === 'object' && erro && 'codigoTecnico' in erro ? String(erro.codigoTecnico) : '';
  console.error(`[Teste E-mail] Falha${codigo ? ` (${codigo})` : ''}: ${msg}`);
  if (codigo === 'EAUTH' || codigo === '535') {
    console.error(
      '[Dica] No Gmail, não use a senha normal da conta. Crie uma "Senha de app" em https://myaccount.google.com/apppasswords e cole em SMTP_PASS.'
    );
  }
  process.exitCode = 1;
});
