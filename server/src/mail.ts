import nodemailer from 'nodemailer';

export interface Mail { to: string; subject: string; text: string; html?: string }
export interface Mailer { send(m: Mail): Promise<void>; configured: boolean; outbox?: Mail[] }

/**
 * SMTP from the environment (Gmail: smtp.gmail.com, port 465, your address, and an App Password).
 * Without SMTP_HOST, mail is written to the server log so sign-in links still work in dev.
 */
export function createMailer(env = process.env): Mailer {
  if (!env.SMTP_HOST) {
    return {
      configured: false,
      async send(m) { console.log(`\n[mail] To: ${m.to}\n[mail] Subject: ${m.subject}\n${m.text}\n`); },
    };
  }
  const port = Number(env.SMTP_PORT ?? 465);
  const t = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
  });
  const from = env.SMTP_FROM || env.SMTP_USER || 'scoresheet@localhost';
  return { configured: true, async send(m) { await t.sendMail({ from, ...m }); } };
}

/** Collects mail in memory (tests). */
export function memoryMailer(): Mailer & { outbox: Mail[] } {
  const outbox: Mail[] = [];
  return { configured: true, outbox, async send(m) { outbox.push(m); } };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** A plain email with one button. */
export function linkMail(to: string, subject: string, intro: string, label: string, url: string, outro = ''): Mail {
  return {
    to, subject,
    text: `${intro}\n\n${label}: ${url}\n\n${outro}`.trim(),
    html: `<div style="font-family:system-ui,sans-serif;font-size:16px;line-height:1.5;max-width:520px">
<p>${esc(intro).replace(/\n/g, '<br>')}</p>
<p><a href="${esc(url)}" style="display:inline-block;background:#1d4ed8;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none">${esc(label)}</a></p>
<p style="color:#666;font-size:13px">${esc(outro)}<br>Or paste this link into your browser: ${esc(url)}</p></div>`,
  };
}
