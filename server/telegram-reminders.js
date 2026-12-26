import { translate, formatDate } from '../public/i18n.js';
import { userLocale } from './locale.js';
import { fullEntry, getAggregate } from './db.js';
import { occursOn } from './repeat.js';
import { wallClock, zonedToUtc } from './ics.js';
import { dismissNotifications, snoozeUntil } from './notifications.js';

// Сохраняем связь с сообщением в той же строке, что и напоминание.
// Перезапуск бота сохраняет кнопки, смена привязки и повторная отправка делают их недействительными.
const messageKey = (link, messageId) => JSON.stringify([link.chat_id, link.linked_at, messageId]);

export function rememberReminderMessage(db, row, link, messageId) {
  db.prepare('UPDATE notifications SET telegram_reminder=? WHERE id=? AND snooze_count=?')
    .run(messageKey(link, messageId), row.id, row.snooze_count);
}

export function reminderKeyboard(id, locale, open, picking = false) {
  const button = (text, action) => ({ text: translate(locale, text), callback_data: 'rem:' + id + ':' + action });
  const rows = picking
    ? [[button('15 минут', '15'), button('1 час', '60'), button('На завтра', 'tomorrow')], [button('Назад', 'back')]]
    : [[button('Отложить', 'pick')], [button('Выполнить', 'done'), button('Отменить', 'cancel')]];
  return { inline_keyboard: [...rows, ...(open?.inline_keyboard || [])] };
}

function sameDeadline(schedule, reminder) {
  if (!schedule || (schedule.time || null) !== reminder.time) return false;
  return schedule.repeat ? occursOn(schedule, reminder.date) : schedule.date === reminder.date;
}

function matchesTask(task, reminder) {
  return task.primaryType === 'task' && !task.completed && sameDeadline(task.entities.schedule, reminder);
}

export function taskForReminder(db, row, reminder) {
  const source = getAggregate(db, row.capture_id);
  if (!source || source.deleted_at || source.user_id !== row.user_id) return null;
  const entry = fullEntry(db, source);
  const task = entry.interpretation.classification;
  if (!matchesTask(task, reminder)) return null;
  const projection = entry.projections.find(item => item.type === 'task' && !item.completion.completed);
  return projection && { id: projection.id, occurrence: task.entities.schedule.repeat ? reminder.date : undefined };
}

function wakeTime(action, at, zone) {
  if (action !== 'tomorrow') return new Date(at.getTime() + Number(action) * 60000);
  const wall = wallClock(at, zone);
  return zonedToUtc({ ...wall, day: wall.day + 1 }, zone);
}

function applyAction({ db, now, completeTask, onReminderChanged }, row, task, action, zone, locale) {
  if (action === 'done') {
    const result = completeTask(task.id, task.occurrence, zone);
    if (result.error) return translate(locale, 'Дело уже изменилось');
    if (task.occurrence === undefined) return translate(locale, 'Выполнено');
  }
  if (action === 'done' || action === 'cancel') {
    dismissNotifications(db, row.user_id, { ids: [row.id] });
    onReminderChanged(row.user_id);
    return translate(locale, action === 'done' ? 'Выполнено' : 'Напоминание отменено');
  }
  const at = now();
  const until = wakeTime(action, at, zone);
  snoozeUntil(db, row, until.toISOString(), at);
  onReminderChanged(row.user_id);
  const when = formatDate(locale, until, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: zone });
  return translate(locale, 'Напомню {when}', { when });
}

export function installReminderActions(options) {
  const { db, menuRouter, timeZone, openButton, edit } = options;
  const current = db.prepare(`SELECT * FROM notifications
    WHERE id=? AND user_id=? AND telegram_reminder=? AND kind='reminder'
    AND dismissed_at IS NULL AND snoozed_until IS NULL AND resolved_at IS NULL`);

  menuRouter.registerCallbackRoute(async ({ callback, link }) => {
    const match = /^rem:([a-f0-9-]{36}):(pick|back|done|cancel|15|60|tomorrow)$/.exec(callback.data);
    if (!match) return false;
    const [, id, action] = match;
    const messageId = callback.message.message_id;
    const row = current.get(id, link.user_id, messageKey(link, messageId));
    if (!row) return true;
    const data = JSON.parse(row.data_json);
    const locale = userLocale(db, link.user_id);
    const open = openButton(link, data.url);
    const task = taskForReminder(db, row, data.reminderSchedule);
    const title = data.pushTitle;
    if (task && (action === 'pick' || action === 'back')) {
      const keyboard = reminderKeyboard(id, locale, open, action === 'pick');
      await edit(link.chat_id, messageId, callback.message.text, { reply_markup: keyboard });
      return true;
    }
    const status = task ? applyAction(options, row, task, action, timeZone(link.user_id), locale) : translate(locale, 'Дело уже изменилось');
    await edit(link.chat_id, messageId, title + '\n\n' + status, { reply_markup: open });
    return true;
  });
}
