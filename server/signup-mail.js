import nodemailer from 'nodemailer';
import { validEmail } from './auth.js';
import { translate } from '../public/i18n.js';

export function createSignupMailer(environment) {
  const host = environment.PAGENT_SMTP_HOST?.trim();
  const port = Number(environment.PAGENT_SMTP_PORT);
  const security = environment.PAGENT_SMTP_SECURITY;
  const user = environment.PAGENT_SMTP_USER?.trim();
  const pass = environment.PAGENT_SMTP_PASSWORD;
  const from = environment.PAGENT_SMTP_FROM?.trim();
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !['tls', 'starttls'].includes(security) || !user || !pass || !validEmail(from)) return null;

  const transport = nodemailer.createTransport({
    host, port, secure: security === 'tls', requireTLS: security === 'starttls', auth: { user, pass },
    tls: { rejectUnauthorized: true },
    dnsTimeout: 10_000, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  return async ({ email, code, locale }) => {
    const result = await transport.sendMail({
      from: { name: 'Kizuna', address: from },
      to: { address: email },
      subject: translate(locale, 'Код подтверждения Кизуны'),
      text: [
        translate(locale, 'Код подтверждения Кизуны: {code}', { code }),
        translate(locale, 'Код действует 10 минут. Если вы не регистрировались в Кизуне, просто проигнорируйте письмо.'),
      ].join('\n\n'),
    });
    if (result.accepted.length !== 1) throw new Error('SMTP did not accept the signup recipient');
  };
}
