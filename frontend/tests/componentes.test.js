import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const raizFrontend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let viteServer;

before(async () => {
  viteServer = await createServer({
    root: raizFrontend,
    logLevel: 'silent',
    clearScreen: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
  });
});

after(async () => {
  if (viteServer) {
    await viteServer.close();
  }
});

test('UI React: TelaLogin renderiza formulário acessível, banners de alerta/sucesso e botão de recuperação', async () => {
  const { default: TelaLogin } = await viteServer.ssrLoadModule('/src/components/TelaLogin.tsx');
  const html = renderToStaticMarkup(
    React.createElement(TelaLogin, {
      onLoginSuccess: () => {},
      onEsqueciSenha: () => {},
      avisoSucesso: 'Senha definida com sucesso!',
      avisoAlerta: 'Sua sessão expirou.',
    })
  );

  assert.match(html, /role="status"/);
  assert.match(html, /Senha definida com sucesso!/);
  assert.match(html, /role="alert"/);
  assert.match(html, /Sua sessão expirou\./);
  assert.match(html, /type="password"/);
  assert.match(html, /Esqueci minha senha/i);
});

test('UI React: ModalRequisitos renderiza dialog ARIA com lista de requisitos pendentes e atendidos', async () => {
  const { default: ModalRequisitos } = await viteServer.ssrLoadModule('/src/components/ModalRequisitos.tsx');
  const html = renderToStaticMarkup(
    React.createElement(ModalRequisitos, {
      dados: {
        titulo: 'Requisitos pendentes',
        subtitulo: 'Corrija os itens abaixo antes de prosseguir.',
        itens: [
          { texto: 'Mínimo de 8 caracteres', atendido: true },
          { texto: 'Ao menos 1 caractere especial', atendido: false },
        ],
      },
      onFechar: () => {},
    })
  );

  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
  assert.match(html, /Mínimo de 8 caracteres/);
  assert.match(html, /Ao menos 1 caractere especial/);
});

test('UI React: ChecklistSenha exibe os 5 critérios de senha forte', async () => {
  const { default: ChecklistSenha } = await viteServer.ssrLoadModule('/src/components/ChecklistSenha.tsx');
  const html = renderToStaticMarkup(
    React.createElement(ChecklistSenha, { senha: 'Ab1', confirmacao: 'Ab1' })
  );

  assert.match(html, /8 caracteres/i);
  assert.match(html, /maiúscula/i);
  assert.match(html, /minúscula/i);
  assert.match(html, /número/i);
  assert.match(html, /especial/i);
});

test('UI React: GradeClinica renderiza seletor rotulado e cabeçalho do expediente semanal', async () => {
  const { default: GradeClinica } = await viteServer.ssrLoadModule('/src/components/GradeClinica.tsx');
  const html = renderToStaticMarkup(React.createElement(GradeClinica));

  assert.match(html, /Expediente semanal da clínica/);
  assert.match(html, /for="grade-clinica-dia"/);
  assert.match(html, /id="grade-clinica-dia"/);
});

test('UI React: Inicio renderiza resumo do dia com botão Abrir agenda e estado acessível de carregamento', async () => {
  const { default: Inicio } = await viteServer.ssrLoadModule('/src/components/Inicio.tsx');
  const html = renderToStaticMarkup(React.createElement(Inicio, { onAbrirAgenda: () => {} }));

  assert.match(html, /Resumo do dia/);
  assert.match(html, /Abrir agenda/);
  assert.match(html, /role="status"/);
});

test('UI React: ModalReagendarAgendamento e ModalBloqueioHorario renderizam diálogos acessíveis com htmlFor/id e role=alert', async () => {
  const { default: ModalReagendar } = await viteServer.ssrLoadModule('/src/components/ModalReagendarAgendamento.tsx');
  const { default: ModalBloqueio } = await viteServer.ssrLoadModule('/src/components/ModalBloqueioHorario.tsx');

  const htmlReagendar = renderToStaticMarkup(
    React.createElement(ModalReagendar, {
      dialogoRef: { current: null },
      agendamento: {
        paciente_nome: 'Maria Teste',
        profissional_nome: 'Dra. Ana',
        servico_nome: 'Acupuntura',
        duracao_minutos: 60,
        horario_inicio: '09:00',
        horario_fim: '10:00',
      },
      reagendarErro: 'Horário indisponível.',
      reagendarData: '2026-12-01',
      onChangeData: () => {},
      slotsReagendamento: ['09:00', '10:00'],
      horarioReagendamentoEfetivo: '09:00',
      onChangeHorario: () => {},
      janelasReagendamento: [[480, 1080]],
      reagendarMotivo: '',
      onChangeMotivo: () => {},
      reagendando: false,
      onFechar: () => {},
      onSubmit: () => {},
    })
  );

  assert.match(htmlReagendar, /role="dialog"/);
  assert.match(htmlReagendar, /role="alert"/);
  assert.match(htmlReagendar, /for="reagendar-nova-data"/);
  assert.match(htmlReagendar, /id="reagendar-nova-data"/);

  const htmlBloqueio = renderToStaticMarkup(
    React.createElement(ModalBloqueio, {
      dialogoRef: { current: null },
      profissionais: [{ id: 1, nome: 'Dra. Ana', especialidade: 'Acupuntura' }],
      bloqueioErro: 'Conflito de horário.',
      bloqueioProfissionalId: 1,
      onChangeProfissionalId: () => {},
      bloqueioData: '2026-12-01',
      onChangeData: () => {},
      bloqueioInicio: '12:00',
      onChangeInicio: () => {},
      bloqueioFim: '13:00',
      onChangeFim: () => {},
      slotsInicio: ['12:00', '13:00'],
      slotsFimBloqueio: ['13:00', '14:00'],
      bloqueioMotivo: 'Almoço',
      onChangeMotivo: () => {},
      bloqueando: false,
      onFechar: () => {},
      onSubmit: () => {},
    })
  );

  assert.match(htmlBloqueio, /role="dialog"/);
  assert.match(htmlBloqueio, /role="alert"/);
  assert.match(htmlBloqueio, /for="bloqueio-motivo"/);
  assert.match(htmlBloqueio, /id="bloqueio-motivo"/);
});
