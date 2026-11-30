import './config/ambiente.js';
import './config/webcrypto.js';
import { registrarCapacidadeHoje } from './services/capacidadeAgenda.js';
import express from 'express';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import dashboardRoutes from './routes/dashboardRoutes.js';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import agendamentosRouter from './routes/agendamentos.js';
import authRouter from './routes/auth.js';
import usuariosRouter from './routes/usuarios.js';
import { controlarPermissoesApi } from './middleware/permissoes.js';
import comunicacoesRouter from './routes/comunicacoes.js';
import { iniciarLembretes, processarFila } from './services/comunicacoes.js';
import { createWhatsAppSimulationRouter } from './routes/whatsappSimulation.js';
import { SimulatedMessageProvider, WhatsAppSimulationService } from './services/whatsappSimulation.js';
import { WhatsAppBaileysConnector, loadWhatsAppBaileysConfigFromEnv } from './services/whatsappBaileys.js';
import { createWhatsAppClinicRepository } from './services/whatsappClinicRepository.js';
import { registrarConectorWhatsApp } from './services/whatsappRuntime.js';
import { exigirAutenticacao, exigirSenhaAtualizada, validarConfiguracaoSessao } from './middleware/auth.js';
import { registrarErro } from './middleware/security.js';
import { fecharTransporteEmail, validarConfiguracaoEmail } from './services/emailService.js';
import { limparTokensExpirados } from './services/tokensUsuario.js';
import pool, { testarConexao, validarConfiguracaoBancoProducao } from './config/database.js';
import { formatarDataHoraMySql } from './services/whatsapp/helpers.js';
import {
  extrairOrigemValida,
  isAmbienteDesenvolvimentoOuTeste,
  isModoProducao,
  isOrigemLocalEstrita,
  isServidorSeguroEstrito,
  obterOrigemPropriaConfiavel,
  obterOrigensPermitidas,
  validarAmbienteBootServidor,
} from './config/ambiente.js';
import {
  acompanharAlteracoes,
  aguardarPublicacoesPendentes,
  encerrarTodasConexoesSse,
  notificarAlteracoes,
} from './services/alteracoesClinica.js';

export const app = express();

// Configuração de proxy reverso: suporta TRUST_PROXY_CIDRS ou TRUST_PROXY_LOOPBACK
const trustProxyCidrs = (process.env.TRUST_PROXY_CIDRS || '')
  .split(',')
  .map(item => item.trim())
  .filter(Boolean);
if (trustProxyCidrs.length > 0) {
  app.set('trust proxy', trustProxyCidrs);
} else if (process.env.TRUST_PROXY_LOOPBACK === 'true') {
  app.set('trust proxy', 'loopback');
}

const PORT = process.env.PORT || 3000;

// ============================================================================
// SECURITY MIDDLEWARE LAYER
// ============================================================================

// 1. Helmet: define headers de segurança HTTP e CSP estrita compatível com Google Fonts
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", 'https://viacep.com.br'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
    },
  },
  referrerPolicy: { policy: 'no-referrer' },
  crossOriginEmbedderPolicy: false,
}));

// 2. Rate Limiting: proteção contra brute force e abuso na camada de aplicação
const limiter = rateLimit({
  skip: req => req.path === '/eventos' || (process.env.NODE_ENV === 'test' && process.env.TESTAR_RATE_LIMIT !== 'true'),
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '60000', 10),
  max: parseInt(process.env.RATE_LIMIT_MAX || '100', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    sucesso: false,
    erro: 'Limite de requisicoes excedido. Tente novamente em alguns minutos.',
  },
});
const eventosLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    sucesso: false,
    erro: 'Limite de conexões de atualização excedido. Aguarde um momento.',
  },
});
const healthLimiter = rateLimit({
  windowMs: 60_000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'limite_excedido' },
});
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api', limiter);
app.use('/api/eventos', eventosLimiter);

// 3. Configuração do CORS com allowlist explícita (sem fallback localhost em produção)
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const permitidas = new Set(obterOrigensPermitidas());
    if (permitidas.has(origin)) return callback(null, true);
    return callback(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}));

app.use('/api', (req, res, next) => {
  const origin = req.get('origin');
  if (!origin) {
    next();
    return;
  }
  const permitidas = new Set(obterOrigensPermitidas());
  const ownOrigin = obterOrigemPropriaConfiavel(req.protocol, req.get('host'));
  if (origin !== ownOrigin && !permitidas.has(origin)) {
    res.status(403).json({ sucesso: false, erro: 'Origem não permitida.' });
    return;
  }
  next();
});

// 4. Body parser com limite adequado por rota (100kb no prontuário clínico; 10kb nas demais rotas)
const jsonProntuario = express.json({ limit: '100kb' });
const jsonPadrao = express.json({ limit: '10kb' });
app.use((req, res, next) => {
  if (/^\/api\/pacientes\/[A-Za-z0-9-]+\/prontuario\/?$/.test(req.path)) {
    return jsonProntuario(req, res, next);
  }
  return jsonPadrao(req, res, next);
});

// 5. Desabilitar header X-Powered-By
app.disable('x-powered-by');

// 6. Verificação estrita de Origem/Referer para métodos mutativos (proteção Anti-CSRF)
app.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.get('origin');
    const referer = req.get('referer');
    const site = req.get('sec-fetch-site');
    const permitidas = new Set(obterOrigensPermitidas());
    const ownOrigin = obterOrigemPropriaConfiavel(req.protocol, req.get('host'));

    // Em desenvolvimento/teste explícito, aceita chamadas locais (sem Origin de testes/CLI ou loopback)
    if (isAmbienteDesenvolvimentoOuTeste() && (!origin || isOrigemLocalEstrita(origin))) {
      return next();
    }

    if (site === 'same-origin') return next();
    const origemExata = extrairOrigemValida(origin);
    if (origemExata && ((ownOrigin && origemExata === ownOrigin) || permitidas.has(origemExata))) return next();
    const refererOrigin = extrairOrigemValida(referer);
    if (!origin && refererOrigin && ((ownOrigin && refererOrigin === ownOrigin) || permitidas.has(refererOrigin))) return next();

    res.status(403).json({ sucesso: false, erro: 'Origem ou site não autorizado para operação mutativa.' });
    return;
  }
  next();
});

// ============================================================================
// ROTAS DA API
// ============================================================================

app.use('/api/auth', authRouter);

let ultimoHealthOkMs = 0;
let ultimoHealthStatus = false;
async function verificarSaude(_req: express.Request, res: express.Response) {
  const agora = Date.now();
  if (agora - ultimoHealthOkMs < 3000) {
    res.status(ultimoHealthStatus ? 200 : 503).json({ status: ultimoHealthStatus ? 'OK' : 'indisponivel' });
    return;
  }
  try {
    await pool.query('SELECT 1');
    ultimoHealthOkMs = agora;
    ultimoHealthStatus = true;
    res.json({ status: 'OK' });
  } catch (erro) {
    registrarErro('[Health] Falha ao verificar conexão com MySQL:', erro);
    ultimoHealthOkMs = agora;
    ultimoHealthStatus = false;
    res.status(503).json({ status: 'indisponivel' });
  }
}
app.get('/api/health', healthLimiter, verificarSaude);

if (isAmbienteDesenvolvimentoOuTeste() && process.env.WHATSAPP_MODE === 'simulation') {
  app.use('/api/integracoes/whatsapp', createWhatsAppSimulationRouter(new WhatsAppSimulationService(new SimulatedMessageProvider())));
}

app.use('/api', exigirAutenticacao, exigirSenhaAtualizada, controlarPermissoesApi, notificarAlteracoes);
app.use('/api/usuarios', usuariosRouter);
app.use('/api/dashboard', dashboardRoutes);
app.get('/api/eventos', acompanharAlteracoes);
app.use('/api/comunicacoes', comunicacoesRouter);
app.use('/api', agendamentosRouter);

app.use('/api', (_req, res) => {
  res.status(404).json({ sucesso: false, erro: 'Rota não encontrada.' });
});

app.get('/health', healthLimiter, verificarSaude);

// O mesmo servidor entrega o site compilado e a API.
const siteDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
app.use(express.static(siteDirectory, {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
}));
app.get('*', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(siteDirectory, 'index.html'), err => { if (err) next(err); });
});

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const errObj = (typeof err === 'object' && err !== null ? err : {}) as { type?: string; status?: number };
  if (errObj.type === 'entity.too.large' || errObj.status === 413) {
    res.status(413).json({
      sucesso: false,
      erro: 'Os dados enviados ultrapassam o tamanho máximo permitido. Reduza o texto e tente novamente.',
    });
    return;
  }
  if (errObj.type === 'entity.parse.failed') {
    res.status(400).json({ sucesso: false, erro: 'Formato JSON inválido na requisição.' });
    return;
  }
  registrarErro('[API] Erro não tratado:', err);
  res.status(errObj.status || 500).json({ sucesso: false, erro: 'Não foi possível processar a solicitação.' });
});

// ============================================================================
// ROTINA DE EXPURGO PERIÓDICO (LGPD / HIGIENE DE SESSÕES E EVENTOS)
// ============================================================================
export async function executarLimpezaPeriodicaDados(): Promise<void> {
  await limparTokensExpirados();
  await pool.query('DELETE FROM sessao_usuario WHERE expira_em <= UTC_TIMESTAMP()');
  // Expurga sessões e eventos WhatsApp expirados (mantém 7 dias para auditoria de transbordo/idempotência)
  const limiteRetencao = formatarDataHoraMySql(Date.now() - 7 * 24 * 60 * 60 * 1000);
  await pool.query(
    'DELETE FROM whatsapp_sessao_conversa WHERE expira_em < ?',
    [limiteRetencao]
  ).catch((erro: unknown) => {
    if ((erro as { code?: string })?.code !== 'ER_NO_SUCH_TABLE') registrarErro('[Limpeza] Falha ao limpar whatsapp_sessao_conversa:', erro);
  });
  await pool.query(
    'DELETE FROM whatsapp_evento_processado WHERE expira_em < ?',
    [limiteRetencao]
  ).catch((erro: unknown) => {
    if ((erro as { code?: string })?.code !== 'ER_NO_SUCH_TABLE') registrarErro('[Limpeza] Falha ao limpar whatsapp_evento_processado:', erro);
  });
}

// ============================================================================
// INICIALIZACAO
// ============================================================================

async function bootstrap() {
  console.log('[Server] Iniciando servidor da Clinica Ikigai...');

  validarAmbienteBootServidor();
  validarConfiguracaoBancoProducao();
  validarConfiguracaoSessao();
  validarConfiguracaoEmail();

  const dbConnected = await testarConexao();
  if (!dbConnected) {
    console.warn('[Server] Banco indisponível no boot. As operações retornarão erro até a conexão ser restabelecida.');
  }

  await registrarCapacidadeHoje().catch(erro => registrarErro('[Capacidade] Falha ao registrar capacidade diária no boot:', erro));
  void executarLimpezaPeriodicaDados().catch(erro => registrarErro('[Limpeza] Falha na limpeza periódica inicial:', erro));

  const timerCapacidade = setInterval(() => {
    void registrarCapacidadeHoje().catch(erro => registrarErro('[Capacidade] Falha ao registrar capacidade:', erro));
  }, 60_000);
  timerCapacidade.unref();

  const timerLimpezaDados = setInterval(() => {
    void executarLimpezaPeriodicaDados().catch(erro => registrarErro('[Limpeza] Falha na limpeza periódica:', erro));
  }, 6 * 60 * 60_000);
  timerLimpezaDados.unref();

  const timerLembretes = iniciarLembretes();

  let baileysConnector: WhatsAppBaileysConnector | null = null;
  const hostBind = process.env.HOST || '127.0.0.1';
  const httpServer = app.listen(Number(PORT), hostBind, () => {
    const origens = obterOrigensPermitidas();
    console.log(`[Server] API REST ativa em http://${hostBind}:${PORT} (modo=${isServidorSeguroEstrito() ? 'producao-estrita' : process.env.NODE_ENV})`);
    console.log(`[Server] Healthcheck: http://${hostBind}:${PORT}/health`);
    console.log(`[Security] Helmet ativo | Rate limit: ${process.env.RATE_LIMIT_MAX || 100} req/min | Body limit: 10kb (100kb prontuário)`);
    console.log(`[Security] CORS origins: ${origens.join(', ') || '(nenhuma externa)'}`);

    // Inicialização não bloqueante do conector Baileys (NUNCA faz fallback silencioso para mockStore em memória)
    const baileysConfig = loadWhatsAppBaileysConfigFromEnv();
    if (baileysConfig.mode === 'baileys' && baileysConfig.enabled) {
      const dbModeEnv = (process.env.WHATSAPP_DB_MODE || 'mysql').trim().toLowerCase();
      if (dbModeEnv === 'memory' && !isAmbienteDesenvolvimentoOuTeste()) {
        registrarErro('[WhatsApp Baileys] Recusado iniciar com WHATSAPP_DB_MODE=memory fora de desenvolvimento/teste.', new Error('WHATSAPP_DB_MODE=memory proibido em produção'));
        return;
      }
      const repoMode: 'memory' | 'mysql' = dbModeEnv === 'memory' && isAmbienteDesenvolvimentoOuTeste() ? 'memory' : 'mysql';
      if (isModoProducao() && !dbConnected) {
        console.warn('[WhatsApp Baileys] MySQL indisponível no boot; conector mantido em modo mysql (sem fallback para memória).');
      }
      baileysConnector = new WhatsAppBaileysConnector(baileysConfig, {
        repository: createWhatsAppClinicRepository(repoMode),
        onConnected: () => {
          void processarFila().catch(erro => {
            registrarErro('[Comunicação] Falha ao processar a fila ao conectar o WhatsApp:', erro);
          });
        },
      });
      registrarConectorWhatsApp(baileysConnector);
      void baileysConnector.start().catch(erro => {
        registrarErro('[WhatsApp Baileys] Falha controlada ao inicializar conector:', erro);
      });
    } else {
      console.log(`[WhatsApp] Modo ativo: ${baileysConfig.mode} (conector Baileys desabilitado por padrao).`);
    }
  });

  let encerrando = false;
  const shutdown = () => {
    if (encerrando) return;
    encerrando = true;
    clearInterval(timerCapacidade);
    clearInterval(timerLimpezaDados);
    if (timerLembretes) clearInterval(timerLembretes);
    encerrarTodasConexoesSse();
    fecharTransporteEmail();
    const conectorParaEncerrar = baileysConnector;
    if (conectorParaEncerrar) {
      registrarConectorWhatsApp(null);
    }
    httpServer.close(() => {
      void Promise.allSettled([
        conectorParaEncerrar ? conectorParaEncerrar.stop() : Promise.resolve(),
        aguardarPublicacoesPendentes(),
      ])
        .finally(() => pool.end().catch(() => {}))
        .finally(() => { process.exit(0); });
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

const isEntrypoint = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  bootstrap().catch(erro => {
    registrarErro('[Server] Falha crítica durante bootstrap:', erro);
    process.exit(1);
  });
}
