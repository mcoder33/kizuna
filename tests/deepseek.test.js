import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiService } from '../server/ai.js';
import { SEARCH_PLAN_MAX_BYTES } from '../server/search-plan.js';
import { createApp } from '../server/index.js';
import { authed } from './helpers/auth.js';

const env = { PAGENT_AI_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'sk-example-1234' };
const capture = {
  entities: { projects: [], people: [], when: { date: '2026-12-22', time: '11:00', end: null, repeat: null }, followUp: null },
  summary: 'Отправить посылку', details: 'Отправить книгу почтой.', stepGoal: null, completed: false, ambiguity: null, proposedActions: [],
};
const answer = { answer: 'Книга', citationIds: ['book'] };
const plan = { version: 1, type: 'task', status: 'open', period: null, basis: 'createdOrCompleted', person: null, role: 'related', exclusivePerson: false, topicGroups: [['посылка']], clarification: null };
function reply(candidate) {
  return Response.json({ model: 'deepseek-flash', choices: [{ message: { content: JSON.stringify(candidate) } }],
    usage: { prompt_tokens: 54, completion_tokens: 13 } });
}

test('DeepSeek Flash напрямую разбирает записи, отвечает с источниками и планирует поиск', async () => {
  const requests = [], replies = [capture, answer, plan];
  const ai = createAiService({ env, fetch: async (url, init) => {
    requests.push({ url: String(url), headers: new Headers(init.headers), body: JSON.parse(init.body) });
    return reply(replies.shift());
  } });
  const status = await ai.status();
  assert.equal(status.mode, 'deepseek');
  assert.equal(status.model, 'deepseek-flash');
  assert.ok(!JSON.stringify(status).includes(env.DEEPSEEK_API_KEY));
  const parsed = await ai.classify('Отправить посылку 22 декабря в 11');
  assert.equal(parsed.classification.entities.schedule.time, '11:00');
  const response = await ai.answer('Что отправить?', [{ captureId: 'book', snippet: 'Книга' }]);
  assert.deepEqual(response.citationIds, ['book']);
  const search = await ai.planSearch('Найди открытые задачи про посылку');
  assert.deepEqual(search.plan, plan);
  for (const result of [parsed, response, search]) {
    assert.equal(result.usedProvider, 'deepseek');
    assert.equal(result.model, 'deepseek-flash');
    assert.equal(result.usage.inputTokens, 54);
    assert.equal(result.usage.outputTokens, 13);
    assert.equal(result.usage.costUsd, null);
  }
  assert.equal(requests.length, 3);
  for (const [i, {url, headers, body}] of requests.entries()) {
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    assert.equal(headers.get('authorization'), 'Bearer ' + env.DEEPSEEK_API_KEY);
    assert.equal(body.model, 'deepseek-flash');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.response_format.type, 'json_object');
    assert.ok(body.messages[0].content.includes(['stepGoal','citationIds','topicGroups'][i]));
  }
});

test('DeepSeek не обращается к чужому ключу, не повторяет отказ авторизации и не пишет ответ API в лог', async () => {
  let calls = 0;
  const logs = [];
  const options = { retryDelayMs: 0, log: event => logs.push(event), fetch: async () => {
    calls++;
    return Response.json({ error: { message: 'private diagnostics' } }, { status: 401 });
  } };
  const missing = createAiService({ ...options, env: { OPENROUTER_API_KEY: 'other' } });
  assert.equal((await missing.classify('Тест', 'deepseek')).fallbackReason, 'not_configured');
  const ai = createAiService({ ...options, env });
  assert.equal((await ai.classify('Тест', 'deepseek', undefined, 'deepseek-v4-pro')).fallbackReason, 'invalid_provider');
  assert.equal(calls, 0);
  assert.equal((await ai.classify('Тест')).fallbackReason, 'unavailable');
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(logs).includes('private diagnostics'));
});

test('настройка администратора включает Flash для обычного пользователя и сохраняет разбор в SQLite', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-deepseek-'));
  const mock = t.mock.method(globalThis, 'fetch', async () => reply(capture));
  const app = createApp({ databasePath: path.join(dir, 'test.sqlite') });
  t.after(() => { app.database.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const admin = authed(app), user = authed(app, { email: 'reader@kizuna.test', role: 'user' });
  await user.put('/api/settings').send({ deepseekKey: 'wrong' }).expect(403);
  const saved = (await admin.put('/api/settings').send({ aiProvider: 'deepseek', deepseekKey: env.DEEPSEEK_API_KEY }).expect(200)).body;
  assert.equal(saved.settings.deepseekKey.hint, '••••1234');
  assert.ok(!JSON.stringify(saved).includes(env.DEEPSEEK_API_KEY));
  assert.equal((await user.get('/api/settings')).body.settings.deepseekKey, undefined);
  const result = (await user.post('/api/captures').send({ raw: 'Отправить посылку 22 декабря в 11' }).expect(201)).body;
  assert.equal(result.provenance.usedProvider, 'deepseek');
  assert.equal(result.entry.interpretation.model, 'deepseek-flash');
  assert.equal(mock.mock.callCount(), 1);
  assert.deepEqual(app.database.pragma('foreign_key_check'), []);
});

test('пустой ответ повторяется один раз, выключенное рассуждение передаётся явно', async () => {
  const bodies = [];
  const ai = createAiService({ env: { ...env, PAGENT_MODEL_REASONING: 'off' }, retryDelayMs: 0, log: () => {}, fetch: async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1 ? Response.json({ choices: [{ message: { content: '   ' } }] }) : reply(capture);
  } });
  assert.equal((await ai.classify('Посылка')).usedProvider, 'deepseek');
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.equal(bodies[0].reasoning_effort, undefined);
});

test('DeepSeek соблюдает отмену, лимит ответа поиска и проверку ссылок', async () => {
  let calls = 0;
  const ai = createAiService({ env, log: () => {}, fetch: async () => ++calls === 1 ? reply({ ...plan, extra: 'я'.repeat(5000) }) : reply(answer) });
  assert.equal((await ai.classify('Тест', undefined, AbortSignal.abort())).fallbackReason, 'aborted');
  const search = await ai.planSearch('Тест');
  assert.equal(search.fallbackReason, 'oversize_output');
  assert.equal(search.usage.inputTokens, 54);
  const invalid = await ai.answer('Что отправить?', [{ captureId: 'other', snippet: 'Письмо' }]);
  assert.equal(invalid.fallbackReason, 'citation_failure');
  assert.equal(calls, 2);
});

test('ограничение частоты, временный сбой и повреждённый JSON дают безопасные причины', async () => {
  for (const [response, reason] of [
    [() => new Response('', { status: 429 }), 'rate_limited'],
    [() => new Response('', { status: 500 }), 'unavailable'],
    [() => new Response('{'), 'malformed_output'],
    [() => Response.json(null), 'absent_output'],
    [() => Response.json({}), 'absent_output'],
    [() => Response.json({ choices: [] }), 'absent_output'],
    [() => Response.json({ choices: [{}] }), 'absent_output'],
    [() => Response.json({ choices: [{ message: { content: '{' } }] }), 'malformed_output'],
    [() => { throw new Error('connection reset'); }, 'unavailable'],
  ]) {
    let calls = 0;
    const ai = createAiService({ env, log: () => {}, retryDelayMs: 0, fetch: async () => { calls++; return response(); } });
    const result = await ai.classify('Тест');
    assert.equal(result.fallbackReason, reason);
    assert.equal(calls, 2);
  }
});

test('поиск принимает JSON ровно на границе лимита и сохраняет имя Flash без метаданных ответа', async () => {
  const json = JSON.stringify(plan);
  const content = json + ' '.repeat(SEARCH_PLAN_MAX_BYTES - Buffer.byteLength(json));
  const ai = createAiService({ env, fetch: async () => Response.json({ choices: [{ message: { content } }] }) });
  const search = await ai.planSearch('Задачи про посылку');
  assert.deepEqual(search.plan, plan);
  assert.equal(search.model, 'deepseek-flash');
  assert.equal(search.usage, null);
});
