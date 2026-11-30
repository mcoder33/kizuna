// Кизуна внутри ChatGPT: ChatGPT подключается по OAuth 2.1 (регистрация
// клиента, согласие человека, код с PKCE) и работает с ежедневником через
// инструменты MCP на /mcp. Токен открывает только свои маршруты и гаснет при
// «Выйти на всех устройствах».
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from './helpers/http.js';
import { createApp } from '../server/index.js';
import { authed } from './helpers/auth.js';
import { fakeModelService } from './helpers/fake-model.js';

for (const name of ['PAGENT_TELEGRAM_BOT_TOKEN', 'PAGENT_TELEGRAM_API_BASE', 'PAGENT_PUBLIC_URL', 'PAGENT_OAUTH_REDIRECT_ORIGINS']) delete process.env[name];
const BASE = 'https://kizuna.test';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-chatgpt-'));
  const app = createApp({ databasePath: path.join(directory, 'test.sqlite'), aiService: fakeModelService(), securityOptions: { publicUrl: BASE } });
  t.after(async () => { await app.notificationsDelivered?.(); app.accounts.stop(); await app.telegram?.stop?.(); app.database.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { app, person: authed(app, { email: 'person@kizuna.test', role: 'user' }) };
}

const pkce = () => { const verifier = crypto.randomBytes(32).toString('base64url'); return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') }; };

function register(app, redirectUris = [REDIRECT]) {
  return request(app).post('/oauth/register').send({ client_name: 'ChatGPT', redirect_uris: redirectUris, token_endpoint_auth_method: 'none' });
}

function authorizeQuery(clientId, challenge, extra = {}) {
  return new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'state-1', code_challenge: challenge, code_challenge_method: 'S256', resource: `${BASE}/mcp`, scope: 'journal', ...extra }).toString();
}

// Полный путь подключения от лица человека; возвращает пару токенов.
async function connect(app, person) {
  const clientId = (await register(app).expect(201)).body.client_id;
  const { verifier, challenge } = pkce();
  const query = authorizeQuery(clientId, challenge);
  const consent = await person.get(`/oauth/authorize?${query}`).expect(200);
  assert.match(consent.text, /Разрешить/);
  const approved = await person.post('/oauth/authorize').set('Origin', BASE).type('form').send(`${query}&decision=allow`).expect(302);
  const back = new URL(approved.headers.location);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'state-1');
  const code = back.searchParams.get('code');
  const tokens = (await request(app).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${BASE}/mcp` }).expect(200)).body;
  return { clientId, code, verifier, ...tokens };
}

let rpcId = 0;
const rpc = (app, token, method, params) => request(app).post('/mcp').set('Authorization', `Bearer ${token}`).send({ jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) });
const call = async (app, token, name, args) => (await rpc(app, token, 'tools/call', { name, arguments: args }).expect(200)).body.result;

test('ChatGPT находит, где войти: метаданные ресурса и сервера авторизации', async t => {
  const { app } = fixture(t);
  const resource = (await request(app).get('/.well-known/oauth-protected-resource').expect(200)).body;
  assert.equal(resource.resource, `${BASE}/mcp`);
  assert.deepEqual(resource.authorization_servers, [BASE]);
  const server = (await request(app).get('/.well-known/oauth-authorization-server').expect(200)).body;
  assert.equal(server.issuer, BASE);
  assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
  assert.equal(server.registration_endpoint, `${BASE}/oauth/register`);
  const denied = await request(app).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).expect(401);
  assert.equal(denied.headers['www-authenticate'], `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource", scope="journal"`);
});

test('регистрация пускает только адреса возврата ChatGPT', async t => {
  const { app } = fixture(t);
  assert.equal((await register(app, ['https://evil.example/callback']).expect(400)).body.error, 'invalid_redirect_uri');
  assert.equal((await register(app, ['http://chatgpt.com/connector_platform_oauth_redirect']).expect(400)).body.error, 'invalid_redirect_uri');
  await register(app, ['https://chatgpt.com/connector/oauth/abc123']).expect(201);
});

test('гостя согласие отправляет на вход и возвращает обратно', async t => {
  const { app } = fixture(t);
  const clientId = (await register(app).expect(201)).body.client_id;
  const response = await request(app).get(`/oauth/authorize?${authorizeQuery(clientId, pkce().challenge)}`).expect(302);
  const next = new URL(response.headers.location, BASE).searchParams.get('next');
  assert.ok(next.startsWith('/oauth/authorize?'));
});

test('отказ возвращает access_denied, чужой сайт не может нажать «Разрешить»', async t => {
  const { app, person } = fixture(t);
  const clientId = (await register(app).expect(201)).body.client_id;
  const query = authorizeQuery(clientId, pkce().challenge);
  const denied = await person.post('/oauth/authorize').set('Origin', BASE).type('form').send(`${query}&decision=deny`).expect(302);
  assert.equal(new URL(denied.headers.location).searchParams.get('error'), 'access_denied');
  await person.post('/oauth/authorize').set('Origin', 'https://evil.example').type('form').send(`${query}&decision=allow`).expect(403);
});

test('код одноразовый и требует верный PKCE', async t => {
  const { app, person } = fixture(t);
  const clientId = (await register(app).expect(201)).body.client_id;
  const { verifier, challenge } = pkce();
  const query = authorizeQuery(clientId, challenge);
  const code = new URL((await person.post('/oauth/authorize').set('Origin', BASE).type('form').send(`${query}&decision=allow`).expect(302)).headers.location).searchParams.get('code');
  const exchange = codeVerifier => request(app).post('/oauth/token').type('form').send({ grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: REDIRECT, code_verifier: codeVerifier });
  assert.equal((await exchange('wrong-verifier').expect(400)).body.error, 'invalid_grant');
  assert.equal((await exchange(verifier).expect(400)).body.error, 'invalid_grant', 'после неудачной попытки код сгорел');
});

test('ChatGPT записывает дело, видит его в дне, находит и закрывает', async t => {
  const { app, person } = fixture(t);
  const { access_token: token } = await connect(app, person);

  const init = (await rpc(app, token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'chatgpt', version: '1' } }).expect(200)).body.result;
  assert.equal(init.protocolVersion, '2025-06-18');
  await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).send({ jsonrpc: '2.0', method: 'notifications/initialized' }).expect(202);
  const tools = (await rpc(app, token, 'tools/list').expect(200)).body.result.tools.map(tool => tool.name);
  assert.deepEqual(tools, ['add_entry', 'get_day', 'search_entries', 'complete_task']);

  const added = await call(app, token, 'add_entry', { text: 'Купить хлеб сегодня' });
  assert.ok(!added.isError, added.content?.[0]?.text);
  const [entry] = added.structuredContent.entries;
  assert.equal(entry.done, false);

  const mine = (await person.get(`/api/captures/${entry.id}`).expect(200)).body.entry;
  assert.equal(mine.raw, 'Купить хлеб сегодня', 'запись появилась в ежедневнике человека');

  const day = await call(app, token, 'get_day', {});
  assert.ok(day.structuredContent.entries.some(item => item.id === entry.id));

  const found = await call(app, token, 'search_entries', { query: 'хлеб' });
  assert.deepEqual(found.structuredContent.results.map(item => item.id), [entry.id]);

  const done = await call(app, token, 'complete_task', { id: entry.id });
  assert.ok(!done.isError, done.content?.[0]?.text);
  const after = await call(app, token, 'get_day', {});
  assert.equal(after.structuredContent.entries.find(item => item.id === entry.id)?.done, true);
});

test('ошибка инструмента приходит модели текстом, а не падением', async t => {
  const { app, person } = fixture(t);
  const { access_token: token } = await connect(app, person);
  const result = await call(app, token, 'complete_task', { id: 'no-such-entry' });
  assert.equal(result.isError, true);
  assert.equal((await rpc(app, token, 'tools/call', { name: 'drop_database', arguments: {} }).expect(200)).body.error.code, -32602);
});

test('токен ChatGPT не открывает остальное API и чужие записи', async t => {
  const { app, person } = fixture(t);
  const { access_token: token } = await connect(app, person);
  await request(app).get('/api/entries').set('Authorization', `Bearer ${token}`).expect(401);
  await request(app).get('/api/auth/sessions').set('Authorization', `Bearer ${token}`).expect(401);
  const stranger = authed(app, { email: 'stranger@kizuna.test', role: 'user' });
  const foreign = (await stranger.post('/api/captures').send({ raw: 'Секретное дело сегодня' }).expect(201)).body.entry;
  await request(app).get(`/api/captures/${foreign.id}`).set('Authorization', `Bearer ${token}`).expect(404);
});

test('токен обновления меняется, а повтор старого гасит подключение', async t => {
  const { app, person } = fixture(t);
  const first = await connect(app, person);
  const refresh = refreshToken => request(app).post('/oauth/token').type('form').send({ grant_type: 'refresh_token', client_id: first.clientId, refresh_token: refreshToken });
  const second = (await refresh(first.refresh_token).expect(200)).body;
  await rpc(app, second.access_token, 'tools/list').expect(200);
  await rpc(app, first.access_token, 'tools/list').expect(401);
  await refresh(first.refresh_token).expect(400);
  await rpc(app, second.access_token, 'tools/list').expect(401);
  await refresh(second.refresh_token).expect(400);
});

test('«Выйти на всех устройствах» отключает и ChatGPT', async t => {
  const { app, person } = fixture(t);
  const { access_token: token, refresh_token: refreshToken, clientId } = await connect(app, person);
  await person.post('/api/auth/logout-everywhere').set('Origin', BASE).expect(200);
  await rpc(app, token, 'tools/list').expect(401);
  await request(app).post('/oauth/token').type('form').send({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken }).expect(400);
});
