// Вход агентов по OAuth 2.1: человек подключает ChatGPT, Claude, Cursor или
// любой другой MCP-клиент, не отдавая ему пароль.
//
// Путь такой: агент регистрирует себя как клиента (/oauth/register), ведёт
// человека на /oauth/authorize, тот входит обычной кукой и нажимает
// «Разрешить». Агент меняет одноразовый код на пару токенов (/oauth/token).
// Токен доступа живёт час и открывает только /mcp и маршруты инструментов
// (agent-connections.js). Токен обновления меняется при каждом использовании,
// а повтор старого отключает агента.
//
// Регистрация открыта любому клиенту: у CLI-агентов адрес возврата на
// localhost, у веб-агентов свой https-домен. Защита от чужого клиента с
// подходящим названием — страница согласия: на ней видно, куда уйдёт доступ,
// и сказано разрешать только подключение, начатое самим человеком.
import crypto from 'node:crypto';
import express from 'express';
import { findUserById } from './db.js';
import { sha256, randomToken, connectionName } from './agent-connections.js';

export const OAUTH_SCOPE = 'journal';
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
// Схемы, которые браузер исполняет или открывает сам: вернуть туда код
// значит отдать его странице, а не приложению.
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'filesystem:', 'ftp:', 'ws:', 'wss:', 'mailto:', 'tel:', 'sms:', 'intent:', 'chrome:', 'view-source:']);
const escapeHtml = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

// Адрес возврата: https, http только на этот же компьютер (CLI-агенты) или
// своя схема приложения (cursor://, vscode://). Разбирается один раз на входе.
export function parseRedirect(uri) {
  let parsed;
  try { parsed = new URL(uri); } catch { return null; }
  if (parsed.hash || parsed.username || parsed.password) return null;
  if (parsed.protocol === 'https:') return parsed.hostname ? { uri, kind: 'web', host: parsed.host } : null;
  if (parsed.protocol === 'http:') return LOOPBACK_HOSTS.has(parsed.hostname) ? { uri, kind: 'loopback', host: parsed.host } : null;
  if (!/^[a-z][a-z0-9+.-]*:$/.test(parsed.protocol) || FORBIDDEN_SCHEMES.has(parsed.protocol)) return null;
  return { uri, kind: 'app', host: parsed.protocol.slice(0, -1) };
}

export function createOAuth({ db, now = () => new Date(), baseUrl, connections, audit = () => {} }) {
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

  function issueTokens(connectionId) {
    const access = randomToken(), refresh = randomToken(), at = iso();
    const insert = db.prepare('INSERT INTO oauth_tokens(token_hash,kind,connection_id,expires_at,created_at) VALUES(?,?,?,?,?)');
    insert.run(sha256(access), 'access', connectionId, iso(ACCESS_TTL_MS), at);
    insert.run(sha256(refresh), 'refresh', connectionId, iso(REFRESH_TTL_MS), at);
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope: OAUTH_SCOPE };
  }

  // Проверка запроса на /oauth/authorize — одинаковая для показа формы и для
  // её отправки: скрытые поля формы — такие же внешние данные, как адрес.
  function parseAuthorization(params, req) {
    const client = findClient(params.client_id);
    if (!client) return { fatal: 'Неизвестное приложение.' };
    const redirect = typeof params.redirect_uri === 'string' && client.redirectUris.includes(params.redirect_uri) ? parseRedirect(params.redirect_uri) : null;
    if (!redirect) return { fatal: 'Адрес возврата не разрешён.' };
    const redirectUri = redirect.uri;
    const state = typeof params.state === 'string' ? params.state : '';
    if (params.response_type !== 'code') return { client, redirectUri, state, error: 'unsupported_response_type' };
    if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(params.code_challenge || '')) return { client, redirectUri, state, error: 'invalid_request' };
    const resource = params.resource || resourceFor(req);
    if (resource !== resourceFor(req)) return { client, redirectUri, state, error: 'invalid_target' };
    return { client, redirect, redirectUri, state, codeChallenge: params.code_challenge, resource };
  }
  function redirectWith(res, redirectUri, params) {
    const target = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) if (value) target.searchParams.set(key, value);
    res.redirect(302, target.href);
  }

  function consentPage(req, parsed) {
    const fields = ['client_id', 'redirect_uri', 'state', 'response_type', 'code_challenge', 'code_challenge_method', 'resource', 'scope']
      .map(name => typeof req.query[name] === 'string' ? `<input type="hidden" name="${name}" value="${escapeHtml(req.query[name])}">` : '').join('');
    const { kind, host } = parsed.redirect;
    const destination = kind === 'loopback' ? `программе на этом компьютере (<b>${escapeHtml(host)}</b>)` : kind === 'app' ? `приложению <b>${escapeHtml(host)}</b>` : `сайту <b>${escapeHtml(host)}</b>`;
    return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Подключить Кизуну</title>
<style>body{font:16px/1.5 system-ui,sans-serif;background:#f7f4ef;color:#2b2622;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:420px;padding:32px;background:#fff;border-radius:16px;box-shadow:0 4px 24px #0001}h1{font-size:22px;margin:0 0 12px}ul{padding-left:20px}.actions{display:flex;gap:12px;margin-top:24px}button{font:inherit;padding:10px 18px;border-radius:10px;border:1px solid #c73e3a;cursor:pointer}.allow{background:#c73e3a;color:#fff}.deny{background:#fff;color:#c73e3a}small{color:#776}.warn{background:#fff4e5;border-radius:10px;padding:10px 12px}</style></head>
<body><main><h1>Подключить агента к Кизуне</h1>
<p>Агент называет себя <b>«${escapeHtml(parsed.client.name)}»</b>. Доступ получит ${destination}.</p>
<p>Вы вошли как <b>${escapeHtml(req.user.email)}</b>. Агент сможет:</p>
<ul><li>читать ваши дела, встречи и записи;</li><li>добавлять новые записи и отмечать дела сделанными.</li></ul>
<form method="post" action="/oauth/authorize">${fields}<div class="actions"><button class="allow" name="decision" value="allow">Разрешить</button><button class="deny" name="decision" value="deny">Отказать</button></div></form>
<p class="warn">Разрешайте, только если подключение начали вы сами. Если ссылку прислал кто-то другой, нажмите «Отказать».</p>
<p><small>Отключить агента можно в настройках Кизуны, раздел «ИИ-агенты (MCP)».</small></p></main></body></html>`;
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
      if (!Array.isArray(redirectUris) || !redirectUris.length || redirectUris.length > 5 || !redirectUris.every(uri => typeof uri === 'string' && uri.length <= 2000 && parseRedirect(uri)))
        return oauthError(res, 400, 'invalid_redirect_uri', 'Адрес возврата не разрешён.');
      const method = req.body?.token_endpoint_auth_method ?? 'none';
      if (method !== 'none') return oauthError(res, 400, 'invalid_client_metadata', 'Поддерживаются только публичные клиенты.');
      const name = connectionName(req.body?.client_name, 'MCP-агент');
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
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'strict-origin' }).type('html').send(consentPage(req, parsed));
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
      const row = typeof req.body?.token === 'string' ? db.prepare('SELECT c.id,c.client_id FROM oauth_tokens t JOIN agent_connections c ON c.id=t.connection_id WHERE t.token_hash=?').get(sha256(req.body.token)) : null;
      if (row && row.client_id === req.body.client_id) connections.revoke(row.id);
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
    // Повторное подключение того же агента заменяет прежнее, а не плодит дубли.
    const tokens = db.transaction(() => {
      for (const old of db.prepare('SELECT id FROM agent_connections WHERE user_id=? AND client_id=? AND revoked_at IS NULL').all(user.id, client.id)) connections.revoke(old.id);
      return issueTokens(connections.create({ userId: user.id, kind: 'oauth', clientId: client.id, name: client.name }).id);
    })();
    res.set('Cache-Control', 'no-store').json(tokens);
  }

  function refresh(req, res, client, body) {
    const row = typeof body.refresh_token === 'string' ? db.prepare("SELECT t.*, c.client_id, c.user_id, c.revoked_at connection_revoked_at FROM oauth_tokens t JOIN agent_connections c ON c.id=t.connection_id WHERE t.token_hash=? AND t.kind='refresh'").get(sha256(body.refresh_token)) : null;
    if (!row || row.client_id !== client.id) return oauthError(res, 400, 'invalid_grant', 'Токен не подходит.');
    if (row.connection_revoked_at) return oauthError(res, 400, 'invalid_grant', 'Агент отключён.');
    // Повтор уже обменянного токена — признак утечки: отключаем агента.
    if (row.revoked_at) { connections.revoke(row.connection_id); audit({ event: 'oauth_refresh_reused', result: 'rejected' }); return oauthError(res, 400, 'invalid_grant', 'Токен отозван.'); }
    if (row.expires_at <= iso()) return oauthError(res, 400, 'invalid_grant', 'Токен устарел.');
    const user = findUserById(db, row.user_id);
    if (user?.status !== 'active') { connections.revoke(row.connection_id); return oauthError(res, 400, 'invalid_grant', 'Учётная запись недоступна.'); }
    const tokens = db.transaction(() => {
      db.prepare('UPDATE oauth_tokens SET revoked_at=? WHERE connection_id=? AND revoked_at IS NULL').run(iso(), row.connection_id);
      return issueTokens(row.connection_id);
    })();
    res.set('Cache-Control', 'no-store').json(tokens);
  }

  const challenge = req => `Bearer resource_metadata="${resourceMetadataUrl(req)}", scope="${OAUTH_SCOPE}"`;

  return { register, challenge };
}
