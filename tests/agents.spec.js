import { test, expect } from '@playwright/test';

// Раздел «ИИ-агенты (MCP)»: адрес /mcp, личный токен показывается один раз и
// работает в MCP, отключение из списка сразу закрывает агенту доступ.
test('settings create a personal MCP token, list the agent and disconnect it', async ({ page, request, baseURL }) => {
  await page.goto('/#settings');
  const section = page.locator('#agents-settings');
  await expect(section.locator('#agents-mcp-url')).toHaveText(`${new URL(baseURL).origin}/mcp`);
  await section.locator('.agents-howto summary').click();
  await expect(section.locator('#agents-howto')).toContainText('claude mcp add --transport http kizuna');

  page.once('dialog', dialog => dialog.accept('Скрипт e2e'));
  await section.locator('#agents-create-token').click();
  const token = section.locator('#agents-token');
  await expect(token).toHaveText(/^kz_/);
  const item = section.locator('.agents-item', { hasText: 'Скрипт e2e' });
  await expect(item).toContainText('ещё не заходил');

  const mcp = () => request.post('/mcp', { headers: { Authorization: `Bearer ${tokenValue}` }, data: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
  const tokenValue = await token.textContent();
  expect((await mcp()).status()).toBe(200);

  page.once('dialog', dialog => dialog.accept());
  await item.getByRole('button', { name: 'Отключить' }).click();
  await expect(item).toHaveCount(0);
  expect((await mcp()).status()).toBe(401);
});
