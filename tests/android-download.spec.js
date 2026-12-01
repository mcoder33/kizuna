import { test, expect } from '@playwright/test';

// Страница загрузки Android открыта гостю, ведёт на APK и переведена целиком.
test('guest Android download page links to the APK and is fully translated', async ({ browser, baseURL }) => {
  for (const [locale, button] of [['ru-RU', 'Скачать для Android'], ['en-US', 'Download for Android']]) {
    // Язык гостя сначала берётся по часовому поясу, поэтому пояс нейтральный.
    const context = await browser.newContext({ locale, timezoneId: 'UTC', baseURL });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    expect((await page.goto('/public/android-download.html')).status()).toBe(200);
    const link = page.getByRole('link', { name: button });
    await expect(link).toHaveAttribute('href', '/public/downloads/Kizuna-android.apk');
    if (locale !== 'ru-RU') expect(await page.locator('main').innerText()).not.toMatch(/[А-Яа-яЁё]/);
    const apk = await page.request.get('/public/downloads/Kizuna-android.apk');
    expect(apk.status()).toBe(200);
    expect(apk.headers()['content-type']).toBe('application/vnd.android.package-archive');
    expect(errors).toEqual([]);
    await context.close();
  }
});
