import { expect, test } from '@playwright/test';
import { PERFIS_E2E, apiAutenticada, gerarCpfValido, perfisDisponiveis } from './helpers.js';

test.skip(!perfisDisponiveis(), 'Requer E2E_SEED=1 e admin provisionado em banco de teste.');
test.describe.configure({ mode: 'serial' });

const cpf = gerarCpfValido();
let idPaciente;

test.describe('Pacientes e prontuário: regras de negócio e privacidade', () => {
  test('RECEPCAO cadastra paciente com dados válidos', async () => {
    const api = await apiAutenticada(PERFIS_E2E.recepcao);
    const resposta = await api.post('/api/pacientes', {
      data: { nome_completo: 'Paciente E2E Silva', cpf, telefone: '(11) 98888-7766', endereco: 'Rua dos Testes, 100 - São Paulo/SP' },
    });
    expect([200, 201]).toContain(resposta.status());
    const corpo = await resposta.json();
    idPaciente = corpo.id ?? corpo.dados?.id ?? corpo.paciente?.id;
    expect(idPaciente, `Resposta sem id do paciente: ${JSON.stringify(corpo)}`).toBeTruthy();
    await api.dispose();
  });

  test('CPF duplicado é rejeitado', async () => {
    const api = await apiAutenticada(PERFIS_E2E.recepcao);
    const resposta = await api.post('/api/pacientes', {
      data: { nome_completo: 'Outro Nome', cpf, telefone: '(11) 97777-6655', endereco: 'Av. Duplicada, 1' },
    });
    expect([400, 409]).toContain(resposta.status());
    await api.dispose();
  });

  test('CPF inválido e campos obrigatórios ausentes retornam 400', async () => {
    const api = await apiAutenticada(PERFIS_E2E.recepcao);
    const invalido = await api.post('/api/pacientes', {
      data: { nome_completo: 'CPF Ruim', cpf: '111.111.111-11', telefone: '(11) 98888-7766', endereco: 'Rua X' },
    });
    expect(invalido.status()).toBe(400);
    const vazio = await api.post('/api/pacientes', { data: {} });
    expect(vazio.status()).toBe(400);
    await api.dispose();
  });

  test('paginação inválida é rejeitada e texto com HTML é salvo sem execução', async () => {
    const api = await apiAutenticada(PERFIS_E2E.admin);
    const pagina = await api.get('/api/pacientes?pagina=1.5');
    expect(pagina.status()).toBe(400);
    const xss = await api.post('/api/pacientes', {
      data: { nome_completo: '<script>alert(1)</script>Teste', cpf: gerarCpfValido(Date.now() + 7), telefone: '(11) 96666-5544', endereco: '<img src=x onerror=alert(1)> Rua Y' },
    });
    expect([200, 201, 400]).toContain(xss.status());
    if (xss.status() < 300) {
      const lista = JSON.stringify(await (await api.get('/api/pacientes?limite=100')).json());
      expect(lista).not.toContain('<script>');
      expect(lista).not.toContain('onerror=');
    }
    await api.dispose();
  });

  test('RECEPCAO não acessa prontuário (dado clínico) nem exclui paciente', async () => {
    test.skip(!idPaciente, 'Paciente não criado.');
    const api = await apiAutenticada(PERFIS_E2E.recepcao);
    expect((await api.get(`/api/pacientes/${idPaciente}/prontuario`)).status()).toBe(403);
    expect((await api.delete(`/api/pacientes/${idPaciente}`)).status()).toBe(403);
    await api.dispose();
  });

  test('PROFISSIONAL sem vínculo assistencial recebe 404 uniforme no prontuário', async () => {
    test.skip(!idPaciente, 'Paciente não criado.');
    const api = await apiAutenticada(PERFIS_E2E.profissional);
    expect((await api.get(`/api/pacientes/${idPaciente}/prontuario`)).status()).toBe(404);
    expect((await api.get('/api/pacientes/00000000-0000-4000-8000-000000000000/prontuario')).status()).toBe(404);
    await api.dispose();
  });

  test('PROFISSIONAL vê apenas projeção mínima em /agenda/pacientes', async () => {
    const api = await apiAutenticada(PERFIS_E2E.profissional);
    const resposta = await api.get('/api/agenda/pacientes');
    expect(resposta.status()).toBe(200);
    const corpo = await resposta.json();
    const lista = Array.isArray(corpo) ? corpo : (corpo.dados ?? corpo.pacientes ?? []);
    for (const item of lista) {
      expect(Object.keys(item).sort()).not.toContain('cpf');
      expect(Object.keys(item).sort()).not.toContain('historico_clinico');
      expect(Object.keys(item).sort()).not.toContain('telefone');
    }
    await api.dispose();
  });

  test('ADMIN exclui o paciente de teste (limpeza) e ele some da listagem', async () => {
    test.skip(!idPaciente, 'Paciente não criado.');
    const api = await apiAutenticada(PERFIS_E2E.admin);
    const exclusao = await api.delete(`/api/pacientes/${idPaciente}`);
    expect([200, 204]).toContain(exclusao.status());
    expect((await api.get(`/api/pacientes/${idPaciente}`)).status()).toBe(404);
    await api.dispose();
  });
});
