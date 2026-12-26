import { dateInZone } from './reports.js';
import { localizedDay } from './locale.js';
import { localizedCalendarWhen } from './locale.js';
import { translate, formatDate } from '../public/i18n.js';
// Уведомления: когда Кизуна говорит первой.
//
// Повод случается в своём модуле — просьба в круге, призыв в разговоре,
// напоминание у срока, новая встреча в календаре — и ложится сюда одной строкой
// у человека. Дальше две двери: лента за колокольчиком (история на 30 дней) и
// доставка — всплывашка в открытой вкладке или push на телефон. Что куда идёт,
// человек решает в настройках; по умолчанию на телефон приходит только то, что
// ждёт ответа или горит по времени.
//
// Модуль не знает ни про HTTP, ни про push: сохранив строку, он отдаёт её
// доставщику, которого подключает приложение (setNotificationSink). Поэтому
// круги, разговор и календарь зовут одну функцию и не тянут за собой сервер.
import crypto from 'node:crypto';
import { gateClassification } from './classifier.js';

// Группы — те же, что у фильтров ленты: люди, сроки и встречи, остальное.
// «Ждёт ответа» — повод, на который человек отвечает прямо в строке; число на
// колокольчике считает только такие.
export const NOTIFICATION_KINDS = {
  request: { group: 'people', label: 'Просят сделать дело', hint: 'ждёт вашего ответа: беру или не я', bell: true, phone: true, waits: true },
  call: { group: 'people', label: 'Зовут по имени', hint: '@имя в записи, в обсуждении карточки или в разговоре круга', bell: true, phone: true },
  reply: { group: 'people', label: 'Отвечают на ваше сообщение', hint: 'ответ цитатой в разговоре или обсуждении', bell: true, phone: true },
  answer: { group: 'people', label: 'Ответили на вашу просьбу', hint: 'берут, возвращают, сделали', bell: true, phone: false },
  circle: { group: 'people', label: 'Добавили в круг', hint: '', bell: true, phone: false },
  room: { group: 'people', label: 'Позвали в комнату', hint: 'разговор части круга', bell: true, phone: false },
  reaction: { group: 'people', label: 'Реакции на ваши сообщения', hint: 'одной строкой на разговор', bell: true, phone: false },
  pin: { group: 'people', label: 'Закрепили сообщение', hint: 'в разговоре, где вы есть', bell: true, phone: false },
  chatter: { group: 'people', label: 'Пишут без призыва', hint: 'одной строкой на разговор, без числа', bell: false, phone: false },
  reminder: { group: 'time', label: 'Скоро срок дела или начало встречи', hint: 'за сколько — в «Напоминаниях»', bell: true, phone: true },
  invite: { group: 'time', label: 'Приглашение на встречу', hint: 'принять или отказаться прямо в строке', bell: true, phone: true, waits: true },
  event_changed: { group: 'time', label: 'Встречу перенесли или отменили', hint: 'только на ближайшие два дня', bell: true, phone: true },
  event_added: { group: 'time', label: 'Появилась новая встреча', hint: 'из подключённых календарей, на ближайшие два дня', bell: true, phone: false },
  digest: { group: 'time', label: 'Утренняя сводка', hint: 'в час напоминаний: встречи, дела и кто ждёт ответа', bell: true, phone: true },
  clarify: { group: 'other', label: 'Запись ждёт уточнения', hint: 'модель не разобрала однозначно', bell: true, phone: false },
  calendar_error: { group: 'other', label: 'Календарь перестал обновляться', hint: 'нужно переподключить', bell: true, phone: false },
  spend: { admin: true, group: 'other', label: 'Расходы подошли к потолку', hint: 'на 80% и на 100% месячного', bell: true, phone: false },
  signup: { group: 'other', label: 'Новая заявка на вход', hint: 'только администратору', bell: true, phone: true, admin: true },
  feedback: { group: 'other', label: 'Новое пожелание', hint: 'только администратору', bell: true, phone: true, admin: true },
  feedback_reply: { group: 'other', label: 'Ответ на ваше пожелание', hint: '', bell: true, phone: false },
};
export const NOTIFICATION_RETENTION_DAYS = 30;
export const DEFAULT_QUIET_HOURS = '22:00-08:00';
const PAGE_SIZE = 60;
const TEXT_LIMIT = 300;

const now = () => new Date().toISOString();
const clip = (value, limit = TEXT_LIMIT) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);

// Личная настройка лежит в общей таблице под ключом `user:<id>:<имя>` — так же,
// как её пишет PUT /api/settings (personalKey в server/index.js).
const personal = (db, userId, name) => db.prepare('SELECT value FROM app_settings WHERE key=?').get(`user:${userId}:${name}`)?.value ?? null;

// Выбор по поводу: «off» — никуда, «bell» — только за колокольчик, «phone» —
// за колокольчик и на телефон. Хранится только то, что человек поменял.
export function validNotifyPrefs(value) {
  let parsed;
  try { parsed = typeof value === 'string' ? JSON.parse(value) : value; } catch { return false; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  return Object.entries(parsed).every(([kind, mode]) => Object.hasOwn(NOTIFICATION_KINDS, kind) && ['off', 'bell', 'phone'].includes(mode));
}
export function notificationPrefs(db, userId) {
  let own = {};
  try { own = JSON.parse(personal(db, userId, 'notifyPrefs') || '{}') || {}; } catch {}
  const out = {};
  for (const [kind, rule] of Object.entries(NOTIFICATION_KINDS)) {
    const mode = ['off', 'bell', 'phone'].includes(own[kind]) ? own[kind] : rule.phone ? 'phone' : rule.bell ? 'bell' : 'off';
    out[kind] = { bell: mode !== 'off', phone: mode === 'phone' };
  }
  return out;
}

// Тихие часы — «22:00-08:00» в поясе приложения или «off». Ночью телефон
// молчит; лента за колокольчиком копится как обычно.
export function validQuietHours(value) {
  return value === 'off' || /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/.test(String(value));
}
export function quietHoursOf(db, userId) {
  const value = personal(db, userId, 'quietHours');
  return validQuietHours(value) ? value : DEFAULT_QUIET_HOURS;
}
export function isQuiet(value, at, timeZone) {
  if (!validQuietHours(value) || value === 'off') return false;
  const [from, to] = value.split('-');
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const clock = `${parts.find(part => part.type === 'hour').value}:${parts.find(part => part.type === 'minute').value}`;
  if (from === to) return false;
  return from < to ? clock >= from && clock < to : clock >= from || clock < to;
}

// Запись, которую модель не разобрала однозначно, ждёт человека — но не
// звонит ему: уточнить можно, когда будет минута. Строка гаснет, как только
// запись уточнили.
export function noticeUnclear(db, { userId, captureId, classification, raw = '' }) {
  const gate = gateClassification(classification);
  if (!userId || gate.level === 'high') return null;
  const title = clip(classification?.summary || raw, 120);
  return notify(db, { userId, kind: 'clarify', captureId, lead: 'Запись ждёт уточнения:', template: { lead: { source: 'Запись ждёт уточнения:' } }, text: `«${title}»`, meta: [gate.question || (classification?.unclassified ? 'сохранена без разбора' : 'разбор не уверен')], group: `clarify:${captureId}`, once: true });
}

// ── доставщик ──
// Приложение подключает его один раз на базу: в тестах у каждой базы свой.
const sinks = new WeakMap();
export function setNotificationSink(db, sink) { sinks.set(db, sink); }

export function migrateNotifications(db) {
  // Ни пользователь, ни запись не держатся внешним ключом: уведомление
  // переживает удалённую запись ровно до чистки, а удаление человека не должно
  // спотыкаться о его ленту — она стирается явно, рядом с учётной записью.
  db.exec(`CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      group_key TEXT,
      actor_id TEXT,
      capture_id TEXT,
      room_id TEXT,
      circle_id TEXT,
      assignment_id TEXT,
      account_id TEXT,
      event_uid TEXT,
      lead TEXT,
      text TEXT NOT NULL,
      data_json TEXT NOT NULL DEFAULT '{}',
      count INTEGER NOT NULL DEFAULT 1,
      waits INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      read_at TEXT,
      resolved_at TEXT,
      snoozed_until TEXT
    );
    CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, updated_at);
    CREATE INDEX IF NOT EXISTS notifications_group ON notifications(user_id, group_key);`);
  // Убранное из ленты: открыли повод, закрыли дело или сказали «убрать».
  // Строка остаётся до чистки — «Вернуть» возвращает её на место.
  const columns = new Set(db.prepare('PRAGMA table_info(notifications)').all().map(column => column.name));
  if (!columns.has('dismissed_at')) db.exec('ALTER TABLE notifications ADD COLUMN dismissed_at TEXT');
  // Кнопки действуют только у последнего сообщения этого напоминания.
  if (!columns.has('telegram_reminder')) db.exec('ALTER TABLE notifications ADD COLUMN telegram_reminder TEXT');
  // Сколько раз строку уже откладывали: от этого зависит следующий срок.
  if (!columns.has('snooze_count')) db.exec('ALTER TABLE notifications ADD COLUMN snooze_count INTEGER NOT NULL DEFAULT 0');
}

// Календари, об изменениях в которых человек попросил не сообщать: список
// учётных записей в личной настройке. Встречи из них видны как раньше.
const MUTABLE_CALENDAR_KINDS = new Set(['event_added', 'event_changed']);
export function validMutedCalendars(value) {
  let parsed;
  try { parsed = typeof value === 'string' ? JSON.parse(value) : value; } catch { return false; }
  return Array.isArray(parsed) && parsed.length <= 50 && parsed.every(item => typeof item === 'string' && item.length > 0 && item.length <= 64);
}
export function mutedCalendarsOf(db, userId) {
  try {
    const parsed = JSON.parse(personal(db, userId, 'notifyMutedCalendars') || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : []);
  } catch { return new Set(); }
}

/**
 * Повод для человека. Возвращает строку ленты или null, если повод выключен.
 *
 * group — склейка: пока строка с тем же ключом не прочитана, новый повод
 * дописывается в неё (число, последние лица), а не ложится рядом. once — повод
 * случается один раз на ключ: сводка за день, порог расходов, приглашение.
 */
export function notify(db, { userId, kind, actorId = null, captureId = null, roomId = null, circleId = null, assignmentId = null, accountId = null, eventUid = null, lead = null, text, meta = [], data = {}, template = null, textTemplate = null, metaTemplates = null, group = null, once = false, force = false, at = now() }) {
  const rule = NOTIFICATION_KINDS[kind];
  if (!rule || !userId || actorId === userId) return null;
  if (!force && !notificationPrefs(db, userId)[kind].bell) return null;
  if (accountId && MUTABLE_CALENDAR_KINDS.has(kind) && mutedCalendarsOf(db, userId).has(accountId)) return null;
  if (once && group && db.prepare('SELECT 1 FROM notifications WHERE user_id=? AND group_key=?').get(userId, group)) return null;
  const payload = { ...data, ...(metaTemplates ? {metaTemplates} : {}), ...(template || textTemplate ? { template: { ...template, ...(textTemplate ? {text:textTemplate} : {}) } } : {}), meta: meta.filter(Boolean).map(item => clip(item, 120)).slice(0, 4) };
  if (group && !once) {
    const open = db.prepare('SELECT * FROM notifications WHERE user_id=? AND group_key=? AND read_at IS NULL AND resolved_at IS NULL AND dismissed_at IS NULL ORDER BY updated_at DESC LIMIT 1').get(userId, group);
    if (open) {
      const previous = JSON.parse(open.data_json || '{}');
      const actors = [actorId, ...(previous.actors || [])].filter((value, index, all) => value && all.indexOf(value) === index).slice(0, 3);
      db.prepare('UPDATE notifications SET actor_id=?, lead=?, text=?, data_json=?, count=count+1, updated_at=? WHERE id=?')
        .run(actorId || open.actor_id, lead === null ? open.lead : clip(lead, 120), clip(text), JSON.stringify({ ...payload, actors }), at, open.id);
      const row = findNotification(db, open.id);
      deliver(db, row, { merged: true });
      return row;
    }
  }
  const id = crypto.randomUUID();
  db.prepare(`INSERT INTO notifications(id,user_id,kind,group_key,actor_id,capture_id,room_id,circle_id,assignment_id,account_id,event_uid,lead,text,data_json,waits,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, userId, kind, group, actorId, captureId, roomId, circleId, assignmentId, accountId, eventUid, lead === null ? null : clip(lead, 120), clip(text), JSON.stringify({ ...payload, actors: actorId ? [actorId] : [] }), rule.waits ? 1 : 0, at, at);
  const row = findNotification(db, id);
  deliver(db, row, { merged: false });
  return row;
}
function deliver(db, row, options) {
  const sink = sinks.get(db);
  if (!sink || !row) return;
  try { sink(row, options); } catch {}
}
export function findNotification(db, id) {
  return db.prepare('SELECT * FROM notifications WHERE id=?').get(id) || null;
}

// Строка ленты в том виде, в каком её видит браузер. Лица людей подставляет
// тот, кто знает про круги: здесь только их идентификаторы.
export function serializeNotification(row, locale = 'ru', {timeZone = null, at = null} = {}) {
  const data = JSON.parse(row.data_json || '{}');
  const { actors = [], meta = [], template, metaTemplates, ...rest } = data;
  if (rest.calendarPresentation) {
    const schedule = rest.calendarPresentation.when;
    if (timeZone && schedule?.startAt) rest.date = dateInZone(new Date(schedule.startAt),schedule.allDay ? 'UTC' : timeZone);
    const when = localizedCalendarWhen(locale,{...rest.calendarPresentation.when,...(timeZone?{timeZone}:{})});
    if (template?.text?.params && Object.hasOwn(template.text.params,'when')) template.text.params.when = when;
    meta[0] = rest.calendarPresentation.previousWhen
      ? translate(locale,'было {when}',{when:localizedCalendarWhen(locale,{...rest.calendarPresentation.previousWhen,...(timeZone?{timeZone}:{})})}) : when;
  }
  const render = field => template?.[field]?.source ? translate(locale, template[field].source, template[field].params || {}) : null;
  if (template?.pushBody) rest.pushBody = render('pushBody');
  if (template?.pushTitle) rest.pushTitle = render('pushTitle');
  // Structured reminder presentation can follow the account language on every read.
  // Historic rows without this metadata retain their original text safely.
  if (row.kind === 'reminder' && rest.reminderSchedule) {
    const schedule = rest.reminderSchedule;
    const day = at && timeZone ? localizedDay(locale,schedule.date,dateInZone(at,timeZone)) : schedule.daySource ? translate(locale,schedule.daySource) : formatDate(locale,new Date(`${schedule.date}T12:00:00Z`),{day:'numeric',month:'long',timeZone:'UTC'});
    const when = schedule.time ? `${day}, ${schedule.time}${schedule.end ? `–${schedule.end}` : ''}` : day;
    meta[0] = when;
    meta[1] = translate(locale,schedule.meeting ? 'встреча' : 'дело');
    const kind = translate(locale,schedule.meeting ? 'Встреча' : 'Дело');
    const count = template?.lead?.params?.count ?? schedule.leadMinutes;
    const lead = count === null || count < 0 ? null : count === 0 ? translate(locale,'сейчас') : translate(locale,'через {count} мин',{count});
    rest.pushBody = `${kind} · ${when}${lead ? ` · ${lead}` : ''}`;
  }
  let text = render('text') ?? row.text;
  if (row.kind === 'digest' && rest.digest && locale !== 'ru') {
    const summary = rest.digest;
    const t = (source,params = {}) => translate(locale,source,params);
    text = [summary.meetings ? t('{count} встреча',{count:summary.meetings}) : null, summary.deeds ? t('{items} на сегодня',{items:t('{count} дело',{count:summary.deeds})}) : null].filter(Boolean).join(t(' и ')) || t('на сегодня ничего не назначено');
    const first = summary.firstWait;
    const waiting = !summary.waits ? null : summary.waits === 1 && first
      ? t(first.invite ? '{person} ждёт ответа на приглашение {title}.' : '{person} ждёт ответа: {title}.',{person:first.person || t('Кто-то'),title:first.title})
      : t('Ждут вашего ответа: {count}.',{count:summary.waits});
    meta.splice(0,meta.length,...[summary.overdue ? t('{count} дело просрочено',{count:summary.overdue})+'.' : null, waiting, summary.calls ? t('Призывы без ответа: {count}.',{count:summary.calls}) : null].filter(Boolean));
    rest.pushTitle = t('Доброе утро: {today}',{today:text});
    rest.pushBody = meta.join(' ') || t('Хорошего дня.');
  }
  return {
    id: row.id, kind: row.kind, group: NOTIFICATION_KINDS[row.kind]?.group || 'other',
    lead: render('lead') ?? row.lead, text, meta: meta.map((value,index) => metaTemplates?.[index]?.source ? translate(locale, metaTemplates[index].source, metaTemplates[index].params || {}) : value), data: rest, actorIds: actors.length ? actors : row.actor_id ? [row.actor_id] : [], count: row.count,
    captureId: row.capture_id, roomId: row.room_id, circleId: row.circle_id, assignmentId: row.assignment_id, accountId: row.account_id, eventUid: row.event_uid,
    waits: Boolean(row.waits) && !row.resolved_at, resolved: Boolean(row.resolved_at), read: Boolean(row.read_at), dismissed: Boolean(row.dismissed_at),
    createdAt: row.created_at, updatedAt: row.updated_at,
    // На сколько отложит следующее «Отложить» — кнопка пишет это на себе.
    snoozeMinutes: nextSnoozeMinutes(row.snooze_count),
  };
}

export function listNotifications(db, userId, { before = null, limit = PAGE_SIZE, stillWaits = () => true, scope = 'all' } = {}) {
  // Ждущее ответа сверяется с делом: просьбу могли снять, встречу — отменить,
  // а ответить могли и из карточки. Устаревшее закрывается при чтении ленты.
  for (const row of db.prepare('SELECT * FROM notifications WHERE user_id=? AND waits=1 AND resolved_at IS NULL').all(userId))
    if (!stillWaits(row)) resolveNotification(db, row.id);
  const rows = db.prepare(`SELECT * FROM notifications WHERE user_id=? AND snoozed_until IS NULL AND dismissed_at IS NULL ${scope === 'personal' ? "AND kind NOT IN ('signup','feedback','spend')" : ''} ${before ? 'AND updated_at < ?' : ''} ORDER BY updated_at DESC LIMIT ?`)
    .all(...(before ? [userId, before, limit] : [userId, limit]));
  return { notifications: rows, nextCursor: rows.length === limit ? rows.at(-1).updated_at : null };
}
export function notificationCounts(db, userId, { scope = 'all' } = {}) {
  const row = db.prepare(`SELECT
      SUM(CASE WHEN waits=1 AND resolved_at IS NULL AND snoozed_until IS NULL THEN 1 ELSE 0 END) AS waits,
      SUM(CASE WHEN read_at IS NULL AND snoozed_until IS NULL THEN 1 ELSE 0 END) AS unread
    FROM notifications WHERE user_id=? AND dismissed_at IS NULL ${scope === 'personal' ? "AND kind NOT IN ('signup','feedback','spend')" : ''}`).get(userId);
  return { waits: row.waits || 0, unread: row.unread || 0 };
}

export function readNotifications(db, userId, { ids = null, captureId = null, roomId = null, scope = 'all', at = now() } = {}) {
  if (Array.isArray(ids)) {
    const clean = ids.filter(id => typeof id === 'string').slice(0, 200);
    if (!clean.length) return 0;
    return db.prepare(`UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL AND id IN (${clean.map(() => '?').join(',')})`).run(at, userId, ...clean).changes;
  }
  if (captureId) return db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL AND capture_id=? AND waits=0').run(at, userId, captureId).changes;
  if (roomId) return db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL AND room_id=?').run(at, userId, roomId).changes;
  return db.prepare(`UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL ${scope === 'personal' ? "AND kind NOT IN ('signup','feedback','spend')" : ''}`).run(at, userId).changes;
}

// Убрать из ленты: открытое, закрытое делом или ненужное. Ждущее ответа не
// убирается — просьба и приглашение уходят, только когда на них ответили.
// Возвращает, что убрано: по этому списку «Вернуть» кладёт строки обратно.
export function dismissNotifications(db, userId, { ids = null, captureId = null, kinds = null, all = false, scope = 'all', at = now() } = {}) {
  const where = ['dismissed_at IS NULL', 'NOT (waits=1 AND resolved_at IS NULL)'], args = [];
  if (userId) { where.push('user_id=?'); args.push(userId); }
  if (Array.isArray(ids)) {
    const clean = ids.filter(id => typeof id === 'string').slice(0, 200);
    if (!clean.length) return [];
    where.push(`id IN (${clean.map(() => '?').join(',')})`); args.push(...clean);
  } else if (captureId) { where.push('capture_id=?'); args.push(captureId); }
  // Очистить ленту — то, что в ней видно: отложенное вернётся в свой срок.
  else if (all && userId) {
    where.push('snoozed_until IS NULL');
    if (scope === 'personal') where.push("kind NOT IN ('signup','feedback','spend')");
  }
  else return [];
  if (Array.isArray(kinds) && kinds.length) { where.push(`kind IN (${kinds.map(() => '?').join(',')})`); args.push(...kinds); }
  const rows = db.prepare(`SELECT id, user_id FROM notifications WHERE ${where.join(' AND ')}`).all(...args);
  const update = db.prepare('UPDATE notifications SET dismissed_at=?, read_at=COALESCE(read_at, ?) WHERE id=?');
  for (const row of rows) update.run(at, at, row.id);
  return rows;
}
export function restoreNotifications(db, userId, ids = []) {
  const clean = (Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string').slice(0, 200);
  if (!clean.length) return 0;
  return db.prepare(`UPDATE notifications SET dismissed_at=NULL WHERE user_id=? AND id IN (${clean.map(() => '?').join(',')})`).run(userId, ...clean).changes;
}

// Отвеченное гаснет везде сразу: ответили в полосе «к вам», в ленте или в
// карточке — строка перестаёт ждать и считаться на колокольчике.
export function resolveNotification(db, id, at = now()) {
  return db.prepare('UPDATE notifications SET resolved_at=?, read_at=COALESCE(read_at, ?) WHERE id=? AND resolved_at IS NULL').run(at, at, id).changes;
}
export function resolveNotifications(db, { userId = null, kind, assignmentId = null, accountId = null, eventUid = null, captureId = null, at = now() }) {
  const where = ['kind=?', 'resolved_at IS NULL'], args = [kind];
  if (userId) { where.push('user_id=?'); args.push(userId); }
  if (assignmentId) { where.push('assignment_id=?'); args.push(assignmentId); }
  if (accountId) { where.push('account_id=?'); args.push(accountId); }
  if (eventUid) { where.push('event_uid=?'); args.push(eventUid); }
  if (captureId) { where.push('capture_id=?'); args.push(captureId); }
  return db.prepare(`UPDATE notifications SET resolved_at=?, read_at=COALESCE(read_at, ?) WHERE ${where.join(' AND ')}`).run(at, at, ...args).changes;
}

// «Отложить»: строка уходит из ленты и возвращается в срок — заново
// непрочитанной и со свежей доставкой. Без явного срока первый раз — на
// полчаса, каждый следующий вдвое дольше, но не больше суток: то, что снова и
// снова откладывают, дёргает всё реже. Напоминание о встрече возвращается не
// позже её начала — после начала «через полчаса» уже никому не нужно.
export const SNOOZE_FIRST_MINUTES = 30;
export const SNOOZE_MAX_MINUTES = 24 * 60;
export function nextSnoozeMinutes(count = 0) {
  return Math.min(SNOOZE_MAX_MINUTES, SNOOZE_FIRST_MINUTES * 2 ** Math.max(0, Number(count) || 0));
}
export function snoozeNotification(db, userId, id, minutes, at = new Date()) {
  const row = db.prepare('SELECT * FROM notifications WHERE id=? AND user_id=?').get(id, userId);
  if (!row) return { error: 'not_found' };
  const span = minutes === undefined || minutes === null ? nextSnoozeMinutes(row.snooze_count) : minutes;
  if (!Number.isInteger(span) || span < 1 || span > SNOOZE_MAX_MINUTES) return { error: 'invalid_snooze' };
  const startAt = Date.parse(JSON.parse(row.data_json || '{}').startAt || '');
  const wake = at.getTime() + span * 60000;
  const until = new Date(startAt > at.getTime() && startAt < wake ? startAt : wake).toISOString();
  snoozeUntil(db, row, until, at);
  return { snoozedUntil: until, minutes: span };
}
export function snoozeUntil(db, row, until, at) {
  db.prepare('UPDATE notifications SET snoozed_until=?, read_at=?, snooze_count=snooze_count+1, telegram_reminder=NULL WHERE id=?')
    .run(until, at.toISOString(), row.id);
}
export function wakeSnoozed(db, at = new Date(), refresh = row => row) {
  const due = db.prepare('SELECT * FROM notifications WHERE snoozed_until IS NOT NULL AND snoozed_until<=? AND dismissed_at IS NULL').all(at.toISOString());
  for (const row of due) {
    const fresh = refresh(row) || row;
    db.prepare('UPDATE notifications SET snoozed_until=NULL, read_at=NULL, updated_at=?, lead=?, text=?, data_json=? WHERE id=?').run(at.toISOString(), fresh.lead, fresh.text, fresh.data_json, row.id);
    deliver(db, findNotification(db, row.id), { merged: false });
  }
  return due.length;
}

// Лента — уведомления, а не архив: старше 30 дней это уже история, и она есть
// в самих записях и разговорах.
/**
 * Вчерашняя сводка — новость о дне, который кончился: «3 встречи и 3 дела на
 * сегодня» про вчера только мешает. Она уходит из ленты сама, как только настал
 * новый день, и открывать её ради этого не нужно.
 */
export function dismissStaleDigests(db, today, at = now(), userId = undefined) {
  const rows = db
    .prepare("SELECT id FROM notifications WHERE kind='digest' AND dismissed_at IS NULL AND group_key IS NOT NULL AND group_key<? AND (?=1 OR user_id IS ?)")
    .all(`digest:${today}`,userId === undefined ? 1 : 0,userId ?? null);
  const update = db.prepare('UPDATE notifications SET dismissed_at=?, read_at=COALESCE(read_at, ?) WHERE id=?');
  for (const row of rows) update.run(at, at, row.id);
  return rows.length;
}

export function purgeNotifications(db, at = new Date()) {
  const cutoff = new Date(at.getTime() - NOTIFICATION_RETENTION_DAYS * 86400000).toISOString();
  return db.prepare('DELETE FROM notifications WHERE updated_at<? AND (waits=0 OR resolved_at IS NOT NULL)').run(cutoff).changes;
}
