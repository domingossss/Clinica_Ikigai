import { Router, type Request, type Response } from 'express';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import pool, { ErroOperacao, executarTransacao } from '../config/database.js';
import { registrarErro, sanitizarTexto } from '../middleware/security.js';
import type { PerfilUsuario } from '../middleware/auth.js';
import { encerrarConexoesUsuario } from '../services/alteracoesClinica.js';
import { registrarAuditoriaSeguranca } from '../services/auditoriaSeguranca.js';
import { validarEmailReal } from '../services/validacaoEmail.js';
import {
  gerarTokenAcao,
  invalidarTokensUsuario,
  obterTtlConviteHoras,
  obterTtlResetMinutos,
  type TipoTokenAcao,
} from '../services/tokensUsuario.js';
import {
  ErroEnvioEmail,
  enviarConfirmacaoNovoEmail,
  enviarConviteAtivacao,
  enviarLinkRedefinicaoSenha,
} from '../services/emailService.js';

const router = Router();
const perfis: PerfilUsuario[] = ['ADMIN', 'RECEPCAO', 'PROFISSIONAL'];
const ultimoEnvioPorUsuario = new Map<string, number>();

function obterCooldownEnvioMs(): number {
  const seg = Number(process.env.EMAIL_COOLDOWN_SEGUNDOS ?? 60);
  if (!Number.isFinite(seg) || seg < 0) return 60_000;
  return Math.min(3600, seg) * 1000;
}

function verificarERegistrarCooldown(chave: string): void {
  const cooldownMs = obterCooldownEnvioMs();
  if (cooldownMs === 0) return;
  const agora = Date.now();
  if (ultimoEnvioPorUsuario.size >= 1000) {
    for (const [k, ts] of ultimoEnvioPorUsuario.entries()) {
      if (agora - ts > cooldownMs) ultimoEnvioPorUsuario.delete(k);
    }
  }
  const ultimo = ultimoEnvioPorUsuario.get(chave);
  if (ultimo && agora - ultimo < cooldownMs) {
    const restante = Math.max(1, Math.ceil((cooldownMs - (agora - ultimo)) / 1000));
    throw new ErroOperacao(429, `Aguarde ${restante} segundo(s) antes de enviar outro e-mail para este usuário.`);
  }
  ultimoEnvioPorUsuario.set(chave, agora);
}

export function gerarLoginBase(nome: string): string {
  const ignorar = new Set(['dr', 'dra', 'dr.', 'dra.', 'terapeuta', 'prof', 'prof.', 'de', 'da', 'do', 'dos', 'das', 'e']);
  const partes = nome
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(p => p.length > 0 && !ignorar.has(p));

  if (partes.length === 0) return 'usuario.ikigai';
  if (partes.length === 1) return partes[0];
  return `${partes[0]}.${partes[partes.length - 1]}`;
}

async function resolverLoginUnico(
  conexao: PoolConnection,
  nome: string,
  usuarioIdIgnorar: number | null = null
): Promise<string> {
  const base = gerarLoginBase(nome).slice(0, 85);
  let candidato = base;
  let sufixo = 2;
  while (true) {
    const [existentes] = await conexao.query<RowDataPacket[]>(
      'SELECT id_usuario FROM usuario WHERE login = ? AND id_usuario <> ? LIMIT 1',
      [candidato, usuarioIdIgnorar ?? 0]
    );
    if (!existentes.length) return candidato;
    candidato = `${base}${sufixo}`;
    sufixo++;
  }
}

interface UsuarioPayloadValidado {
  nome: string;
  email: string;
  perfil: PerfilUsuario;
}

async function vincularProfissional(
  conexao: PoolConnection,
  req: Request,
  usuario: UsuarioPayloadValidado,
  id: number | null,
  profissionalAtual: number | null = null
) {
  if (usuario.perfil !== 'PROFISSIONAL') return null;
  const alvo: unknown = req.body?.profissional_id ?? profissionalAtual;
  const especialidade = sanitizarTexto(typeof req.body?.especialidade === 'string' ? req.body.especialidade : '').trim();
  if (especialidade) {
    await conexao.query('INSERT IGNORE INTO especialidade (nome, ativo) VALUES (?, 1)', [especialidade]);
  }
  if (alvo === null) {
    const [novo] = await conexao.query<ResultSetHeader>(
      'INSERT INTO profissional (nome, email, especialidade_principal, ativo) VALUES (?, ?, ?, 1)',
      [usuario.nome, usuario.email, especialidade || 'Especialista']
    );
    return novo.insertId;
  }
  if (!Number.isSafeInteger(alvo) || Number(alvo) < 1) throw new ErroOperacao(400, 'Profissional inválido.');
  const [profissionais] = await conexao.query<RowDataPacket[]>(
    'SELECT id_profissional FROM profissional WHERE id_profissional = ? FOR UPDATE',
    [alvo]
  );
  if (!profissionais.length) throw new ErroOperacao(404, 'Profissional não encontrado.');
  const [vinculos] = await conexao.query<RowDataPacket[]>(
    'SELECT id_usuario FROM usuario WHERE id_profissional = ? AND id_usuario <> ?',
    [alvo, id ?? 0]
  );
  if (vinculos.length) throw new ErroOperacao(409, 'Este profissional já possui usuário vinculado.');
  await conexao.query(
    'UPDATE profissional SET nome = ?, email = ?, especialidade_principal = COALESCE(?, especialidade_principal) WHERE id_profissional = ?',
    [usuario.nome, usuario.email, especialidade || null, alvo]
  );
  return Number(alvo);
}

async function lerUsuario(req: Request, novo: boolean): Promise<UsuarioPayloadValidado> {
  const nome = sanitizarTexto(req.body?.nome);
  const perfil = String(req.body?.perfil ?? (novo ? 'RECEPCAO' : '')).toUpperCase() as PerfilUsuario;

  if (typeof req.body?.senha === 'string' && req.body.senha.trim().length > 0) {
    throw new ErroOperacao(
      400,
      'A credencial de acesso não pode ser definida pela administração. Utilize o envio de convite ou redefinição por e-mail.'
    );
  }
  if (req.body?.usar_senha_padrao === true || req.body?.resetar_senha_padrao === true) {
    throw new ErroOperacao(
      400,
      'O uso de credencial temporária foi substituído pela confirmação segura via e-mail.'
    );
  }

  if (nome.length < 2 || nome.length > 150) {
    throw new ErroOperacao(400, 'Nome deve ter entre 2 e 150 caracteres.');
  }
  if (!perfis.includes(perfil)) {
    throw new ErroOperacao(400, 'Perfil inválido.');
  }

  const emailValidado = await validarEmailReal(req.body?.email);
  if (!emailValidado.valido || !emailValidado.email) {
    throw new ErroOperacao(400, emailValidado.motivo || 'E-mail inválido.');
  }

  return { nome, email: emailValidado.email, perfil };
}

function responderErro(res: Response, erro: unknown) {
  if (erro instanceof ErroOperacao) {
    res.status(erro.status).json({ sucesso: false, erro: erro.message });
  } else if (erro instanceof ErroEnvioEmail) {
    res.status(erro.rejeitadoPeloDestino ? 422 : 502).json({ sucesso: false, erro: erro.message });
  } else if ((erro as { code?: string })?.code === 'ER_DUP_ENTRY') {
    const msgSql = String((erro as { sqlMessage?: string; message?: string })?.sqlMessage || (erro as { message?: string })?.message || '').toLowerCase();
    const erroDup = msgSql.includes('profissional')
      ? 'Este profissional já está vinculado a outro usuário.'
      : msgSql.includes('login')
        ? 'Já existe um usuário com este login.'
        : 'Já existe um usuário com este e-mail.';
    res.status(409).json({ sucesso: false, erro: erroDup });
  } else {
    registrarErro('[Usuarios] Falha inesperada na operação com usuários:', erro);
    res.status(500).json({ sucesso: false, erro: 'Não foi possível concluir a operação com usuários.' });
  }
}

function lerId(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ErroOperacao(400, 'ID de usuário inválido.');
  return id;
}

async function editarComoAdmin<T>(req: Request, id: number | null, operacao: (conexao: PoolConnection) => Promise<T>) {
  const autor = req.usuario?.id;
  if (!autor) throw new ErroOperacao(401, 'Autenticação necessária.');
  return executarTransacao(async conexao => {
    // Bloquear autor e destino na mesma ordem impede que dois administradores removam o acesso um do outro.
    const ids = [...new Set(id === null ? [autor] : [autor, id])].sort((a, b) => a - b);
    for (const atual of ids) {
      const [rows] = await conexao.query<RowDataPacket[]>(
        'SELECT perfil, ativo, email_verificado FROM usuario WHERE id_usuario = ? FOR UPDATE',
        [atual]
      );
      if (atual === autor && (!rows[0]?.ativo || !rows[0]?.email_verificado || rows[0].perfil !== 'ADMIN')) {
        throw new ErroOperacao(403, 'A operação exige um administrador ativo.');
      }
      if (!rows.length) throw new ErroOperacao(404, 'Usuário não encontrado.');
    }
    return operacao(conexao);
  });
}

router.get('/', async (_req, res) => {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT u.id_usuario AS id, u.nome, u.login, u.email, u.email_verificado,
              DATE_FORMAT(u.email_verificado_em, '%Y-%m-%dT%H:%i:%sZ') AS email_verificado_em,
              u.perfil, u.ativo,
              u.precisa_trocar_senha AS primeiro_acesso,
              u.id_profissional AS profissional_id, p.nome AS profissional_nome,
              p.especialidade_principal AS profissional_especialidade, p.ativo AS profissional_ativo,
              DATE_FORMAT(u.criado_em, '%Y-%m-%dT%H:%i:%s') AS criado_em,
              DATE_FORMAT(t.expira_em, '%Y-%m-%dT%H:%i:%sZ') AS convite_expira_em,
              t.tipo AS convite_tipo
       FROM usuario u
       LEFT JOIN profissional p ON p.id_profissional = u.id_profissional
       LEFT JOIN token_acao_usuario t ON t.id_token = (
         SELECT t2.id_token
         FROM token_acao_usuario t2
         WHERE t2.id_usuario = u.id_usuario
           AND t2.tipo IN ('ATIVACAO_CONTA', 'CONFIRMACAO_EMAIL')
           AND t2.usado_em IS NULL
           AND t2.expira_em > UTC_TIMESTAMP()
         ORDER BY t2.id_token DESC
         LIMIT 1
       )
       ORDER BY u.nome ASC`
    );
    const dados = rows.map(row => {
      const emailVerificado = Boolean(row.email_verificado);
      const statusConvite: 'VERIFICADO' | 'PENDENTE' | 'EXPIRADO' = emailVerificado
        ? 'VERIFICADO'
        : row.convite_expira_em
          ? 'PENDENTE'
          : 'EXPIRADO';
      return {
        id: row.id,
        nome: row.nome,
        login: row.login || gerarLoginBase(String(row.nome || '')),
        email: row.email,
        email_verificado: emailVerificado,
        email_verificado_em: row.email_verificado_em || null,
        status_convite: statusConvite,
        convite_expira_em: row.convite_expira_em || null,
        perfil: row.perfil,
        ativo: row.ativo,
        primeiro_acesso: Boolean(row.primeiro_acesso),
        profissional_id: row.profissional_id,
        profissional_nome: row.profissional_nome,
        profissional_especialidade: row.profissional_especialidade,
        profissional_ativo: row.profissional_ativo,
        criado_em: row.criado_em,
      };
    });
    res.json({ sucesso: true, dados });
  } catch (erro) {
    responderErro(res, erro);
  }
});

router.post('/', async (req, res) => {
  try {
    const usuarioLido = await lerUsuario(req, true);
    const { nome, email, perfil } = usuarioLido;
    const ttlHoras = obterTtlConviteHoras();

    const criado = await editarComoAdmin(req, null, async conexao => {
      const profissional_id = await vincularProfissional(conexao, req, usuarioLido, null);
      const login = await resolverLoginUnico(conexao, nome, null);
      const [resultado] = await conexao.query<ResultSetHeader>(
        `INSERT INTO usuario
           (nome, login, email, email_verificado, email_verificado_em, senha_hash, precisa_trocar_senha, perfil, id_profissional, ativo)
         VALUES (?, ?, ?, 0, NULL, NULL, 0, ?, ?, 1)`,
        [nome, login, email, perfil, profissional_id]
      );
      const usuarioId = resultado.insertId;
      const gerado = await gerarTokenAcao(conexao, {
        usuarioId,
        tipo: 'ATIVACAO_CONTA',
        emailDestino: email,
        ttlMinutos: ttlHoras * 60,
        criadoPorId: req.usuario?.id ?? null,
      });
      return { id: usuarioId, profissional_id, login, convite: gerado.token };
    });

    let conviteEnviado = true;
    let avisoEnvio: string | undefined;
    try {
      await enviarConviteAtivacao({
        nome,
        login: criado.login,
        email,
        token: criado.convite,
        expiraEmHoras: ttlHoras,
      });
    } catch (erro) {
      conviteEnviado = false;
      avisoEnvio =
        erro instanceof ErroEnvioEmail
          ? erro.message
          : 'Não foi possível entregar o e-mail de convite agora. Use "Reenviar convite" na lista.';
    }

    void registrarAuditoriaSeguranca({
      evento: 'USUARIO_CRIADO',
      alvoTipo: 'usuario',
      alvoId: criado.id,
      detalhes: { perfil, convite_enviado: conviteEnviado },
      req,
    });
    res.status(201).json({
      sucesso: true,
      mensagem: conviteEnviado
        ? 'Usuário cadastrado! Um convite de ativação foi enviado ao e-mail informado.'
        : 'Usuário cadastrado, mas o envio do e-mail falhou. Confira o endereço ou clique em "Reenviar convite".',
      dados: {
        id: criado.id,
        profissional_id: criado.profissional_id,
        login: criado.login,
        nome,
        email,
        email_verificado: false,
        status_convite: 'PENDENTE',
        perfil,
        primeiro_acesso: false,
        ativo: 1,
        convite_enviado: conviteEnviado,
        ...(avisoEnvio ? { aviso_envio: avisoEnvio } : {}),
      },
    });
  } catch (erro) {
    responderErro(res, erro);
  }
});

router.put('/:id', async (req, res) => {
  try {
    const id = lerId(req);
    const usuarioLido = await lerUsuario(req, false);
    const { nome, email, perfil } = usuarioLido;
    if (req.usuario?.id === id && perfil !== 'ADMIN') {
      throw new ErroOperacao(409, 'Não é possível remover seu próprio perfil de administrador.');
    }

    const ttlHoras = obterTtlConviteHoras();
    const resultado = await editarComoAdmin(req, id, async conexao => {
      const [[anterior]] = await conexao.query<RowDataPacket[]>(
        'SELECT nome, login, email, email_verificado, senha_hash, perfil, id_profissional, precisa_trocar_senha, ativo FROM usuario WHERE id_usuario = ?',
        [id]
      );
      const emailMudou = String(anterior.email || '').trim().toLowerCase() !== email;
      if (req.usuario?.id === id && emailMudou) {
        const [[outrosAdmins]] = await conexao.query<RowDataPacket[]>(
          "SELECT COUNT(*) AS n FROM usuario WHERE perfil = 'ADMIN' AND ativo = 1 AND email_verificado = 1 AND id_usuario <> ?",
          [id]
        );
        if (Number(outrosAdmins?.n || 0) === 0) {
          throw new ErroOperacao(
            409,
            'Não é possível alterar o e-mail do único administrador ativo sem outro administrador verificado.'
          );
        }
      }

      const vinculo = await vincularProfissional(conexao, req, usuarioLido, id, anterior.id_profissional);
      const login =
        !anterior.login || anterior.nome !== nome ? await resolverLoginUnico(conexao, nome, id) : String(anterior.login);
      const rebaixouAdmin = anterior.perfil === 'ADMIN' && perfil !== 'ADMIN';
      const revogarSessao =
        emailMudou ||
        rebaixouAdmin ||
        (anterior.perfil === 'PROFISSIONAL' && (anterior.id_profissional === null || anterior.id_profissional !== vinculo));

      const novoEmailVerificado = emailMudou ? 0 : Number(anterior.email_verificado || 0);
      await conexao.query(
        `UPDATE usuario
         SET nome = ?,
             login = ?,
             email = ?,
             email_verificado = ?,
             email_verificado_em = CASE WHEN ? = 1 THEN NULL ELSE email_verificado_em END,
             perfil = ?,
             id_profissional = ?
         WHERE id_usuario = ?`,
        [nome, login, email, novoEmailVerificado, emailMudou ? 1 : 0, perfil, vinculo, id]
      );

      let novoConvite: { tipo: TipoTokenAcao; valor: string } | null = null;
      if (emailMudou) {
        await invalidarTokensUsuario(conexao, id);
        if (anterior.ativo) {
          const tipoAcao: TipoTokenAcao = anterior.senha_hash ? 'CONFIRMACAO_EMAIL' : 'ATIVACAO_CONTA';
          const gerado = await gerarTokenAcao(conexao, {
            usuarioId: id,
            tipo: tipoAcao,
            emailDestino: email,
            ttlMinutos: ttlHoras * 60,
            criadoPorId: req.usuario?.id ?? null,
          });
          novoConvite = { tipo: tipoAcao, valor: gerado.token };
        }
      }

      if (revogarSessao) {
        await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ?', [id]);
      }

      return {
        profissional_id: vinculo,
        login,
        email_verificado: Boolean(novoEmailVerificado),
        primeiro_acesso: Boolean(anterior.precisa_trocar_senha),
        revogou: revogarSessao,
        emailMudou,
        novoConvite,
      };
    });

    if (resultado.revogou) encerrarConexoesUsuario(id);

    let conviteEnviado: boolean | undefined;
    let avisoEnvio: string | undefined;
    if (resultado.novoConvite) {
      try {
        if (resultado.novoConvite.tipo === 'ATIVACAO_CONTA') {
          await enviarConviteAtivacao({
            nome,
            login: resultado.login,
            email,
            token: resultado.novoConvite.valor,
            expiraEmHoras: ttlHoras,
          });
        } else {
          await enviarConfirmacaoNovoEmail({
            nome,
            login: resultado.login,
            email,
            token: resultado.novoConvite.valor,
            expiraEmHoras: ttlHoras,
          });
        }
        conviteEnviado = true;
      } catch (erro) {
        conviteEnviado = false;
        avisoEnvio =
          erro instanceof ErroEnvioEmail
            ? erro.message
            : 'Não foi possível enviar o link para o novo e-mail agora. Use "Reenviar convite".';
      }
    }

    void registrarAuditoriaSeguranca({
      evento: 'USUARIO_EDITADO',
      alvoTipo: 'usuario',
      alvoId: id,
      detalhes: { perfil, email_mudou: resultado.emailMudou },
      req,
    });
    res.json({
      sucesso: true,
      mensagem: resultado.emailMudou
        ? conviteEnviado
          ? 'Usuário atualizado! Um link de confirmação foi enviado ao novo e-mail.'
          : 'Usuário atualizado, mas houve falha ao enviar a confirmação para o novo e-mail.'
        : 'Usuário atualizado com sucesso.',
      dados: {
        id,
        nome,
        email,
        email_verificado: resultado.email_verificado,
        status_convite: resultado.email_verificado ? 'VERIFICADO' : 'PENDENTE',
        perfil,
        profissional_id: resultado.profissional_id,
        login: resultado.login,
        primeiro_acesso: resultado.primeiro_acesso,
        ...(conviteEnviado !== undefined ? { convite_enviado: conviteEnviado } : {}),
        ...(avisoEnvio ? { aviso_envio: avisoEnvio } : {}),
      },
    });
  } catch (erro) {
    responderErro(res, erro);
  }
});

router.post('/:id/reenviar-convite', async (req, res) => {
  try {
    const id = lerId(req);
    verificarERegistrarCooldown(`convite:${id}`);
    const ttlHoras = obterTtlConviteHoras();

    const destino = await editarComoAdmin(req, id, async conexao => {
      const [[alvo]] = await conexao.query<RowDataPacket[]>(
        'SELECT nome, login, email, email_verificado, senha_hash, ativo FROM usuario WHERE id_usuario = ?',
        [id]
      );
      if (!alvo.ativo) {
        throw new ErroOperacao(409, 'Ative o usuário antes de reenviar o convite.');
      }
      if (alvo.email_verificado) {
        throw new ErroOperacao(409, 'Este usuário já confirmou o endereço de e-mail.');
      }
      const tipo: TipoTokenAcao = alvo.senha_hash ? 'CONFIRMACAO_EMAIL' : 'ATIVACAO_CONTA';
      const gerado = await gerarTokenAcao(conexao, {
        usuarioId: id,
        tipo,
        emailDestino: String(alvo.email),
        ttlMinutos: ttlHoras * 60,
        criadoPorId: req.usuario?.id ?? null,
      });
      return {
        nome: String(alvo.nome),
        login: alvo.login ? String(alvo.login) : gerarLoginBase(String(alvo.nome || '')),
        email: String(alvo.email),
        tipo,
        valor: gerado.token,
      };
    });

    if (destino.tipo === 'ATIVACAO_CONTA') {
      await enviarConviteAtivacao({
        nome: destino.nome,
        login: destino.login,
        email: destino.email,
        token: destino.valor,
        expiraEmHoras: ttlHoras,
      });
    } else {
      await enviarConfirmacaoNovoEmail({
        nome: destino.nome,
        login: destino.login,
        email: destino.email,
        token: destino.valor,
        expiraEmHoras: ttlHoras,
      });
    }

    res.json({
      sucesso: true,
      mensagem: 'Novo link de confirmação enviado ao e-mail do usuário.',
      dados: { id, email: destino.email, status_convite: 'PENDENTE' },
    });
  } catch (erro) {
    responderErro(res, erro);
  }
});

router.post('/:id/enviar-redefinicao', async (req, res) => {
  try {
    const id = lerId(req);
    verificarERegistrarCooldown(`reset:${id}`);
    const ttlMinutos = obterTtlResetMinutos();

    const destino = await editarComoAdmin(req, id, async conexao => {
      const [[alvo]] = await conexao.query<RowDataPacket[]>(
        'SELECT nome, login, email, email_verificado, ativo FROM usuario WHERE id_usuario = ?',
        [id]
      );
      if (!alvo.ativo) {
        throw new ErroOperacao(409, 'Ative o usuário antes de enviar uma redefinição de acesso.');
      }
      if (!alvo.email_verificado) {
        throw new ErroOperacao(
          409,
          'Este usuário ainda não confirmou o e-mail. Utilize a opção de reenviar convite.'
        );
      }

      const gerado = await gerarTokenAcao(conexao, {
        usuarioId: id,
        tipo: 'REDEFINICAO_SENHA',
        emailDestino: String(alvo.email),
        ttlMinutos,
        criadoPorId: req.usuario?.id ?? null,
      });
      await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ?', [id]);
      return {
        nome: String(alvo.nome),
        login: alvo.login ? String(alvo.login) : gerarLoginBase(String(alvo.nome || '')),
        email: String(alvo.email),
        valor: gerado.token,
      };
    });

    encerrarConexoesUsuario(id);
    await enviarLinkRedefinicaoSenha({
      nome: destino.nome,
      login: destino.login,
      email: destino.email,
      token: destino.valor,
      expiraEmMinutos: ttlMinutos,
      iniciadoPorAdmin: true,
    });

    void registrarAuditoriaSeguranca({
      evento: 'USUARIO_REDEFINICAO_ADMIN',
      alvoTipo: 'usuario',
      alvoId: id,
      req,
    });
    res.json({
      sucesso: true,
      mensagem: 'Sessões encerradas e link de redefinição enviado ao e-mail do usuário.',
      dados: { id, email: destino.email },
    });
  } catch (erro) {
    responderErro(res, erro);
  }
});

router.patch('/:id/status', async (req, res) => {
  try {
    const id = lerId(req);
    const ativo = req.body?.ativo;
    if (typeof ativo !== 'boolean') throw new ErroOperacao(400, 'O campo ativo deve ser booleano.');
    if (req.usuario?.id === id && !ativo) throw new ErroOperacao(409, 'Não é possível inativar o próprio usuário.');
    await editarComoAdmin(req, id, async conexao => {
      await conexao.query('UPDATE usuario SET ativo = ? WHERE id_usuario = ?', [ativo, id]);
      if (!ativo) {
        await conexao.query('DELETE FROM sessao_usuario WHERE id_usuario = ?', [id]);
        await invalidarTokensUsuario(conexao, id);
      }
    });
    if (!ativo) encerrarConexoesUsuario(id);
    void registrarAuditoriaSeguranca({
      evento: ativo ? 'USUARIO_ATIVADO' : 'USUARIO_INATIVADO',
      alvoTipo: 'usuario',
      alvoId: id,
      req,
    });
    res.json({ sucesso: true, mensagem: ativo ? 'Usuário ativado.' : 'Usuário inativado.', dados: { id, ativo } });
  } catch (erro) {
    responderErro(res, erro);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const id = lerId(req);
    if (req.usuario?.id === id) throw new ErroOperacao(409, 'Não é possível excluir o próprio usuário.');
    await editarComoAdmin(req, id, async conexao => {
      await conexao.query('DELETE FROM usuario WHERE id_usuario = ?', [id]);
    });
    encerrarConexoesUsuario(id);
    void registrarAuditoriaSeguranca({
      evento: 'USUARIO_EXCLUIDO',
      alvoTipo: 'usuario',
      alvoId: id,
      req,
    });
    res.json({ sucesso: true, mensagem: 'Usuário excluído.' });
  } catch (erro) {
    responderErro(res, erro);
  }
});

export default router;
