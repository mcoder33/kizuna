import { test, expect } from '@playwright/test';

// «Поделиться» на Android и ярлык «Записать» ведут на «#today?capture=…».
test('текст из «Поделиться» попадает в поле записи, а параметр уходит из адреса', async ({ page }) => {
  await page.goto('/share?text=' + encodeURIComponent('Купить батарейки'));
  await expect(page.locator('#capture-form')).toContainText('Купить батарейки');
  await expect(page).toHaveURL(/#today$/);
});
