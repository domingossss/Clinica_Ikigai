import { randomBytes } from 'node:crypto';
import { Router, type CookieOptions, type Request, type Response } from 'express';
import type { RowDataPacket } from 'mysql2';
import rateLimit from 'express-rate-limit';
import pool, { executarTransacao } from '../config/database.js';
import {
  COOKIE_TOKEN_NAME,
  DURACAO_SESSAO_SEGUNDOS,
  exigirAutenticacao,
  extrairToken,
  gerarHashSenha,
  identificarSessao,
  verificarSenha,
  type UsuarioAutenticado,
} from '../middleware/auth.js';
import { registrarErro } from '../middleware/security.js';
import { encerrarConexoesUsuario } from '../services/alteracoesClinica.js';
import { registrarAuditoriaSeguranca } from '../services/auditoriaSeguranca.js';
import { validarSintaxeEmail } from '../services/validacaoEmail.js';
import { MAX_SENHA_CHARS, validarForcaSenha } from '../services/validacaoSenha.js';
import {
  consultarTokenAcaoPublico,
  consumirTokenAcao,
  gerarTokenAcao,
  obterTtlResetMinutos,
} from '../services/tokensUsuario.js';
import { enviarLinkRedefinicaoSenha, resolverModoProvedorEmail } from '../services/emailService.js';

const router = Router();
const hashSimulado = `${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;
const JANELA_BLOQUEIO_CONTA_MS = 15 * 60_000;
const MAX_FALHAS_POR_CONTA = 10;
const falhasPorConta = new Map<string, { tentativas: number; bloqueadoAte: number; ultimaTentativa: number }>();
const ultimoResetPorEmail = new Map<string, number>();

export function limparContadoresLoginTeste(): void {
  if (process.env.NODE_ENV === 'test') {
    falhasPorConta.clear();
    ultimoResetPorEmail.clear();
  }
}

function obterIpRequisicao(req: Request): string {
  return String(req.ip || req.socket?.remoteAddress || 'desconhecido').slice(0, 64);
}

function verificarBloqueioConta(chave: string): boolean {
  const registro = falhasPorConta.get(chave);
  if (!registro) return false;
  const agora = Date.now();
  if (registro.bloqueadoAte > agora) return true;
  if (agora - registro.ultimaTentativa > JANELA_BLOQUEIO_CONTA_MS) {
    falhasPorConta.delete(chave);
  }
  return false;
}

function registrarFalhaConta(chave: string): number {
  const agora = Date.now();
  if (falhasPorConta.size >= 2000) {
    for (const [k, v] of falhasPorConta.entries()) {
      if (agora - v.ultimaTentativa > JANELA_BLOQUEIO_CONTA_MS) falhasPorConta.delete(k);
    }
    if (falhasPorConta.size >= 2000) {
      const maisAntiga = falhasPorConta.keys().next().value;
      if (maisAntiga) falhasPorConta.delete(maisAntiga);
    }
  }
  const atual = falhasPorConta.get(chave);
  const tentativas =
    atual && agora - atual.ultimaTentativa <= JANELA_BLOQUEIO_CONTA_MS ? atual.tentativas + 1 : 1;
  falhasPorConta.set(chave, {
    tentativas,
    ultimaTentativa: agora,
    bloqueadoAte: tentativas >= MAX_FALHAS_POR_CONTA ? agora + JANELA_BLOQUEIO_CONTA_MS : 0,
  });
  return tentativas;
}

function exigirHttpsEmProducao(req: Request, res: Response): boolean {
  if (process.env.NODE_ENV === 'production' && !req.secure) {
    res.status(403).json({ sucesso: false, erro: 'Esta operação exige conexão HTTPS.' });
    return false;
  }
  return true;
}

const pularRateLimitEmTeste = () => process.env.NODE_ENV === 'test' && process.env.TESTAR_RATE_LIMIT !== 'true';

const limitarLogin = rateLimit({
  skip: pularRateLimitEmTeste,
  windowMs: 15 * 60_000,
  limit: 20,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { sucesso: false, erro: 'Muitas tentativas de login. Tente novamente em alguns minutos.' },
});

const limitarTrocaSenha = rateLimit({
  skip: pularRateLimitEmTeste,
  windowMs: 15 * 60_000,
  limit: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { sucesso: false, erro: 'Muitas tentativas de alteração de senha. Aguarde alguns minutos.' },
});

const limitarValidacaoToken = rateLimit({
  skip: pularRateLimitEmTeste,
  windowMs: 15 * 60_000,
  limit: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { sucesso: false, erro: 'Muitas consultas de verificação. Aguarde alguns minutos.' },
});

const limitarEsqueciSenha = rateLimit({
  skip: pularRateLimitEmTeste,
  windowMs: 15 * 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { sucesso: false, erro: 'Muitas solicitações de redefinição. Aguarde alguns minutos.' },
});

const opcoesCookie = (): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  path: '/',
  secure: process.env.NODE_ENV === 'production',
});

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.post('/login', limitarLogin, async (req, res) => {
  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const identificadorBruto =
      typeof req.body?.login === 'string' && req.body.login.trim()
        ? req.body.login
        : typeof req.body?.email === 'string'
          ? req.body.email
          : '';
    const identificador = identificadorBruto.trim().toLowerCase();
    const senha = typeof req.body?.senha === 'string' ? req.body.senha : '';
    if (!identificador || !senha) {
      res.status(400).json({ sucesso: false, erro: 'Usuário e senha são obrigatórios.' });
      return;
    }
    if (senha.length > MAX_SENHA_CHARS) {
      res.status(401).json({ sucesso: false, erro: 'E-mail ou senha inválidos.' });
      return;
    }

    const ip = obterIpRequisicao(req);
    const chaveIdentificadorIp = `ident:${identificador}|ip:${ip}`;
    const [[credencial]] = await pool.query<RowDataPacket[]>(
      'SELECT id_usuario, senha_hash, email_verificado FROM usuario WHERE email = ? OR login = ? LIMIT 1',
      [identificador, identificador]
    );

    // Unifica contagem entre email e login da mesma conta + IP (evita bypass 2x e lockout DoS global)
    const chaveLockout = credencial?.id_usuario ? `uid:${credencial.id_usuario}|ip:${ip}` : chaveIdentificadorIp;

    if (verificarBloqueioConta(chaveLockout) || verificarBloqueioConta(chaveIdentificadorIp)) {
      void registrarAuditoriaSeguranca({
        evento: 'AUTH_LOGIN_BLOQUEADO',
        alvoTipo: 'usuario',
        alvoId: credencial?.id_usuario ? String(credencial.id_usuario) : null,
        req,
      });
      res.status(429).json({
        sucesso: false,
        erro: 'Conta temporariamente bloqueada por excesso de tentativas. Aguarde alguns minutos.',
      });
      return;
    }

    const hashParaVerificar = credencial?.senha_hash ? String(credencial.senha_hash) : hashSimulado;
    const senhaValida = await verificarSenha(senha, hashParaVerificar);
    if (!senhaValida || !credencial || !credencial.senha_hash || !credencial.email_verificado) {
      const tentativas = registrarFalhaConta(chaveLockout);
      void registrarAuditoriaSeguranca({
        evento: 'AUTH_LOGIN_FALHA',
        alvoTipo: 'usuario',
        alvoId: credencial?.id_usuario ? String(credencial.id_usuario) : null,
        detalhes: { tentativas },
        req,
      });
      res.status(401).json({ sucesso: false, erro: 'E-mail ou senha inválidos.' });
      return;
    }

    const token = randomBytes(32).toString('base64url');
    const usuario = await executarTransacao(async conexao => {
      const [rows] = await conexao.query<
        (RowDataPacket &
          Omit<UsuarioAutenticado, 'email_verificado'> & {
            senha_hash: string | null;
            email_verificado: number | boolean;
            ativo: number;
            profissional_ativo: number | null;
          })[]
      >(
        `SELECT u.id_usuario AS id, u.nome, u.login, u.email, u.email_verificado, u.perfil, u.senha_hash,
           u.precisa_trocar_senha, u.ativo,
           u.id_profissional AS profissional_id, p.nome AS profissional_nome,
           p.especialidade_principal AS profissional_especialidade, p.ativo AS profissional_ativo
         FROM usuario u LEFT JOIN profissional p ON p.id_profissional = u.id_profissional
         WHERE u.id_usuario = ? FOR UPDATE`,
        [credencial.id_usuario]
      );
      const atual = rows[0];
      if (
        !atual?.ativo ||
        !atual.email_verificado ||
        atual.id !== credencial.id_usuario ||
        atual.senha_hash !== credencial.senha_hash ||
        (atual.perfil === 'PROFISSIONAL' && atual.profissional_ativo !== 1)
      ) {
        return null;
      }
      const anterior = extrairToken(req);
      if (anterior) {
        await conexao.query('DELETE FROM sessao_usuario WHERE identificador = ?', [identificarSessao(anterior)]);
      }
      await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ? AND expira_em <= UTC_TIMESTAMP()', [
        atual.id,
      ]);
      await conexao.query(
        'INSERT INTO sessao_usuario (identificador, id_usuario, expira_em) VALUES (?, ?, TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP()))',
        [identificarSessao(token), atual.id, DURACAO_SESSAO_SEGUNDOS]
      );
      return {
        id: atual.id,
        nome: atual.nome,
        login: atual.login,
        email: atual.email,
        email_verificado: Boolean(atual.email_verificado),
        perfil: atual.perfil,
        primeiro_acesso: Boolean(atual.precisa_trocar_senha),
        profissional_id: atual.profissional_id,
        profissional_nome: atual.profissional_nome,
        profissional_especialidade: atual.profissional_especialidade,
      };
    });
    if (!usuario) {
      const tentativas = registrarFalhaConta(chaveLockout);
      void registrarAuditoriaSeguranca({
        evento: 'AUTH_LOGIN_FALHA',
        alvoTipo: 'usuario',
        alvoId: String(credencial.id_usuario),
        detalhes: { tentativas, motivo: 'conta_inativa_ou_indisponivel' },
        req,
      });
      res.status(401).json({ sucesso: false, erro: 'E-mail ou senha inválidos.' });
      return;
    }
    falhasPorConta.delete(chaveLockout);
    falhasPorConta.delete(chaveIdentificadorIp);
    void registrarAuditoriaSeguranca({
      evento: 'AUTH_LOGIN_SUCESSO',
      atorId: usuario.id,
      atorPerfil: usuario.perfil,
      alvoTipo: 'usuario',
      alvoId: usuario.id,
      req,
    });
    res.cookie(COOKIE_TOKEN_NAME, token, { ...opcoesCookie(), maxAge: DURACAO_SESSAO_SEGUNDOS * 1000 });
    res.json({ sucesso: true, dados: { usuario } });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /login:', erro);
    res.status(503).json({ sucesso: false, erro: 'Serviço de autenticação indisponível.' });
  }
});

/**
 * Valida token de convite / confirmação de e-mail / redefinição de senha (via POST para não vazar na URL/logs).
 */
router.post('/token/validar', limitarValidacaoToken, async (req, res) => {
  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const resultado = await consultarTokenAcaoPublico(req.body?.token);
    if (!resultado.valido) {
      const status = resultado.codigo === 'INVALIDO' ? 400 : 410;
      res.status(status).json({ sucesso: false, codigo: resultado.codigo, erro: resultado.erro });
      return;
    }
    res.json({
      sucesso: true,
      dados: {
        valido: true,
        tipo: resultado.tipo,
        nome: resultado.nome,
        login: resultado.login,
        email_mascarado: resultado.emailMascarado,
        expira_em: resultado.expiraEm,
      },
    });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /token/validar:', erro);
    res.status(503).json({ sucesso: false, erro: 'Não foi possível validar o link no momento.' });
  }
});

/**
 * Confirma o e-mail de um usuário recém-convidado, define a senha pessoal e inicia a sessão.
 */
router.post('/ativar-conta', limitarTrocaSenha, async (req, res) => {
  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const tokenBruto = req.body?.token;
    const novaSenha = typeof req.body?.nova_senha === 'string' ? req.body.nova_senha : '';
    const confirmarSenha = typeof req.body?.confirmar_senha === 'string' ? req.body.confirmar_senha : '';

    const validacaoSenha = validarForcaSenha(novaSenha);
    if (!validacaoSenha.valido) {
      res.status(400).json({
        sucesso: false,
        codigo: 'SENHA_FRACA',
        erro: validacaoSenha.erro,
        pendencias: validacaoSenha.pendencias,
      });
      return;
    }
    if (!confirmarSenha || novaSenha !== confirmarSenha) {
      res.status(400).json({
        sucesso: false,
        codigo: 'SENHA_CONFIRMACAO_DIVERGENTE',
        erro: 'A confirmação da senha não confere.',
        pendencias: ['Confirmação de senha idêntica à nova senha'],
      });
      return;
    }

    const hash = await gerarHashSenha(novaSenha);
    const tokenSessao = randomBytes(32).toString('base64url');
    const cookieAnterior = extrairToken(req);

    const resultado = await executarTransacao(async conexao => {
      const consumo = await consumirTokenAcao(conexao, tokenBruto, ['ATIVACAO_CONTA']);
      if (!consumo.ok) return consumo;

      const u = consumo.dados;
      await conexao.query(
        `UPDATE usuario
         SET senha_hash = ?,
             email_verificado = 1,
             email_verificado_em = UTC_TIMESTAMP(),
             precisa_trocar_senha = 0
         WHERE id_usuario = ?`,
        [hash, u.id_usuario]
      );
      let idUsuarioAnterior: number | null = null;
      if (cookieAnterior) {
        const idHashAnt = identificarSessao(cookieAnterior);
        const [antRows] = await conexao.query<RowDataPacket[]>(
          'SELECT id_usuario FROM sessao_usuario WHERE identificador = ? LIMIT 1',
          [idHashAnt]
        );
        if (antRows[0]?.id_usuario) idUsuarioAnterior = Number(antRows[0].id_usuario);
        await conexao.query('DELETE FROM sessao_usuario WHERE identificador = ?', [idHashAnt]);
      }
      await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ?', [u.id_usuario]);
      await conexao.query(
        'INSERT INTO sessao_usuario (identificador, id_usuario, expira_em) VALUES (?, ?, TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP()))',
        [identificarSessao(tokenSessao), u.id_usuario, DURACAO_SESSAO_SEGUNDOS]
      );

      return {
        ok: true as const,
        idUsuarioAnterior,
        usuario: {
          id: u.id_usuario,
          nome: u.nome,
          login: u.login,
          email: u.email,
          email_verificado: true,
          perfil: u.perfil,
          primeiro_acesso: false,
          profissional_id: u.profissional_id,
          profissional_nome: u.profissional_nome,
          profissional_especialidade: u.profissional_especialidade,
        },
      };
    });

    if (!resultado.ok) {
      res.status(resultado.status).json({ sucesso: false, codigo: resultado.codigo, erro: resultado.erro });
      return;
    }

    encerrarConexoesUsuario(resultado.usuario.id);
    if (resultado.idUsuarioAnterior && resultado.idUsuarioAnterior !== resultado.usuario.id) {
      encerrarConexoesUsuario(resultado.idUsuarioAnterior);
    }
    void registrarAuditoriaSeguranca({
      evento: 'AUTH_CONTA_ATIVADA',
      atorId: resultado.usuario.id,
      atorPerfil: resultado.usuario.perfil,
      alvoTipo: 'usuario',
      alvoId: resultado.usuario.id,
      req,
    });
    res.cookie(COOKIE_TOKEN_NAME, tokenSessao, { ...opcoesCookie(), maxAge: DURACAO_SESSAO_SEGUNDOS * 1000 });
    res.json({
      sucesso: true,
      mensagem: 'E-mail confirmado e conta ativada com sucesso!',
      dados: { usuario: resultado.usuario },
    });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /ativar-conta:', erro);
    res.status(500).json({ sucesso: false, erro: 'Não foi possível concluir a ativação da conta.' });
  }
});

/**
 * Confirma alteração de endereço de e-mail para contas que já possuíam senha definida.
 */
router.post('/confirmar-email', limitarTrocaSenha, async (req, res) => {
  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const cookieAnterior = extrairToken(req);
    const resultado = await executarTransacao(async conexao => {
      const consumo = await consumirTokenAcao(conexao, req.body?.token, ['CONFIRMACAO_EMAIL']);
      if (!consumo.ok) return consumo;

      await conexao.query(
        `UPDATE usuario
         SET email_verificado = 1,
             email_verificado_em = UTC_TIMESTAMP()
         WHERE id_usuario = ?`,
        [consumo.dados.id_usuario]
      );
      let idUsuarioAnterior: number | null = null;
      if (cookieAnterior) {
        const idHashAnt = identificarSessao(cookieAnterior);
        const [antRows] = await conexao.query<RowDataPacket[]>(
          'SELECT id_usuario FROM sessao_usuario WHERE identificador = ? LIMIT 1',
          [idHashAnt]
        );
        if (antRows[0]?.id_usuario) idUsuarioAnterior = Number(antRows[0].id_usuario);
        await conexao.query('DELETE FROM sessao_usuario WHERE identificador = ?', [idHashAnt]);
      }
      return { ok: true as const, idUsuario: consumo.dados.id_usuario, idUsuarioAnterior };
    });

    if (!resultado.ok) {
      res.status(resultado.status).json({ sucesso: false, codigo: resultado.codigo, erro: resultado.erro });
      return;
    }

    if (resultado.idUsuarioAnterior) {
      encerrarConexoesUsuario(resultado.idUsuarioAnterior);
    }
    void registrarAuditoriaSeguranca({
      evento: 'AUTH_EMAIL_CONFIRMADO',
      atorId: resultado.idUsuario,
      alvoTipo: 'usuario',
      alvoId: resultado.idUsuario,
      req,
    });
    res.clearCookie(COOKIE_TOKEN_NAME, opcoesCookie());
    res.json({
      sucesso: true,
      mensagem: 'Novo e-mail confirmado com sucesso! Faça login para continuar.',
    });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /confirmar-email:', erro);
    res.status(500).json({ sucesso: false, erro: 'Não foi possível confirmar o e-mail.' });
  }
});

/**
 * Define uma nova senha utilizando um token de redefinição (enviado pelo admin ou via "Esqueci minha senha").
 */
router.post('/redefinir-senha', limitarTrocaSenha, async (req, res) => {
  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const tokenBruto = req.body?.token;
    const novaSenha = typeof req.body?.nova_senha === 'string' ? req.body.nova_senha : '';
    const confirmarSenha = typeof req.body?.confirmar_senha === 'string' ? req.body.confirmar_senha : '';

    const validacaoSenha = validarForcaSenha(novaSenha);
    if (!validacaoSenha.valido) {
      res.status(400).json({
        sucesso: false,
        codigo: 'SENHA_FRACA',
        erro: validacaoSenha.erro,
        pendencias: validacaoSenha.pendencias,
      });
      return;
    }
    if (!confirmarSenha || novaSenha !== confirmarSenha) {
      res.status(400).json({
        sucesso: false,
        codigo: 'SENHA_CONFIRMACAO_DIVERGENTE',
        erro: 'A confirmação da senha não confere.',
        pendencias: ['Confirmação de senha idêntica à nova senha'],
      });
      return;
    }

    const hash = await gerarHashSenha(novaSenha);
    const cookieAnterior = extrairToken(req);
    const resultado = await executarTransacao(async conexao => {
      const consumo = await consumirTokenAcao(conexao, tokenBruto, ['REDEFINICAO_SENHA'], async dados => {
        const [[atual]] = await conexao.query<RowDataPacket[]>(
          'SELECT senha_hash FROM usuario WHERE id_usuario = ? LIMIT 1',
          [dados.id_usuario]
        );
        if (atual?.senha_hash && (await verificarSenha(novaSenha, String(atual.senha_hash)))) {
          return {
            ok: false as const,
            status: 400,
            codigo: 'SENHA_IGUAL_ATUAL',
            erro: 'Escolha uma senha diferente da senha atual.',
          };
        }
        return { ok: true as const };
      });
      if (!consumo.ok) return consumo;

      await conexao.query(
        `UPDATE usuario
         SET senha_hash = ?,
             email_verificado = 1,
             email_verificado_em = COALESCE(email_verificado_em, UTC_TIMESTAMP()),
             precisa_trocar_senha = 0
         WHERE id_usuario = ?`,
        [hash, consumo.dados.id_usuario]
      );
      let idUsuarioAnterior: number | null = null;
      if (cookieAnterior) {
        const idHashAnt = identificarSessao(cookieAnterior);
        const [antRows] = await conexao.query<RowDataPacket[]>(
          'SELECT id_usuario FROM sessao_usuario WHERE identificador = ? LIMIT 1',
          [idHashAnt]
        );
        if (antRows[0]?.id_usuario) idUsuarioAnterior = Number(antRows[0].id_usuario);
        await conexao.query('DELETE FROM sessao_usuario WHERE identificador = ?', [idHashAnt]);
      }
      await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ?', [consumo.dados.id_usuario]);
      return { ok: true as const, idUsuario: consumo.dados.id_usuario, idUsuarioAnterior };
    });

    if (!resultado.ok) {
      res.status(resultado.status).json({ sucesso: false, codigo: resultado.codigo, erro: resultado.erro });
      return;
    }

    encerrarConexoesUsuario(resultado.idUsuario);
    if (resultado.idUsuarioAnterior && resultado.idUsuarioAnterior !== resultado.idUsuario) {
      encerrarConexoesUsuario(resultado.idUsuarioAnterior);
    }
    void registrarAuditoriaSeguranca({
      evento: 'AUTH_SENHA_REDEFINIDA',
      atorId: resultado.idUsuario,
      alvoTipo: 'usuario',
      alvoId: resultado.idUsuario,
      req,
    });
    res.clearCookie(COOKIE_TOKEN_NAME, opcoesCookie());
    res.json({
      sucesso: true,
      mensagem: 'Senha redefinida com sucesso! Faça login com sua nova senha.',
    });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /redefinir-senha:', erro);
    res.status(500).json({ sucesso: false, erro: 'Não foi possível redefinir a senha.' });
  }
});

/**
 * Autoatendimento de "Esqueci minha senha" com resposta uniforme e tempo constante (anti-enumeração).
 */
router.post('/esqueci-senha', limitarEsqueciSenha, async (req, res) => {
  const inicioMs = Date.now();
  const pisoMinimoMs = process.env.NODE_ENV === 'test' ? 0 : 250;
  const aguardarPisoUniforme = async () => {
    const restante = pisoMinimoMs - (Date.now() - inicioMs);
    if (restante > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, restante));
    }
  };

  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const validado = validarSintaxeEmail(req.body?.email, {
      permitirDominiosTeste: process.env.NODE_ENV === 'test',
      bloquearDescartaveis: false,
    });
    if (!validado.valido || !validado.email) {
      res.status(400).json({ sucesso: false, erro: 'Informe um endereço de e-mail válido.' });
      return;
    }

    const email = validado.email;
    const mensagemGenerica =
      'Se o e-mail estiver cadastrado e ativo, enviaremos em instantes as instruções para redefinir sua senha.';

    const cooldownSeg = Number(process.env.EMAIL_COOLDOWN_SEGUNDOS ?? 60);
    const cooldownMs = Number.isFinite(cooldownSeg) && cooldownSeg >= 0 ? Math.min(3600, cooldownSeg) * 1000 : 60_000;
    const agora = Date.now();
    const ultimo = ultimoResetPorEmail.get(email);
    if (cooldownMs > 0 && ultimo && agora - ultimo < cooldownMs) {
      await aguardarPisoUniforme();
      res.json({ sucesso: true, mensagem: mensagemGenerica });
      return;
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT u.id_usuario, u.nome, u.login, u.email, u.email_verificado, u.ativo, u.perfil, p.ativo AS profissional_ativo
       FROM usuario u
       LEFT JOIN profissional p ON p.id_profissional = u.id_profissional
       WHERE u.email = ?
       LIMIT 1`,
      [email]
    );
    const conta = rows[0];
    const elegivel =
      Boolean(conta) &&
      Boolean(conta.ativo) &&
      Boolean(conta.email_verificado) &&
      (conta.perfil !== 'PROFISSIONAL' || Number(conta.profissional_ativo) === 1);

    if (elegivel) {
      if (ultimoResetPorEmail.size >= 1000) {
        const primeira = ultimoResetPorEmail.keys().next().value;
        if (primeira) ultimoResetPorEmail.delete(primeira);
      }
      ultimoResetPorEmail.set(email, agora);

      const ttlMinutos = obterTtlResetMinutos();
      const gerado = await executarTransacao(conexao =>
        gerarTokenAcao(conexao, {
          usuarioId: Number(conta.id_usuario),
          tipo: 'REDEFINICAO_SENHA',
          emailDestino: String(conta.email),
          ttlMinutos,
        })
      );

      const envioPromise = enviarLinkRedefinicaoSenha({
        nome: String(conta.nome),
        login: conta.login ? String(conta.login) : null,
        email: String(conta.email),
        token: gerado.token,
        expiraEmMinutos: ttlMinutos,
        iniciadoPorAdmin: false,
      }).catch(erro => {
        registrarErro('[Auth] Falha ao enviar e-mail de redefinição (esqueci-senha):', erro);
      });

      // Para provedores externos (SMTP/Resend), despacha em background para eliminar timing side-channel.
      const modoEmail = resolverModoProvedorEmail();
      if (modoEmail === 'memoria' || modoEmail === 'console') {
        await envioPromise;
      } else {
        void envioPromise;
      }

      void registrarAuditoriaSeguranca({
        evento: 'AUTH_ESQUECI_SENHA_SOLICITADO',
        alvoTipo: 'usuario',
        alvoId: String(conta.id_usuario),
        req,
      });
    }

    await aguardarPisoUniforme();
    res.json({ sucesso: true, mensagem: mensagemGenerica });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /esqueci-senha:', erro);
    res.status(503).json({ sucesso: false, erro: 'Serviço temporariamente indisponível.' });
  }
});

async function executarTrocaSenha(
  req: Request,
  res: Response,
  apenasPrimeiroAcesso: boolean
): Promise<void> {
  try {
    if (!exigirHttpsEmProducao(req, res)) return;
    const novaSenha = typeof req.body?.nova_senha === 'string' ? req.body.nova_senha : '';
    const confirmarSenha = typeof req.body?.confirmar_senha === 'string' ? req.body.confirmar_senha : '';
    const senhaAtual = typeof req.body?.senha_atual === 'string' ? req.body.senha_atual : '';

    const validacaoSenha = validarForcaSenha(novaSenha);
    if (!validacaoSenha.valido) {
      res.status(400).json({
        sucesso: false,
        codigo: 'SENHA_FRACA',
        erro: validacaoSenha.erro,
        pendencias: validacaoSenha.pendencias,
      });
      return;
    }
    if (!confirmarSenha || novaSenha !== confirmarSenha) {
      res.status(400).json({
        sucesso: false,
        codigo: 'SENHA_CONFIRMACAO_DIVERGENTE',
        erro: 'A confirmação da senha não confere.',
        pendencias: ['Confirmação de senha idêntica à nova senha'],
      });
      return;
    }

    const [[usuarioDb]] = await pool.query<RowDataPacket[]>(
      'SELECT senha_hash, precisa_trocar_senha FROM usuario WHERE id_usuario = ? LIMIT 1',
      [req.usuario!.id]
    );
    if (!usuarioDb || !usuarioDb.senha_hash) {
      res.status(401).json({ sucesso: false, erro: 'Sessão inválida.' });
      return;
    }

    if (apenasPrimeiroAcesso && !usuarioDb.precisa_trocar_senha) {
      res.status(403).json({
        sucesso: false,
        erro: 'Esta rota é exclusiva para a definição de senha no primeiro acesso.',
      });
      return;
    }

    if (!usuarioDb.precisa_trocar_senha) {
      if (!senhaAtual || !(await verificarSenha(senhaAtual, String(usuarioDb.senha_hash)))) {
        res.status(400).json({ sucesso: false, erro: 'A senha atual informada está incorreta.' });
        return;
      }
    }

    if (await verificarSenha(novaSenha, String(usuarioDb.senha_hash))) {
      res.status(400).json({ sucesso: false, erro: 'Escolha uma senha diferente da senha atual.' });
      return;
    }

    const hash = await gerarHashSenha(novaSenha);
    const novoToken = randomBytes(32).toString('base64url');
    await executarTransacao(async conexao => {
      await conexao.query('UPDATE usuario SET senha_hash = ?, precisa_trocar_senha = 0 WHERE id_usuario = ?', [
        hash,
        req.usuario!.id,
      ]);
      await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ?', [req.usuario!.id]);
      await conexao.query(
        'INSERT INTO sessao_usuario (identificador, id_usuario, expira_em) VALUES (?, ?, TIMESTAMPADD(SECOND, ?, UTC_TIMESTAMP()))',
        [identificarSessao(novoToken), req.usuario!.id, DURACAO_SESSAO_SEGUNDOS]
      );
    });
    encerrarConexoesUsuario(req.usuario!.id);
    void registrarAuditoriaSeguranca({
      evento: apenasPrimeiroAcesso ? 'AUTH_PRIMEIRO_ACESSO_SENHA' : 'AUTH_SENHA_ALTERADA',
      atorId: req.usuario!.id,
      atorPerfil: req.usuario!.perfil,
      alvoTipo: 'usuario',
      alvoId: req.usuario!.id,
      req,
    });
    res.cookie(COOKIE_TOKEN_NAME, novoToken, { ...opcoesCookie(), maxAge: DURACAO_SESSAO_SEGUNDOS * 1000 });
    res.json({
      sucesso: true,
      mensagem: 'Senha definida com sucesso!',
      dados: { primeiro_acesso: false },
    });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em troca de senha:', erro);
    res.status(500).json({ sucesso: false, erro: 'Não foi possível atualizar a senha.' });
  }
}

router.post('/primeiro-acesso/senha', limitarTrocaSenha, exigirAutenticacao, (req, res) =>
  executarTrocaSenha(req, res, true)
);

router.post('/trocar-senha', limitarTrocaSenha, exigirAutenticacao, (req, res) =>
  executarTrocaSenha(req, res, false)
);

router.post('/logout', async (req, res) => {
  try {
    const token = extrairToken(req);
    if (token) {
      const identificador = identificarSessao(token);
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT id_usuario FROM sessao_usuario WHERE identificador = ? LIMIT 1',
        [identificador]
      );
      await pool.query('DELETE FROM sessao_usuario WHERE identificador = ?', [identificador]);
      if (rows[0]?.id_usuario) {
        const uid = Number(rows[0].id_usuario);
        encerrarConexoesUsuario(uid);
        void registrarAuditoriaSeguranca({
          evento: 'AUTH_LOGOUT',
          atorId: uid,
          alvoTipo: 'usuario',
          alvoId: uid,
          req,
        });
      }
    }
    res.clearCookie(COOKIE_TOKEN_NAME, opcoesCookie());
    res.json({ sucesso: true, mensagem: 'Sessão encerrada.' });
  } catch (erro) {
    registrarErro('[Auth] Falha inesperada em POST /logout:', erro);
    res.status(503).json({ sucesso: false, erro: 'Não foi possível encerrar a sessão.' });
  }
});

router.get('/me', exigirAutenticacao, (req, res) => {
  res.json({ sucesso: true, dados: req.usuario });
});

export default router;
