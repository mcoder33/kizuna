// MCP-сервер Кизуны на /mcp для любого агента: ChatGPT, Claude, Cursor,
// Codex и т. д. (Streamable HTTP без сессий, ответы — обычный JSON). Агент
// входит токеном OAuth или личным токеном (agent-connections.js).
// Инструменты не повторяют логику журнала: каждый вызывает тот же маршрут
// /api, что и браузер, с токеном агента вместо куки. Поэтому лимиты расходов,
// уведомления и права на чужие записи работают так же, как в приложении.
import { bearerToken } from './agent-connections.js';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'kizuna', title: 'Кизуна', version: '1.0.0' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const oauth = [{ type: 'oauth2', scopes: ['journal'] }];

export const TOOLS = [
  {
    name: 'add_entry',
    title: 'Записать в Кизуну',
    description: 'Записывает дело, встречу или заметку в ежедневник Кизуны. Передавай фразу человека как есть, на его языке: Кизуна сама разберёт дату, время и людей и при необходимости разобьёт запись на несколько дел.',
    inputSchema: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 10000, description: 'Текст записи, например «Завтра в 11 созвон с Аней».' } }, required: ['text'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'get_day',
    title: 'План на день',
    description: 'Показывает дела и встречи на день из Кизуны и то, что требует внимания (просроченное). Без даты — сегодня по часовому поясу человека.',
    inputSchema: { type: 'object', properties: { date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Дата в формате YYYY-MM-DD.' } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'search_entries',
    title: 'Найти в Кизуне',
    description: 'Ищет записи в ежедневнике Кизуны по словам. Возвращает до 12 записей с идентификаторами.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 2000 } }, required: ['query'], additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'complete_task',
    title: 'Отметить дело сделанным',
    description: 'Отмечает дело в Кизуне сделанным. Идентификатор берётся из get_day, search_entries или add_entry. Для повторяющегося дела можно указать день повтора; по умолчанию — сегодня.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, maxLength: 100 }, date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } }, required: ['id'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
].map(tool => ({ ...tool, securitySchemes: oauth, _meta: { securitySchemes: oauth } }));

// Короткая форма записи для модели: без внутренних полей разбора.
export function briefEntry(entry) {
  const classification = entry.interpretation?.classification || {};
  const schedule = classification.entities?.schedule;
  const tasks = (entry.projections || []).filter(projection => projection.type === 'task');
  return {
    id: entry.id,
    title: classification.summary || entry.raw,
    type: classification.primaryType || null,
    date: schedule?.date || null,
    time: schedule?.time || null,
    repeats: Boolean(schedule?.repeat),
    done: Boolean(classification.completed) || (tasks.length > 0 && tasks.every(task => task.completion?.completed)),
  };
}

class ToolError extends Error {}

function lines(title, entries) {
  if (!entries.length) return `${title}: пусто.`;
  return `${title}:\n${entries.map(entry => `- ${entry.done ? '[x]' : '[ ]'} ${entry.time ? `${entry.time} ` : ''}${entry.title} (id: ${entry.id})`).join('\n')}`;
}

export function createMcp({ oauth, connections, audit = () => {} }) {
  // Тот же сервер по петле: инструмент — это обычный запрос к /api.
  function apiClient(req, token) {
    const host = req.socket.localAddress?.includes(':') ? `[${req.socket.localAddress}]` : req.socket.localAddress || '127.0.0.1';
    const origin = `http://${host}:${req.socket.localPort}`;
    return async (method, path, body) => {
      const response = await fetch(origin + path, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Accept-Language': req.get('accept-language') || 'ru', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new ToolError(payload.error?.message || `Кизуна ответила ${response.status}.`);
      return payload;
    };
  }

  const tools = {
    async add_entry({ text }, api) {
      const raw = typeof text === 'string' ? text.trim() : '';
      if (!raw || raw.length > 10000) throw new ToolError('Запись должна содержать от 1 до 10 000 символов.');
      const result = await api('POST', '/api/captures', { raw });
      const entries = [result.entry, ...(result.parts || []).map(part => part.entry || part)].filter(entry => entry?.id).map(briefEntry);
      const question = result.review?.question || null;
      return { structured: { entries, question }, text: `${lines('Записано', entries)}${question ? `\nКизуна уточняет: ${question}` : ''}` };
    },
    async get_day({ date } = {}, api) {
      if (date !== undefined && !DATE.test(date)) throw new ToolError('Дата должна быть в формате YYYY-MM-DD.');
      const day = await api('GET', `/api/day${date ? `?date=${date}` : ''}`);
      const entries = (day.day || []).map(briefEntry), attention = (day.attention || []).map(briefEntry);
      return { structured: { date: day.date, entries, attention }, text: `${lines(`План на ${day.date}`, entries)}\n${lines('Требует внимания', attention)}` };
    },
    async search_entries({ query }, api) {
      const { results = [] } = await api('POST', '/api/memory/search', { query });
      const found = results.map(result => ({ id: result.captureId, text: result.snippet, createdAt: result.createdAt }));
      return { structured: { results: found }, text: found.length ? found.map(item => `- ${item.text} (id: ${item.id}, ${item.createdAt.slice(0, 10)})`).join('\n') : 'Ничего не нашлось.' };
    },
    async complete_task({ id, date }, api) {
      if (typeof id !== 'string' || !id) throw new ToolError('Нужен идентификатор дела.');
      if (date !== undefined && !DATE.test(date)) throw new ToolError('Дата должна быть в формате YYYY-MM-DD.');
      const { entry } = await api('GET', `/api/captures/${encodeURIComponent(id)}`);
      const task = (entry.projections || []).find(projection => projection.type === 'task');
      if (!task) throw new ToolError('Это не дело: отметить сделанным нечего.');
      const brief = briefEntry(entry);
      const occurrence = brief.repeats ? date || (await api('GET', '/api/day')).date : undefined;
      await api('POST', `/api/projections/${encodeURIComponent(task.id)}/complete`, occurrence ? { occurrence } : {});
      return { structured: { id: entry.id, title: brief.title, done: true, ...(occurrence ? { occurrence } : {}) }, text: `Сделано: ${brief.title}${occurrence ? ` (${occurrence})` : ''}.` };
    },
  };

  async function callTool(req, token, params) {
    const tool = tools[params?.name];
    if (!tool) return { error: { code: -32602, message: `Неизвестный инструмент: ${params?.name}` } };
    try {
      const output = await tool(params.arguments || {}, apiClient(req, token));
      audit({ event: 'mcp_tool', tool: params.name, result: 'succeeded' });
      return { result: { content: [{ type: 'text', text: output.text }], structuredContent: output.structured } };
    } catch (error) {
      if (!(error instanceof ToolError)) throw error;
      audit({ event: 'mcp_tool', tool: params.name, result: 'rejected' });
      return { result: { content: [{ type: 'text', text: error.message }], isError: true } };
    }
  }

  async function dispatch(req, token, message) {
    const { method, params } = message;
    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      return { result: { protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: 'Кизуна — ежедневник человека. Записывай дела через add_entry его же словами, план смотри через get_day.' } };
    }
    if (method === 'ping') return { result: {} };
    if (method === 'tools/list') return { result: { tools: TOOLS } };
    if (method === 'tools/call') return callTool(req, token, params);
    return { error: { code: -32601, message: `Метод не поддерживается: ${method}` } };
  }

  function register(app) {
    const unauthorized = (req, res) => res.status(401).set('WWW-Authenticate', oauth.challenge(req)).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Нужно подключить Кизуну.' } });
    app.get('/mcp', (req, res) => res.status(405).set('Allow', 'POST').end());
    app.delete('/mcp', (req, res) => res.status(405).set('Allow', 'POST').end());
    app.post('/mcp', async (req, res, next) => {
      try {
        const token = bearerToken(req);
        if (!connections.authenticate(token)) return unauthorized(req, res);
        const message = req.body;
        if (Array.isArray(message) || message?.jsonrpc !== '2.0' || typeof message.method !== 'string')
          return res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Некорректный запрос JSON-RPC.' } });
        // Уведомления (без id) ответа не ждут.
        if (!Object.hasOwn(message, 'id')) return res.status(202).end();
        const reply = await dispatch(req, token, message);
        res.json({ jsonrpc: '2.0', id: message.id, ...reply });
      } catch (error) { next(error); }
    });
  }

  return { register };
}
