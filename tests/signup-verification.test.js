import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from './helpers/http.js';
import { createApp } from '../server/index.js';
import { fakeModelService } from './helpers/fake-model.js';
import { authed, seedUser } from './helpers/auth.js';

const person = { email: 'person@signup-fixture-mail.com', password: 'register-now-2026', locale: 'en' };
const alternate = { ...person, email: 'other@signup-fixture-mail.com' };
const differentCode = code => code === '000000' ? '111111' : '000000';

function fixture(t, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pagent-signup-'));
  const sent = [];
  let time = new Date('2026-12-09T12:00:00Z').getTime();
  const app = createApp({
    databasePath: path.join(directory, 'test.sqlite'),
    aiService: fakeModelService(),
    now: () => new Date(time),
    signupVerificationOptions: { environment: {}, required: true, sendCode: async message => { sent.push(message); } },
    ...options,
  });
  t.after(async () => {
    await app.notificationsDelivered?.();
    app.accounts.stop();
    app.stopTelemetry();
    await app.telegram.stop();
    app.database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const api = request(app);
  const register = (body = person) => api.post('/api/auth/register').send(body);
  return { app, api, register, sent, db: app.database, advance: milliseconds => { time += milliseconds; } };
}

function assertNoAccounts(db) {
  assert.equal(db.prepare('SELECT count(*) AS count FROM users').get().count, 0);
  assert.equal(db.prepare('SELECT count(*) AS count FROM user_sessions').get().count, 0);
}

test('регистрация ждёт код и только затем создаёт учётную запись и сессию', async t => {
  const { api, register, sent, db } = fixture(t);
  const pending = await api.post('/api/auth/register').set('Cookie', 'pagent_session=stale')
    .send({ ...person, email: ` ${person.email.toUpperCase()} ` }).expect(202);
  assert.deepEqual(pending.body, { verificationRequired: true });
  assert.equal(pending.headers['set-cookie'], undefined);
  assertNoAccounts(db);
  const state = await api.get('/api/auth/state').expect(200);
  assert.equal(state.body.needsBootstrap, true);
  await api.post('/api/auth/login').send(person).expect(401);
  assert.equal(sent.length, 1);
  const [{ email, code, locale }] = sent;
  assert.equal(email, person.email);
  assert.match(code, /^[0-9]{6}$/);
  assert.equal(locale, 'en');
  await register({ ...alternate, code }).expect(410);
  const bad = await register({ ...person, code: differentCode(code) }).expect(400);
  assert.equal(bad.body.error.code, 'invalid_verification_code');
  assert.equal(bad.headers['set-cookie'], undefined);
  assertNoAccounts(db);

  const created = await register({ ...person, code }).expect(201);
  assert.match(created.headers['set-cookie'][0], /^pagent_session=/);
  assert.equal(created.body.user.email, person.email);
  assert.equal(created.body.user.role, 'admin');
  assert.equal(created.body.first, true);
  await api.get('/api/auth/me').set('Cookie', created.headers['set-cookie'][0]).expect(200);
  await api.post('/api/auth/login').send(person).expect(200);
  await register({ ...person, code }).expect(409);
  assert.equal(sent.length, 1);
});

test('перебор, повторная отправка и срок кода ограничены', async t => {
  const { register, sent, advance, db } = fixture(t);
  await register().expect(202);
  const [{ code }] = sent;
  for (let attempt = 0; attempt < 5; attempt++) {
    await register({ ...person, code: differentCode(code) }).expect(400);
  }
  const exhausted = await register({ ...person, code }).expect(429);
  assert.equal(exhausted.body.error.code, 'verification_attempts_exhausted');
  const cooldown = await register().expect(429);
  assert.equal(cooldown.body.error.code, 'verification_resend_limited');
  assert.equal(cooldown.headers['retry-after'], '60');
  assert.equal(sent.length, 1);

  advance(60_000);
  await register().expect(202);
  await register({ ...person, code }).expect(400);
  advance(60_000);
  await register().expect(202);
  advance(60_000);
  const limited = await register().expect(429);
  assert.equal(limited.body.error.code, 'verification_resend_limited');
  assert.equal(limited.headers['retry-after'], '720');
  assert.equal(sent.length, 3);

  advance(9 * 60_000);
  await register({ ...person, code: sent[2].code }).expect(410);
  assertNoAccounts(db);
  advance(3 * 60_000);
  await register().expect(202);
  await register({ ...person, code: sent[3].code }).expect(201);
});

test('зарезервированные домены и некорректный код не создают отправку или аккаунт', async t => {
  const { register, db, sent } = fixture(t);
  for (const domain of ['x.invalid', 'x.example', 'x.localhost', 'x.test', 'example.com', 'example.net', 'example.org']) {
    const error = await register({ ...person, email: `a@${domain}` }).expect(400);
    assert.equal(error.body.error.code, 'invalid_email');
  }
  for (const email of [[person.email], { toString: person.email }]) {
    const error = await register({ ...person, email }).expect(400);
    assert.equal(error.body.error.code, 'invalid_email');
  }
  for (const code of [null, 123456, [], '', '12345', '1234567']) {
    const error = await register({ ...person, code }).expect(400);
    assert.equal(error.body.error.code, 'invalid_verification_code');
  }
  assert.equal(sent.length, 0);
  assertNoAccounts(db);
});

test('недоступная почта не допускает регистрацию и позволяет позже повторить запрос', async t => {
  let deliveryCode;
  let smtpDown = true;
  const { register, db, advance } = fixture(t, { signupVerificationOptions: {
    required: true,
    sendCode: async ({ code }) => { deliveryCode = code; if (smtpDown) throw new Error('synthetic delivery failure'); },
  } });
  const failed = await register().expect(503);
  assert.equal(failed.body.error.code, 'verification_unavailable');
  assert.equal(failed.headers['set-cookie'], undefined);
  await register({ ...person, code: deliveryCode }).expect(410);
  assertNoAccounts(db);
  smtpDown = false;
  advance(60_000);
  await register().expect(202);
  await register({ ...person, code: deliveryCode }).expect(201);
});

test('ожидающая отправка защищена от параллельной повторной отправки и подтверждения', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { register, db } = fixture(t, { signupVerificationOptions: {
    required: true,
    sendCode: async ({ code }) => { started.resolve(code); await release.promise; },
  } });
  const pending = register().expect(202).then(response => response);
  try {
    const code = await started.promise;
    await register().expect(429);
    await register({ ...person, code }).expect(410);
    assertNoAccounts(db);
    release.resolve();
    await pending;
    await register({ ...person, code }).expect(201);
  } finally {
    release.resolve();
    await pending;
  }
});

test('при параллельных подтверждениях код используется один раз и админ только один', async t => {
  const { register, sent, db } = fixture(t);
  await register().expect(202);
  await register(alternate).expect(202);
  const responses = await Promise.all([
    register({ ...person, code: sent[0].code }),
    register({ ...person, code: sent[0].code }),
    register({ ...alternate, code: sent[1].code }),
  ]);
  assert.deepEqual(responses.map(response => response.status).sort(), [201, 201, 409]);
  assert.deepEqual(responses.filter(response => response.status === 201).map(response => response.body.user.role).sort(), ['admin', 'user']);
  assert.equal(db.prepare('SELECT count(*) AS count FROM user_sessions').get().count, 2);
});

test('ошибка записи аккаунта или сессии откатывает расход кода', async t => {
  const { register, sent, db } = fixture(t);
  await register().expect(202);
  db.exec(`CREATE TRIGGER fail_signup BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`);
  const form = { ...person, code: sent[0].code };
  const failed = await register(form).expect(500);
  assert.equal(failed.headers['set-cookie'], undefined);
  assertNoAccounts(db);
  db.exec('DROP TRIGGER fail_signup');

  db.exec(`CREATE TRIGGER fail_session BEFORE INSERT ON user_sessions BEGIN SELECT RAISE(ABORT, 'synthetic session failure'); END`);
  const sessionFailed = await register(form).expect(500);
  assert.equal(sessionFailed.headers['set-cookie'], undefined);
  assertNoAccounts(db);
  db.exec('DROP TRIGGER fail_session');
  await register(form).expect(201);
});

test('проверка выключена по умолчанию, неполный SMTP при включённой проверке блокирует только регистрацию', async t => {
  const legacy = fixture(t, { signupVerificationOptions: { environment: {} } });
  const existing = { ...person, email: 'person@legacy.test' };
  await legacy.register(existing).expect(201);
  await legacy.api.post('/api/auth/login').send(existing).expect(200);

  const required = fixture(t, { signupVerificationOptions: { environment: { PAGENT_SIGNUP_EMAIL_VERIFICATION: 'on' } } });
  const unavailable = await required.register().expect(503);
  assert.equal(unavailable.body.error.code, 'verification_unavailable');
  await required.register({ ...person, code: '123456' }).expect(503);
  assertNoAccounts(required.db);
  const previousSession = authed(required.app, existing);
  await previousSession.get('/api/auth/me').expect(200);
  await required.api.post('/api/auth/login').send(existing).expect(200);
});

test('отказ повторной отправки сохраняет ранее доставленный код', async t => {
  let deliveryCode;
  let smtpDown = false;
  const { register, advance } = fixture(t, { signupVerificationOptions: {
    required: true,
    sendCode: async ({ code }) => { if (smtpDown) throw new Error('synthetic delivery failure'); deliveryCode = code; },
  } });
  await register().expect(202);
  smtpDown = true;
  advance(60_000);
  await register().expect(503);
  await register().expect(429);
  await register({ ...person, code: deliveryCode }).expect(201);
});

test('ожидание SMTP использует отдельный лимит и оставляет обычный вход доступным', async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { app, api, register } = fixture(t, {
    authAdmissionOptions: { maxConcurrent: 1 },
    signupVerificationOptions: { required: true, sendCode: async () => { started.resolve(); await release.promise; } },
  });
  seedUser(app, person);

  const pending = register(alternate).expect(202).then(response => response);
  try {
    await started.promise;
    await api.post('/api/auth/REGISTER/').send({ ...alternate, email: 'third@signup-fixture-mail.com' }).expect(429);
    await api.post('/api/auth/login').send(person).expect(200);
  } finally {
    release.resolve();
    await pending;
  }
});


test('подтверждение прежним кодом во время resend не активирует запоздавший код', async t => {
  const resendStarted = Promise.withResolvers();
  const release = Promise.withResolvers();
  let firstCode;
  const { register, advance, db } = fixture(t, { signupVerificationOptions: {
    required: true,
    sendCode: async ({ code }) => {
      if (!firstCode) { firstCode = code; return; }
      resendStarted.resolve(code);
      await release.promise;
    },
  } });
  await register().expect(202);
  advance(60_000);
  const pending = register().expect(410).then(response => response);
  try {
    const newCode = await resendStarted.promise;
    await register({ ...person, code: firstCode }).expect(201);
    release.resolve();
    await pending;
    await register({ ...person, code: newCode }).expect(409);
    assert.equal(db.prepare('SELECT count(*) AS count FROM signup_verifications').get().count, 0);
  } finally {
    release.resolve();
    await pending;
  }
});
