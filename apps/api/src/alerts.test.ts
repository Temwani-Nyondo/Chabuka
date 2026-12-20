import { afterEach, describe, expect, it } from 'vitest';
import { sendAdminAlert } from './alerts.js';

afterEach(() => {
  delete process.env['RESEND_API_KEY'];
  delete process.env['ADMIN_ALERT_EMAIL'];
});

describe('sendAdminAlert', () => {
  it('sends nothing until both secrets are set', async () => {
    let calls = 0;
    const fake = (async () => { calls += 1; return new Response('{}'); }) as typeof fetch;
    expect(await sendAdminAlert('New club', 'Check it', fake)).toBe(false);
    expect(calls).toBe(0);
  });

  it('posts to Resend with the alert address, and never throws', async () => {
    process.env['RESEND_API_KEY'] = 're_test';
    process.env['ADMIN_ALERT_EMAIL'] = 'team@example.com';
    let body: Record<string, unknown> = {};
    const fake = (async (_url: string, init: RequestInit) => { body = JSON.parse(String(init.body)); return new Response('{}'); }) as unknown as typeof fetch;
    expect(await sendAdminAlert('New club: Matero United', 'Check it', fake)).toBe(true);
    expect(body).toMatchObject({ to: ['team@example.com'], subject: 'New club: Matero United' });
    // Resend refuses senders on chabuka.waitapp.online (not verified); waitapp.online is.
    expect(body['from']).toBe('Chabuka <no-reply@waitapp.online>');
    const broken = (async () => { throw new Error('offline'); }) as typeof fetch;
    expect(await sendAdminAlert('x', 'y', broken)).toBe(false);
  });
});
