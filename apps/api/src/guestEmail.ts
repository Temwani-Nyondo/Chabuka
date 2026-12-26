import { brandedEmail, esc } from './emailLayout.js';

// Email to someone who booked without signing up. Sent through Resend from the domain it has verified.

const FROM = 'Chabuka <no-reply@waitapp.online>';

export interface GuestMail {
  to: string;
  subject: string;
  heading: string;
  paragraphs: string[];
  details?: [string, string][];
  button: { label: string; url: string };
  note?: string;
  /** Ticket codes, each sent as a QR picture inside the email. */
  codes?: string[];
}

export type SendGuestMail = (m: GuestMail) => Promise<boolean>;

export const sendGuestMail: SendGuestMail = async (m) => {
  const key = process.env['RESEND_API_KEY'];
  if (!key) return false;
  try {
    const attachments: { filename: string; content: string; content_id: string }[] = [];
    const pictures: string[] = [];
    if (m.codes?.length) {
      const QR = (await import('qrcode')).default;
      for (const [i, code] of m.codes.slice(0, 12).entries()) {
        const png = await QR.toBuffer(code, { width: 360, margin: 1 });
        attachments.push({ filename: `ticket-${i + 1}.png`, content: png.toString('base64'), content_id: `qr${i}` });
        pictures.push(`<img src="cid:qr${i}" width="180" height="180" alt="Ticket ${esc(code)}" style="display:block;margin:0 auto;"><strong style="display:block;text-align:center;letter-spacing:2px;">${esc(code)}</strong>`);
      }
    }
    const html = brandedEmail({
      preheader: m.heading,
      heading: esc(m.heading),
      paragraphs: [...m.paragraphs.map(esc), ...pictures],
      details: m.details?.map(([k, v]) => [esc(k), esc(v)] as [string, string]),
      button: m.button,
      note: m.note ? esc(m.note) : undefined,
    });
    const text = [m.heading, ...m.paragraphs, ...(m.details ?? []).map(([k, v]) => `${k}: ${v}`), ...(m.codes ?? []).map((c) => `Code: ${c}`), `${m.button.label}: ${m.button.url}`].join('\n');
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [m.to], subject: m.subject, text, html, ...(attachments.length ? { attachments } : {}) }),
    });
    if (!res.ok) console.error(`guest email not sent: Resend ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error('guest email not sent:', err instanceof Error ? err.message : 'unknown');
    return false;
  }
};
