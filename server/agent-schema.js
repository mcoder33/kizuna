// Таблицы подключённых агентов (см. agent-connections.js и oauth.js).
// Подключение — одна строка на агента: вход через OAuth (ChatGPT, Claude,
// Cursor…) или личный токен из настроек. Отключение гасит его целиком, вместе
// со всеми токенами OAuth. В базе только SHA-256 токенов и кодов; строки
// уходят вместе с человеком: ON DELETE CASCADE.
export function migrateAgentConnections(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      redirect_uris_json TEXT NOT NULL,
      created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('oauth','token')),
      client_id TEXT REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token_hash TEXT UNIQUE,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      CHECK((kind='oauth' AND client_id IS NOT NULL AND token_hash IS NULL) OR (kind='token' AND client_id IS NULL AND token_hash IS NOT NULL)));
    CREATE INDEX IF NOT EXISTS agent_connections_user ON agent_connections(user_id, revoked_at);
    CREATE TABLE IF NOT EXISTS oauth_codes (
      code_hash TEXT PRIMARY KEY,
      client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      redirect_uri TEXT NOT NULL,
      code_challenge TEXT NOT NULL,
      resource TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT);
    CREATE TABLE IF NOT EXISTS oauth_tokens (
      token_hash TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('access','refresh')),
      connection_id TEXT NOT NULL REFERENCES agent_connections(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS oauth_tokens_connection ON oauth_tokens(connection_id);`);
}
