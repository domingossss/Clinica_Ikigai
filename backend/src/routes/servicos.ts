import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { Router, type Request, type Response } from 'express';
import pool, { ErroOperacao } from '../config/database.js';
import { sanitizarTexto, validarIdNumerico, registrarErro } from '../middleware/security.js';
import { extrairCodigoErroSql } from './validacaoAgenda.js';

const router = Router();

function responderErroServicos(res: Response, error: unknown, contexto: string, mensagemInterna: string) {
  if (error instanceof ErroOperacao) {
    return res.status(error.status).json({ sucesso: false, erro: error.message });
  }
  const codigo = extrairCodigoErroSql(error);
  if (codigo === 'ER_ROW_IS_REFERENCED_2') {
    return res.status(409).json({ sucesso: false, erro: 'Registro com vínculos ou histórico não pode ser excluído.' });
  }
  if (codigo === 'ER_DUP_ENTRY') {
    return res.status(409).json({ sucesso: false, erro: 'Já existe um cadastro com esses dados.' });
  }
  registrarErro(contexto, error);
  return res.status(500).json({ sucesso: false, erro: mensagemInterna });
}

router.get('/categorias', async (_req: Request, res: Response) => {
  try {
    const [rows] = await pool.query<RowDataPacket[]>('SELECT id_especialidade AS id, nome FROM especialidade ORDER BY nome');
    return res.status(200).json({ sucesso: true, dados: rows });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao buscar categorias:', 'Erro interno ao buscar categorias.');
  }
});

// ============================================================================
// ENDPOINT: POST /api/categorias (Criar uma nova categoria)
// ============================================================================
router.post('/categorias', async (req: Request, res: Response) => {
  try {
    const { nome } = req.body;
    if (!nome || !nome.trim()) {
      return res.status(400).json({ sucesso: false, erro: 'Nome da categoria é obrigatório.' });
    }

    const nomeSanitizado = sanitizarTexto(nome);
    if (!nomeSanitizado) {
      return res.status(400).json({ sucesso: false, erro: 'Nome da categoria contém caracteres inválidos.' });
    }

    const [result] = await pool.query<ResultSetHeader>('INSERT INTO especialidade (nome) VALUES (?)', [nomeSanitizado]);
    return res.status(201).json({
      sucesso: true,
      mensagem: 'Categoria criada com sucesso!',
      dados: { id: result.insertId, nome: nomeSanitizado }
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao criar categoria:', 'Erro interno ao criar categoria.');
  }
});

// ============================================================================
// ENDPOINT: PUT /api/categorias/:id (Atualizar o nome de uma categoria)
// ============================================================================
router.put('/categorias/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { nome } = req.body;

    if (!nome || !nome.trim()) {
      return res.status(400).json({ sucesso: false, erro: 'Nome da categoria é obrigatório.' });
    }

    const nomeSanitizado = sanitizarTexto(nome);
    if (!nomeSanitizado) {
      return res.status(400).json({ sucesso: false, erro: 'Nome da categoria contém caracteres inválidos.' });
    }

    const [existente] = await pool.query<RowDataPacket[]>('SELECT id_especialidade AS id FROM especialidade WHERE id_especialidade = ?', [id]);
    if (existente.length === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Categoria não encontrada.' });
    }

    await pool.query('UPDATE especialidade SET nome = ? WHERE id_especialidade = ?', [nomeSanitizado, id]);

    return res.status(200).json({
      sucesso: true,
      mensagem: 'Categoria atualizada com sucesso!',
      dados: { id: Number(id), nome: nomeSanitizado }
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao atualizar categoria:', 'Erro interno ao atualizar categoria.');
  }
});

// ============================================================================
// ENDPOINT: DELETE /api/categorias/:id (Excluir uma categoria e serviços vinculados)
// ============================================================================
router.delete('/categorias/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const [existente] = await pool.query<RowDataPacket[]>('SELECT id_especialidade AS id, nome FROM especialidade WHERE id_especialidade = ?', [id]);
    if (existente.length === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Categoria não encontrada.' });
    }

    await pool.query('DELETE FROM especialidade WHERE id_especialidade = ?', [id]);

    return res.status(200).json({
      sucesso: true,
      mensagem: 'Categoria excluída com sucesso!'
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao excluir categoria:', 'Erro interno ao excluir categoria.');
  }
});

// ============================================================================
// ENDPOINT: GET /api/servicos (Listar todos os serviços - suporta filtro de ativos - IK-95)
// ============================================================================
router.get('/servicos', async (req: Request, res: Response) => {
  try {
    const { apenas_ativos, ativos, profissional_id } = req.query;
    const params: (string | number)[] = [];
    const filtrarPorProfissional = profissional_id !== undefined && profissional_id !== '';
    let sql = filtrarPorProfissional
      ? `
        SELECT s.id_procedimento AS id, s.nome,
               COALESCE(pp.preco_profissional, s.preco) AS preco,
               COALESCE(pp.duracao_minutos_profissional, s.duracao_minutos) AS duracao_minutos,
               CASE WHEN COALESCE(s.ativo, 1) = 1 AND COALESCE(pp.ativo_profissional, 1) = 1 THEN 1 ELSE 0 END AS ativo,
               c.id_especialidade AS categoria_id, c.nome AS categoria_nome
        FROM procedimento s
        JOIN especialidade c ON s.id_especialidade = c.id_especialidade
      `
      : `
        SELECT s.id_procedimento AS id, s.nome, s.preco, s.duracao_minutos, COALESCE(s.ativo, 1) AS ativo, c.id_especialidade AS categoria_id, c.nome AS categoria_nome
        FROM procedimento s
        JOIN especialidade c ON s.id_especialidade = c.id_especialidade
      `;

    if (filtrarPorProfissional) {
      const profId = Number(profissional_id);
      if (!Number.isSafeInteger(profId) || profId <= 0) {
        return res.status(400).json({ sucesso: false, erro: 'Identificador de profissional inválido.' });
      }
      if (req.usuario?.perfil === 'PROFISSIONAL' && Number(req.usuario.profissional_id) !== profId) {
        return res.status(403).json({ sucesso: false, erro: 'Acesso restrito aos procedimentos do próprio profissional.' });
      }
      sql += ' INNER JOIN profissional_procedimento pp ON pp.id_procedimento = s.id_procedimento AND pp.id_profissional = ? ';
      params.push(profId);
    }

    if (apenas_ativos === 'true' || ativos === '1') {
      sql += filtrarPorProfissional
        ? ' WHERE (s.ativo = 1 OR s.ativo IS NULL) AND COALESCE(pp.ativo_profissional, 1) = 1'
        : ' WHERE (s.ativo = 1 OR s.ativo IS NULL)';
    }

    sql += ' ORDER BY s.nome';

    const [rows] = await pool.query<RowDataPacket[]>(sql, params);
    return res.status(200).json({ sucesso: true, dados: rows });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao buscar serviços:', 'Erro interno ao buscar serviços.');
  }
});

// ============================================================================
// ENDPOINT: POST /api/servicos (Criar um novo serviço)
// ============================================================================
router.post('/servicos', async (req: Request, res: Response) => {
  try {
    const { categoria_id, nome, preco, duracao_minutos } = req.body;

    if (!categoria_id || !nome || !nome.trim() || !duracao_minutos) {
      return res.status(400).json({
        sucesso: false,
        erro: 'Dados incompletos. Informe a categoria, o nome do serviço e a duração.'
      });
    }

    const nomeSanitizado = sanitizarTexto(nome);

    const duracaoVal = Number(duracao_minutos);
    if (!Number.isSafeInteger(duracaoVal) || duracaoVal <= 0 || duracaoVal > 1440 || duracaoVal % 5 !== 0) {
      return res.status(400).json({
        sucesso: false,
        erro: 'A duração do serviço deve ser um número inteiro positivo válido (múltiplo de 5 minutos).'
      });
    }

    const precoVal = preco !== undefined ? Number(preco) : 0;
    if (!Number.isFinite(precoVal) || precoVal < 0 || precoVal > 99999999.99) {
      return res.status(400).json({
        sucesso: false,
        erro: 'O preço do serviço deve ser um número positivo válido.'
      });
    }

    const [categorias] = await pool.query<RowDataPacket[]>('SELECT id_especialidade AS id FROM especialidade WHERE id_especialidade = ?', [categoria_id]);
    if (categorias.length === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Categoria nao encontrada.' });
    }

    const [result] = await pool.query<ResultSetHeader>(
      'INSERT INTO procedimento (id_especialidade, nome, preco, duracao_minutos) VALUES (?, ?, ?, ?)',
      [categoria_id, nomeSanitizado, precoVal, duracaoVal]
    );

    return res.status(201).json({
      sucesso: true,
      mensagem: 'Serviço criado com sucesso!',
      dados: {
        id: result.insertId,
        categoria_id,
        nome: nomeSanitizado,
        preco: precoVal,
        duracao_minutos: duracaoVal
      }
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao criar serviço:', 'Erro interno ao criar serviço.');
  }
});

// ============================================================================
// ENDPOINT: PUT /api/servicos/:id (Editar um serviço existente)
// ============================================================================
router.put('/servicos/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (!validarIdNumerico(id)) {
      return res.status(400).json({ sucesso: false, erro: 'ID do servico invalido.' });
    }

    const { categoria_id, nome, preco, duracao_minutos } = req.body;

    if (!categoria_id || !nome || !nome.trim() || !duracao_minutos) {
      return res.status(400).json({
        sucesso: false,
        erro: 'Dados incompletos. Informe a categoria, o nome do serviço e a duração.'
      });
    }

    const nomeSanitizado = sanitizarTexto(nome);

    const duracaoVal = Number(duracao_minutos);
    if (!Number.isSafeInteger(duracaoVal) || duracaoVal <= 0 || duracaoVal > 1440 || duracaoVal % 5 !== 0) {
      return res.status(400).json({
        sucesso: false,
        erro: 'A duração do serviço deve ser um número inteiro positivo válido (múltiplo de 5 minutos).'
      });
    }

    const precoVal = preco !== undefined ? Number(preco) : 0;
    if (!Number.isFinite(precoVal) || precoVal < 0 || precoVal > 99999999.99) {
      return res.status(400).json({
        sucesso: false,
        erro: 'O preço do serviço deve ser um número positivo válido.'
      });
    }

    const [servicos] = await pool.query<RowDataPacket[]>('SELECT id_procedimento AS id FROM procedimento WHERE id_procedimento = ?', [id]);
    if (servicos.length === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Servico nao encontrado.' });
    }

    const [categorias] = await pool.query<RowDataPacket[]>('SELECT id_especialidade AS id FROM especialidade WHERE id_especialidade = ?', [categoria_id]);
    if (categorias.length === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Categoria nao encontrada.' });
    }

    await pool.query(
      'UPDATE procedimento SET id_especialidade = ?, nome = ?, preco = ?, duracao_minutos = ? WHERE id_procedimento = ?',
      [categoria_id, nomeSanitizado, precoVal, duracaoVal, id]
    );

    return res.status(200).json({
      sucesso: true,
      mensagem: 'Serviço atualizado com sucesso!',
      dados: {
        id: parseInt(id, 10),
        categoria_id,
        nome: nomeSanitizado,
        preco: precoVal,
        duracao_minutos: duracaoVal
      }
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao atualizar serviço:', 'Erro interno ao atualizar serviço.');
  }
});

// ============================================================================
// ENDPOINT: PATCH & PUT /api/servicos/:id/status (Inativar ou reativar procedimento - IK-95)
// ============================================================================
const handleStatusServico = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!validarIdNumerico(id)) {
      return res.status(400).json({ sucesso: false, erro: 'ID do serviço inválido.' });
    }

    const { ativo } = req.body;
    const novoStatus = (ativo === 1 || ativo === true) ? 1 : 0;

    const [result] = await pool.query<ResultSetHeader>(
      'UPDATE procedimento SET ativo = ? WHERE id_procedimento = ?',
      [novoStatus, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Procedimento não encontrado.' });
    }

    return res.status(200).json({
      sucesso: true,
      mensagem: novoStatus === 1
        ? 'Procedimento reativado com sucesso!'
        : 'Procedimento inativado com sucesso! Não serão permitidos novos agendamentos e o histórico foi preservado.',
      dados: {
        id: Number(id),
        ativo: novoStatus
      }
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao atualizar status do serviço:', 'Erro interno ao atualizar status do serviço.');
  }
};
router.patch('/servicos/:id/status', handleStatusServico);
router.put('/servicos/:id/status', handleStatusServico);

// ============================================================================
// ENDPOINT: DELETE /api/servicos/:id (Inativar procedimento sem perder histórico - IK-95)
// ============================================================================
router.delete('/servicos/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (!validarIdNumerico(id)) {
      return res.status(400).json({ sucesso: false, erro: 'ID do serviço inválido.' });
    }

    const [servicos] = await pool.query<RowDataPacket[]>('SELECT id_procedimento AS id, nome, ativo FROM procedimento WHERE id_procedimento = ?', [id]);
    if (servicos.length === 0) {
      return res.status(404).json({ sucesso: false, erro: 'Serviço não encontrado.' });
    }

    await pool.query('UPDATE procedimento SET ativo = 0 WHERE id_procedimento = ?', [id]);

    return res.status(200).json({
      sucesso: true,
      mensagem: 'Procedimento inativado com sucesso! Todos os registros e históricos antigos foram preservados, e ele não será mais oferecido para novos agendamentos.',
      dados: {
        id: Number(id),
        ativo: 0
      }
    });
  } catch (error: unknown) {
    return responderErroServicos(res, error, 'Erro ao inativar serviço:', 'Erro interno ao inativar serviço.');
  }
});

export default router;
