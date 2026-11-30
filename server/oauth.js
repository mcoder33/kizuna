// Вход для ChatGPT: Кизуна сама выдаёт доступ по OAuth 2.1, чтобы человек
// подключил свой ежедневник в ChatGPT, не отдавая туда пароль.
//
// Путь такой: ChatGPT регистрирует себя как клиента (/oauth/register), ведёт
// человека на /oauth/authorize, тот входит обычной кукой и нажимает
// «Разрешить», ChatGPT меняет одноразовый код на пару токенов (/oauth/token).
// Токен доступа живёт час и открывает только /mcp и узкий список маршрутов
// /api, которые вызывают инструменты; токен обновления меняется при каждом
// использовании, а повтор старого отзывает всю выдачу.
//
// В базе лежат только SHA-256 кодов и токенов: утечка базы не даёт входа.
// Вернуть код можно только на адрес из белого списка (ChatGPT и то, что
// администратор добавил в PAGENT_OAUTH_REDIRECT_ORIGINS): иначе кто угодно
// зарегистрировал бы клиента со своим адресом и собрал бы чужие коды.
import crypto from 'node:crypto';
import express from 'express';
import { findUserById } from './db.js';

export const OAUTH_SCOPE = 'journal';
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const DEFAULT_REDIRECT_ORIGINS = ['https://chatgpt.com', 'https://platform.openai.com'];
const CLIENT_NAME_LIMIT = 120;

const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

// Адрес возврата: https (или http на localhost для отладки) и origin из списка.
export function redirectAllowed(uri, origins) {
  let parsed;
  try { parsed = new URL(uri); } catch { return false; }
  if (parsed.hash || parsed.username || parsed.password) return false;
  return origins.includes(parsed.origin);
}

export function createOAuth({ db, now = () => new Date(), baseUrl, redirectOrigins = [], audit = () => {} }) {
  const origins = [...new Set([...DEFAULT_REDIRECT_ORIGINS, ...redirectOrigins.map(origin => { try { return new URL(origin).origin; } catch { return null; } }).filter(Boolean)])];
  const iso = (offsetMs = 0) => new Date(now().getTime() + offsetMs).toISOString();
  const issuer = req => baseUrl(req).replace(/\/+$/, '');
  const resourceFor = req => `${issuer(req)}/mcp`;
  const resourceMetadataUrl = req => `${issuer(req)}/.well-known/oauth-protected-resource`;

  function oauthError(res, status, error, description) {
    return res.status(status).set('Cache-Control', 'no-store').json({ error, error_description: description });
  }

  function findClient(clientId) {
    const row = typeof clientId === 'string' ? db.prepare('SELECT * FROM oauth_clients WHERE client_id=?').get(clientId) : null;
    return row ? { id: row.client_id, name: row.client_name, redirectUris: JSON.parse(row.redirect_uris_json) } : null;
  }

  function issueTokens({ grantId = crypto.randomUUID(), clientId, userId, resource }) {
    const access = randomToken(), refresh = randomToken(), at = iso();
    const insert = db.prepare('INSERT INTO oauth_tokens(token_hash,kind,grant_id,client_id,user_id,resource,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?)');
    insert.run(sha256(access), 'access', grantId, clientId, userId, resource, iso(ACCESS_TTL_MS), at);
    insert.run(sha256(refresh), 'refresh', grantId, clientId, userId, resource, iso(REFRESH_TTL_MS), at);
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: OAUTH_SCOPE };
  }
  const revokeGrant = grantId => db.prepare('UPDATE oauth_tokens SET revoked_at=? WHERE grant_id=? AND revoked_at IS NULL').run(iso(), grantId);

  // Проверка запроса на /oauth/authorize — одинаковая для показа формы и для
  // её отправки: скрытые поля формы — такие же внешние данные, как адрес.
  function parseAuthorization(params, req) {
    const client = findClient(params.client_id);
    if (!client) return { fatal: 'Неизвестное приложение.' };
    const redirectUri = typeof params.redirect_uri === 'string' ? params.redirect_uri : '';
    if (!client.redirectUris.includes(redirectUri) || !redirectAllowed(redirectUri, origins)) return { fatal: 'Адрес возврата не разрешён.' };
    const state = typeof params.state === 'string' ? params.state : '';
    if (params.response_type !== 'code') return { client, redirectUri, state, error: 'unsupported_response_type' };
    if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(params.code_challenge || '')) return { client, redirectUri, state, error: 'invalid_request' };
    const resource = params.resource || resourceFor(req);
    if (resource !== resourceFor(req)) return { client, redirectUri, state, error: 'invalid_target' };
    return { client, redirectUri, state, codeChallenge: params.code_challenge, resource };
  }
  function redirectWith(res, redirectUri, params) {
    const target = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) if (value) target.searchParams.set(key, value);
    res.redirect(302, target.href);
  }

  function consentPage(req, parsed) {
    const fields = ['client_id', 'redirect_uri', 'state', 'response_type', 'code_challenge', 'code_challenge_method', 'resource', 'scope']
      .map(name => typeof req.query[name] === 'string' ? `<input type="hidden" name="${name}" value="${escapeHtml(req.query[name])}">` : '').join('');
    const host = new URL(parsed.redirectUri).host;
    return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Подключить Кизуну</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#f7f4ef;color:#2b2622;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:420px;padding:32px;background:#fff;border-radius:16px;box-shadow:0 4px 24px #0001}h1{font-size:22px;margin:0 0 12px}ul{padding-left:20px}.actions{display:flex;gap:12px;margin-top:24px}button{font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #c73e3a;cursor:pointer}.allow{background:#c73e3a;color:#fff}.deny{background:#fff;color:#c73e3a}small{color:#776}</style></head>
<body><main><h1>Подключить Кизуну к ${escapeHtml(parsed.client.name)}</h1>
<p>Вы вошли как <b>${escapeHtml(req.user.email)}</b>. Приложение с адреса <b>${escapeHtml(host)}</b> сможет:</p>
<ul><li>читать ваши дела, встречи и записи;</li><li>добавлять новые записи и отмечать дела сделанными.</li></ul>
<form method="post" action="/oauth/authorize">${fields}<div class="actions"><button class="allow" name="decision" value="allow">Разрешить</button><button class="deny" name="decision" value="deny">Отказать</button></div></form>
<p><small>Отозвать доступ можно кнопкой «Выйти на всех устройствах» в настройках Кизуны.</small></p></main></body></html>`;
  }

  // Запрос формы согласия должен прийти с нашей же страницы: кука SameSite=Lax
  // и так не уходит в чужой POST, а это — вторая стена.
  function sameOrigin(req) {
    const origin = req.get('origin');
    if (origin) return origin === issuer(req);
    return req.get('sec-fetch-site') !== 'cross-site';
  }

  function register(app) {
    app.get('/.well-known/oauth-protected-resource', (req, res) => res.json({ resource: resourceFor(req), authorization_servers: [issuer(req)], scopes_supported: [OAUTH_SCOPE], bearer_methods_supported: ['header'], resource_name: 'Кизуна' }));
    app.get('/.well-known/oauth-protected-resource/mcp', (req, res) => res.json({ resource: resourceFor(req), authorization_servers: [issuer(req)], scopes_supported: [OAUTH_SCOPE], bearer_methods_supported: ['header'], resource_name: 'Кизуна' }));
    app.get('/.well-known/oauth-authorization-server', (req, res) => res.json({
      issuer: issuer(req),
      authorization_endpoint: `${issuer(req)}/oauth/authorize`,
      token_endpoint: `${issuer(req)}/oauth/token`,
      registration_endpoint: `${issuer(req)}/oauth/register`,
      revocation_endpoint: `${issuer(req)}/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: [OAUTH_SCOPE],
    }));

    // Динамическая регистрация (RFC 7591): только публичные клиенты с PKCE.
    app.post('/oauth/register', (req, res) => {
      const redirectUris = req.body?.redirect_uris;
      if (!Array.isArray(redirectUris) || !redirectUris.length || redirectUris.length > 5 || !redirectUris.every(uri => typeof uri === 'string' && redirectAllowed(uri, origins)))
        return oauthError(res, 400, 'invalid_redirect_uri', 'Адрес возврата не разрешён.');
      const method = req.body?.token_endpoint_auth_method ?? 'none';
      if (method !== 'none') return oauthError(res, 400, 'invalid_client_metadata', 'Поддерживаются только публичные клиенты.');
      const name = typeof req.body?.client_name === 'string' && req.body.client_name.trim() ? req.body.client_name.trim().slice(0, CLIENT_NAME_LIMIT) : 'ChatGPT';
      const clientId = crypto.randomUUID(), createdAt = iso();
      db.prepare('INSERT INTO oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES(?,?,?,?)').run(clientId, name, JSON.stringify(redirectUris), createdAt);
      audit({ event: 'oauth_client_registered', result: 'succeeded' });
      res.status(201).set('Cache-Control', 'no-store').json({ client_id: clientId, client_id_issued_at: Math.floor(Date.parse(createdAt) / 1000), client_name: name, redirect_uris: redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });
    });

    app.get('/oauth/authorize', (req, res) => {
      const parsed = parseAuthorization(req.query, req);
      if (parsed.fatal) return res.status(400).type('text/plain; charset=utf-8').send(parsed.fatal);
      if (parsed.error) return redirectWith(res, parsed.redirectUri, { error: parsed.error, state: parsed.state });
      if (!req.user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
      res.set('Cache-Control', 'no-store').type('html').send(consentPage(req, parsed));
    });

    app.post('/oauth/authorize', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
      if (!sameOrigin(req)) return res.status(403).type('text/plain; charset=utf-8').send('Доступ закрыт.');
      const parsed = parseAuthorization(req.body || {}, req);
      if (parsed.fatal) return res.status(400).type('text/plain; charset=utf-8').send(parsed.fatal);
      if (parsed.error) return redirectWith(res, parsed.redirectUri, { error: parsed.error, state: parsed.state });
      if (!req.user) return res.status(401).type('text/plain; charset=utf-8').send('Нужно войти.');
      if (req.body.decision !== 'allow') {
        audit({ event: 'oauth_consent', result: 'denied' });
        return redirectWith(res, parsed.redirectUri, { error: 'access_denied', state: parsed.state });
      }
      const code = randomToken();
      db.prepare('INSERT INTO oauth_codes(code_hash,client_id,user_id,redirect_uri,code_challenge,resource,expires_at) VALUES(?,?,?,?,?,?,?)')
        .run(sha256(code), parsed.client.id, req.user.id, parsed.redirectUri, parsed.codeChallenge, parsed.resource, iso(CODE_TTL_MS));
      audit({ event: 'oauth_consent', result: 'succeeded' });
      redirectWith(res, parsed.redirectUri, { code, state: parsed.state, iss: issuer(req) });
    });

    app.post('/oauth/token', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
      const body = req.body || {};
      const client = findClient(body.client_id);
      if (!client) return oauthError(res, 401, 'invalid_client', 'Неизвестное приложение.');
      if (body.grant_type === 'authorization_code') return exchangeCode(req, res, client, body);
      if (body.grant_type === 'refresh_token') return refresh(req, res, client, body);
      return oauthError(res, 400, 'unsupported_grant_type', 'Неподдерживаемый тип выдачи.');
    });

    app.post('/oauth/revoke', express.urlencoded({ extended: false, limit: '8kb' }), (req, res) => {
      const row = typeof req.body?.token === 'string' ? db.prepare('SELECT grant_id,client_id FROM oauth_tokens WHERE token_hash=?').get(sha256(req.body.token)) : null;
      if (row && row.client_id === req.body.client_id) revokeGrant(row.grant_id);
      res.status(200).end();
    });
  }

  function exchangeCode(req, res, client, body) {
    const row = typeof body.code === 'string' ? db.prepare('SELECT * FROM oauth_codes WHERE code_hash=?').get(sha256(body.code)) : null;
    if (!row || row.client_id !== client.id || row.redirect_uri !== body.redirect_uri) return oauthError(res, 400, 'invalid_grant', 'Код не подходит.');
    // Код одноразовый: отметка ставится до проверок, чтобы перебор verifier не
    // давал второй попытки тем же кодом.
    const claimed = db.prepare('UPDATE oauth_codes SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL').run(iso(), row.code_hash).changes === 1;
    if (!claimed || row.expires_at <= iso()) return oauthError(res, 400, 'invalid_grant', 'Код уже использован или устарел.');
    const challenge = crypto.createHash('sha256').update(String(body.code_verifier || '')).digest('base64url');
    if (challenge !== row.code_challenge) return oauthError(res, 400, 'invalid_grant', 'Проверка PKCE не прошла.');
    if (body.resource && body.resource !== row.resource) return oauthError(res, 400, 'invalid_target', 'Неверный ресурс.');
    const user = findUserById(db, row.user_id);
    if (user?.status !== 'active') return oauthError(res, 400, 'invalid_grant', 'Учётная запись недоступна.');
    audit({ event: 'oauth_token_issued', result: 'succeeded', grant: 'authorization_code' });
    res.set('Cache-Control', 'no-store').json(issueTokens({ clientId: client.id, userId: user.id, resource: row.resource }));
  }

  function refresh(req, res, client, body) {
    const row = typeof body.refresh_token === 'string' ? db.prepare("SELECT * FROM oauth_tokens WHERE token_hash=? AND kind='refresh'").get(sha256(body.refresh_token)) : null;
    if (!row || row.client_id !== client.id) return oauthError(res, 400, 'invalid_grant', 'Токен не подходит.');
    // Повтор уже обменянного токена — признак утечки: гасим всю выдачу.
    if (row.revoked_at) { revokeGrant(row.grant_id); audit({ event: 'oauth_refresh_reused', result: 'rejected' }); return oauthError(res, 400, 'invalid_grant', 'Токен отозван.'); }
    if (row.expires_at <= iso()) return oauthError(res, 400, 'invalid_grant', 'Токен устарел.');
    const user = findUserById(db, row.user_id);
    if (user?.status !== 'active') { revokeGrant(row.grant_id); return oauthError(res, 400, 'invalid_grant', 'Учётная запись недоступна.'); }
    const tokens = db.transaction(() => { revokeGrant(row.grant_id); return issueTokens({ grantId: row.grant_id, clientId: client.id, userId: user.id, resource: row.resource }); })();
    res.set('Cache-Control', 'no-store').json(tokens);
  }

  // Кто за токеном: действующий токен доступа и активный человек. Ресурс
  // отдельно не сверяем: этот сервер выдаёт токены только для своего /mcp.
  function userForAccessToken(token) {
    if (!token) return null;
    const row = db.prepare("SELECT * FROM oauth_tokens WHERE token_hash=? AND kind='access'").get(sha256(token));
    if (!row || row.revoked_at || row.expires_at <= iso()) return null;
    const user = findUserById(db, row.user_id);
    return user?.status === 'active' ? user : null;
  }
  const bearerToken = req => { const header = req.get('authorization') || ''; return header.startsWith('Bearer ') ? header.slice(7).trim() : ''; };
  const challenge = req => `Bearer resource_metadata="${resourceMetadataUrl(req)}", scope="${OAUTH_SCOPE}"`;

  // Токен ChatGPT открывает в /api только то, что вызывают инструменты.
  const API_ROUTES = [
    { method: 'GET', pattern: /^\/api\/day\/?$/ },
    { method: 'GET', pattern: /^\/api\/captures\/[^/]+\/?$/ },
    { method: 'POST', pattern: /^\/api\/captures\/?$/ },
    { method: 'POST', pattern: /^\/api\/memory\/search\/?$/ },
    { method: 'POST', pattern: /^\/api\/projections\/[^/]+\/complete\/?$/ },
  ];
  function apiBearer(req, res, next) {
    if (req.user) return next();
    const token = bearerToken(req);
    if (!token || !API_ROUTES.some(route => route.method === req.method && route.pattern.test(req.path))) return next();
    const user = userForAccessToken(token);
    if (user) { req.user = user; req.machineActor = 'chatgpt'; }
    next();
  }

  return { register, apiBearer, userForAccessToken, bearerToken, challenge, resourceMetadataUrl };
}
