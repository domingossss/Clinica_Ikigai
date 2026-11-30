import { expect, test } from '@playwright/test';
import { PERFIS_E2E, apiAutenticada, perfisDisponiveis } from './helpers.js';

test.skip(!perfisDisponiveis(), 'Requer E2E_SEED=1 e admin provisionado em banco de teste.');

// Matriz de autorização (RBAC) conferida pelo servidor real: cada perfil só acessa o que a regra de negócio permite.
const matriz = [
  // [descrição, método, caminho, { admin, recepcao, profissional }] — status esperado (403 = negado)
  ['listar usuários (gestão de acesso)', 'GET', '/api/usuarios', { admin: 200, recepcao: 403, profissional: 403 }],
  ['expediente da clínica', 'GET', '/api/expediente-clinica', { admin: 200, recepcao: 403, profissional: 403 }],
  ['lista de comunicações/lembretes', 'GET', '/api/comunicacoes', { admin: 200, recepcao: 403, profissional: 403 }],
  ['painel WhatsApp', 'GET', '/api/comunicacoes/whatsapp/painel', { admin: 200, recepcao: 200, profissional: 403 }],
  ['indicadores (dados do painel)', 'GET', '/api/dashboard/dados-painel?dias=30', { admin: 200, recepcao: 200, profissional: 403 }],
  ['listar pacientes', 'GET', '/api/pacientes', { admin: 200, recepcao: 200, profissional: 200 }],
  ['listar profissionais', 'GET', '/api/profissionais', { admin: 200, recepcao: 200, profissional: 200 }],
  ['agenda de pacientes (reserva excepcional)', 'GET', '/api/agenda/pacientes', { admin: 200, recepcao: 403, profissional: 200 }],
  ['histórico de alterações de agendamento', 'GET', '/api/agendamentos/1/historico', { admin: 404, recepcao: 403, profissional: 403 }],
];

for (const [descricao, metodo, caminho, esperado] of matriz) {
  for (const chave of ['admin', 'recepcao', 'profissional']) {
    test(`RBAC: ${descricao} → ${chave.toUpperCase()} = ${esperado[chave]}`, async () => {
      const api = await apiAutenticada(PERFIS_E2E[chave]);
      try {
        const resposta = await api.fetch(caminho, { method: metodo });
        // 404 para ADMIN é aceitável em recursos inexistentes: o que importa é NÃO ser 401/403.
        if (esperado[chave] === 404) {
          expect([200, 404]).toContain(resposta.status());
        } else {
          expect(resposta.status()).toBe(esperado[chave]);
        }
      } finally {
        await api.dispose();
      }
    });
  }
}

test('RBAC: sessão encerrada no logout deixa de funcionar imediatamente', async () => {
  const api = await apiAutenticada(PERFIS_E2E.recepcao);
  expect((await api.get('/api/pacientes')).status()).toBe(200);
  expect((await api.post('/api/auth/logout')).status()).toBeLessThan(300);
  expect((await api.get('/api/pacientes')).status()).toBe(401);
  await api.dispose();
});

test('Segurança: mutação sem Origin confiável é rejeitada (anti-CSRF)', async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:3000' });
  const resposta = await api.post('/api/auth/login', {
    data: { login: PERFIS_E2E.admin.login, senha: PERFIS_E2E.admin.senha },
    headers: { Origin: 'https://site-malicioso.example' },
  });
  expect([401, 403]).toContain(resposta.status());
  await api.dispose();
});
