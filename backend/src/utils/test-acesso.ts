import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AddressInfo } from 'node:net';
import type { RowDataPacket } from 'mysql2';
import pool from '../config/database.js';
import { identificarSessao, validarConfiguracaoSessao } from '../middleware/auth.js';
import { resolverJanelasAgenda, validarPeriodoAgenda } from './validation.js';
import { janelaLembrete } from '../services/comunicacoes.js';
import { validarEmailReal, validarSintaxeEmail, limparCacheDnsEmail } from '../services/validacaoEmail.js';
import { validarForcaSenha } from '../services/validacaoSenha.js';
import {
  definirTransportadorSmtpTeste,
  limparEmailsMemoria,
  obterEmailsEnviadosMemoria,
  validarConfiguracaoEmail,
} from '../services/emailService.js';
import { limparContadoresLoginTeste } from '../routes/auth.js';
import { limparTokensExpirados } from '../services/tokensUsuario.js';
import {
  criptografarBackupBuffer,
  descriptografarBackupBuffer,
  executarBackup,
  validarParametrosBackup,
} from '../scripts/backup.js';

const executar = promisify(execFile);

export async function testarAcesso(verificar: (ok: boolean, descricao: string) => void) {
  const [bancos] = await pool.query<RowDataPacket[]>('SELECT DATABASE() AS nome');
  if (!/^ikigai_verificacao_\d+$/.test(bancos[0].nome)) throw new Error('A suíte de acesso exige um banco descartável.');
  const envOriginal = { ...process.env };
  process.env.NODE_ENV = 'test';
  process.env.TRUST_PROXY_LOOPBACK = 'true';
  process.env.SESSION_SECRET = randomBytes(48).toString('hex');
  process.env.EMAIL_PROVEDOR = 'memoria';
  process.env.EMAIL_VALIDACAO_DNS = 'false';
  process.env.EMAIL_COOLDOWN_SEGUNDOS = '0';
  process.env.APP_PUBLIC_URL = 'http://localhost:5173';
  limparEmailsMemoria();
  limparCacheDnsEmail();
  const { app } = await import('../server.js');
  const servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  const origem = 'http://127.0.0.1:' + (servidor.address() as AddressInfo).port;

  async function chamar(rota: string, metodo = 'GET', dados?: unknown, cookie?: string, https = false, origemInvalida = false) {
    const headers: Record<string, string> = {};
    if (dados !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (https) {
      headers['X-Forwarded-Proto'] = 'https';
      if (!origemInvalida) headers.Origin = origem.replace(/^http:/, 'https:');
    }
    if (origemInvalida) headers.Origin = 'http://site-malicioso.test';
    const resposta = await fetch(origem + '/api' + rota, {
      method: metodo, headers, body: dados === undefined ? undefined : JSON.stringify(dados),
    });
    const setCookie = resposta.headers.get('set-cookie') ?? '';
    return { status: resposta.status, json: await resposta.json() as Record<string, any>, setCookie, cookie: setCookie.split(';')[0] };
  }
  const senha = `Ik#${randomBytes(12).toString('hex')}A9!`;
  const dadosAdmin = { email: 'gestor@example.test', senha };
  const provisionar = (email: string, password: string) => executar(process.execPath,
    [fileURLToPath(new URL('../scripts/provisionar-admin.js', import.meta.url))],
    { env: { ...process.env, ADMIN_INITIAL_EMAIL: email, ADMIN_INITIAL_PASSWORD: password } });
  const migrar = () => executar(process.execPath, [fileURLToPath(new URL('../scripts/migrate.js', import.meta.url))]);
  const criar = (nome: string, email: string, perfil = 'RECEPCAO') => ({ nome, email, perfil });
  const ultimoEmailPara = (email: string, tipo?: 'ATIVACAO_CONTA' | 'REDEFINICAO_SENHA' | 'CONFIRMACAO_EMAIL') => {
    const alvo = email.trim().toLowerCase();
    const lista = obterEmailsEnviadosMemoria().filter(
      item => item.para.toLowerCase() === alvo && (!tipo || item.tipo === tipo)
    );
    return lista[lista.length - 1];
  };
  const ativarConvite = async (email: string, senhaDefinida = senha) => {
    const convite = ultimoEmailPara(email, 'ATIVACAO_CONTA');
    if (!convite) throw new Error('Convite não encontrado em memória para ' + email);
    return chamar('/auth/ativar-conta', 'POST', {
      token: convite.token,
      nova_senha: senhaDefinida,
      confirmar_senha: senhaDefinida,
    });
  };
  const semSegredo = (dados: unknown) => !/senha|token/i.test(JSON.stringify(dados));
  try {
    verificar((await chamar('/health')).status === 200, 'Health público no Express completo.');
    verificar((await chamar('/usuarios')).status === 401, 'Rota protegida exige sessão.');
    const [contas] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM usuario');
    verificar(contas[0].n === 0, 'Instalação nova inicia sem credencial padrão.');
    const semConfig = await provisionar('', '').then(() => false, () => true);
    verificar(semConfig, 'Provisionamento recusa credenciais ausentes.');

    // Reproduz a estrutura da versão anterior ao módulo de acesso, no banco exclusivo da suíte.
    await pool.query('DROP TABLE IF EXISTS prontuario_consulta_historico');
    await pool.query('DROP TABLE IF EXISTS prontuario_consulta');
    await pool.query('DROP TABLE IF EXISTS auditoria_seguranca');
    await pool.query('DROP TABLE IF EXISTS token_acao_usuario');
    await pool.query('DROP TABLE sessao_usuario');
    await pool.query('DROP TABLE usuario');
    const [pacientesAntes] = await pool.query<RowDataPacket[]>('SELECT id_paciente FROM paciente ORDER BY id_paciente');
    await migrar();
    await provisionar(dadosAdmin.email, senha);
    await migrar();
    const [pacientesDepois] = await pool.query<RowDataPacket[]>('SELECT id_paciente FROM paciente ORDER BY id_paciente');
    verificar(pacientesAntes.length > 0 && JSON.stringify(pacientesAntes) === JSON.stringify(pacientesDepois),
      'Migração e reaplicação preservam registros legados e permitem provisionar administrador.');
    verificar(await provisionar('segundo@example.test', senha).then(() => false, () => true),
      'Provisionamento recusa um segundo administrador.');

    const admin = await chamar('/auth/login', 'POST', dadosAdmin);
    verificar(admin.status === 200 && !!admin.cookie && semSegredo(admin.json), 'Administrador provisionado entra sem expor senha ou token no JSON.');
    verificar(/HttpOnly/i.test(admin.setCookie) && /SameSite=Lax/i.test(admin.setCookie) && /Max-Age=43200/i.test(admin.setCookie),
      'Cookie HttpOnly possui prazo de 12 horas e SameSite=Lax.');
    const cookie = admin.cookie;
    const adminId = admin.json.dados.usuario.id;
    const profissionaisAgrupados = await chamar('/profissionais?incluir=procedimentos', 'GET', undefined, cookie);
    const listaAgrupada = profissionaisAgrupados.json.dados as { id: number; procedimento_ids: number[] }[];
    const vinculoIndividual = await chamar(`/profissionais/${listaAgrupada[0].id}/procedimentos`, 'GET', undefined, cookie);
    verificar(profissionaisAgrupados.status === 200 && listaAgrupada.every(p => Array.isArray(p.procedimento_ids)) &&
      [...listaAgrupada[0].procedimento_ids].sort().join() === [...vinculoIndividual.json.procedimento_ids].sort().join(),
      'Listagem administrativa em lote preserva os vínculos individuais dos profissionais.');
    verificar((await chamar('/dashboard/especialidades', 'GET', undefined, cookie)).status === 200, 'ADMIN acessa os indicadores.');
    verificar((await chamar('/sem-regra', 'GET', undefined, cookie)).status === 403, 'Recurso sem política tem acesso negado inclusive para ADMIN.');
    verificar((await chamar('/auth/me', 'GET', undefined, cookie)).json.dados.id === adminId, 'Sessão identifica o administrador.');
    const inexistente = await chamar('/auth/login', 'POST', { ...dadosAdmin, email: 'ausente@example.test' });
    const incorreta = await chamar('/auth/login', 'POST', { ...dadosAdmin, senha: senha + 'x' });
    verificar(inexistente.status === 401 && incorreta.status === 401 && JSON.stringify(inexistente.json) === JSON.stringify(incorreta.json),
      'E-mail desconhecido e senha incorreta produzem a mesma resposta.');

    const recepcao = criar('Recepção Fictícia', 'recepcao@example.test');
    const duas = await Promise.all([chamar('/usuarios', 'POST', recepcao, cookie),
      chamar('/usuarios', 'POST', { ...recepcao, email: ' RECEPCAO@example.test ' }, cookie)]);
    verificar(duas.map(res => res.status).sort().join() === '201,409', 'Cadastro concorrente normaliza o e-mail e retorna conflito.');
    const nova = duas.find(res => res.status === 201)!;
    const id = nova.json.dados.id;
    const rota = '/usuarios/' + id;
    const lista = await chamar('/usuarios', 'GET', undefined, cookie);
    verificar(lista.json.dados.some((u: { id: number }) => u.id === id) && semSegredo(lista.json) && semSegredo(nova.json),
      'Listagem e cadastro retornam os dados públicos para pesquisa.');
    const ativacaoRecepcao = await ativarConvite(recepcao.email);
    verificar(ativacaoRecepcao.status === 200 && !!ativacaoRecepcao.cookie, 'Convite por e-mail ativa a conta da recepção.');
    const login = () => chamar('/auth/login', 'POST', { email: recepcao.email, senha });
    const usuario = await login();
    verificar((await chamar('/pacientes', 'GET', undefined, usuario.cookie)).status === 200 &&
      (await chamar('/dashboard/especialidades', 'GET', undefined, usuario.cookie)).status === 200 &&
      (await chamar('/servicos', 'POST', {}, usuario.cookie)).status === 403, 'RECEPCAO consulta pacientes e indicadores, mas não cadastra serviços.');
    verificar((await chamar('/usuarios', 'GET', undefined, usuario.cookie)).status === 403, 'Recepção tem a gestão de usuários negada.');
    const pacienteRapido = await chamar('/pacientes/rapido', 'POST', {
      nome_completo: 'Paciente fictício da recepção', whatsapp: '11987654321',
    }, usuario.cookie);
    verificar(pacienteRapido.status === 201 && !!pacienteRapido.json.dados?.id &&
      pacienteRapido.json.dados.whatsapp === '11987654321',
      'RECEPCAO cadastra paciente pelo formulário rápido sem CPF.');
    verificar((await chamar('/pacientes/' + pacienteRapido.json.dados.id, 'PUT', {
      versao: 0, historico_clinico: 'Alteração clínica fictícia',
    }, usuario.cookie)).status === 403, 'Recepção não pode sobrescrever a evolução clínica.');
    for (const dados of [{}, { ativo: 'false' }, { ativo: null }, { ativo: 0 }]) {
      verificar((await chamar(rota + '/status', 'PATCH', dados, cookie)).status === 400, 'PATCH rejeita ' + JSON.stringify(dados));
    }
    verificar((await chamar('/auth/me', 'GET', undefined, usuario.cookie)).status === 200, 'PATCH inválido preserva conta e sessão.');
    verificar((await chamar(rota, 'PUT', { ...recepcao, email: dadosAdmin.email }, cookie)).status === 409, 'Edição rejeita e-mail duplicado.');
    const edicao = await chamar(rota, 'PUT', { ...recepcao, senha: '', nome: 'Nome atualizado', perfil: 'PROFISSIONAL' }, cookie);
    verificar(edicao.status === 200 && edicao.json.dados.profissional_id > 0 && semSegredo(edicao.json) && (await chamar('/auth/me', 'GET', undefined, usuario.cookie)).json.dados.perfil === 'PROFISSIONAL',
      'Nome e perfil são editados e a sessão reflete o perfil na próxima chamada.');
    const outro = criar('Segundo profissional fictício', 'profissional-2@example.test', 'PROFISSIONAL');
    const outroCadastro = await chamar('/usuarios', 'POST', outro, cookie);
    await ativarConvite(outro.email);
    const outraSessao = await chamar('/auth/login', 'POST', { email: outro.email, senha });
    const profissionalId = edicao.json.dados.profissional_id;
    const outroProfissionalId = outroCadastro.json.dados.profissional_id;
    verificar(outroCadastro.status === 201 && outraSessao.status === 200 && outroProfissionalId !== profissionalId,
      'Profissionais têm sessões e vínculos de agenda independentes.');
    verificar((await chamar('/usuarios', 'POST', {
      ...outro, email: 'vinculo-duplicado@example.test', profissional_id: outroProfissionalId,
    }, cookie)).status === 409, 'IK-98: o cadastro rejeita vínculo de agenda duplicado.');

    verificar((await chamar('/agendamentos/dia?data=2026-11-23', 'GET', undefined, usuario.cookie)).status === 200 &&
      (await chamar('/pacientes', 'GET', undefined, usuario.cookie)).status === 200 &&
      (await chamar('/dashboard/especialidades', 'GET', undefined, usuario.cookie)).status === 403,
      'Profissional consulta agenda e pacientes e tem os indicadores restritos.');
    const rotasAdministrativas = ['/servicos', '/categorias', '/profissionais', '/excecoes'];
    const alteracoesGlobais = await Promise.all(rotasAdministrativas.map(caminho => chamar(caminho, 'POST', {}, usuario.cookie)));
    verificar(alteracoesGlobais.every(resp => resp.status === 403), 'IK-99 CA01: somente administrador pode alterar configurações globais.');

    const pacienteRota = '/pacientes/' + pacienteRapido.json.dados.id;
    const pacienteId = pacienteRapido.json.dados.id;
    const buscaAgenda = await chamar('/agenda/pacientes?busca=Paciente%20fict%C3%ADcio%20da%20recep%C3%A7%C3%A3o&agenda=true', 'GET', undefined, usuario.cookie);
    verificar(buscaAgenda.json.dados?.some((p: { id: string; nome: string }) => p.id === pacienteId && Object.keys(p).length === 2) &&
      (await chamar(pacienteRota, 'GET', undefined, usuario.cookie)).status === 404,
      'Reserva excepcional encontra nome e identificador sem liberar prontuário antes do vínculo.');
    await pool.query(`INSERT INTO agendamento (paciente_uuid,id_profissional,id_procedimento,data,horario_inicio,horario_fim,status)
      VALUES (?, ?, 1, '2040-03-01', '16:00:00', '17:00:00', 'Realizado'),
             (?, ?, 1, '2040-03-02', '16:00:00', '17:00:00', 'Cancelado')`,
      [pacienteId, profissionalId, pacienteId, outroProfissionalId]);
    const listaOutro = await chamar('/pacientes?busca=Paciente%20fict%C3%ADcio%20da%20recep%C3%A7%C3%A3o', 'GET', undefined, outraSessao.cookie);
    const listaPropria = await chamar('/pacientes?busca=Paciente%20fict%C3%ADcio%20da%20recep%C3%A7%C3%A3o', 'GET', undefined, usuario.cookie);
    const historicoProprio = await chamar(pacienteRota + '/historico', 'GET', undefined, usuario.cookie);
    verificar(listaOutro.json.total === 0 && listaPropria.json.total === 1 && historicoProprio.json.dados?.total === 1 &&
      (await chamar(pacienteRota, 'GET', undefined, outraSessao.cookie)).status === 404 &&
      (await chamar(pacienteRota + '/historico', 'GET', undefined, outraSessao.cookie)).status === 404 &&
      (await chamar(pacienteRota, 'PUT', { versao: 0, observacoes: 'Teste de isolamento' }, outraSessao.cookie)).status === 404,
      'Só o profissional com atendimento elegível consulta ou grava prontuário e seu histórico traz apenas seus atendimentos.');
    const antes = await chamar(pacienteRota, 'GET', undefined, usuario.cookie);
    const evolucao = { etapa_tratamento: 'Retorno', historico_clinico: 'Histórico fictício', observacoes: 'Observação fictícia' };
    const alterado = await chamar(pacienteRota, 'PUT', {
      ...evolucao, versao: antes.json.dados.versao, nome_completo: 'Outro nome', cpf: '00000000000',
      telefone: '11900000000', whatsapp: '11800000000', endereco: 'Outro endereço',
    }, usuario.cookie);
    const depois = await chamar(pacienteRota, 'GET', undefined, cookie);
    verificar(alterado.status === 200 && Object.entries(evolucao).every(([campo, valor]) => alterado.json.dados[campo] === valor) &&
      depois.json.dados.etapa_tratamento === evolucao.etapa_tratamento &&
      ['nome_completo', 'cpf', 'telefone', 'whatsapp', 'endereco'].every(campo => depois.json.dados[campo] === antes.json.dados[campo]),
      'IK-99 CA02: a evolução clínica é salva e os dados cadastrais permanecem intactos.');
    const [versoesClinicas] = await pool.query<RowDataPacket[]>(`SELECT autor_id, anterior, posterior FROM paciente_evolucao
      WHERE paciente_uuid = ? AND versao = 1`, [pacienteId]);
    verificar(Number(versoesClinicas[0]?.autor_id) === Number(edicao.json.dados.id) &&
      versoesClinicas[0]?.anterior.historico_clinico === null &&
      versoesClinicas[0]?.posterior.historico_clinico === evolucao.historico_clinico,
      'Evolução clínica guarda autoria e versões anterior e posterior.');
    verificar((await chamar(pacienteRota, 'DELETE', undefined, usuario.cookie)).status === 403,
      'IK-99 CA02: profissional não pode excluir paciente.');

    const jornada = `/profissionais/${profissionalId}/jornada`;
    const outraJornada = `/profissionais/${outroProfissionalId}/jornada`;
    const dia = { dia_semana: 1, ativo: true, horario_inicio: '09:00', horario_fim: '17:00', intervalo_inicio: '12:30', intervalo_fim: '13:30' };
    const gravarJornada = await chamar(jornada, 'PUT', { dias: [dia] }, usuario.cookie);
    const lerJornada = await chamar(jornada, 'GET', undefined, usuario.cookie);
    verificar(gravarJornada.status === 200 && lerJornada.status === 200 &&
      lerJornada.json.dados[1].horario_inicio === dia.horario_inicio && lerJornada.json.dados[1].intervalo_inicio === dia.intervalo_inicio,
      'IK-99 CA03: profissional salva e consulta expediente e intervalo próprios.');
    verificar((await chamar(outraJornada, 'GET', undefined, usuario.cookie)).status === 403 &&
      (await chamar(outraJornada, 'PUT', { dias: [dia] }, usuario.cookie)).status === 403 &&
      (await chamar(jornada, 'GET', undefined, outraSessao.cookie)).status === 403 &&
      (await chamar(outraJornada, 'GET', undefined, cookie)).status === 200,
      'IK-99 CA03: profissionais não consultam ou alteram jornada de terceiros e administrador mantém acesso.');

    const horario = { data: '2040-03-01', horario_inicio: '15:00', horario_fim: '15:30' };
    const bloqueio = await chamar('/bloqueios', 'POST', { ...horario, profissional_id: profissionalId }, usuario.cookie);
    const bloqueioRota = '/bloqueios/' + bloqueio.json.dados?.id;
    verificar(bloqueio.status === 201 &&
      (await chamar('/bloqueios', 'POST', { ...horario, profissional_id: outroProfissionalId }, usuario.cookie)).status === 403 &&
      (await chamar(bloqueioRota, 'DELETE', undefined, outraSessao.cookie)).status === 403 &&
      (await chamar(bloqueioRota, 'DELETE', undefined, usuario.cookie)).status === 200,
      'IK-99 CA03: profissionais só criam e removem bloqueios nas próprias agendas.');

    await pool.query('DELETE FROM agendamento WHERE paciente_uuid = ?', [pacienteId]);
    const outroUsuarioRota = '/usuarios/' + outroCadastro.json.dados.id;
    verificar((await chamar('/profissionais/' + outroProfissionalId, 'DELETE', undefined, cookie)).status === 200,
      'Exclusão do cadastro na grade preserva a conta profissional para reassociação administrativa.');
    const semVinculo = await chamar('/auth/login', 'POST', { email: outro.email, senha });
    verificar(semVinculo.status === 401 && JSON.stringify(semVinculo.json) === JSON.stringify(incorreta.json) &&
      (await chamar('/auth/me', 'GET', undefined, outraSessao.cookie)).status === 401 &&
      (await chamar('/pacientes', 'GET', undefined, outraSessao.cookie)).status === 401,
      'IK-98: conta profissional sem vínculo perde acesso por login e por sessão existente.');
    const reassociado = await chamar(outroUsuarioRota, 'PUT', { ...outro, senha: '' }, cookie);
    verificar(reassociado.status === 200 && reassociado.json.dados.profissional_id > 0 &&
      (await chamar('/auth/me', 'GET', undefined, outraSessao.cookie)).status === 401 &&
      (await chamar('/auth/login', 'POST', { email: outro.email, senha })).status === 200,
      'IK-98: novo vínculo permite novo login e exige descartar a sessão anterior.');
    verificar((await chamar(rota + '/status', 'PATCH', { ativo: false }, cookie)).status === 200, 'Administrador desativa a conta.');
    const inativo = await login();
    verificar(inativo.status === 401 && JSON.stringify(inativo.json) === JSON.stringify(incorreta.json), 'Conta inativa recebe o mesmo erro de login.');
    verificar((await chamar('/auth/me', 'GET', undefined, usuario.cookie)).status === 401, 'Desativação invalida a sessão existente.');
    verificar((await chamar(rota + '/status', 'PATCH', { ativo: true }, cookie)).status === 200 &&
      (await chamar('/auth/me', 'GET', undefined, usuario.cookie)).status === 401 && (await login()).status === 200,
      'Reativação mantém o cadastro e exige um novo login.');
    verificar((await chamar('/usuarios/' + adminId + '/status', 'PATCH', { ativo: false }, cookie)).status === 409 &&
      (await chamar('/usuarios/' + adminId, 'PUT', criar('Gestor', dadosAdmin.email), cookie)).status === 409,
      'Administrador não pode se desativar nem remover seu próprio perfil.');

    const descartavel = criar('Conta para exclusão', 'exclusao@example.test');
    const criada = await chamar('/usuarios', 'POST', descartavel, cookie);
    const rotaExcluir = '/usuarios/' + criada.json.dados.id;
    await ativarConvite(descartavel.email);
    const sessaoDescartavel = await chamar('/auth/login', 'POST', { email: descartavel.email, senha });
    verificar(sessaoDescartavel.status === 200 &&
      (await chamar(rotaExcluir, 'DELETE', undefined, sessaoDescartavel.cookie)).status === 403 &&
      (await chamar('/usuarios/' + adminId, 'DELETE', undefined, cookie)).status === 409,
      'Exclusão de usuário exige perfil administrativo e bloqueia a própria conta.');
    verificar((await chamar(rotaExcluir, 'DELETE', undefined, cookie)).status === 200 &&
      (await chamar(rotaExcluir, 'DELETE', undefined, cookie)).status === 404 &&
      (await chamar('/auth/me', 'GET', undefined, sessaoDescartavel.cookie)).status === 401,
      'Exclusão remove a conta e invalida a sessão.');

    const novoAdmin = criar('Administrador Fictício', 'outro@example.test', 'ADMIN');
    const segundo = await chamar('/usuarios', 'POST', novoAdmin, cookie);
    await ativarConvite(novoAdmin.email);
    const sessaoSegundo = await chamar('/auth/login', 'POST', { email: novoAdmin.email, senha });
    const mutuas = await Promise.all([
      chamar('/usuarios/' + segundo.json.dados.id + '/status', 'PATCH', { ativo: false }, cookie),
      chamar('/usuarios/' + adminId, 'PUT', criar('Gestor', dadosAdmin.email), sessaoSegundo.cookie)
    ]);
    const [admins] = await pool.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM usuario WHERE perfil = 'ADMIN' AND ativo = 1");
    verificar(mutuas.filter(resp => resp.status === 200).length === 1 && admins[0].n === 1, 'Operações simultâneas preservam um administrador ativo.');

    const expira = await login();
    await pool.query('UPDATE sessao_usuario SET expira_em = UTC_TIMESTAMP() WHERE identificador = ?', [identificarSessao(expira.cookie.split('=')[1])]);
    verificar((await chamar('/auth/me', 'GET', undefined, expira.cookie)).status === 401, 'Servidor rejeita sessão ao atingir o prazo.');
    const sair = await login();
    const encerrada = await chamar('/auth/logout', 'POST', {}, sair.cookie);
    verificar(encerrada.status === 200 && /Expires=/i.test(encerrada.setCookie) &&
      (await chamar('/auth/me', 'GET', undefined, sair.cookie)).status === 401, 'Logout limpa o cookie e revoga a sessão no banco.');

    // ── CT-01: Prontuário RBAC, validação de chegada, lock otimista e preservação de histórico ──
    const recepcaoPront = criar('Recepção Prontuário', 'recepcao-pront@example.test', 'RECEPCAO');
    await chamar('/usuarios', 'POST', recepcaoPront, cookie);
    await ativarConvite(recepcaoPront.email);
    const sessaoRecepcao = await chamar('/auth/login', 'POST', { email: recepcaoPront.email, senha });
    const profPront = criar('Profissional Prontuário', 'prof-pront@example.test', 'PROFISSIONAL');
    const profProntCad = await chamar('/usuarios', 'POST', profPront, cookie);
    await ativarConvite(profPront.email);
    const sessaoProfPront = await chamar('/auth/login', 'POST', { email: profPront.email, senha });
    const profProntId = profProntCad.json.dados.profissional_id;

    const pacPront = await chamar('/pacientes', 'POST', {
      nome_completo: 'Paciente Prontuário Auditoria',
      cpf: '52998224725',
      telefone: '11999990001',
      endereco: 'Rua Original, 10',
    }, cookie);
    const pacProntUuid = pacPront.json.dados.id;

    // 1. RECEPCAO não acessa prontuário (403)
    verificar(
      (await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, sessaoRecepcao.cookie)).status === 403 &&
      (await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', { versao: 0, anamnese: 'x' }, sessaoRecepcao.cookie)).status === 403,
      'CT-01: RECEPCAO não pode ler nem editar prontuário clínico (403).'
    );

    // 2. PROFISSIONAL sem vínculo ou com reserva excepcional não validada recebe 404
    const [agExcRes] = await pool.query<any>(
      `INSERT INTO agendamento (paciente_uuid, id_profissional, id_procedimento, data, horario_inicio, horario_fim, status, checkin_recepcao, reserva_excepcional)
       VALUES (?, ?, 1, '2040-04-10', '10:00:00', '11:00:00', 'Agendado', 0, 1)`,
      [pacProntUuid, profProntId]
    );
    const agExcId = Number(agExcRes.insertId);
    await pool.query(
      `INSERT INTO historico_status_agendamento (id_agendamento, status_novo, tipo_evento, alterado_por, motivo)
       VALUES (?, 'Agendado', 'CRIACAO', 'Profissional Prontuário', 'Reserva confirmada pelo profissional em dia fechado')`,
      [agExcId]
    );
    verificar(
      (await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, sessaoProfPront.cookie)).status === 404 &&
      (await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', { versao: 0, agendamento_id: agExcId, anamnese: 'indevida' }, sessaoProfPront.cookie)).status === 404,
      'CT-01: Reserva excepcional sem validação de chegada mantém prontuário bloqueado para PROFISSIONAL (404).'
    );

    // 3. Após RECEPCAO validar chegada, PROFISSIONAL acessa, mas não altera campos cadastrais e respeita versão/datas
    await pool.query('UPDATE agendamento SET checkin_recepcao = 1 WHERE id_agendamento = ?', [agExcId]);
    const prontAberto = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, sessaoProfPront.cookie);
    verificar(
      prontAberto.status === 200 && prontAberto.json.dados?.paciente?.versao === 0,
      'CT-01: Após validação de chegada pela recepção, PROFISSIONAL acessa prontuário com versão otimista.'
    );
    const dataInvalida = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
      versao: 0, agendamento_id: agExcId, data_nascimento: '2026-02-31',
    }, cookie);
    verificar(dataInvalida.status === 400, 'CT-01: Prontuário rejeita data de nascimento inválida (2026-02-31).');
    const semVersao = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
      agendamento_id: agExcId, anamnese: 'Sem versão',
    }, sessaoProfPront.cookie);
    verificar(semVersao.status === 428, 'CT-01: Prontuário exige controle de versão otimista (428).');
    const salvoPront = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
      versao: 0, agendamento_id: agExcId, rg: '999999', endereco: 'Rua Invadida',
      etapa_tratamento: 'Em Tratamento', anamnese: 'Anamnese da sessão', evolucao: 'Evolução da sessão',
    }, sessaoProfPront.cookie);
    const conflitoPront = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
      versao: 0, agendamento_id: agExcId, anamnese: 'Versão obsoleta',
    }, sessaoProfPront.cookie);
    const prontDepois = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, cookie);
    verificar(
      salvoPront.status === 200 &&
      salvoPront.json.dados?.versao === 1 &&
      conflitoPront.status === 409 &&
      prontDepois.json.dados?.paciente?.endereco === 'Rua Original, 10' &&
      prontDepois.json.dados?.paciente?.historico_clinico === null,
      'CT-01: Prontuário incrementa versão, detecta conflito 409, preserva cadastro e não sobrescreve histórico global.'
    );

    // ── CT-02: Validação real de e-mail (sintaxe + descartáveis + DNS MX) e confirmação por e-mail ──
    const sintaxesInvalidas = [
      'sem-arroba',
      'a@b',
      'a..b@gmail.com',
      '.inicio@gmail.com',
      'fim.@gmail.com',
      'com espaco@gmail.com',
      'user@-dominio.com',
      'user@dominio.c',
      'user@127.0.0.1',
      `${'a'.repeat(145)}@gmail.com`,
    ];
    verificar(
      sintaxesInvalidas.every(e => !validarSintaxeEmail(e, { permitirDominiosTeste: false }).valido) &&
      !validarSintaxeEmail('teste@mailinator.com', { permitirDominiosTeste: false, bloquearDescartaveis: true }).valido &&
      !validarSintaxeEmail('teste@example.test', { permitirDominiosTeste: false }).valido &&
      validarSintaxeEmail('maria.silva@clinicaikigai.com.br', { permitirDominiosTeste: false }).valido,
      'CT-02: Camada 1 rejeita e-mails malformados, domínios descartáveis e reservados fora de teste.'
    );

    const mxValido = await validarEmailReal('contato@clinicaikigai.com.br', {
      permitirDominiosTeste: false,
      verificarDns: true,
      resolverMx: async () => [{ exchange: 'mx.clinicaikigai.com.br', priority: 10 }],
    });
    const mxInexistente = await validarEmailReal('contato@dominio-inexistente-xyz.com', {
      permitirDominiosTeste: false,
      verificarDns: true,
      resolverMx: async () => {
        const err = new Error('NXDOMAIN') as NodeJS.ErrnoException;
        err.code = 'ENOTFOUND';
        throw err;
      },
    });
    const mxNull = await validarEmailReal('contato@sem-email.org', {
      permitirDominiosTeste: false,
      verificarDns: true,
      resolverMx: async () => [{ exchange: '', priority: 0 }],
    });
    const mxSemRegistro = await validarEmailReal('contato@sem-mx.org', {
      permitirDominiosTeste: false,
      verificarDns: true,
      resolverMx: async () => [],
    });
    const mxTimeoutFailOpen = await validarEmailReal('contato@dns-lento.org', {
      permitirDominiosTeste: false,
      verificarDns: true,
      resolverMx: async () => {
        const err = new Error('timeout') as NodeJS.ErrnoException;
        err.code = 'ETIMEOUT';
        throw err;
      },
    });
    const mxTimeoutFailClosed = await validarEmailReal('contato@dns-lento.org', {
      permitirDominiosTeste: false,
      verificarDns: true,
      falharEmTimeoutDns: true,
      resolverMx: async () => {
        const err = new Error('timeout') as NodeJS.ErrnoException;
        err.code = 'ETIMEOUT';
        throw err;
      },
    });
    verificar(
      mxValido.valido &&
      !mxInexistente.valido && mxInexistente.codigo === 'DOMINIO_INEXISTENTE' &&
      !mxNull.valido && mxNull.codigo === 'DOMINIO_SEM_EMAIL' &&
      !mxSemRegistro.valido && mxSemRegistro.codigo === 'DOMINIO_SEM_MX' &&
      mxTimeoutFailOpen.valido && mxTimeoutFailOpen.avisoDns === true &&
      !mxTimeoutFailClosed.valido && mxTimeoutFailClosed.codigo === 'DNS_TIMEOUT',
      'CT-02: Camada 2 DNS MX valida domínios reais, rejeita NXDOMAIN/Null MX/sem MX e trata timeout corretamente.'
    );

    const recusaSenhaAdmin = await chamar('/usuarios', 'POST', {
      nome: 'Tentativa Senha Admin',
      email: 'recusa-senha@example.test',
      perfil: 'RECEPCAO',
      senha: 'SenhaDefinidaPeloAdmin123!',
    }, cookie);
    const recusaTempAdmin = await chamar('/usuarios', 'POST', {
      nome: 'Tentativa Temp Admin',
      email: 'recusa-temp@example.test',
      perfil: 'RECEPCAO',
      usar_senha_padrao: true,
    }, cookie);
    verificar(
      recusaSenhaAdmin.status === 400 && recusaTempAdmin.status === 400,
      'CT-02: API impede que o administrador defina senha ou solicite credencial temporária.'
    );

    const novoConvite = await chamar('/usuarios', 'POST', {
      nome: 'Usuário Convite Email',
      email: 'convite-email@example.test',
      perfil: 'RECEPCAO',
    }, cookie);
    const conviteId = novoConvite.json.dados?.id;
    const emailConvite = ultimoEmailPara('convite-email@example.test', 'ATIVACAO_CONTA');
    const loginAntesAtivar = await chamar('/auth/login', 'POST', {
      email: 'convite-email@example.test',
      senha: 'QualquerSenha123!',
    });
    verificar(
      novoConvite.status === 201 &&
      semSegredo(novoConvite.json) &&
      novoConvite.json.dados?.email_verificado === false &&
      novoConvite.json.dados?.status_convite === 'PENDENTE' &&
      !!emailConvite &&
      emailConvite.link.includes('/ativar-conta#token=') &&
      emailConvite.html.includes('#262B6B') &&
      emailConvite.html.includes('#BFA15F') &&
      emailConvite.html.includes('#181924') &&
      loginAntesAtivar.status === 401 &&
      JSON.stringify(loginAntesAtivar.json) === JSON.stringify(incorreta.json),
      'CT-02: Cadastro envia convite no padrão visual da clínica sem expor credencial e mantém login bloqueado com 401 uniforme.'
    );

    const validacaoTokenOk = await chamar('/auth/token/validar', 'POST', { token: emailConvite.token });
    const validacaoTokenFalso = await chamar('/auth/token/validar', 'POST', { token: 'token-invalido-123' });
    verificar(
      validacaoTokenOk.status === 200 &&
      validacaoTokenOk.json.dados?.tipo === 'ATIVACAO_CONTA' &&
      String(validacaoTokenOk.json.dados?.email_mascarado || '').includes('***') &&
      String(validacaoTokenOk.json.dados?.email_mascarado || '').endsWith('@example.test') &&
      validacaoTokenFalso.status === 400,
      'CT-02: Validação de token retorna dados mascarados e rejeita tokens inválidos.'
    );

    // Expiração e reenvio de convite + cooldown + RBAC fail-closed
    await pool.query('UPDATE token_acao_usuario SET expira_em = TIMESTAMPADD(MINUTE, -5, UTC_TIMESTAMP()) WHERE id_usuario = ?', [conviteId]);
    const validacaoExpirado = await chamar('/auth/token/validar', 'POST', { token: emailConvite.token });
    const listaExpirado = await chamar('/usuarios', 'GET', undefined, cookie);
    const itemExpirado = (listaExpirado.json.dados || []).find((u: { id: number }) => u.id === conviteId);
    const reenvioSemPermissao = await chamar(`/usuarios/${conviteId}/reenviar-convite`, 'POST', {}, sessaoRecepcao.cookie);
    const resetSemPermissao = await chamar(`/usuarios/${conviteId}/enviar-redefinicao`, 'POST', {}, sessaoProfPront.cookie);
    process.env.EMAIL_COOLDOWN_SEGUNDOS = '60';
    const reenvioOk = await chamar(`/usuarios/${conviteId}/reenviar-convite`, 'POST', {}, cookie);
    const reenvioCooldown = await chamar(`/usuarios/${conviteId}/reenviar-convite`, 'POST', {}, cookie);
    process.env.EMAIL_COOLDOWN_SEGUNDOS = '0';
    const emailConvite2 = ultimoEmailPara('convite-email@example.test', 'ATIVACAO_CONTA');
    verificar(
      validacaoExpirado.status === 410 &&
      itemExpirado?.status_convite === 'EXPIRADO' &&
      reenvioSemPermissao.status === 403 &&
      resetSemPermissao.status === 403 &&
      reenvioOk.status === 200 &&
      reenvioCooldown.status === 429 &&
      !!emailConvite2 &&
      emailConvite2.token !== emailConvite.token,
      'CT-02: Token expirado é detectado, reenvio exige ADMIN, gera novo token e respeita cooldown (429).'
    );

    const senhasFracas = [
      'curta',
      'semmaiuscula@1',
      'SEMMINUSCULA@1',
      'SemNumero@abc',
      'SemEspecial123',
      'Com Espaco@123',
    ];
    verificar(
      senhasFracas.every(s => !validarForcaSenha(s).valido && validarForcaSenha(s).pendencias.length > 0) &&
      validarForcaSenha('Ikigai@2026').valido,
      'CT-02: Política de senha exige maiúscula, minúscula, número, caractere especial, 8+ caracteres e sem espaços.'
    );

    const senhaNova = 'NovaSenhaSegura2026!';
    const ativarCurta = await chamar('/auth/ativar-conta', 'POST', {
      token: emailConvite2.token, nova_senha: 'curta', confirmar_senha: 'curta',
    });
    const ativarSemEspecial = await chamar('/auth/ativar-conta', 'POST', {
      token: emailConvite2.token, nova_senha: 'SemEspecial2026', confirmar_senha: 'SemEspecial2026',
    });
    const ativarSemMaiuscula = await chamar('/auth/ativar-conta', 'POST', {
      token: emailConvite2.token, nova_senha: 'semmaiuscula@2026', confirmar_senha: 'semmaiuscula@2026',
    });
    const ativarOk = await chamar('/auth/ativar-conta', 'POST', {
      token: emailConvite2.token, nova_senha: senhaNova, confirmar_senha: senhaNova,
    });
    const reusoToken = await chamar('/auth/ativar-conta', 'POST', {
      token: emailConvite2.token, nova_senha: 'OutraSenha2026!', confirmar_senha: 'OutraSenha2026!',
    });
    verificar(
      ativarCurta.status === 400 &&
      ativarSemEspecial.status === 400 && ativarSemEspecial.json.codigo === 'SENHA_FRACA' &&
      Array.isArray(ativarSemEspecial.json.pendencias) && ativarSemEspecial.json.pendencias.length > 0 &&
      ativarSemMaiuscula.status === 400 && ativarSemMaiuscula.json.codigo === 'SENHA_FRACA' &&
      ativarOk.status === 200 &&
      !!ativarOk.cookie &&
      (await chamar('/pacientes', 'GET', undefined, ativarOk.cookie)).status === 200 &&
      reusoToken.status === 410,
      'CT-02: Ativação bloqueia senhas fracas retornando pendências, autentica sessão HttpOnly e garante uso único do link (410 em reuso).'
    );

    // Alteração de e-mail em conta ativa revoga sessão e exige confirmação do novo endereço
    const editEmail = await chamar(`/usuarios/${conviteId}`, 'PUT', {
      nome: 'Usuário Convite Email',
      email: 'convite-novo@example.test',
      perfil: 'RECEPCAO',
    }, cookie);
    const emailConfirmNovo = ultimoEmailPara('convite-novo@example.test', 'CONFIRMACAO_EMAIL');
    const sessaoAposTrocaEmail = await chamar('/auth/me', 'GET', undefined, ativarOk.cookie);
    const loginAntesConfirmarNovo = await chamar('/auth/login', 'POST', {
      email: 'convite-novo@example.test',
      senha: senhaNova,
    });
    const confirmarNovoOk = await chamar('/auth/confirmar-email', 'POST', { token: emailConfirmNovo?.token });
    const loginDepoisConfirmarNovo = await chamar('/auth/login', 'POST', {
      email: 'convite-novo@example.test',
      senha: senhaNova,
    });
    verificar(
      editEmail.status === 200 &&
      !!emailConfirmNovo &&
      sessaoAposTrocaEmail.status === 401 &&
      loginAntesConfirmarNovo.status === 401 &&
      confirmarNovoOk.status === 200 &&
      loginDepoisConfirmarNovo.status === 200,
      'CT-02: Alteração de e-mail revoga sessão, bloqueia acesso até confirmação e reativa após clicar no novo link.'
    );

    // Redefinição de senha disparada pelo ADMIN revoga sessões e exige nova senha diferente
    const dispararReset = await chamar(`/usuarios/${conviteId}/enviar-redefinicao`, 'POST', {}, cookie);
    const emailResetAdmin = ultimoEmailPara('convite-novo@example.test', 'REDEFINICAO_SENHA');
    const sessaoAposResetAdmin = await chamar('/auth/me', 'GET', undefined, loginDepoisConfirmarNovo.cookie);
    const resetMesmaSenha = await chamar('/auth/redefinir-senha', 'POST', {
      token: emailResetAdmin?.token, nova_senha: senhaNova, confirmar_senha: senhaNova,
    });
    const senhaRedefinida = 'SenhaRedefinida2026!';
    const resetNovaOk = await chamar('/auth/redefinir-senha', 'POST', {
      token: emailResetAdmin?.token, nova_senha: senhaRedefinida, confirmar_senha: senhaRedefinida,
    });
    const loginSenhaRedefinida = await chamar('/auth/login', 'POST', {
      email: 'convite-novo@example.test',
      senha: senhaRedefinida,
    });
    verificar(
      dispararReset.status === 200 &&
      !!emailResetAdmin &&
      sessaoAposResetAdmin.status === 401 &&
      resetMesmaSenha.status === 400 &&
      resetNovaOk.status === 200 &&
      loginSenhaRedefinida.status === 200,
      'CT-02: Redefinição administrativa revoga sessões, recusa repetir senha atual e ativa a nova senha.'
    );

    // Autoatendimento "Esqueci minha senha" com resposta uniforme (anti-enumeração)
    const qtdAntesEsqueci = obterEmailsEnviadosMemoria().length;
    const esqueciInexistente = await chamar('/auth/esqueci-senha', 'POST', { email: 'nao-existe@example.test' });
    const qtdDepoisInexistente = obterEmailsEnviadosMemoria().length;
    const esqueciExistente = await chamar('/auth/esqueci-senha', 'POST', { email: 'convite-novo@example.test' });
    const qtdDepoisExistente = obterEmailsEnviadosMemoria().length;
    verificar(
      esqueciInexistente.status === 200 &&
      esqueciExistente.status === 200 &&
      JSON.stringify(esqueciInexistente.json) === JSON.stringify(esqueciExistente.json) &&
      qtdDepoisInexistente === qtdAntesEsqueci &&
      qtdDepoisExistente === qtdAntesEsqueci + 1,
      'CT-02: Esqueci minha senha mantém resposta idêntica (anti-enumeração) e envia e-mail apenas para conta ativa.'
    );

    // ── CT-03: Personalização individual de procedimentos pelo PROFISSIONAL sem mutar catálogo global ──
    const bloqueioGlobal = await chamar(`/profissionais/${profProntId}/procedimentos`, 'POST', {
      nome: 'Procedimento Global Indevido', duracao_minutos: 45, preco: 999,
    }, sessaoProfPront.cookie);
    const [procAntes] = await pool.query<RowDataPacket[]>('SELECT duracao_minutos, preco, ativo FROM procedimento WHERE id_procedimento = 1');
    const vincularProc = await chamar(`/profissionais/${profProntId}/procedimentos`, 'POST', {
      procedimento_id: 1, duracao_minutos: 45, preco: 320,
    }, sessaoProfPront.cookie);
    const editarProcIndividual = await chamar(`/profissionais/${profProntId}/procedimentos/1`, 'PUT', {
      duracao_minutos: 50, preco: 350, ativo: 0,
    }, sessaoProfPront.cookie);
    const [procDepois] = await pool.query<RowDataPacket[]>('SELECT duracao_minutos, preco, ativo FROM procedimento WHERE id_procedimento = 1');
    const listaMeusProcs = await chamar(`/profissionais/${profProntId}/procedimentos`, 'GET', undefined, sessaoProfPront.cookie);
    const meuProc1 = (listaMeusProcs.json.dados || []).find((p: { id: number }) => Number(p.id) === 1);
    const profsElegiveisServico1 = await chamar('/servicos/1/profissionais', 'GET', undefined, cookie);
    const pausadoOcultoNaRecepcao = !(profsElegiveisServico1.json.dados || []).some(
      (p: { id: number }) => Number(p.id) === Number(profProntId)
    );
    verificar(
      bloqueioGlobal.status === 403 &&
      [200, 201].includes(vincularProc.status) &&
      editarProcIndividual.status === 200 &&
      Number(procDepois[0].duracao_minutos) === Number(procAntes[0].duracao_minutos) &&
      Number(procDepois[0].preco) === Number(procAntes[0].preco) &&
      Number(procDepois[0].ativo) === Number(procAntes[0].ativo) &&
      Number(meuProc1?.duracao_minutos) === 50 &&
      Number(meuProc1?.preco) === 350 &&
      Number(meuProc1?.ativo_profissional) === 0 &&
      pausadoOcultoNaRecepcao,
      'CT-03: PROFISSIONAL personaliza duração, preço e pausa apenas na própria agenda sem mutar catálogo global e pausa oculta da recepção.'
    );

    // ── CT-05: Validações de calendário, Horario_Especial, timezone, XSS e DELETE por ID numérico ──
    const janelasEspecial = resolverJanelasAgenda(
      '2040-04-10',
      { ativo: 1, horario_inicio: '08:00', horario_fim: '18:00', intervalo_inicio: '12:00', intervalo_fim: '13:00' },
      { tipo_excecao: 'Horario_Especial', horario_inicio: '09:00', horario_fim: '13:00' }
    );
    const fusoAnterior = process.env.LEMBRETE_FUSO;
    process.env.LEMBRETE_FUSO = 'Timezone/Invalida_XYZ';
    const janelaInvalida = janelaLembrete(new Date());
    if (fusoAnterior === undefined) delete process.env.LEMBRETE_FUSO; else process.env.LEMBRETE_FUSO = fusoAnterior;

    const profXss = await chamar('/profissionais', 'POST', { nome: 'Dr. <b>Seguro</b>', especialidade: '<script>x</script>Acupuntura' }, cookie);
    const pacDel = await chamar('/pacientes', 'POST', {
      nome_completo: 'Paciente Exclusao Numerica',
      cpf: '11144477735',
      telefone: '11988887777',
      endereco: 'Rua Exclusao, 50',
    }, cookie);
    const [pacDelRow] = await pool.query<RowDataPacket[]>('SELECT id_paciente FROM paciente WHERE uuid = ?', [pacDel.json.dados.id]);
    const putVersao = await chamar(`/pacientes/${pacDel.json.dados.id}`, 'PUT', {
      versao: 0,
      nome_completo: 'Paciente Exclusao Atualizado',
      cpf: '11144477735',
      telefone: '11988887777',
      endereco: 'Rua Exclusao, 50',
    }, cookie);
    const delPorId = await chamar(`/pacientes/${pacDelRow[0].id_paciente}`, 'DELETE', undefined, cookie);
    verificar(
      JSON.stringify(janelasEspecial) === JSON.stringify([[540, 780]]) &&
      validarPeriodoAgenda('2026-02-31', '2026-03-01').valido === false &&
      validarPeriodoAgenda('2026-01-01', '2028-01-01').valido === false &&
      janelaInvalida === null &&
      profXss.status === 201 && !/<|>/i.test(String(profXss.json.dados?.nome || '')) &&
      putVersao.status === 200 && putVersao.json.dados?.versao === 1 &&
      delPorId.status === 200,
      'CT-05: Horario_Especial preserva turno, datas inválidas/longas e timezones inválidos são tratados, HTML é sanitizado e PUT/DELETE de paciente funcionam.'
    );

    // ── CT-AUS-01 a CT-AUS-11: Concorrência, Lockout, Troca de Senha, SMTP/Falhas, Limites, Dashboard e Backup ──

    // CT-AUS-06 + AUD-07 + AUD-15 + AUD-37: Concorrência real em prontuário, preservação de '<'/'>' clínicos,
    // trilha append-only prontuario_consulta_historico, auditoria_seguranca e ON DELETE RESTRICT
    const prontAntesConc = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, sessaoProfPront.cookie);
    const versaoAtualPront = Number(prontAntesConc.json.dados?.paciente?.versao ?? 0);
    const [conc1, conc2] = await Promise.all([
      chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
        versao: versaoAtualPront,
        agendamento_id: agExcId,
        anamnese: 'PA < 120/80 e T > 36.5 <b>sem tag</b>',
      }, sessaoProfPront.cookie),
      chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
        versao: versaoAtualPront,
        agendamento_id: agExcId,
        anamnese: 'Concorrente simultaneo',
      }, sessaoProfPront.cookie),
    ]);
    const statusConcPront = [conc1.status, conc2.status].sort((a, b) => a - b);
    // Teste determinístico de preservação de sinais clínicos (<, >) e remoção de tags HTML (<b>)
    const prontAntesClinico = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, sessaoProfPront.cookie);
    const vClin = Number(prontAntesClinico.json.dados?.paciente?.versao ?? 0);
    const salvoClinico = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'PUT', {
      versao: vClin,
      agendamento_id: agExcId,
      anamnese: 'PA < 120/80 e T > 36.5 <b>sem tag</b>',
    }, sessaoProfPront.cookie);
    const prontAposClinico = await chamar(`/pacientes/${pacProntUuid}/prontuario`, 'GET', undefined, cookie);
    const anamneseSalva = String((prontAposClinico.json.dados?.linha_do_tempo || []).find((c: { id: number }) => Number(c.id) === agExcId)?.anamnese || '');
    const [histPront] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM prontuario_consulta_historico WHERE id_agendamento = ?',
      [agExcId]
    );
    const [audPront] = await pool.query<RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM auditoria_seguranca WHERE evento IN ('PRONTUARIO_LEITURA', 'PRONTUARIO_EDICAO') AND alvo_id = ?",
      [pacProntUuid]
    );
    let deleteBloqueadoRestrict = false;
    try {
      await pool.query('DELETE FROM agendamento WHERE id_agendamento = ?', [agExcId]);
    } catch (e: any) {
      deleteBloqueadoRestrict = e?.code === 'ER_ROW_IS_REFERENCED_2';
    }
    verificar(
      statusConcPront[0] === 200 && statusConcPront[1] === 409 &&
      salvoClinico.status === 200 &&
      anamneseSalva.includes('PA < 120/80') &&
      anamneseSalva.includes('T > 36.5') &&
      !anamneseSalva.includes('<b>') &&
      Number(histPront[0].n) >= 2 &&
      Number(audPront[0].n) >= 2 &&
      deleteBloqueadoRestrict,
      'CT-AUS-06 / AUD-07 / AUD-15 / AUD-37: Concorrência no prontuário retorna [200, 409], preserva sinais clínicos determinístico, grava histórico append-only + auditoria e protege agendamento com ON DELETE RESTRICT.'
    );

    // CT-AUS-01: Consumo concorrente do mesmo token de ativação retorna exatamente [200, 410]
    const userConcEmail = 'concorrente-token@example.test';
    await chamar('/usuarios', 'POST', criar('Usuário Token Concorrente', userConcEmail, 'RECEPCAO'), cookie);
    const conviteConc = ultimoEmailPara(userConcEmail, 'ATIVACAO_CONTA');
    verificar(Boolean(conviteConc?.link.includes('#token=')), 'AUD-18: Link de convite transporta token no fragmento (#token=) e não na query string.');
    const [ativA, ativB] = await Promise.all([
      chamar('/auth/ativar-conta', 'POST', { token: conviteConc?.token, nova_senha: senha, confirmar_senha: senha }),
      chamar('/auth/ativar-conta', 'POST', { token: conviteConc?.token, nova_senha: senha, confirmar_senha: senha }),
    ]);
    const statusAtivConc = [ativA.status, ativB.status].sort((a, b) => a - b);
    verificar(
      statusAtivConc[0] === 200 && statusAtivConc[1] === 410,
      'CT-AUS-01: Consumo concorrente do mesmo token de ativação resulta em exatamente [200, 410].'
    );

    // CT-AUS-03: /auth/trocar-senha, /auth/primeiro-acesso/senha e bloqueio TROCA_SENHA_OBRIGATORIA (403)
    const loginConc = await chamar('/auth/login', 'POST', { email: userConcEmail, senha });
    const senhaTrocada = 'SenhaTrocada@2026!';
    const trocaAtualErrada = await chamar('/auth/trocar-senha', 'POST', {
      senha_atual: 'Errada@2026!', nova_senha: senhaTrocada, confirmar_senha: senhaTrocada,
    }, loginConc.cookie);
    const trocaOk = await chamar('/auth/trocar-senha', 'POST', {
      senha_atual: senha, nova_senha: senhaTrocada, confirmar_senha: senhaTrocada,
    }, loginConc.cookie);
    await pool.query('UPDATE usuario SET precisa_trocar_senha = 1 WHERE email = ?', [userConcEmail]);
    const bloqueioPrimeiroAcesso = await chamar('/pacientes', 'GET', undefined, trocaOk.cookie);
    const senhaPrimeiroAcesso = 'PrimeiroAcesso@2026!';
    const concluirPrimeiroAcesso = await chamar('/auth/primeiro-acesso/senha', 'POST', {
      nova_senha: senhaPrimeiroAcesso, confirmar_senha: senhaPrimeiroAcesso,
    }, trocaOk.cookie);
    const liberadoAposTroca = await chamar('/pacientes', 'GET', undefined, concluirPrimeiroAcesso.cookie);
    verificar(
      trocaAtualErrada.status === 400 &&
      trocaOk.status === 200 &&
      bloqueioPrimeiroAcesso.status === 403 &&
      bloqueioPrimeiroAcesso.json.codigo === 'TROCA_SENHA_OBRIGATORIA' &&
      concluirPrimeiroAcesso.status === 200 &&
      liberadoAposTroca.status === 200,
      'CT-AUS-03: Troca de senha, primeiro acesso e bloqueio 403 TROCA_SENHA_OBRIGATORIA funcionam corretamente.'
    );

    // CT-AUS-04: Bloqueio (409) ao alterar e-mail do único ADMIN ativo
    const alterarEmailUnicoAdmin = await chamar(`/usuarios/${adminId}`, 'PUT', {
      nome: 'Gestor', email: 'novo-gestor-bloqueado@example.test', perfil: 'ADMIN',
    }, cookie);
    verificar(
      alterarEmailUnicoAdmin.status === 409,
      'CT-AUS-04: Bloqueia alteração de e-mail do único administrador ativo (409).'
    );

    // CT-AUS-02 + AUD-22: Lockout de conta após 10 falhas alternando email e login (429)
    limparContadoresLoginTeste();
    const [[contaLockRow]] = await pool.query<RowDataPacket[]>('SELECT login FROM usuario WHERE email = ?', [userConcEmail]);
    const loginConcStr = String(contaLockRow.login);
    let ultStatusLock = 0;
    for (let i = 0; i < 10; i++) {
      const resp = await chamar('/auth/login', 'POST', i % 2 === 0
        ? { email: userConcEmail, senha: 'SenhaErrada@2026!' }
        : { login: loginConcStr, senha: 'SenhaErrada@2026!' });
      ultStatusLock = resp.status;
    }
    const decimaPrimeira = await chamar('/auth/login', 'POST', { email: userConcEmail, senha: senhaPrimeiroAcesso });
    limparContadoresLoginTeste();
    const loginAposLimpar = await chamar('/auth/login', 'POST', { email: userConcEmail, senha: senhaPrimeiroAcesso });
    verificar(
      ultStatusLock === 401 &&
      decimaPrimeira.status === 429 &&
      loginAposLimpar.status === 200,
      'CT-AUS-02 / AUD-22: 10 falhas alternando e-mail e login acionam lockout unificado (429).'
    );

    // CT-AUS-05: Falhas reais de SMTP (550 permanente e timeout) -> convite_enviado: false e reenvio 422/502
    const envEmailAntes = process.env.EMAIL_PROVEDOR;
    process.env.EMAIL_PROVEDOR = 'smtp';
    definirTransportadorSmtpTeste({
      sendMail: async () => {
        const e: any = new Error('550 User unknown');
        e.responseCode = 550;
        throw e;
      },
    });
    const cadFalhaSmtp = await chamar('/usuarios', 'POST', criar('Falha SMTP 550', 'falha-smtp@example.test', 'RECEPCAO'), cookie);
    const reenvio550 = await chamar(`/usuarios/${cadFalhaSmtp.json.dados?.id}/reenviar-convite`, 'POST', {}, cookie);
    definirTransportadorSmtpTeste({
      sendMail: async () => {
        const e: any = new Error('ETIMEDOUT');
        e.code = 'ETIMEDOUT';
        throw e;
      },
    });
    const reenvioTimeout = await chamar(`/usuarios/${cadFalhaSmtp.json.dados?.id}/reenviar-convite`, 'POST', {}, cookie);
    definirTransportadorSmtpTeste(null);
    process.env.EMAIL_PROVEDOR = envEmailAntes;
    verificar(
      cadFalhaSmtp.status === 201 &&
      cadFalhaSmtp.json.dados?.convite_enviado === false &&
      reenvio550.status === 422 &&
      reenvioTimeout.status === 502,
      'CT-AUS-05: Falhas SMTP 550 e timeout retornam convite_enviado=false no cadastro e 422/502 no reenvio.'
    );

    // CT-AUS-07: Limites de payload (10kb vs 100kb), JSON inválido (400) e limite de conexões SSE
    const respJsonInvalido = await fetch(origem + '/api/usuarios', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{"quebrado":',
    });
    const respPayloadGrande = await fetch(origem + '/api/categorias', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ nome: 'A'.repeat(15_000) }),
    });
    const respProntuario20kb = await fetch(origem + `/api/pacientes/${pacProntUuid}/prontuario`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ versao: 9999, anamnese: 'B'.repeat(20_000) }),
    });
    const respProntuario120kb = await fetch(origem + `/api/pacientes/${pacProntUuid}/prontuario`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ versao: 9999, anamnese: 'B'.repeat(120_000) }),
    });
    verificar(
      respJsonInvalido.status === 400 &&
      respPayloadGrande.status === 413 &&
      respProntuario20kb.status === 409 &&
      respProntuario120kb.status === 413,
      'CT-AUS-07: API rejeita JSON malformado (400), aplica 10kb nas rotas padrão (413) e 100kb no prontuário (20kb passa do parser, 120kb retorna 413).'
    );

    // CT-AUS-08 + AUD-06 + AUD-12 + CT-AUS-09: CRUD /servicos, /whatsapp/resumo, /dashboard/dados-painel e limparTokensExpirados
    const servCriado = await chamar('/servicos', 'POST', {
      categoria_id: 1, nome: 'Procedimento Auditoria HTTP', duracao_minutos: 45, preco: 280.5,
    }, cookie);
    const servEditado = await chamar(`/servicos/${servCriado.json.dados?.id}`, 'PUT', {
      categoria_id: 1, nome: 'Procedimento Auditoria Editado', duracao_minutos: 60, preco: 310,
    }, cookie);
    const servInativado = await chamar(`/servicos/${servCriado.json.dados?.id}/status`, 'PATCH', { ativo: 0 }, cookie);
    const resumoWpp = await chamar('/comunicacoes/whatsapp/resumo', 'GET', undefined, sessaoRecepcao.cookie);
    const painelKpis = await chamar('/dashboard/dados-painel?dias=30', 'GET', undefined, sessaoRecepcao.cookie);
    // CT-AUS-09: limparTokensExpirados remove efetivamente tokens expirados >30 dias preservando ativos
    const hashTokenAntigo = randomBytes(32);
    await pool.query(
      `INSERT INTO token_acao_usuario (token_hash, id_usuario, tipo, email_destino, expira_em)
       VALUES (?, ?, 'REDEFINICAO_SENHA', 'old@example.test', TIMESTAMPADD(DAY, -40, UTC_TIMESTAMP()))`,
      [hashTokenAntigo, adminId]
    );
    await limparTokensExpirados();
    const [restanteAntigo] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM token_acao_usuario WHERE token_hash = ?',
      [hashTokenAntigo]
    );
    verificar(
      servCriado.status === 201 &&
      servEditado.status === 200 &&
      servInativado.status === 200 &&
      resumoWpp.status === 200 && typeof resumoWpp.json.dados?.transbordos_pendentes === 'number' &&
      painelKpis.status === 200 && Array.isArray(painelKpis.json.SP) && Array.isArray(painelKpis.json.D) && typeof painelKpis.json.referencia === 'string' &&
      Number(restanteAntigo[0].n) === 0,
      'CT-AUS-08 / CT-AUS-09 / AUD-06 / AUD-12: CRUD de /servicos, /whatsapp/resumo, /dashboard/dados-painel e exclusão efetiva de tokens expirados >30d.'
    );

    // CT-AUS-11 / AUD-04: Validação de parâmetros de backup, criptografia AES-256-GCM IKG2 (scrypt + AAD) e limpeza de .partial
    let backupRecusouDbInvalido = false;
    let backupRecusouProdSemChave = false;
    try { validarParametrosBackup({ dbName: 'bad;drop', dbUser: 'u' }); } catch { backupRecusouDbInvalido = true; }
    try { validarParametrosBackup({ dbName: 'ikigai', dbUser: 'u', nodeEnv: 'production', encryptionKey: '' }); } catch { backupRecusouProdSemChave = true; }
    const backupOkCfg = validarParametrosBackup({
      dbName: 'clinica_ikigai_db', dbUser: 'backup_user', nodeEnv: 'production', encryptionKey: 'K'.repeat(32),
    });
    const chaveTesteBackup = 'ChaveForteDeBackupAuditoriaIkigai#2026!';
    const payloadSqlTeste = Buffer.from('-- Clinica Ikigai SQL Dump\nSELECT 1;\n', 'utf8');
    const cifrado = criptografarBackupBuffer(payloadSqlTeste, chaveTesteBackup);
    const decifrado = descriptografarBackupBuffer(cifrado, chaveTesteBackup);
    const cifradoAdulterado = Buffer.from(cifrado);
    cifradoAdulterado[cifradoAdulterado.length - 1] ^= 0xff;
    let rejeitouAdulteracao = false;
    try { descriptografarBackupBuffer(cifradoAdulterado, chaveTesteBackup); } catch { rejeitouAdulteracao = true; }
    const dirTmpBackup = await mkdtemp(path.join(os.tmpdir(), 'ikigai-bkp-test-'));
    let backupFalhouLimpo = false;
    try {
      try {
        await executarBackup({
          dbName: 'clinica_ikigai_db',
          dbUser: 'backup_user',
          backupDir: dirTmpBackup,
          encryptionKey: chaveTesteBackup,
          mysqldumpPath: path.join(dirTmpBackup, 'mysqldump-inexistente-bin'),
          nodeEnv: 'test',
        });
      } catch {
        const sobras = await readdir(dirTmpBackup);
        backupFalhouLimpo = sobras.length === 0;
      }
    } finally {
      await rm(dirTmpBackup, { recursive: true, force: true });
    }
    verificar(
      backupRecusouDbInvalido &&
      backupRecusouProdSemChave &&
      backupOkCfg.encryptionKey.length === 32 &&
      cifrado.subarray(0, 4).toString('ascii') === 'IKG2' &&
      decifrado.equals(payloadSqlTeste) &&
      rejeitouAdulteracao &&
      backupFalhouLimpo,
      'CT-AUS-11 / AUD-04: Backup valida parâmetros, cifra/decifra AES-256-GCM IKG2 (scrypt+AAD), detecta adulteração e remove .partial em falha.'
    );

    // CT-AUS-12: Limite real de 8 conexões SSE simultâneas por usuário -> 9ª retorna 429 com Retry-After: 20
    const controladoresSse: AbortController[] = [];
    let statusSseOk = 0;
    let statusNonaSse = 0;
    let retryAfterNonaSse: string | null = null;
    try {
      for (let i = 0; i < 8; i++) {
        const ctrl = new AbortController();
        controladoresSse.push(ctrl);
        const respSse = await fetch(origem + '/api/eventos', {
          headers: { Cookie: cookie, Accept: 'text/event-stream' },
          signal: ctrl.signal,
        });
        if (respSse.status === 200) statusSseOk++;
      }
      const nonaResp = await fetch(origem + '/api/eventos', {
        headers: { Cookie: cookie, Accept: 'text/event-stream' },
      });
      statusNonaSse = nonaResp.status;
      retryAfterNonaSse = nonaResp.headers.get('retry-after');
    } finally {
      for (const ctrl of controladoresSse) ctrl.abort();
      await new Promise(r => setTimeout(r, 80));
    }
    verificar(
      statusSseOk === 8 && statusNonaSse === 429 && retryAfterNonaSse === '20',
      'CT-AUS-12: SSE permite 8 conexões simultâneas por usuário e rejeita a 9ª com 429 e Retry-After: 20.'
    );

    // CT-AUS-13: executarLimpezaPeriodicaDados remove sessões expiradas e eventos WhatsApp >7 dias preservando ativos
    const { executarLimpezaPeriodicaDados } = await import('../server.js');
    const idSessaoExp = Buffer.from(randomBytes(32));
    await pool.query(
      'INSERT INTO sessao_usuario (identificador, id_usuario, expira_em) VALUES (?, ?, TIMESTAMPADD(MINUTE, -10, UTC_TIMESTAMP()))',
      [idSessaoExp, adminId]
    );
    await executarLimpezaPeriodicaDados();
    const [restanteSessaoExp] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM sessao_usuario WHERE identificador = ?',
      [idSessaoExp]
    );
    verificar(
      Number(restanteSessaoExp[0].n) === 0,
      'CT-AUS-13: executarLimpezaPeriodicaDados expurga sessões expiradas do banco.'
    );

    await pool.query('DELETE FROM prontuario_consulta WHERE paciente_uuid = ?', [pacProntUuid]);
    await pool.query('DELETE FROM agendamento WHERE id_agendamento = ?', [agExcId]);
    await pool.query('DELETE FROM paciente_evolucao WHERE paciente_uuid = ?', [pacProntUuid]);
    await pool.query('DELETE FROM paciente WHERE uuid = ?', [pacProntUuid]);

    process.env.NODE_ENV = 'production';
    process.env.APP_PUBLIC_URL = origem.replace(/^http:/, 'https:');
    const loginProdPayload = { email: recepcao.email, senha };
    const producao = await chamar('/auth/login', 'POST', loginProdPayload, undefined, true);
    const semOrigemProd = await fetch(origem + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
      body: JSON.stringify(loginProdPayload),
    });
    verificar(producao.status === 200 && /; Secure(;|$)/i.test(producao.setCookie) &&
      semOrigemProd.status === 403 &&
      (await chamar('/auth/login', 'POST', loginProdPayload, undefined, false, true)).status === 403, 'Publicação exige HTTPS, valida Origin estritamente e emite cookie Secure pelo proxy local.');
    let emailProdRecusado = false;
    try { validarConfiguracaoEmail(); } catch { emailProdRecusado = true; }
    verificar(emailProdRecusado, 'Produção recusa provedor de e-mail de desenvolvimento/memória.');
    let mockSmtpProdRecusado = false;
    try { definirTransportadorSmtpTeste(null); } catch { mockSmtpProdRecusado = true; }
    verificar(mockSmtpProdRecusado, 'CT-AUS-14: definirTransportadorSmtpTeste é bloqueado fora de NODE_ENV=test.');
    delete process.env.SESSION_SECRET;
    delete process.env.JWT_SECRET;
    let rejeitado = false;
    try { validarConfiguracaoSessao(); } catch { rejeitado = true; }
    verificar(rejeitado, 'Produção recusa configuração sem segredo.');
  } finally {
    await new Promise<void>(resolve => { servidor.close(() => resolve()); servidor.closeAllConnections(); });
    limparEmailsMemoria();
    limparCacheDnsEmail();
    for (const chave of [
      'NODE_ENV', 'TRUST_PROXY_LOOPBACK', 'SESSION_SECRET', 'JWT_SECRET',
      'EMAIL_PROVEDOR', 'EMAIL_VALIDACAO_DNS', 'EMAIL_COOLDOWN_SEGUNDOS', 'APP_PUBLIC_URL',
    ]) {
      if (envOriginal[chave] === undefined) delete process.env[chave]; else process.env[chave] = envOriginal[chave];
    }
  }
}
