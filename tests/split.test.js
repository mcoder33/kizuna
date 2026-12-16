// Одна запись — два разных действия. «Созванивались по ВойсОпс… решили
// допинать бот-детектор и карусель» — это отчёт о сделанном и два намерения на
// будущее. Раньше намерения оставались текстом внутри заметки: тип у записи
// один, а вторая проекция получила бы тот же заголовок, что и первая. Теперь
// модель называет их отдельно, и каждое уходит своей записью-делом со ссылкой
// на исходную.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/index.js';
import { fakeModelService, fakeModelClassification } from './helpers/fake-model.js';
import { authed } from './helpers/auth.js';
import { createAiService } from '../server/ai.js';
import { normalizeClassification } from '../server/classifier.js';

const RAW = [
  'Созванивались по ВойсОпс',
  '',
  'Что решили, 2 вектора',
  '1. Допинываем бот детектор',
  '2. Допинываем карусель с генератором фраз',
].join('\n');

function app() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-split-'));
  return createApp({ aiService: fakeModelService(), databasePath: path.join(directory, 'test.sqlite') });
}
async function eventually(assertion, timeout = 2000) {
  const until = Date.now() + timeout;
  let lastError;
  while (Date.now() < until) {
    try { return await assertion(); } catch (error) { lastError = error; await new Promise(done => setTimeout(done, 25)); }
  }
  throw lastError;
}

test('запись с двумя намерениями рождает два дела со ссылкой на исходную', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: RAW }).expect(201);

  assert.equal(created.body.parts.length, 2, 'оба намерения отделены');
  assert.deepEqual(created.body.parts.map(part => part.title), ['Допинываем бот детектор', 'Допинываем карусель с генератором фраз']);
  // Исходная запись осталась одной записью: raw неизменяем, из него ничего не
  // вырезано, а отчёт о встрече остался отчётом.
  assert.equal(created.body.entry.raw, RAW);
  assert.equal(created.body.entry.parentId, null);
  assert.deepEqual(created.body.entry.parts.map(part => part.title), ['Допинываем бот детектор', 'Допинываем карусель с генератором фраз']);

  const entries = (await api.get('/api/entries?limit=20').expect(200)).body.entries;
  assert.equal(entries.length, 3, 'исходная запись и два дела');
  const child = entries.find(entry => entry.raw === 'Допинываем бот детектор');
  assert.equal(child.interpretation.classification.primaryType, 'task', 'намерение стало делом');
  assert.equal(child.interpretation.classification.completed, false);
  assert.equal(child.parentId, created.body.entry.id);
  assert.equal(child.projections.length, 1);
  assert.equal(child.projections[0].type, 'task');
  // Срок намерения не назван — оно ложится на сегодня, как любое туду.
  assert.equal(child.interpretation.classification.entities.schedule.date, new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Samara' }).format(new Date()));

  const full = (await api.get(`/api/captures/${child.id}`).expect(200)).body.entry;
  assert.equal(full.parent.id, created.body.entry.id);
  assert.equal(full.parent.title, created.body.entry.interpretation.classification.summary);
});

test('дело, отделённое от записи, видно в дне как обычное дело', async () => {
  const api = authed(app());
  await api.post('/api/captures').send({ raw: RAW }).expect(201);
  const day = (await api.get('/api/day').expect(200)).body;
  const titles = day.attention.concat(day.day, day.upcoming).map(entry => entry.interpretation.classification.summary);
  assert.ok(titles.includes('Допинываем бот детектор'), 'дело попало в дневную сводку');
});

test('удаление отделённого дела не трогает исходную запись', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: RAW }).expect(201);
  const [first] = created.body.parts;
  await api.delete(`/api/captures/${first.id}`).expect(200);
  const parent = (await api.get(`/api/captures/${created.body.entry.id}`).expect(200)).body.entry;
  assert.deepEqual(parent.parts.map(part => part.title), ['Допинываем карусель с генератором фраз'], 'удалённое дело ушло из списка');
  assert.equal(parent.raw, RAW);
  // Вернуть можно так же, как любую запись.
  await api.post(`/api/captures/${first.id}/restore`).expect(200);
  assert.equal((await api.get(`/api/captures/${created.body.entry.id}`)).body.entry.parts.length, 2);
});

test('асинхронный разбор отделяет дела так же, и они видны в статусе задачи', async () => {
  const application = app();
  const api = authed(application);
  application.captureJobWorker.start();
  try {
    const queued = await api.post('/api/captures').set('Prefer', 'respond-async').send({ raw: RAW }).expect(202);
    const done = await eventually(async () => {
      const status = (await api.get(queued.body.statusUrl)).body;
      assert.equal(status.state, 'succeeded');
      return status;
    });
    assert.deepEqual(done.parts.map(part => part.title), ['Допинываем бот детектор', 'Допинываем карусель с генератором фраз']);
  } finally {
    await application.captureJobWorker.stop();
  }
});

test('название дела модель пишет своими словами: дословность не требуется, а выдуманные люди отбрасываются', () => {
  const raw = 'Созванивались по ВойсОпс, решили допинать бот детектор';
  const candidate = {
    primaryType: 'outcome_decision',
    entities: { projects: [], people: [], when: null, followUp: null },
    additionalTypes: [],
    summary: 'Итоги созвона по ВойсОпс',
    proposedActions: [
      { type: 'task', title: 'допинать бот детектор' },
      { type: 'task', title: 'Довести бот-детектор', details: 'До релиза.', people: ['Выдуманный'] },
      { type: 'task', title: 'мало' },
    ],
    completed: true,
    ambiguity: null,
  };
  const classification = normalizeClassification(candidate, raw);
  assert.deepEqual(classification.proposedActions, [
    { type: 'task', title: 'допинать бот детектор', details: '', people: [] },
    { type: 'task', title: 'Довести бот-детектор', details: 'До релиза.', people: [] },
  ]);
});

test('пересказ записи делом не становится: действие, повторяющее заголовок, отбрасывается', () => {
  const raw = 'Нужно допинать бот детектор';
  const classification = fakeModelClassification(raw);
  assert.deepEqual(classification.proposedActions, []);
  const api = authed(app());
  return api.post('/api/captures').send({ raw }).expect(201).then(created => {
    assert.equal(created.body.parts.length, 0, 'обычное дело не дробится само на себя');
  });
});

const BATCH = ['Привет!', '1. Отправить Ане смету по Хабу — до вечера', '2. Напомнить Лёше про доступы к репе'].join('\n');
// Пачка — сложное дело с шагами: родитель становится делом, а дела из записи —
// его подзадачами. В «Дне» стоит одно дело со счётчиком шагов, а не россыпь.
test('пачка дел: родитель — дело, дела из записи — его подзадачи', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: BATCH }).expect(201);
  const parentId = created.body.entry.id;
  assert.deepEqual(created.body.parts.map(part => part.title), ['Отправить Ане смету по Хабу', 'Напомнить Лёше про доступы к репе']);
  assert.equal(created.body.entry.projections.length, 1, 'у родителя своё туду');
  assert.equal(created.body.entry.projections[0].type, 'task');
  const day = (await api.get('/api/day').expect(200)).body;
  const ids = day.attention.concat(day.day, day.upcoming).map(entry => entry.id);
  assert.deepEqual([...new Set(ids)], [parentId], 'в дне одно дело — родитель, шаги у него внутри');
  const tree = (await api.get(`/api/captures/${parentId}/subtasks`).expect(200)).body;
  assert.deepEqual(tree.children.sort(), created.body.parts.map(part => part.id).sort(), 'дела записи — подзадачи родителя');
  assert.equal(tree.total, 2);
  assert.equal(tree.done, 0);
  const full = (await api.get(`/api/captures/${created.body.parts[0].id}`).expect(200)).body.entry;
  assert.equal(full.subtask, true);
  assert.equal(full.note.body, 'до вечера', 'описание подзадачи — заметкой');
  assert.equal(full.parent.raw, BATCH, 'карточка подзадачи знает исходный текст родителя');
});

test('пачка дел из очереди: родитель — дело с подзадачами, задача отдаёт названия', async () => {
  const application = app();
  const api = authed(application);
  application.captureJobWorker.start();
  try {
    const queued = await api.post('/api/captures').set('Prefer', 'respond-async').send({ raw: BATCH }).expect(202);
    const job = await eventually(async () => { const body = (await api.get(queued.body.statusUrl).expect(200)).body; assert.equal(body.state, 'succeeded'); return body; });
    assert.deepEqual((job.parts || []).map(part => part.title), ['Отправить Ане смету по Хабу', 'Напомнить Лёше про доступы к репе']);
    const parent = (await api.get(`/api/captures/${queued.body.captureId}`).expect(200)).body.entry;
    assert.equal(parent.projections.length, 1, 'у родителя своё туду');
    const tree = (await api.get(`/api/captures/${queued.body.captureId}/subtasks`).expect(200)).body;
    assert.equal(tree.total, 2, 'дела записи — подзадачи родителя');
  } finally { await application.captureJobWorker.stop(); }
});

// Жалоба 18.11: «Уменьшить время перезаливов… / Добавить упоминание в
// интерфейс» — модель отделила второе дело, а первое, стоявшее в заголовке,
// пропало со всех списков и досок: запись стала контейнером без туду.
const TITLE_AND_ONE = ['Уменьшить время запуска перезаливов с 30 до 5 минут', '1. Добавить упоминание в интерфейс'].join('\n');
test('одно отделённое дело при заголовке-деле: родитель остаётся делом и виден в дне', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: TITLE_AND_ONE }).expect(201);
  assert.equal(created.body.entry.interpretation.classification.primaryType, 'task');
  assert.deepEqual(created.body.parts.map(part => part.title), ['Добавить упоминание в интерфейс']);
  assert.equal(created.body.entry.projections.length, 1, 'у родителя своё туду');
  assert.equal(created.body.entry.projections[0].type, 'task');
  const day = (await api.get('/api/day').expect(200)).body;
  const ids = day.attention.concat(day.day, day.upcoming).map(entry => entry.id);
  assert.ok(ids.includes(created.body.entry.id), 'основное дело в дне');
  assert.ok(ids.includes(created.body.parts[0].id), 'отделённое дело тоже в дне');
});

test('«Не делить» пачку: подзадачи из записи уходят, родитель остаётся одним делом', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: BATCH }).expect(201);
  const result = (await api.post(`/api/captures/${created.body.entry.id}/unsplit`).expect(200)).body;
  assert.deepEqual(result.removed.sort(), created.body.parts.map(part => part.id).sort());
  assert.equal(result.entry.projections.length, 1, 'родитель — дело');
  assert.equal(result.entry.raw, BATCH, 'текст записи не тронут');
  assert.deepEqual(result.entry.parts, [], 'отделённых дел больше нет');
  assert.equal((await api.get(`/api/captures/${created.body.entry.id}/subtasks`).expect(200)).body.total, 0, 'подзадач не осталось');
  const day = (await api.get('/api/day').expect(200)).body;
  const ids = day.attention.concat(day.day, day.upcoming).map(entry => entry.id);
  assert.deepEqual([...new Set(ids)], [created.body.entry.id], 'в дне одна запись — сама исходная');
  // Повтор безопасен.
  assert.deepEqual((await api.post(`/api/captures/${created.body.entry.id}/unsplit`).expect(200)).body.removed, []);
});

test('«Не делить» одного дела: отделённое уходит, исходное дело остаётся как было', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: TITLE_AND_ONE }).expect(201);
  const projectionId = created.body.entry.projections[0].id;
  const result = (await api.post(`/api/captures/${created.body.entry.id}/unsplit`).expect(200)).body;
  assert.deepEqual(result.removed, [created.body.parts[0].id]);
  assert.equal(result.entry.projections.length, 1);
  const entries = (await api.get('/api/entries?limit=20').expect(200)).body.entries;
  assert.deepEqual(entries.map(entry => entry.id), [created.body.entry.id], 'отделённое дело ушло из журнала');
  assert.equal(entries[0].projections[0].id, projectionId, 'туду исходного дела то же самое');
});

test('«Не делить» не трогает подзадачи, а несуществующая запись — 404', async () => {
  const api = authed(app());
  const created = await api.post('/api/captures').send({ raw: 'Подготовить релиз Кизуны к пятнице' }).expect(201);
  const sub = await api.post(`/api/captures/${created.body.entry.id}/subtasks`).send({ title: 'Собрать заметки к релизу' });
  const result = (await api.post(`/api/captures/${created.body.entry.id}/unsplit`).expect(200)).body;
  assert.deepEqual(result.removed, [], 'подзадача — не отделённое дело');
  if (sub.status < 300) assert.equal((await api.get(`/api/captures/${sub.body.captureId || sub.body.entry?.id}`)).status, 200);
  await api.post('/api/captures/00000000-0000-0000-0000-000000000000/unsplit').expect(404);
});

test('родитель пачки после перезапуска приложения — то же одно дело', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-split-restart-'));
  const databasePath = path.join(directory, 'test.sqlite');
  const first = createApp({ aiService: fakeModelService(), databasePath });
  const created = await authed(first).post('/api/captures').send({ raw: BATCH }).expect(201);
  first.db?.close?.();
  const second = createApp({ aiService: fakeModelService(), databasePath });
  const parent = (await authed(second).get(`/api/captures/${created.body.entry.id}`).expect(200)).body.entry;
  assert.deepEqual(parent.projections.map(projection => projection.id), created.body.entry.projections.map(projection => projection.id), 'восстановление проекций не плодит второе туду');
});

const firstStep = 'Сверить с Анной расходы за месяц';
const lastStep = 'Написать Игорю';
const goal = 'Согласовать расходы за месяц';
const reminder = 'Напомни завтра в 11 сверить с Анной расходы за месяц и по итогам написать Игорю';
const now = () => new Date('2026-08-21T10:00:00Z');

function reminderApp({ actions, followUp = null, stepGoal = goal }) {
  const candidate = {
    summary: firstStep, stepGoal,
    entities: { projects: [], people: ['Анна', 'Игорь'], when: { date: '2026-08-22', time: '11:00' }, followUp },
    proposedActions: actions.map(title => ({ type: 'task', title })),
  };
  const aiService = createAiService({
    now, env: { PAGENT_AI_PROVIDER: 'gemini' },
    gemini: { invoke: async () => ({ candidate, model: 'test' }) },
  });
  return createApp({ databasePath: ':memory:', aiService, now, timeZone: 'Europe/Samara' });
}

for (const [variant, answer] of [
  ['оба шага', { actions: [firstStep, lastStep], followUp: lastStep }],
  ['первый шаг в заголовке', { actions: [lastStep] }],
  ['второй шаг только в followUp', { actions: [], followUp: lastStep }],
]) {
  test(`одно напоминание с общей целью: ${variant}`, async () => {
    const api = authed(reminderApp(answer));
    const { entry, parts } = (await api.post('/api/captures').send({ raw: reminder }).expect(201)).body;
    assert.equal(entry.interpretation.classification.summary, goal);
    assert.equal(entry.interpretation.classification.entities.followUp, null);
    assert.deepEqual(parts.map(part => part.title), [firstStep, lastStep]);
    const tree = (await api.get(`/api/captures/${entry.id}/subtasks`).expect(200)).body;
    assert.deepEqual(tree.nodes.map(node => node.title), [firstStep, lastStep]);
    assert.equal(tree.next.title, firstStep);
    assert.deepEqual(tree.nodes.map(node => node.schedule.date), ['2026-08-22', '2026-08-22']);
    const reminders = (await api.get('/api/reminders/upcoming').expect(200)).body.reminders;
    assert.deepEqual(reminders.map(item => [item.captureId, item.time]), [[entry.id, '11:00']]);
  });
}

test('без общей цели дополнительные дела остаются самостоятельными', async () => {
  const api = authed(reminderApp({ stepGoal: null, actions: ['Купить продукты', 'Забрать посылку'] }));
  const { entry, parts } = (await api.post('/api/captures').send({ raw: 'Сверить с Анной расходы за месяц, купить продукты, забрать посылку' }).expect(201)).body;
  assert.equal(parts.length, 2);
  for (const part of parts) {
    const child = (await api.get(`/api/captures/${part.id}`).expect(200)).body.entry;
    assert.equal(Boolean(child.subtask), false);
    assert.equal(child.interpretation.classification.entities.schedule.date, '2026-08-21');
  }
  assert.equal(entry.interpretation.classification.summary, firstStep);
});

test('очередь сохраняет порядок шагов и учитывает выбранную вручную дату', async () => {
  const application = reminderApp({ actions: [lastStep] });
  const api = authed(application);
  application.captureJobWorker.start();
  try {
    const due = { date: '2026-08-23', time: '12:00', remind: 0 };
    const queued = await api.post('/api/captures').set('Prefer', 'respond-async')
      .send({ raw: reminder, due }).expect(202);
    await eventually(async () => {
      const job = (await api.get(queued.body.statusUrl).expect(200)).body;
      assert.equal(job.state, 'succeeded');
    });
    const tree = (await api.get(`/api/captures/${queued.body.captureId}/subtasks`).expect(200)).body;
    assert.deepEqual(tree.nodes.map(node => [node.title, node.schedule.date]), [[firstStep, due.date], [lastStep, due.date]]);
    const reminders = (await api.get('/api/reminders/upcoming').expect(200)).body.reminders;
    assert.deepEqual(reminders.map(item => item.remindAt), ['2026-08-23T08:00:00.000Z']);
  } finally { await application.captureJobWorker.stop(); }
});
