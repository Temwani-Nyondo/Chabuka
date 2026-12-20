// One look for every Chabuka email: whistle logo, white card, green button. Table layout and inline styles only,
// because Gmail and Outlook strip <style> blocks and flexbox. Also used (via scripts/build-email-templates.mjs output)
// for the Supabase account emails, so values here may be Go template tags like {{ .ConfirmationURL }}.

const SITE = 'https://chabuka.waitapp.online';
const C = { bg: '#f6f7f5', card: '#ffffff', line: '#e1e6e2', text: '#0e1411', muted: '#5b6862', brand: '#0b6b3a', soft: '#e2f0e7' };
const FONT = "'Inter',system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface EmailParts {
  /** Shown in the inbox list after the subject. */
  preheader: string;
  heading: string;
  /** Paragraphs as trusted HTML (escape user text with esc()). */
  paragraphs: string[];
  /** Label and value rows in a soft box, e.g. a club's name and area. Trusted HTML. */
  details?: [string, string][];
  button?: { label: string; url: string };
  /** Small print under the button, e.g. "If you didn't ask for this, ignore this email." */
  note?: string;
}

export function brandedEmail(p: EmailParts): string {
  const para = (h: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:22px;color:${C.muted};">${h}</p>`;
  const details = p.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 18px;background:${C.soft};border-radius:10px;">
${p.details.map(([k, v]) => `<tr><td style="padding:8px 14px;font-size:13px;color:${C.muted};width:90px;vertical-align:top;">${k}</td><td style="padding:8px 14px;font-size:14px;color:${C.text};font-weight:600;">${v}</td></tr>`).join('\n')}
</table>`
    : '';
  const button = p.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;"><tr><td style="border-radius:8px;background:${C.brand};">
<a href="${p.button.url}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">${p.button.label}</a>
</td></tr></table>
<p style="margin:0 0 14px;font-size:12px;line-height:18px;color:${C.muted};">If the button doesn't work, copy this link into your browser:<br><a href="${p.button.url}" style="color:${C.brand};word-break:break-all;overflow-wrap:anywhere;">${p.button.url}</a></p>`
    : '';
  const note = p.note ? `<p style="margin:14px 0 0;font-size:12px;line-height:18px;color:${C.muted};">${p.note}</p>` : '';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${p.heading}</title></head>
<body style="margin:0;padding:0;background:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${p.preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg};font-family:${FONT};">
<tr><td align="center" style="padding:28px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;width:100%;table-layout:fixed;">
<tr><td style="padding:0 4px 16px;">
<a href="${SITE}" style="text-decoration:none;"><img src="${SITE}/brand/logo-whistle-120.png" width="36" height="36" alt="" style="vertical-align:middle;border:0;"><span style="vertical-align:middle;margin-left:10px;font-size:18px;font-weight:700;color:${C.text};letter-spacing:-0.2px;">Chabuka</span></a>
</td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:12px;padding:26px 22px;word-wrap:break-word;">
<h1 style="margin:0 0 14px;font-size:21px;line-height:28px;font-weight:700;color:${C.text};">${p.heading}</h1>
${p.paragraphs.map(para).join('\n')}
${details}
${button}
${note}
</td></tr>
<tr><td style="padding:16px 4px 0;font-size:12px;line-height:18px;color:${C.muted};">
Chabuka: games, teams and leagues near you. <a href="${SITE}" style="color:${C.muted};">chabuka.waitapp.online</a>
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;
}
