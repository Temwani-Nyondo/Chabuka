import { describe, expect, it } from 'vitest';
import { scrubReport, scrubText } from '@chabuka/shared';

const id = '1b4e28ba-2fa1-11d2-883f-0016d3cca427';

describe('what goes into an error report', () => {
  it('takes the key out of private links', () => {
    expect(scrubText(`/booking/${id}.abcdefghijklmnopqrstuvwx`)).toBe('/booking/[code]');
    expect(scrubText('https://chabuka.waitapp.online/pass/Kq3xYz?x=1')).toBe('https://chabuka.waitapp.online/pass/[code]');
    expect(scrubText('/api/family/join/AB12CD')).toBe('/api/family/join/[code]');
    expect(scrubText('/leagues/join/AB12CD and /i/CHB-957B7DBC')).toBe('/leagues/join/[code] and /i/[code]');
    expect(scrubText('https://x.test/#access_token=eyJa.eyJb.sig')).toBe('https://x.test/');
  });

  it('takes out who it was, and keeps which record', () => {
    expect(scrubText('no email to jane.doe@example.com or +260 97 1234567')).toBe('no email to [email] or [number]');
    expect(scrubText(`a follow-up failed ${id} at 2026-12-28`)).toBe(`a follow-up failed ${id} at 2026-12-28`);
  });

  it('drops bodies, headers, the person and logged objects', () => {
    const out = scrubReport({
      user: { ip_address: '1.2.3.4' },
      extra: { arguments: [{ name: 'A child' }] },
      request: { method: 'POST', url: '/api/pass/secret/answer', headers: { authorization: 'x' }, data: 'body' } as { method: string; url: string },
      exception: { values: [{ value: 'bad row for a@b.co' }] },
      breadcrumbs: [{ message: 'GET /r/ZZ99', data: { arguments: [1], url: '/c/abc?k=1' } }],
    });
    expect(out).toEqual({
      request: { method: 'POST', url: '/api/pass/[code]/answer' },
      exception: { values: [{ value: 'bad row for [email]' }] },
      breadcrumbs: [{ message: 'GET /r/[code]', data: { url: '/c/[code]' } }],
    });
  });
});
