// Подключённые агенты: всё, что работает с ежедневником по MCP вместо
// человека (ChatGPT, Claude, Cursor, Codex, свои скрипты). Агент входит одним
// из двух способов:
// - OAuth (oauth.js): человек жмёт «Разрешить», агент получает часовой токен
//   и токен обновления;
// - личный токен: человек создаёт его в настройках и вставляет в конфиг агента.
// В обоих случаях за токеном стоит строка agent_connections. Её видно в
// настройках, и кнопка «Отключить» гасит её целиком. «Выйти на всех
// устройствах», смена пароля и блокировка гасят все подключения человека
// (db.deleteUserSessions).
//
// Токен агента открывает /mcp и в /api только маршруты, которые вызывают
// инструменты (API_ROUTES). Остальное API для него закрыто, как для гостя.
import crypto from 'node:crypto';
import { findUserById } from './db.js';

export const PERSONAL_TOKEN_PREFIX = 'kz_';
const NAME_LIMIT = 120;
const TOUCH_EVERY_MS = 60 * 1000;
const CONNECTIONS_LIMIT = 50;

export const sha256 = value => crypto.createHash('sha256').update(String(value)).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');
export const connectionName = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ').slice(0, NAME_LIMIT) : fallback);

const API_ROUTES = [
  { method: 'GET', pattern: /^\/api\/day\/?$/ },
  { method: 'GET', pattern: /^\/api\/captures\/[^/]+\/?$/ },
  { method: 'POST', pattern: /^\/api\/captures\/?$/ },
  { method: 'POST', pattern: /^\/api\/memory\/search\/?$/ },
  { method: 'POST', pattern: /^\/api\/projections\/[^/]+\/complete\/?$/ },
];

export function bearerToken(req) {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

const publicConnection = row => ({ id: row.id, name: row.name, kind: row.kind, createdAt: row.created_at, lastUsedAt: row.last_used_at });

export function createAgentConnections({ db, now = () => new Date(), audit = () => {} }) {
  const iso = () => now().toISOString();

  function create({ userId, kind, clientId = null, name, tokenHash = null }) {
    const row = { id: crypto.randomUUID(), user_id: userId, kind, client_id: clientId, name, token_hash: tokenHash, created_at: iso(), last_used_at: null };
    db.prepare('INSERT INTO agent_connections(id,user_id,kind,client_id,name,token_hash,created_at) VALUES(?,?,?,?,?,?,?)')
      .run(row.id, userId, kind, clientId, name, tokenHash, row.created_at);
    audit({ event: 'agent_connected', kind, result: 'succeeded' });
    return row;
  }

  // Отключение гасит и само подключение, и его токены OAuth.
  function revoke(connectionId) {
    const at = iso();
    db.transaction(() => {
      db.prepare('UPDATE agent_connections SET revoked_at=? WHERE id=? AND revoked_at IS NULL').run(at, connectionId);
      db.prepare('UPDATE oauth_tokens SET revoked_at=? WHERE connection_id=? AND revoked_at IS NULL').run(at, connectionId);
    })();
  }

  // Кто за токеном: действующий токен OAuth или личный токен, живое
  // подключение и активный человек.
  function authenticate(token) {
    if (!token) return null;
    const hash = sha256(token), at = iso();
    const row = token.startsWith(PERSONAL_TOKEN_PREFIX)
      ? db.prepare("SELECT * FROM agent_connections WHERE token_hash=? AND kind='token' AND revoked_at IS NULL").get(hash)
      : db.prepare("SELECT c.* FROM oauth_tokens t JOIN agent_connections c ON c.id=t.connection_id WHERE t.token_hash=? AND t.kind='access' AND t.revoked_at IS NULL AND t.expires_at > ? AND c.revoked_at IS NULL").get(hash, at);
    if (!row) return null;
    const user = findUserById(db, row.user_id);
    if (user?.status !== 'active') return null;
    if (!row.last_used_at || Date.parse(at) - Date.parse(row.last_used_at) >= TOUCH_EVERY_MS)
      db.prepare('UPDATE agent_connections SET last_used_at=? WHERE id=?').run(at, row.id);
    return { user, connection: publicConnection(row) };
  }

  // Вход агента в /api: только маршруты инструментов, иначе запрос идёт
  // дальше без человека и упирается в requireAuth.
  function apiBearer(req, res, next) {
    if (req.user) return next();
    const token = bearerToken(req);
    if (!token || !API_ROUTES.some(route => route.method === req.method && route.pattern.test(req.path))) return next();
    const found = authenticate(token);
    if (found) { req.user = found.user; req.machineActor = `mcp:${found.connection.name}`; }
    next();
  }

  // Маршруты настроек. Регистрируются после requireAuth, а токен агента сюда
  // не пускает apiBearer: агент не может выпустить себе токен или отключить
  // соседа.
  function registerRoutes(app) {
    const list = userId => db.prepare('SELECT * FROM agent_connections WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC').all(userId).map(publicConnection);
    app.get('/api/agents', (req, res) => res.json({ connections: list(req.user.id) }));
    app.post('/api/agents/tokens', (req, res) => {
      if (list(req.user.id).length >= CONNECTIONS_LIMIT)
        return res.status(409).json({ error: { code: 'too_many_agents', message: 'Подключено слишком много агентов. Отключите ненужные.' } });
      const token = `${PERSONAL_TOKEN_PREFIX}${randomToken()}`;
      const row = create({ userId: req.user.id, kind: 'token', name: connectionName(req.body?.name, 'Личный токен'), tokenHash: sha256(token) });
      res.status(201).set('Cache-Control', 'no-store').json({ connection: publicConnection(row), token });
    });
    app.delete('/api/agents/:id', (req, res) => {
      const row = db.prepare('SELECT id FROM agent_connections WHERE id=? AND user_id=? AND revoked_at IS NULL').get(req.params.id, req.user.id);
      if (!row) return res.status(404).json({ error: { code: 'not_found', message: 'Подключение не найдено.' } });
      revoke(row.id);
      audit({ event: 'agent_disconnected', result: 'succeeded' });
      res.json({ ok: true });
    });
  }

  return { create, revoke, authenticate, apiBearer, registerRoutes };
}
