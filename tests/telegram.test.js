import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { entitiesToMarkdown, composeCapture, resultText, BOT_AVATAR_PATH } from '../server/telegram.js';
import { changeSummaryPreferences } from '../server/telegram-day-summary.js';
import { notify, wakeSnoozed } from '../server/notifications.js';
import { authed } from './helpers/auth.js';
import { fakeModelService } from './helpers/fake-model.js';
import { createFakeTelegram } from './helpers/fake-telegram.js';

// Telegram — второй вход в журнал: написанное боту разбирается так же, как
// запись с главной. Telegram здесь поддельный (tests/helpers/fake-telegram.js),
// опрос крутится руками: pollOnce забирает сообщения, flush складывает пачки.
// Локальный .env не должен подменять бота или адрес Кизуны: файл тестов идёт
// своим процессом, и чистка окружения здесь больше никого не задевает.
for (const name of ['PAGENT_TELEGRAM_BOT_TOKEN', 'PAGENT_TELEGRAM_API_BASE', 'PAGENT_PUBLIC_URL', 'PAGENT_TELEGRAM_DAY_SUMMARY_USER_IDS']) delete process.env[name];
// «Сейчас» у тестов — в будущем: аренду задания разбора база сверяет с
// настоящими часами, и прошедшее время просрочило бы её сразу.
const NOW = new Date('2031-09-24T09:00:00Z'); // 13:00 в Самаре
const unix = date => Math.floor(date.getTime() / 1000);

function fixture({ now = () => NOW, databasePath, fake = createFakeTelegram(), telegramOptions = {}, publicUrl, pushTransport, audit } = {}) {
  const file = databasePath || path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-telegram-')), 'test.sqlite');
  const app = createApp({ aiService: fakeModelService({ now }), databasePath: file, now, securityOptions: { publicUrl }, telegramFetch: fake.fetch, pushTransport, audit, telegramOptions: { groupWindowMs: 0, ...telegramOptions } });
  return { app, api: authed(app), fake, db: app.database, databasePath: file };
}
async function eventually(assertion, timeout = 3000) {
  const until = Date.now() + timeout;
  let lastError;
  while (Date.now() < until) {
    try { return await assertion(); } catch (error) { lastError = error; await new Promise(resolve => setTimeout(resolve, 10)); }
  }
  throw lastError;
}
// Привязка — как у человека: токен в «Ключах», «Подключить», /start с кодом.
async function connect(ctx, { headers = {} } = {}) {
  await ctx.api.put('/api/settings').send({ telegramBotToken: ctx.fake.token }).expect(200);
  let request = ctx.api.post('/api/telegram/link');
  for (const [name, value] of Object.entries(headers)) request = request.set(name, value);
  const link = (await request.send({}).expect(201)).body;
  const code = new URL(link.url).searchParams.get('start');
  ctx.fake.push({ text: `/start ${code}` });
  await ctx.app.telegram.pollOnce();
  return { ...link, code };
}
async function deliver(app) {
  await app.telegram.pollOnce();
  await app.telegram.flush({ force: true });
}
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;

async function reminderContext(t, start = '2031-09-24T05:00:00Z') {
  let clock = new Date(start);
  t.mock.timers.enable({ apis: ['Date'], now: clock.getTime() });
  const ctx = fixture({ now: () => clock, publicUrl: 'https://kizuna.example.com', telegramOptions: { prepareReportImage: async () => null } });
  t.after(() => ctx.db.close());
  await connect(ctx, { headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'kizuna.example.com' } });
  const add = async (raw, due) => (await ctx.api.post('/api/captures')
    .send({ raw, due: { date: '2031-09-24', ...due } }).expect(201)).body.entry;
  const begin = ctx.fake.sent.length;
  const messages = () => ctx.fake.said().slice(begin).filter(item => item.method === 'sendMessage');
  return { ...ctx, add, messages, setNow: value => { clock = new Date(value); } };
}

test('в Telegram утренний отчёт заменяет короткую сводку и отдельные дела без времени', async t => {
  const { app, api, db, add, messages } = await reminderContext(t);
  changeSummaryPreferences(db, api.user.id, { type: 'enabled', phase: 'morning', value: true }, { now: new Date('2031-09-23T00:00:00Z') });
  await add('Заказать лампочки', {});
  await add('Сверить смету', { time: '09:15', remind: 15 });
  await app.reminders.tick();
  await app.notificationTick();
  assert.equal(messages().length, 2);
  assert.equal(messages().filter(item => item.text.includes('Заказать лампочки')).length, 1);
  assert.ok(messages().some(item => item.text.startsWith('Сверить смету')));
  const feed = (await api.get('/api/notifications').expect(200)).body.notifications;
  assert.equal(feed.filter(item => item.kind === 'reminder').length, 2);
  assert.ok(feed.some(item => item.kind === 'digest'));
});

test('утренний отчёт приходит один раз и при разных часах сводки и напоминаний', async t => {
  const ctx = await reminderContext(t);
  const change = patch => changeSummaryPreferences(ctx.db, ctx.api.user.id, patch, { now: new Date('2031-09-23T00:00:00Z') });
  change({ type: 'enabled', phase: 'morning', value: true });
  change({ type: 'time', phase: 'morning', value: '10:00' });
  await ctx.add('Заказать лампочки', {});
  await ctx.app.reminders.tick();
  await ctx.app.notificationTick();
  assert.equal(ctx.messages().length, 0);
  ctx.setNow('2031-09-24T06:00:00Z');
  await ctx.app.notificationTick();
  assert.equal(ctx.messages().length, 1);
  assert.match(ctx.messages()[0].text, /Заказать лампочки/);
  ctx.setNow('2031-09-24T08:00:00Z');
  notify(ctx.db, { userId: ctx.api.user.id, kind: 'digest', text: 'Повторная сводка' });
  await ctx.app.notificationsDelivered();
  assert.equal(ctx.messages().length, 1);
});

test('без утреннего отчёта Telegram сохраняет напоминание и короткую сводку', async t => {
  const { app, add, messages } = await reminderContext(t);
  await add('Заказать лампочки', {});
  await app.reminders.tick();
  await app.notificationTick();
  assert.equal(messages().length, 2);
  assert.ok(messages().some(item => item.text.startsWith('Доброе утро:')));
  assert.ok(messages().some(item => item.text.startsWith('Заказать лампочки')));
});

const actionLabels = message => message.markup?.inline_keyboard.flat().map(button => button.text) || [];
async function press(ctx, message, label, overrides = {}) {
  const button = message.markup?.inline_keyboard.flat().find(item => item.text === label);
  assert.ok(button?.callback_data, 'Нет кнопки «' + label + '»');
  assert.ok(Buffer.byteLength(button.callback_data) <= 64);
  ctx.fake.pushCallback(button.callback_data, {
    message: { message_id: message.messageId, chat: { id: message.chatId, type: 'private' }, text: message.text },
    ...overrides,
  });
  const before = ctx.fake.sent.length;
  await ctx.app.telegram.pollOnce();
  const replies = ctx.fake.said().slice(before);
  assert.ok(replies.some(item => item.method === 'answerCallbackQuery'));
  return replies.find(item => item.method === 'editMessageText');
}

async function dueTask(t, due = {}) {
  const ctx = await reminderContext(t, '2031-09-24T09:00:00Z');
  const task = await ctx.add('Купить лампочки', { time: '13:15', remind: 15, ...due });
  await ctx.app.reminders.tick();
  await ctx.app.notificationsDelivered();
  const alert = ctx.messages()[0];
  const note = () => ctx.db.prepare("SELECT * FROM notifications WHERE capture_id=? AND kind='reminder'").get(task.id);
  const entry = async () => (await ctx.api.get('/api/captures/' + task.id).expect(200)).body.entry;
  return { ...ctx, task, alert, note, entry };
}

test('дело можно выполнить из личного Telegram один раз, сохранив ссылку на карточку', async t => {
  const ctx = await dueTask(t);
  assert.deepEqual(actionLabels(ctx.alert).sort(), ['Отложить', 'Выполнить', 'Отменить', 'Открыть в Кизуне'].sort());
  const done = await press(ctx, ctx.alert, 'Выполнить');
  assert.match(done.text, /Выполнено/);
  assert.deepEqual(actionLabels(done), ['Открыть в Кизуне']);
  assert.equal((await ctx.entry()).projections.find(item => item.type === 'task').completion.completed, true);
  assert.ok(ctx.note().dismissed_at);
  await press(ctx, ctx.alert, 'Выполнить');
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM ledger_events WHERE capture_id=? AND event_type='completed'").get(ctx.task.id).n, 1);
});

test('нельзя выполнить дело из другого чата, сообщения или после смены привязки', async t => {
  const ctx = await dueTask(t);
  const { alert } = ctx;
  await press(ctx, alert, 'Выполнить', { from: { id: 111 } });
  await press(ctx, alert, 'Выполнить', { message: { message_id: alert.messageId + 1, chat: { id: alert.chatId, type: 'private' } } });
  ctx.db.prepare('UPDATE telegram_links SET linked_at=? WHERE user_id=?').run('2031-09-24T09:10:00Z', ctx.api.user.id);
  await press(ctx, alert, 'Выполнить');
  assert.equal((await ctx.entry()).projections.find(item => item.type === 'task').completion.completed, false);
  assert.equal(ctx.note().dismissed_at, null);
});

test('в Telegram кнопка «Выполнить» закрывает только один день повтора', async t => {
  const ctx = await dueTask(t, { repeat: { freq: 'daily' } });
  await press(ctx, ctx.alert, 'Выполнить');
  const entry = await ctx.entry();
  assert.deepEqual(entry.interpretation.classification.entities.schedule.skip, ['2031-09-24']);
  assert.ok(ctx.app.reminders.upcoming(ctx.api.user.id).some(item => item.date === '2031-09-25'));
});

for (const [label, until] of [['15 минут', '2031-09-24T09:15:00Z'], ['1 час', '2031-09-24T10:00:00Z'], ['На завтра', '2031-09-25T09:00:00Z']]) {
  test('Telegram позволяет отложить напоминание без изменения срока, вариант «' + label + '»', async t => {
    const ctx = await dueTask(t);
    const menu = await press(ctx, ctx.alert, 'Отложить');
    assert.deepEqual(actionLabels(menu), ['15 минут', '1 час', 'На завтра', 'Назад', 'Открыть в Кизуне']);
    const result = await press(ctx, menu, label);
    assert.match(result.text, /Напомню/);
    assert.equal(ctx.note().snoozed_until, new Date(until).toISOString());
    assert.equal((await ctx.entry()).interpretation.classification.entities.schedule.time, '13:15');
    ctx.setNow(until);
    await ctx.app.notificationTick();
    const messages = ctx.messages().filter(item => item.text.includes('Купить лампочки'));
    assert.equal(messages.length, 2);
    assert.ok(actionLabels(messages[1]).includes('Отложить'));
    assert.doesNotMatch(messages[1].text, /через -/);
    await press(ctx, ctx.alert, 'Выполнить');
    assert.equal(ctx.note().dismissed_at, null);
    assert.equal(ctx.note().snooze_count, 1);
  });
}

test('Telegram позволяет отменить напоминание, не закрывая дело', async t => {
  const ctx = await dueTask(t);
  const menu = await press(ctx, ctx.alert, 'Отложить');
  const back = await press(ctx, menu, 'Назад');
  assert.deepEqual(actionLabels(back), actionLabels(ctx.alert));
  const cancelled = await press(ctx, back, 'Отменить');
  assert.match(cancelled.text, /Напоминание отменено/);
  assert.ok(ctx.note().dismissed_at);
  assert.equal((await ctx.entry()).projections.find(item => item.type === 'task').completion.completed, false);
});

test('Telegram не завершает перенесённое дело по устаревшей кнопке', async t => {
  const ctx = await dueTask(t);
  await ctx.api.post('/api/captures/' + ctx.task.id + '/corrections')
    .send({ patch: { schedule: { date: '2031-09-25', time: '13:15' } } }).expect(200);
  const edited = await press(ctx, ctx.alert, 'Выполнить');
  assert.match(edited.text, /Дело уже изменилось/);
  assert.equal((await ctx.entry()).projections.find(item => item.type === 'task').completion.completed, false);
});

test('Telegram не присылает отложенное напоминание после переноса дела', async t => {
  const ctx = await dueTask(t);
  const menu = await press(ctx, ctx.alert, 'Отложить');
  await press(ctx, menu, '1 час');
  await ctx.api.post('/api/captures/' + ctx.task.id + '/corrections')
    .send({ patch: { schedule: { date: '2031-09-25', time: '13:15' } } }).expect(200);
  ctx.setNow('2031-09-24T10:00:00Z');
  await ctx.app.notificationTick();
  assert.equal(ctx.messages().length, 1);
});

test('при повторной доставке после перезапуска старая кнопка отложить в Telegram не действует', async t => {
  const ctx = await dueTask(t);
  const next = fixture({ databasePath: ctx.databasePath, fake: ctx.fake });
  t.after(() => next.db.close());
  const menu = await press(next, ctx.alert, 'Отложить');
  await press(next, menu, '15 минут');
  await press(next, menu, '1 час');
  assert.equal(ctx.note().snoozed_until, '2031-09-24T09:15:00.000Z');
  assert.equal(ctx.note().snooze_count, 1);
});

test('Telegram позволяет отложить на завтра по местному времени через смену суток и смещение часов', async t => {
  const ctx = await reminderContext(t, '2031-03-29T12:00:00Z');
  await ctx.api.put('/api/settings').send({ requestedTimeZone: 'Europe/Berlin', locale: 'en' }).expect(200);
  await ctx.add('Позвонить', { date: '2031-03-29', time: '13:15', remind: 15 });
  await ctx.app.reminders.tick();
  await ctx.app.notificationsDelivered();
  const menu = await press(ctx, ctx.messages()[0], 'Snooze');
  const result = await press(ctx, menu, 'Tomorrow');
  assert.match(result.text, /remind you/);
  const wake = ctx.db.prepare("SELECT snoozed_until FROM notifications WHERE kind='reminder'").get();
  assert.equal(wake.snoozed_until, '2031-03-30T11:00:00.000Z');
});

test('у встречи остаётся только переход в Кизуну', async t => {
  const ctx = await reminderContext(t, '2031-09-24T09:00:00Z');
  const meeting = await ctx.add('Созвон', { time: '13:15', remind: 15 });
  await ctx.api.post('/api/captures/' + meeting.id + '/corrections')
    .send({ patch: { primaryType: 'meeting_event', completed: false } }).expect(200);
  await ctx.app.reminders.tick();
  await ctx.app.notificationsDelivered();
  assert.deepEqual(actionLabels(ctx.messages()[0]), ['Открыть в Кизуне']);
});

test('a personal notification goes to the linked personal chat with a localized app button', async () => {
  const ctx = fixture({ publicUrl: 'https://kizuna.example.com' });
  await ctx.api.put('/api/settings').send({ locale: 'en' }).expect(200);
  await connect(ctx, { headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'kizuna.example.com' } });
  const userId = ctx.api.user.id;
  const message = { title: 'Call Alice', body: 'Today, 11:00', url: '/#today?open=example' };

  await ctx.app.telegram.sendPersonalNotification(userId, message);
  const sent = ctx.fake.said().at(-1);
  assert.equal(sent.chatId, ctx.fake.user.id);
  assert.equal(sent.text, 'Call Alice\n\nToday, 11:00');
  assert.deepEqual(sent.markup, { inline_keyboard: [[{ text: 'Open in Kizuna', url: 'https://kizuna.example.com/#today?open=example' }]] });

  for (const url of ['https://external.example/#today', '//external.example/#today', '/login', '/#']) {
    await ctx.app.telegram.sendPersonalNotification(userId, { ...message, url });
    assert.equal(ctx.fake.said().at(-1).markup, null);
  }
  for (const appUrl of ['http://kizuna.example.com', 'https://user@kizuna.example.com', 'https://user:secret@kizuna.example.com', 'https://localhost', 'https://127.0.0.1', 'https://[::1]']) {
    ctx.db.prepare('UPDATE telegram_links SET app_url=? WHERE user_id=?').run(appUrl, userId);
    await ctx.app.telegram.sendPersonalNotification(userId, message);
    assert.equal(ctx.fake.said().at(-1).markup, null, appUrl);
  }
});

test('a personal notification skips unlinked, inactive and non-personal destinations and a missing bot', async () => {
  const ctx = fixture();
  const other = authed(ctx.app, { email: 'unlinked@kizuna.test', role: 'user' });
  await connect(ctx);
  const notifyUser = userId => ctx.app.telegram.sendPersonalNotification(userId, { title: 'Private notification' });
  const userId = ctx.api.user.id;
  const baseline = ctx.fake.sent.length;
  await notifyUser(other.user.id);
  assert.equal(ctx.fake.sent.length, baseline);

  ctx.db.prepare("UPDATE users SET status='blocked' WHERE id=?").run(userId);
  await notifyUser(userId);
  assert.equal(ctx.fake.sent.length, baseline);
  ctx.db.prepare("UPDATE users SET status='active' WHERE id=?").run(userId);

  ctx.db.prepare('UPDATE telegram_links SET chat_id=-100000 WHERE user_id=?').run(userId);
  await notifyUser(userId);
  assert.equal(ctx.fake.sent.length, baseline);
  ctx.db.prepare('UPDATE telegram_links SET chat_id=telegram_id WHERE user_id=?').run(userId);

  await ctx.api.put('/api/settings').send({ telegramBotToken: '' }).expect(200);
  await notifyUser(userId);
  assert.equal(ctx.fake.sent.length, baseline);
});

test('an admin Telegram alert requires the linked chat and only opens admin routes', async () => {
  const ctx = fixture({ publicUrl: 'https://kizuna.example.com' });
  await connect(ctx);
  const baseline = ctx.fake.sent.length;
  const chatId = ctx.fake.user.id;
  const message = { userId: ctx.api.user.id, text: 'Admin notification', url: '/#today' };

  await assert.rejects(ctx.app.telegram.sendAdminNotification({ ...message, chatId: chatId + 1 }), { status: 403 });
  assert.equal(ctx.fake.sent.length, baseline);

  await ctx.app.telegram.sendAdminNotification({ ...message, chatId });
  assert.deepEqual(ctx.fake.said().slice(baseline).map(({ chatId, text, markup }) => ({ chatId, text, markup })),
    [{ chatId, text: message.text, markup: null }]);
});

test('personal Telegram alerts follow the account setting, phone categories and quiet hours', async () => {
  const ctx = fixture({ publicUrl: 'https://kizuna.example.com' });
  await connect(ctx, { headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'kizuna.example.com' } });
  const userId = ctx.api.user.id;
  const other = authed(ctx.app, { email: 'other@kizuna.test', role: 'user' });
  const baseline = ctx.fake.sent.length;
  const emit = (text, extra = {}) => notify(ctx.db, { userId, kind: 'call', text, at: NOW.toISOString(), ...extra });
  const settings = async api => (await api.get('/api/settings').expect(200)).body.settings;

  assert.equal((await settings(ctx.api)).notifyTelegram, 'on');
  await ctx.api.put('/api/settings').send({ notifyTelegram: true }).expect(400);
  await ctx.api.put('/api/settings').send({ locale: 'en' }).expect(200);
  emit('Появилась встреча', { textTemplate: { source: 'Появилась встреча' }, meta: ['Today'], group: 'same' });
  emit('Merged row', { group: 'same' });
  emit('Bell only', { kind: 'event_added' });
  emit('Reminder', { kind: 'reminder' });
  emit('Invitation', { kind: 'invite' });
  await ctx.app.notificationsDelivered();

  const [alert, reminder, invitation] = ctx.fake.said().slice(baseline);
  assert.equal(ctx.fake.sent.length, baseline + 3);
  assert.equal(reminder.text, 'Reminder');
  assert.equal(invitation.text, 'Invitation');
  assert.equal(alert.text, 'A meeting was added\n\nToday');
  assert.deepEqual(alert.markup, { inline_keyboard: [[{ text: 'Open in Kizuna', url: 'https://kizuna.example.com/#today' }]] });

  await ctx.api.put('/api/settings').send({ quietHours: '12:00-14:00' }).expect(200);
  assert.ok(emit('Quiet hours'));
  await ctx.app.notificationsDelivered();
  assert.equal(ctx.fake.sent.length, baseline + 3);
  await ctx.api.put('/api/settings').send({ quietHours: 'off', notifyTelegram: 'off' }).expect(200);
  assert.equal((await settings(other)).notifyTelegram, 'on');
  assert.ok(emit('Disabled in settings'));
  await ctx.app.notificationsDelivered();
  assert.equal(ctx.fake.sent.length, baseline + 3);
});

test('a rolled-back notification cannot escape to the linked Telegram chat', async () => {
  const audit = [];
  const ctx = fixture({ audit: event => audit.push(event) });
  await connect(ctx);
  const baseline = ctx.fake.sent.length;
  const emit = text => notify(ctx.db, { userId: ctx.api.user.id, kind: 'call', text, at: NOW.toISOString() });
  const committed = ctx.db.transaction(() => emit('Committed'))();
  await ctx.app.notificationsDelivered();
  const { snoozedUntil } = (await ctx.api.post(`/api/notifications/${committed.id}/snooze`).send({ minutes: 1 }).expect(200)).body;

  assert.throws(ctx.db.transaction(() => {
    emit('Rolled back');
    assert.equal(wakeSnoozed(ctx.db, new Date(snoozedUntil)), 1);
    throw new Error('rollback');
  }), /rollback/);
  await ctx.app.notificationsDelivered();
  assert.deepEqual(ctx.fake.said().slice(baseline).map(item => item.text), ['Committed']);
  assert.equal(audit.some(event => event.event === 'notification_telegram_failed'), false);
});

test('notification flush waits for Telegram and push even when Telegram rejects the alert', async () => {
  const fake = createFakeTelegram();
  const available = fake.fetch;
  const started = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const pushed = [];
  const audit = [];
  const title = 'Sensitive notification text';
  fake.fetch = async (url, options) => {
    if (!url.endsWith('/sendMessage') || JSON.parse(options.body).text !== title) return available(url, options);
    started.resolve();
    await proceed.promise;
    return Response.json({ ok: false, error_code: 403, description: title }, { status: 403 });
  };
  const pushTransport = {
    generateVAPIDKeys: () => ({ publicKey: 'BPUBLIC', privateKey: 'private' }),
    async sendNotification(subscription, body) { pushed.push(JSON.parse(body)); },
  };
  const ctx = fixture({ fake, pushTransport, audit: event => audit.push(event) });
  await connect(ctx);
  await ctx.api.put('/api/settings').send({ notifyTelegram: 'on' }).expect(200);
  await ctx.api.post('/api/push/subscriptions').send({
    subscription: { endpoint: 'https://push.example/test', keys: { p256dh: 'p'.repeat(40), auth: 'a'.repeat(16) } },
  }).expect(201);

  notify(ctx.db, { userId: ctx.api.user.id, kind: 'call', text: title, at: NOW.toISOString() });
  let finished = false;
  const flush = ctx.app.notificationsDelivered().then(() => { finished = true; });
  try {
    await Promise.race([started.promise, flush]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false, 'flush ждёт окончания отправки Telegram');
    assert.deepEqual(pushed.map(item => item.title), [title]);
  } finally {
    proceed.resolve();
    await flush;
  }
  assert.ok(audit.some(event => event.event === 'notification_telegram_failed' && event.errorCode === '403'));
  assert.equal(JSON.stringify(audit).includes(title), false);
  assert.equal(JSON.stringify(audit).includes(fake.token), false);
});

test('Telegram is linked to a journal by a one-time code from the settings', async () => {
  const ctx = fixture();
  const off = (await ctx.api.get('/api/telegram').expect(200)).body;
  assert.equal(off.bot.configured, false);
  assert.equal(off.link, null);
  assert.equal((await ctx.api.post('/api/telegram/link').send({}).expect(409)).body.error.code, 'telegram_off');

  const link = await connect(ctx);
  assert.match(link.url, /^https:\/\/t\.me\/kizuna_test_bot\?start=[A-Za-z0-9_-]{20,64}$/);
  assert.match(link.qr, /^data:image\/svg\+xml;base64,/);
  const view = (await ctx.api.get('/api/telegram').expect(200)).body;
  assert.equal(view.link.username, 'sasha');
  assert.equal(view.link.name, 'Саша');
  assert.equal(view.bot.bot.username, 'kizuna_test_bot');
  assert.match(ctx.fake.said().at(-1).text, /Telegram подключён к Кизуне/);
  // Токен наружу не уходит — ни в настройках, ни в сведениях о боте.
  const visible = JSON.stringify((await ctx.api.get('/api/settings').expect(200)).body) + JSON.stringify(view);
  assert.equal(visible.includes(ctx.fake.token), false);

  // Код одноразовый: второй раз по той же ссылке ничего не привязать.
  ctx.fake.push({ text: `/start ${link.code}`, from: { id: 999, is_bot: false, first_name: 'Чужой' } });
  await ctx.app.telegram.pollOnce();
  assert.match(ctx.fake.said().at(-1).text, /устарела или уже использована/);
  assert.equal(count(ctx.db, 'telegram_links'), 1);
});

test('a link that waited too long connects nothing', async () => {
  let current = NOW;
  const ctx = fixture({ now: () => current });
  await ctx.api.put('/api/settings').send({ telegramBotToken: ctx.fake.token }).expect(200);
  const link = (await ctx.api.post('/api/telegram/link').send({}).expect(201)).body;
  current = new Date(NOW.getTime() + 16 * 60 * 1000);
  ctx.fake.push({ text: `/start ${new URL(link.url).searchParams.get('start')}` });
  await ctx.app.telegram.pollOnce();
  assert.equal((await ctx.api.get('/api/telegram').expect(200)).body.link, null);
  assert.match(ctx.fake.said().at(-1).text, /устарела/);
});

test('a stranger gets directions, a group gets silence, and nothing lands in the journal', async () => {
  const ctx = fixture();
  await connect(ctx);
  ctx.fake.push({ text: 'Нужно купить хлеб', from: { id: 555, is_bot: false, first_name: 'Незнакомец' } });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'captures'), 0);
  assert.match(ctx.fake.said().at(-1).text, /ещё не подключён к Кизуне/);
  // В группе бот молчит даже для своего человека: там не его журнал.
  const before = ctx.fake.sent.length;
  ctx.fake.push({ text: 'Нужно купить хлеб', chat: { id: -100500, type: 'group', title: 'Семья' } });
  await deliver(ctx.app);
  assert.equal(ctx.fake.sent.length, before);
  assert.equal(count(ctx.db, 'captures'), 0);
  // Команда не становится записью: бот отвечает подсказкой.
  ctx.fake.push({ text: '/help' });
  await deliver(ctx.app);
  assert.match(ctx.fake.said().at(-1).text, /Пишите сюда или пересылайте сообщения/);
  ctx.fake.push({ text: '/settings' });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'captures'), 0);
  const settings=ctx.fake.said().at(-1);
  assert.match(settings.text, /Утро: выключено/);
  assert.ok(settings.markup.inline_keyboard.flat().some(button=>button.callback_data==='tds:time:morning'));
});

test('a message is recorded and parsed exactly like the main page input', async () => {
  const ctx = fixture();
  await connect(ctx);
  ctx.app.captureJobWorker.start();
  try {
    const text = 'Нужно позвонить маме завтра в 18:00';
    const sent = ctx.fake.push({ text, date: unix(NOW) });
    await deliver(ctx.app);
    const viaTelegram = ctx.db.prepare('SELECT c.id, c.raw, c.user_id, j.origin, j.overrides_json FROM captures c JOIN capture_jobs j ON j.capture_id=c.id').get();
    assert.equal(viaTelegram.raw, text);
    assert.equal(viaTelegram.user_id, ctx.api.user.id);
    assert.equal(viaTelegram.origin, 'telegram');
    assert.deepEqual(JSON.parse(viaTelegram.overrides_json), {timeContext:{timeZone:'Europe/Samara',referenceAt:NOW.toISOString()}}, 'только внутренний контекст времени; тип выбирает модель, как на главной');
    // Карточка показывает «Откуда»: полная запись знает, что она из Telegram, а с главной — ни откуда.
    assert.equal((await ctx.api.get(`/api/captures/${viaTelegram.id}`).expect(200)).body.entry.origin, 'telegram');

    // Та же запись с главной — для сравнения: разбор должен совпасть.
    const main = (await ctx.api.post('/api/captures').set('Prefer', 'respond-async').send({ raw: text }).expect(202)).body;
    await eventually(async () => assert.equal((await ctx.api.get(main.statusUrl).expect(200)).body.state, 'succeeded'));
    await eventually(() => assert.ok(ctx.fake.said().some(line => line.method === 'editMessageText')));
    const classification = id => JSON.parse(ctx.db.prepare("SELECT classification_json FROM interpretations WHERE capture_id=? AND status='active'").get(id).classification_json);
    const mine = classification(viaTelegram.id), theirs = classification(main.captureId);
    assert.equal((await ctx.api.get(`/api/captures/${main.captureId}`).expect(200)).body.entry.origin, null);
    assert.equal(mine.primaryType, 'task');
    assert.equal(mine.primaryType, theirs.primaryType);
    assert.equal(mine.summary, theirs.summary);
    assert.deepEqual([mine.entities.schedule.date, mine.entities.schedule.time], ['2031-09-25', '18:00']);
    assert.deepEqual([mine.entities.schedule.date, mine.entities.schedule.time], [theirs.entities.schedule.date, theirs.entities.schedule.time]);

    // Ответ: сначала «записано» на само сообщение, потом итог — правкой его же.
    const saving = ctx.fake.said().find(line => line.method === 'sendMessage' && line.replyTo === sent.message.message_id);
    assert.equal(saving.text, '✍️ Записано, ИИ разбирает…');
    const result = ctx.fake.said().find(line => line.method === 'editMessageText');
    assert.equal(result.messageId, saving.messageId);
    assert.equal(result.text, '📌 Легло: «Нужно позвонить маме завтра в 18:00» — завтра в 18:00');
    // Кнопки к записи нет: адрес Кизуны в тесте — не публичный https.
    assert.equal(result.markup, null);
  } finally { await ctx.app.captureJobWorker.stop(); }
});

test('a forwarded message keeps its author and never hands anyone a task', async () => {
  const ctx = fixture();
  const anya = authed(ctx.app, { email: 'anya@kizuna.test', role: 'user' });
  await ctx.api.patch('/api/account').send({ name: 'Саша' }).expect(200);
  await anya.patch('/api/account').send({ name: 'Аня' }).expect(200);
  const circle = (await ctx.api.post('/api/circles').send({ name: 'Хаб' }).expect(201)).body.circle;
  const invite = (await ctx.api.post(`/api/circles/${circle.id}/invite`).send({}).expect(201)).body;
  await anya.post(`/api/circles/invite/${invite.token}/accept`).send({}).expect(200);
  await connect(ctx);
  ctx.app.captureJobWorker.start();
  try {
    // Своё «Ане — …» поручает дело Ане, как и на главной.
    ctx.fake.push({ text: 'Ане — подготовить отчёт', date: unix(NOW) });
    await deliver(ctx.app);
    // Пересланное «Ане — …» — чужие слова: поручения от вашего имени нет.
    ctx.fake.push({ text: 'Ане — подготовить смету', date: unix(NOW), forward_origin: { type: 'user', sender_user: { id: 31, is_bot: false, first_name: 'Иван', last_name: 'Петров' }, date: unix(NOW) - 3600 } });
    await deliver(ctx.app);
    await eventually(() => assert.equal(ctx.db.prepare("SELECT COUNT(*) AS count FROM capture_jobs WHERE state='succeeded'").get().count, 2));
    const rows = ctx.db.prepare(`SELECT c.raw, j.origin, (SELECT COUNT(*) FROM assignments a WHERE a.capture_id=c.id AND a.cancelled_at IS NULL) AS assigned
      FROM captures c JOIN capture_jobs j ON j.capture_id=c.id ORDER BY j.origin`).all();
    assert.deepEqual(rows.map(row => [row.origin, row.assigned]), [['telegram', 1], ['telegram_forward', 0]]);
    assert.equal(rows[1].raw, 'Ане — подготовить смету\n\n— Иван Петров, переслано из Telegram');
  } finally { await ctx.app.captureJobWorker.stop(); }
});

test('what is sent together becomes one record: a comment with a forward, an album with its photos', async () => {
  const ctx = fixture();
  await connect(ctx);
  // Комментарий и пересланное Telegram присылает двумя сообщениями подряд.
  ctx.fake.push({ text: 'Ответить до вечера', date: unix(NOW) });
  ctx.fake.push({ text: 'Когда релиз?', date: unix(NOW), forward_origin: { type: 'user', sender_user: { id: 32, is_bot: false, first_name: 'Иван', last_name: 'Петров' }, date: unix(NOW) - 2 * 86400 } });
  await deliver(ctx.app);
  const [together] = ctx.db.prepare('SELECT c.raw, j.origin FROM captures c JOIN capture_jobs j ON j.capture_id=c.id').all();
  assert.equal(count(ctx.db, 'captures'), 1);
  assert.equal(together.raw, 'Ответить до вечера\n\n> **Иван Петров, 22 сентября:** Когда релиз?');
  assert.equal(together.origin, 'telegram_forward');

  // Альбом — несколько сообщений с одним media_group_id, подпись у первого.
  const first = ctx.fake.addFile(Buffer.from('jpeg-first'), 'a.jpg');
  const second = ctx.fake.addFile(Buffer.from('jpeg-second'), 'b.jpg');
  ctx.fake.push({ media_group_id: 'album-1', caption: 'Доска после планирования', date: unix(NOW), photo: [{ file_id: 'thumb', file_unique_id: 't', width: 90, height: 90, file_size: 900 }, { file_id: first, file_unique_id: 'a', width: 1280, height: 960, file_size: 10 }] });
  ctx.fake.push({ media_group_id: 'album-1', date: unix(NOW), photo: [{ file_id: second, file_unique_id: 'b', width: 1280, height: 960, file_size: 11 }] });
  await deliver(ctx.app);
  const album = ctx.db.prepare("SELECT id, raw FROM captures WHERE raw='Доска после планирования'").get();
  assert.ok(album, 'подпись альбома — текст записи');
  const files = ctx.db.prepare('SELECT id, content_type, byte_size FROM capture_attachments WHERE capture_id=? ORDER BY byte_size').all(album.id);
  assert.deepEqual(files.map(file => [file.content_type, file.byte_size]), [['image/jpeg', 10], ['image/jpeg', 11]]);
  const stored = path.join(path.dirname(ctx.databasePath), 'attachments', files[0].id);
  assert.equal(fs.readFileSync(stored, 'utf8'), 'jpeg-first');
  assert.equal(count(ctx.db, 'captures'), 2);
});

test('a burst too long for one record falls apart into a record per message', async () => {
  const ctx = fixture();
  await connect(ctx);
  for (const letter of ['а', 'б', 'в']) ctx.fake.push({ text: letter.repeat(4000), date: unix(NOW) });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'captures'), 3);
});

test('a message delivered again after a restart is recorded once', async () => {
  const first = fixture();
  await connect(first);
  first.fake.push({ text: 'Нужно продлить домен', date: unix(NOW) });
  await deliver(first.app);
  assert.equal(count(first.db, 'captures'), 1);
  // Сервер упал, не успев подтвердить обновление: новый процесс получит его
  // от Telegram снова, но записи не повторит.
  const second = fixture({ databasePath: first.databasePath, fake: first.fake });
  await deliver(second.app);
  assert.equal(count(second.db, 'captures'), 1);
});

test('after «Отключить» the bot writes nothing into the journal', async () => {
  const ctx = fixture();
  await connect(ctx);
  assert.equal((await ctx.api.delete('/api/telegram/link').expect(200)).body.link, null);
  await eventually(() => assert.match(ctx.fake.said().at(-1).text, /Telegram отключён от Кизуны/));
  ctx.fake.push({ text: 'Нужно купить хлеб' });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'captures'), 0);
  assert.match(ctx.fake.said().at(-1).text, /ещё не подключён/);
});

test('a voice message is kept as a file with a line naming it; an oversized file is refused aloud', async () => {
  const ctx = fixture({ telegramOptions: { attachmentLimit: 64 } });
  await connect(ctx);
  const voice = ctx.fake.addFile(Buffer.from('OggS-voice'), 'voice.oga');
  ctx.fake.push({ voice: { file_id: voice, file_unique_id: 'v1', duration: 7, mime_type: 'audio/ogg', file_size: 10 }, date: unix(NOW) });
  await deliver(ctx.app);
  const capture = ctx.db.prepare('SELECT id, raw FROM captures').get();
  assert.equal(capture.raw, 'Из Telegram: голосовое сообщение, 0:07');
  assert.equal(ctx.db.prepare('SELECT content_type FROM capture_attachments WHERE capture_id=?').get(capture.id).content_type, 'audio/ogg');

  const big = ctx.fake.addFile(Buffer.alloc(200, 1), 'big.pdf');
  ctx.fake.push({ document: { file_id: big, file_unique_id: 'b1', file_name: 'смета.pdf', mime_type: 'application/pdf', file_size: 200 }, date: unix(NOW) });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'captures'), 1, 'из одного непринятого файла записи не получается');
  assert.match(ctx.fake.said().at(-1).text, /«смета\.pdf» не сохранён: файлы больше/);
});

test('the reply leads to the record when Kizuna lives at a public https address', async () => {
  const ctx = fixture({ publicUrl: 'https://kizuna.example.com' });
  await connect(ctx, { headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'kizuna.example.com' } });
  ctx.app.captureJobWorker.start();
  try {
    ctx.fake.push({ text: 'Созвон по Hub завтра в 11:00', date: unix(NOW) });
    await deliver(ctx.app);
    await eventually(() => assert.ok(ctx.fake.said().some(line => line.method === 'editMessageText')));
    const capture = ctx.db.prepare('SELECT id FROM captures').get();
    const result = ctx.fake.said().find(line => line.method === 'editMessageText');
    assert.equal(result.text, '📌 Легло: «Созвон по Hub завтра в 11:00» — завтра в 11:00\nПроект: Hub');
    assert.deepEqual(result.markup, { inline_keyboard: [[{ text: 'Открыть в Кизуне', url: `https://kizuna.example.com/#today?open=${capture.id}` }]] });
  } finally { await ctx.app.captureJobWorker.stop(); }
});

test('a wrong token shows as a bot error in the settings instead of breaking anything', async () => {
  const ctx = fixture();
  await ctx.api.put('/api/settings').send({ telegramBotToken: 'не токен' }).expect(400);
  await ctx.api.put('/api/settings').send({ telegramBotToken: '987654321:wrong-token-wrong-token-wrong' }).expect(200);
  assert.equal((await ctx.api.post('/api/telegram/link').send({}).expect(503)).body.error.code, 'telegram_unavailable');
  ctx.app.telegram.start();
  try {
    await eventually(async () => {
      const view = (await ctx.api.get('/api/telegram').expect(200)).body;
      assert.equal(view.bot.state, 'error');
      assert.match(view.bot.error, /Токен не подходит/);
    });
  } finally { await ctx.app.telegram.stop(); }
});

test('clearing the journal forgets delivered messages but keeps Telegram connected', async () => {
  const ctx = fixture();
  await connect(ctx);
  ctx.fake.push({ text: 'Нужно продлить домен', date: unix(NOW) });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'telegram_messages'), 1);
  await ctx.api.post('/api/reset').send({ confirmation: 'СБРОСИТЬ КИЗУНА' }).expect(200);
  assert.equal(count(ctx.db, 'telegram_messages'), 0);
  assert.ok((await ctx.api.get('/api/telegram').expect(200)).body.link);
});

test('a blocked account gets nothing recorded from Telegram', async () => {
  const ctx = fixture();
  await connect(ctx);
  ctx.db.prepare("UPDATE users SET status='blocked' WHERE id=?").run(ctx.api.user.id);
  ctx.fake.push({ text: 'Нужно продлить домен', date: unix(NOW) });
  await deliver(ctx.app);
  assert.equal(count(ctx.db, 'captures'), 0);
  assert.match(ctx.fake.said().at(-1).text, /закрыта/);
});

test('Telegram formatting and forwarded authors turn into readable Markdown', () => {
  assert.equal(
    entitiesToMarkdown('Смотри тут и важно ', [{ type: 'text_link', offset: 7, length: 3, url: 'https://example.com/a' }, { type: 'bold', offset: 13, length: 6 }]),
    'Смотри [тут](https://example.com/a) и **важно** ',
  );
  assert.equal(entitiesToMarkdown('жирный курсив', [{ type: 'bold', offset: 0, length: 13 }, { type: 'italic', offset: 7, length: 6 }]), '**жирный *курсив***');
  assert.equal(entitiesToMarkdown('без разметки', []), 'без разметки');

  const now = unix(NOW);
  const together = composeCapture([
    { message_id: 1, date: now, text: 'Когда релиз?', forward_origin: { type: 'user', sender_user: { first_name: 'Иван' }, date: now } },
    { message_id: 2, date: now, text: 'В четверг', forward_origin: { type: 'hidden_user', sender_user_name: 'Аня', date: now - 86400 } },
  ], { now: NOW });
  assert.deepEqual(together, { raw: '**Иван:** Когда релиз?\n\n**Аня, вчера:** В четверг\n\n— переслано из Telegram', forwarded: true });
  const post = composeCapture([{ message_id: 3, date: now, text: 'Вышла версия 2.0', forward_origin: { type: 'channel', chat: { title: 'Новости Hub', username: 'hubnews' }, message_id: 42, date: now } }], { now: NOW });
  assert.equal(post.raw, 'Вышла версия 2.0\n\n— [канал «Новости Hub»](https://t.me/hubnews/42), переслано из Telegram');
  assert.equal(composeCapture([{ message_id: 4, date: now, sticker: { file_id: 's' } }], { now: NOW }), null);
});

test('the reply after parsing says what the main page says', () => {
  const today = '2026-09-24';
  assert.equal(resultText({
    state: 'succeeded',
    classification: { primaryType: 'task', summary: 'Отправить счёт', entities: { schedule: { date: '2026-09-24', time: null }, projects: [] }, ambiguity: { field: 'people', question: 'Кому отправить?' } },
    parts: [{ title: 'Позвонить в банк' }],
  }, { today }), '📌 Легло 1 туду на сегодня:\n• «Позвонить в банк»\n❓ Кому отправить?', 'родитель при пачке дел — не туду, в ответе только отделившиеся дела');
  assert.equal(resultText({
    state: 'succeeded',
    classification: { primaryType: 'task', summary: 'Пачка', entities: { schedule: { date: '2026-09-24', time: null }, projects: [] } },
    parts: [{ title: 'Отправить счёт' }, { title: 'Позвонить в банк' }],
  }, { today }), '📌 Легло 2 туду на сегодня:\n• «Отправить счёт»\n• «Позвонить в банк»');
  assert.equal(resultText({ state: 'succeeded', classification: { primaryType: 'task', summary: 'Идеи к отпуску', entities: { schedule: { date: today, time: '15:00' }, projects: [] } } }, { today }), '📌 Легло на сегодня: «Идеи к отпуску» — в 15:00');
  assert.equal(resultText({ state: 'succeeded', classification: { primaryType: 'task', summary: 'Квартальный отчёт', entities: { schedule: { date: '2026-09-25', time: null }, projects: [] } } }, { today }), '📌 Легло: «Квартальный отчёт» — завтра');
  assert.equal(resultText({ state: 'succeeded', classification: { primaryType: 'task', completed: true, summary: 'Ревью по Hub', entities: { schedule: null, doneOn: { date: '2026-09-23', time: null }, projects: [] } } }, { today }), '🏁 Записано как сделанное: «Ревью по Hub» — вчера');
  assert.match(resultText({ state: 'failed' }, { today }), /не разобрано/);
  assert.equal(resultText({ state: 'succeeded', captureGone: true }, { today }), 'Запись уже удалена из журнала.');
});

test('the running bot collects a burst by the pause and fills in its commands on the first connection', async () => {
  const ctx = fixture({ telegramOptions: { groupWindowMs: 120, pollTimeoutSeconds: 1 } });
  await connect(ctx);
  ctx.app.telegram.start();
  try {
    await eventually(async () => assert.equal((await ctx.api.get('/api/telegram').expect(200)).body.bot.state, 'ok'));
    assert.deepEqual(ctx.fake.bot.commands.map(command => command.command), ['help']);
    assert.match(ctx.fake.bot.description, /Кизуна запишет их в ваш журнал/);
    ctx.fake.push({ text: 'Глянуть до пятницы', date: unix(NOW) });
    await new Promise(resolve => setTimeout(resolve, 30));
    ctx.fake.push({ text: 'Черновик договора готов', date: unix(NOW), forward_origin: { type: 'user', sender_user: { id: 33, is_bot: false, first_name: 'Лена' }, date: unix(NOW) } });
    await eventually(() => assert.equal(count(ctx.db, 'captures'), 1));
    assert.equal(ctx.db.prepare('SELECT raw FROM captures').get().raw, 'Глянуть до пятницы\n\n> **Лена:** Черновик договора готов');
    // Всё забранное подтверждено: Telegram больше ничего не держит.
    await eventually(() => assert.equal(ctx.fake.pending.length, 0));
  } finally { await ctx.app.telegram.stop(); }
});

test('the bot wears the Kizuna logo from the site: uploaded once per bot and picture, not on every restart', async () => {
  const run = async ctx => {
    ctx.app.telegram.start();
    try { await eventually(async () => assert.equal((await ctx.api.get('/api/telegram').expect(200)).body.bot.state, 'ok')); }
    finally { await ctx.app.telegram.stop(); }
  };
  const first = fixture({ telegramOptions: { pollTimeoutSeconds: 1 } });
  await first.api.put('/api/settings').send({ telegramBotToken: first.fake.token }).expect(200);
  await run(first);
  assert.equal(first.fake.bot.photos.length, 1);
  assert.deepEqual(first.fake.bot.photos[0], fs.readFileSync(BOT_AVATAR_PATH));
  assert.equal(first.fake.bot.photos[0].subarray(0, 3).toString('hex'), 'ffd8ff', 'Telegram берёт фото профиля только в JPG');

  // Релиз перезапускает сервер: тот же бот и та же картинка — второго фото
  // в профиле бота не появляется.
  const again = fixture({ databasePath: first.databasePath, fake: first.fake, telegramOptions: { pollTimeoutSeconds: 1 } });
  await run(again);
  assert.equal(first.fake.bot.photos.length, 1);

  // Картинку поменяли — бот получает новую.
  const redrawn = Buffer.from('ffd8ffe000104a46494600', 'hex');
  const changed = fixture({ databasePath: first.databasePath, fake: first.fake, telegramOptions: { pollTimeoutSeconds: 1, avatar: () => redrawn } });
  await run(changed);
  assert.equal(first.fake.bot.photos.length, 2);
  assert.deepEqual(first.fake.bot.photos[1], redrawn);
});

test('a Telegram that refuses the picture leaves the bot working and tries again after the next restart', async () => {
  const fake = createFakeTelegram();
  let refuse = true;
  const refusing = { ...fake, fetch: async (url, init = {}) => refuse && url.endsWith('/setMyProfilePhoto') ? new Response(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' }), { status: 400 }) : fake.fetch(url, init) };
  const ctx = fixture({ fake: refusing, telegramOptions: { pollTimeoutSeconds: 1 } });
  await ctx.api.put('/api/settings').send({ telegramBotToken: fake.token }).expect(200);
  ctx.app.telegram.start();
  try { await eventually(async () => assert.equal((await ctx.api.get('/api/telegram').expect(200)).body.bot.state, 'ok')); }
  finally { await ctx.app.telegram.stop(); }
  assert.equal(fake.bot.photos.length, 0);

  refuse = false;
  const next = fixture({ databasePath: ctx.databasePath, fake: refusing, telegramOptions: { pollTimeoutSeconds: 1 } });
  next.app.telegram.start();
  try { await eventually(async () => assert.equal((await next.api.get('/api/telegram').expect(200)).body.bot.state, 'ok')); }
  finally { await next.app.telegram.stop(); }
  assert.equal(fake.bot.photos.length, 1);
});


test('Telegram rejects understated streamed files and cancels stalled download bodies', async () => {
  for (const stalled of [false, true]) {
    const original = createFakeTelegram();
    let cancelled = false;
    const fake = { ...original, fetch: async (url, options = {}) => {
      assert.equal(options.redirect, 'error');
      if (url.endsWith('/getFile')) return Response.json({ ok: true, result: { file_size: 1, file_path: 'files/test.bin' } });
      if (url.includes('/file/bot')) return new Response(new ReadableStream({
        start(controller) { if (!stalled) { controller.enqueue(new Uint8Array(40)); controller.enqueue(new Uint8Array(40)); } },
        cancel() { cancelled = true; },
      }), { headers: { 'Content-Length': '1' } });
      return original.fetch(url, options);
    } };
    const ctx = fixture({ fake, telegramOptions: { attachmentLimit: 64, requestTimeoutMs: 25 } });
    await connect(ctx);
    fake.push({ document: { file_id: 'fixture', file_name: 'test.bin', mime_type: 'application/octet-stream', file_size: 1 }, date: unix(NOW) });
    await deliver(ctx.app);
    assert.equal(cancelled, true);
    assert.equal(count(ctx.db, 'capture_attachments'), 0);
    assert.equal(count(ctx.db, 'captures'), 0);
    if (!stalled) assert.match(fake.said().at(-1).text, /файлы больше/);
  }
});

test('Telegram RPC response size and body deadline apply beyond long polling', async () => {
  const { createTelegramService } = await import('../server/telegram.js');
  const db = { prepare: () => ({ get: () => null }) };
  for (const stalled of [false, true]) {
    let cancelled = false;
    const telegram = createTelegramService({ db, token: () => 'fixture', maxResponseBytes: 4, requestTimeoutMs: 15, fetch: async (url, options) => {
      assert.equal(options.redirect, 'error');
      return new Response(new ReadableStream({ start(controller) { if (!stalled) controller.enqueue(new Uint8Array(5)); }, cancel() { cancelled = true; } }));
    } });
    await assert.rejects(telegram.ensureBot(), error => error.code === (stalled ? 'request_timeout' : 'response_too_large'));
    assert.equal(cancelled, true);
  }
});


test('legacy search allowlist changes no longer restrict public search/day/settings',async t=>{
 const ctx=fixture();t.after(()=>ctx.db.close());t.after(()=>{delete process.env.PAGENT_TELEGRAM_DAY_SUMMARY_USER_IDS;});
 process.env.PAGENT_TELEGRAM_DAY_SUMMARY_USER_IDS=ctx.api.user.id;
 await connect(ctx);assert.deepEqual(ctx.fake.said().at(-1).markup.keyboard,[['☀️ Сегодня','🗓 Другой день','Найти'],['⚙️ Настройки сводок']]);
 ctx.fake.push({text:'/today'});await deliver(ctx.app);assert.match(ctx.fake.said().at(-1).text,/^📅 Обзор/);
 ctx.fake.push({text:'/settings'});await deliver(ctx.app);assert.match(ctx.fake.said().at(-1).text,/Утро: выключено, 09:00/);
 assert.equal((await ctx.api.put('/api/settings').send({telegramDaySummary:'x'}).expect(400)).body.error.code,'unknown_setting');
 process.env.PAGENT_TELEGRAM_DAY_SUMMARY_USER_IDS=ctx.api.user.id+',*';
 ctx.fake.push({text:'/settings'});await deliver(ctx.app);assert.match(ctx.fake.said().at(-1).text,/Утро: выключено/);
 ctx.fake.push({text:'/find'});await deliver(ctx.app);assert.match(ctx.fake.said().at(-1).text,/Что найти/);assert.ok(ctx.fake.said().at(-1).markup.keyboard.flat().includes('Найти'));
 const before=count(ctx.db,'captures');ctx.fake.push({text:'Несуществующая тема'});await deliver(ctx.app);assert.match(ctx.fake.said().at(-1).text,/Найдено: 0/);assert.equal(count(ctx.db,'captures'),before);
});
