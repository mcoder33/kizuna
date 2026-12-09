import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { createSignupMailer } from './signup-mail.js';

const CODE_TTL_MS = 10 * 60_000;
const RESEND_DELAY_MS = 60_000;
const SEND_WINDOW_MS = 15 * 60_000;
const MAX_SENDS = 3;
const MAX_ATTEMPTS = 5;
const reservedDomains = new Set(['example.com', 'example.net', 'example.org']);
const validDomainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const invalidCode = { error: [400, 'invalid_verification_code', 'Неверный код подтверждения.'] };
const expiredCode = { error: [410, 'verification_code_expired', 'Код подтверждения истёк. Запросите новый.'] };
const exhaustedCode = { error: [429, 'verification_attempts_exhausted', 'Слишком много попыток. Запросите новый код.'] };
const unavailable = { error: [503, 'verification_unavailable', 'Не удалось отправить код подтверждения. Попробуйте позже.'] };

// Вызывается для уже нормализованного адреса, прошедшего базовую проверку формы.
export function canSendSignupCode(address) {
  const [mailbox, rawDomain] = address.split('@');
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(rawDomain)) return false;
  const domain = domainToASCII(rawDomain);
  return /^[\p{L}\p{M}\p{N}!#$%&'*+\-/=?^_`{|}~.]+$/u.test(mailbox) &&
    !mailbox.startsWith('.') && !mailbox.endsWith('.') && !mailbox.includes('..') &&
    domain.split('.').every(label => validDomainLabel.test(label)) &&
    !reservedDomains.has(domain) && !/\.(?:invalid|example|test|localhost)$/.test(domain);
}

export function createSignupVerification({ db, now, audit, environment = process.env,
  required = environment.PAGENT_SIGNUP_EMAIL_VERIFICATION === 'on', sendCode }) {
  if (!required) return null;
  sendCode ??= createSignupMailer(environment);
  if (!sendCode) return { unavailable };
  // Домен HMAC отделяет ключ кодов от SMTP. Перезапуск с тем же паролем сохраняет коды.
  const key = createHmac('sha256', environment.PAGENT_SMTP_PASSWORD || randomBytes(32))
    .update('pagent-signup-verification').digest();
  const digest = (id, code) => createHmac('sha256', key).update(`${id}:${code}`).digest();
  const time = () => now().getTime();
  const read = db.prepare('SELECT * FROM signup_verifications WHERE email=?');
  const write = db.prepare(`INSERT INTO signup_verifications
    (email, request_id, requested_at, window_start, sends)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET request_id=excluded.request_id,
      requested_at=excluded.requested_at, window_start=excluded.window_start, sends=excluded.sends`);
  // Пока SMTP не принял новое письмо, прежний код остаётся действующим.
  const markSent = db.prepare(`UPDATE signup_verifications
    SET code_id=request_id, code_digest=?, expires_at=?, attempts=0
    WHERE email=? AND request_id=? AND requested_at>?`);
  const loseAttempt = db.prepare('UPDATE signup_verifications SET attempts=attempts+1 WHERE email=?');
  const remove = db.prepare('DELETE FROM signup_verifications WHERE email=?');
  const removeExpired = db.prepare('DELETE FROM signup_verifications WHERE COALESCE(expires_at, requested_at)<=? AND window_start<=?');

  const reserve = db.transaction(email => {
    const at = time();
    const prior = read.get(email);
    const windowContinues = prior && at < prior.window_start + SEND_WINDOW_MS;
    if (prior) {
      const nextSend = Math.max(prior.requested_at + RESEND_DELAY_MS,
        windowContinues && prior.sends >= MAX_SENDS ? prior.window_start + SEND_WINDOW_MS : at);
      if (at < nextSend) return {
        error: [429, 'verification_resend_limited', 'Слишком рано запрашивать новый код. Попробуйте позже.'],
        retryAfter: Math.ceil((nextSend - at) / 1000),
      };
    }
    const id = randomUUID();
    let code;
    do { code = String(randomInt(1_000_000)).padStart(6, '0'); }
    while (prior?.code_id && timingSafeEqual(digest(prior.code_id, code), prior.code_digest));
    write.run(email, id, at, windowContinues ? prior.window_start : at, windowContinues ? prior.sends + 1 : 1);
    return { id, code };
  }).immediate;

  async function send(email, locale) {
    const reservation = reserve(email);
    if (reservation.error) return reservation;
    try {
      await sendCode({ email, code: reservation.code, locale });
    } catch {
      audit({ event: 'signup_verification_delivery_failed' });
      return unavailable;
    }
    const at = time();
    return markSent.run(digest(reservation.id, reservation.code), at + CODE_TTL_MS, email, reservation.id, at - CODE_TTL_MS).changes
      ? { verificationRequired: true } : expiredCode;
  }

  // Вызывается внутри транзакции создания аккаунта: успешное погашение кода
  // откатится вместе с записью пользователя, а неверная попытка сохранится.
  function consume(email, code) {
    const row = read.get(email);
    if (!row?.code_id || row.expires_at <= time()) return expiredCode;
    if (row.attempts >= MAX_ATTEMPTS) return exhaustedCode;
    if (!timingSafeEqual(digest(row.code_id, code), row.code_digest)) {
      loseAttempt.run(email);
      return invalidCode;
    }
    remove.run(email);
    return null;
  }

  return { send, consume, prune: () => { const at = time(); removeExpired.run(at, at - SEND_WINDOW_MS); } };
}

export function signupCodeError(code) {
  return typeof code === 'string' && /^[0-9]{6}$/.test(code) ? null : invalidCode;
}
