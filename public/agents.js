// Раздел «ИИ-агенты (MCP)» в настройках: адрес /mcp, подсказки по
// подключению, список подключённых агентов с кнопкой «Отключить» и личные
// токены для агентов без входа по OAuth. Сервер — server/agent-connections.js.
import { t, getLocale } from './browser-i18n.js';

const SERVER_NAME = 'kizuna';

// Готовые настройки для популярных агентов. Адрес подставляется свой, токен —
// только как заглушка: настоящий человек вставит сам.
function howto(url) {
  return [
    { title: 'ChatGPT', hint: t('Settings → Apps → Advanced settings: включите Developer mode, нажмите Create, вставьте адрес MCP и выберите вход OAuth.') },
    { title: 'Claude', hint: t('Settings → Connectors → Add custom connector: вставьте адрес MCP.') },
    { title: 'Claude Code', code: `claude mcp add --transport http ${SERVER_NAME} ${url}`, hint: t('Затем выполните /mcp в Claude Code и войдите.') },
    { title: 'Codex', code: `# ~/.codex/config.toml\n[mcp_servers.${SERVER_NAME}]\nurl = "${url}"\n\n# затем:\ncodex mcp login ${SERVER_NAME}` },
    { title: 'Cursor', code: `// ~/.cursor/mcp.json\n{ "mcpServers": { "${SERVER_NAME}": { "url": "${url}" } } }` },
    { title: t('Агент без OAuth'), code: `Authorization: Bearer kz_…`, hint: t('Создайте токен выше и передайте его агенту в заголовке Authorization.') },
  ];
}

const when = value => new Date(value).toLocaleString(getLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function el(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function mountAgents({ request, toast }) {
  const root = document.querySelector('#agents-settings');
  if (!root) return { load() {} };
  const list = root.querySelector('#agents-list'), url = `${location.origin}/mcp`;
  const tokenBox = root.querySelector('#agents-new-token'), tokenCode = root.querySelector('#agents-token');
  root.querySelector('#agents-mcp-url').textContent = url;

  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done); } catch { toast(t('Скопировать не получилось')); }
  }
  root.querySelector('#agents-copy-url').addEventListener('click', () => copy(url, t('Адрес скопирован')));
  root.querySelector('#agents-copy-token').addEventListener('click', () => copy(tokenCode.textContent, t('Токен скопирован')));

  function paintHowto() {
    const wrap = root.querySelector('#agents-howto');
    wrap.replaceChildren(...howto(url).map(item => {
      const block = el('div', undefined, 'agents-howto-item');
      block.append(el('b', item.title));
      if (item.hint) block.append(el('p', item.hint, 'setting-hint'));
      if (item.code) block.append(el('pre', item.code, 'agents-code'));
      return block;
    }));
  }

  function paint(connections) {
    list.replaceChildren();
    if (!connections.length) { list.append(el('p', t('Пока ни одного агента.'), 'setting-hint')); return; }
    for (const connection of connections) {
      const card = el('div', undefined, 'agents-item');
      const side = el('div', undefined, 'agents-item-side');
      side.append(el('b', connection.name));
      const kind = connection.kind === 'token' ? t('личный токен') : t('вход через OAuth');
      const used = connection.lastUsedAt ? t('заходил {date}', { date: when(connection.lastUsedAt) }) : t('ещё не заходил');
      side.append(el('span', `${kind} · ${t('подключён {date}', { date: when(connection.createdAt) })} · ${used}`, 'agents-item-meta'));
      const off = el('button', t('Отключить'), 'secondary');
      off.type = 'button';
      off.addEventListener('click', async () => {
        if (!confirm(t('Отключить агента «{name}»? Он сразу потеряет доступ к Кизуне.', { name: connection.name }))) return;
        try { await request(`/api/agents/${encodeURIComponent(connection.id)}`, { method: 'DELETE' }); toast(t('Агент отключён')); await load(); }
        catch (error) { toast(error.message); }
      });
      card.append(side, off);
      list.append(card);
    }
  }

  async function load() {
    paintHowto();
    try { paint((await request('/api/agents')).connections); }
    catch (error) { list.replaceChildren(el('p', error.message, 'setting-hint')); }
  }

  root.querySelector('#agents-create-token').addEventListener('click', async () => {
    const name = prompt(t('Для какого агента токен?'), '');
    if (name === null) return;
    try {
      const created = await request('/api/agents/tokens', { method: 'POST', body: JSON.stringify({ name }) });
      tokenCode.textContent = created.token;
      tokenBox.hidden = false;
      await load();
    } catch (error) { toast(error.message); }
  });

  return { load };
}
