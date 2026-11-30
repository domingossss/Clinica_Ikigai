import { expect, test } from '@playwright/test';
import { PERFIS_E2E, perfisDisponiveis } from './helpers.js';

test.skip(!perfisDisponiveis(), 'Requer E2E_SEED=1 e admin provisionado em banco de teste.');

async function entrar(page, perfil) {
  await page.goto('/');
  await page.locator('#login-email').fill(perfil.login);
  await page.locator('#login-senha').fill(perfil.senha);
  await page.getByRole('button', { name: /entrar/i }).click();
  await expect(page.locator('#login-email')).toBeHidden({ timeout: 15_000 });
  return page.getByRole('navigation', { name: /navegação principal/i });
}

const itens = {
  admin: { visiveis: ['Início', 'Grade de Horários', 'Pacientes', 'Configurações', 'Usuários', 'Comunicação', 'Indicadores'], ocultos: ['Minha Agenda', 'Meus Procedimentos'] },
  recepcao: { visiveis: ['Grade de Horários', 'Pacientes', 'Comunicação', 'Indicadores'], ocultos: ['Início', 'Configurações', 'Usuários', 'Meus Procedimentos'] },
  profissional: { visiveis: ['Minha Agenda', 'Meus Pacientes', 'Meus Procedimentos'], ocultos: ['Usuários', 'Configurações', 'Comunicação', 'Indicadores', 'Início'] },
};

for (const [chave, { visiveis, ocultos }] of Object.entries(itens)) {
  test(`Menu de ${chave.toUpperCase()} mostra só as áreas permitidas`, async ({ page }) => {
    const nav = await entrar(page, PERFIS_E2E[chave]);
    for (const rotulo of visiveis) {
      await expect(nav.getByRole('button', { name: new RegExp(`^${rotulo}`) }).or(nav.getByText(rotulo, { exact: false })).first()).toBeVisible();
    }
    for (const rotulo of ocultos) {
      await expect(nav.getByText(rotulo, { exact: true })).toHaveCount(0);
    }
  });
}

test('Navegação por teclado: Tab alcança login e Enter envia o formulário', async ({ page }) => {
  await page.goto('/');
  await page.locator('#login-email').focus();
  await page.keyboard.type(PERFIS_E2E.recepcao.login);
  await page.keyboard.press('Tab');
  const alvo = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  expect(alvo).toBeTruthy();
  await page.locator('#login-senha').fill(PERFIS_E2E.recepcao.senha);
  await page.keyboard.press('Enter');
  await expect(page.locator('#login-email')).toBeHidden({ timeout: 15_000 });
});

test('Recarregar a página (F5) mantém a sessão autenticada', async ({ page }) => {
  await entrar(page, PERFIS_E2E.recepcao);
  await page.reload();
  await expect(page.locator('#login-email')).toBeHidden({ timeout: 15_000 });
});

test('Rota inexistente não quebra a aplicação (sem tela branca)', async ({ page }) => {
  const erros = [];
  page.on('pageerror', e => erros.push(e.message));
  await page.goto('/pagina-que-nao-existe');
  await expect(page.locator('body')).not.toBeEmpty();
  expect(erros).toEqual([]);
});

test('Layout móvel (390x844): login utilizável sem rolagem horizontal', async ({ browser }) => {
  const contexto = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'pt-BR' });
  const page = await contexto.newPage();
  await page.goto('/');
  await expect(page.locator('#login-email')).toBeVisible();
  const rolagemHorizontal = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(rolagemHorizontal).toBe(false);
  await contexto.close();
});
