// Emails to the Chabuka team about things waiting for them (a new club or school to check). Sent through Resend when
// RESEND_API_KEY and ADMIN_ALERT_EMAIL are set (Cloud Run secrets); otherwise nothing is sent and the in-app
// notification is the only alert. Never throws: an alert must not fail the action that caused it.

// Must be on a domain verified in Resend: waitapp.online is (shared with WaitApp); chabuka.waitapp.online is not.
const FROM_DEFAULT = 'Chabuka <no-reply@waitapp.online>';

export async function sendAdminAlert(subject: string, text: string, fetcher: typeof fetch = fetch, html?: string): Promise<boolean> {
  const key = process.env['RESEND_API_KEY'];
  const to = process.env['ADMIN_ALERT_EMAIL'];
  if (!key || !to) return false;
  try {
    const res = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: process.env['ALERT_FROM_EMAIL'] || FROM_DEFAULT, to: to.split(',').map((x) => x.trim()).filter(Boolean), subject, text, ...(html ? { html } : {}) }),
    });
    if (!res.ok) console.error(`admin alert not sent: Resend ${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}`);
    return res.ok;
  } catch (err) {
    console.error('admin alert not sent:', err);
    return false;
  }
}
