import { expect, test } from '@playwright/test';

const EMAIL_ADMIN = process.env.E2E_ADMIN_EMAIL;
const SENHA_ADMIN = process.env.E2E_ADMIN_PASSWORD;

test.describe('Autenticação (navegador real: front + API + cookies HttpOnly)', () => {
  test('tela de login carrega com campos acessíveis e sem erros de console', async ({ page }) => {
    const errosConsole = [];
    page.on('pageerror', erro => errosConsole.push(erro.message));
    await page.goto('/');
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(page.locator('#login-senha')).toBeVisible();
    await expect(page.getByRole('button', { name: /entrar/i })).toBeVisible();
    await expect(page.getByText(/esqueci minha senha/i)).toBeVisible();
    expect(errosConsole).toEqual([]);
  });

  test('formulário vazio não autentica e permanece na tela de login', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: /entrar/i }).click();
    await expect(page.locator('#login-email')).toBeVisible();
    await expect(page.locator('#login-senha')).toBeVisible();
  });

  test('credenciais inválidas exibem alerta genérico (sem enumerar usuário)', async ({ page }) => {
    await page.goto('/');
    await page.locator('#login-email').fill('usuario.inexistente');
    await page.locator('#login-senha').fill('SenhaErrada#123');
    await page.getByRole('button', { name: /entrar/i }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page.locator('#login-senha')).toBeVisible();
  });

  test('API protegida responde 401 sem sessão', async ({ request }) => {
    const resposta = await request.get('/api/pacientes');
    expect(resposta.status()).toBe(401);
  });

  test('ADMIN autentica, vê a área logada e encerra a sessão', async ({ page }) => {
    test.skip(!EMAIL_ADMIN || !SENHA_ADMIN, 'Defina E2E_ADMIN_EMAIL e E2E_ADMIN_PASSWORD (admin provisionado em banco isolado).');
    await page.goto('/');
    await page.locator('#login-email').fill(EMAIL_ADMIN);
    await page.locator('#login-senha').fill(SENHA_ADMIN);
    await page.getByRole('button', { name: /entrar/i }).click();
    await expect(page.locator('#login-email')).toBeHidden({ timeout: 15_000 });

    const sessao = await page.request.get('/api/pacientes');
    expect(sessao.status()).toBe(200);

    await page.getByRole('button', { name: /sair/i }).first().click();
    await expect(page.locator('#login-email')).toBeVisible({ timeout: 15_000 });

    const aposSair = await page.request.get('/api/pacientes');
    expect(aposSair.status()).toBe(401);
  });
});
