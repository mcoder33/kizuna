import { test, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { E2E_EMAIL, E2E_STORAGE } from './fixtures/e2e-account.js';
import { E2E_DB } from './fixtures/e2e-env.js';
import { registerDaySummaryHistoryClock } from '../server/day-summary-history.js';

test('two devices show their own hour for the same external meeting', async ({ browser, baseURL, request }) => {
  const previous = (await (await request.get('/api/settings')).json()).settings;
  await request.put('/api/settings', {
    data: { locale: 'ru', requestedTimeZone: 'system', detectedTimeZone: 'America/New_York' },
  });
  const db = new Database(E2E_DB);
  registerDaySummaryHistoryClock(db);
  const user = db.prepare('SELECT id FROM users WHERE email=?').get(E2E_EMAIL);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Samara' }).format(new Date());
  const account = 'device-zone-fixture';
  db.prepare(`INSERT INTO calendar_accounts(id,user_id,provider,preset,label,mode,server_url,username,credentials_enc,calendars_json,synced_at,created_at)
    VALUES(?,?,'caldav','yandex','Рабочий','full','https://example.test','fixture','unused','[]',datetime('now'),datetime('now'))`).run(account, user.id);
  db.prepare(`INSERT INTO calendar_events(id,account_id,calendar_id,uid,title,start_at,end_at,all_day,busy,href,updated_at)
    VALUES('device-zone-event',?,'work','event','Проверочная встреча',?,?,0,1,'https://example.test/event',datetime('now'))`)
    .run(account, date + 'T07:00:00.000Z', date + 'T07:30:00.000Z');

  const open = async timezoneId => {
    const context = await browser.newContext({ baseURL, storageState: E2E_STORAGE, timezoneId });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(date + 'T09:08:00Z'));
    await page.route('**/api/day', route => route.continue({ url: route.request().url() + '?date=' + date }));
    await page.goto('/#today');
    return { context, page };
  };
  let samara, cloud;
  const timeRow = page => page.locator('.day-row', { hasText: 'Проверочная встреча' }).locator('.day-time');
  try {
    samara = await open('Europe/Samara');
    await expect(timeRow(samara.page)).toHaveText('11:00');
    cloud = await open('America/New_York');
    await expect(timeRow(cloud.page)).toHaveText('02:00');
    // A fresh calendar request, not just the already rendered DOM.
    await samara.page.reload();
    await expect(timeRow(samara.page)).toHaveText('11:00');
    const saved = (await (await request.get('/api/settings')).json()).settings;
    expect(saved.detectedTimeZone).toBe('America/New_York');

    await request.put('/api/settings', { data: { requestedTimeZone: 'Europe/Samara' } });
    await cloud.page.reload();
    await expect(timeRow(cloud.page)).toHaveText('11:00');
  } finally {
    await samara?.context.close();
    await cloud?.context.close();
    db.prepare('DELETE FROM calendar_events WHERE account_id=?').run(account);
    db.prepare('DELETE FROM calendar_accounts WHERE id=?').run(account);
    db.close();
    await request.put('/api/settings', {
      data: { locale: previous.locale, requestedTimeZone: previous.requestedTimeZone, detectedTimeZone: previous.detectedTimeZone },
    });
  }
});
