import { test, expect } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, timezoneId: 'UTC' });

test('регистрация подтверждает адрес перед переходом к согласию OAuth', async ({ page }) => {
  const next = '/oauth/authorize?client_id=test&state=signup';
  const attempts = [];
  await page.route('**/api/auth/register', async (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (!body.code) return route.fulfill({ status: 202, json: { verificationRequired: true } });
    if (body.code === '012345') return route.fulfill({ status: 201, json: { user: { id: 'test' } } });
    return route.fulfill({ status: 400, json: { error: {
      code: 'invalid_verification_code',
      message: 'The verification code is incorrect.',
    } } });
  });
  await page.route('**/oauth/authorize?*', (route) => route.fulfill({ body: 'OAuth' }));

  await page.goto(`/login?join=1&next=${encodeURIComponent(next)}`);
  await page.getByLabel('Почта', { exact: true }).fill('typo@example.test');
  await page.getByLabel('Пароль', { exact: true }).fill('signup-test-password');
  await page.getByLabel('Пароль ещё раз').fill('signup-test-password');
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();

  const code = page.getByLabel('Код из письма');
  await expect(code).toBeFocused();
  await expect(page).toHaveURL(/\/login\?join=1/);
  await expect(page.getByText('typo@example.test', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Пароль', { exact: true })).toBeHidden();
  const language = page.getByRole('combobox', { name: 'Язык приложения' });
  await expect(language).toHaveValue('system');
  await language.selectOption('ru');
  await expect(page.getByRole('heading', { name: 'Подтверждение почты' })).toBeVisible();
  await expect(page.getByText('typo@example.test', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подтвердить почту' })).toBeVisible();

  await page.getByRole('button', { name: 'Изменить адрес' }).click();
  const address = page.getByLabel('Почта', { exact: true });
  await expect(address).toBeFocused();
  await language.selectOption('system');
  await expect(page.getByRole('button', { name: 'Войти' })).toBeVisible();
  await address.fill('signup@example.test');
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
  await expect(code).toBeFocused();
  await expect(page.getByText('signup@example.test', { exact: false })).toBeVisible();

  await language.selectOption('en');
  await expect(page.getByRole('heading', { name: 'Email verification' })).toBeVisible();
  const translatedCode = page.getByLabel('Code from the email');
  const verify = page.getByRole('button', { name: 'Verify email' });
  const resend = page.waitForResponse((response) => response.url().endsWith('/api/auth/register'));
  await page.getByRole('button', { name: 'Resend code' }).click();
  expect((await resend).status()).toBe(202);
  await expect(page.getByRole('status')).toContainText('We sent the code again.');

  await translatedCode.fill('12345');
  await verify.click();
  await expect(page.getByRole('alert')).toHaveText('Enter the six-digit code.');
  await translatedCode.fill('123456');
  await verify.click();
  await expect(page.getByRole('alert')).toHaveText('The verification code is incorrect.');
  await expect(translatedCode).toBeVisible();
  await translatedCode.fill('012345');
  await verify.click();
  await expect(page).toHaveURL(next);

  expect(attempts).toEqual([
    { email: 'typo@example.test', password: 'signup-test-password', locale: 'ru', detectedLocale: 'ru' },
    { email: 'signup@example.test', password: 'signup-test-password', locale: 'ru', detectedLocale: 'ru' },
    { email: 'signup@example.test', password: 'signup-test-password', locale: 'en', detectedLocale: 'ru' },
    { email: 'signup@example.test', password: 'signup-test-password', locale: 'en', detectedLocale: 'ru', code: '123456' },
    { email: 'signup@example.test', password: 'signup-test-password', locale: 'en', detectedLocale: 'ru', code: '012345' },
  ]);
});

test('локальная регистрация без проверки почты остаётся внутри Кизуны', async ({ page }) => {
  const address = `signup-local-${Date.now()}@example.test`;
  await page.goto('/login?join=1&next=https%3A%2F%2Fexample.test%2F');
  await page.getByLabel('Почта', { exact: true }).fill(address);
  await page.getByLabel('Пароль', { exact: true }).fill('signup-test-password');
  await page.getByLabel('Пароль ещё раз').fill('signup-test-password');
  const registration = page.waitForResponse((response) => response.url().endsWith('/api/auth/register'));
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
  expect((await registration).status()).toBe(201);
  await expect(page).toHaveURL('/');
  expect((await page.request.get('/api/auth/me')).ok()).toBe(true);
});
