import { describe, expect, it } from 'vitest';
import { addMonths, feeStanding, nextPaidUntil } from './fees';

const START = '2027-01-01';
const team = { createdAt: '2027-02-01T10:00:00Z', claimed: true };

describe('yearly fees', () => {
  it('does nothing until fees are switched on', () => {
    expect(feeStanding(team, '2027-06-01', null)).toMatchObject({ state: 'off', active: true, canEnter: true });
    expect(feeStanding(team, '2026-12-31', START).state).toBe('off');
  });

  it('gives a new team 30 days, but not a competition', () => {
    expect(feeStanding(team, '2027-03-03', START)).toMatchObject({ state: 'trial', active: true, canEnter: false, until: '2027-03-03' });
    expect(feeStanding(team, '2027-03-04', START)).toMatchObject({ state: 'listed', active: false, canEnter: false });
  });

  it('gives teams already here 30 days of everything', () => {
    const old = { createdAt: '2026-05-01T00:00:00Z', claimed: true };
    expect(feeStanding(old, '2027-01-31', START)).toMatchObject({ state: 'trial', canEnter: true });
    expect(feeStanding(old, '2027-02-01', START).state).toBe('listed');
  });

  it('keeps an unclaimed team in leagues for twelve months, with nobody able to manage it', () => {
    const listed = { createdAt: '2027-02-01', listedAt: '2027-02-01T09:00:00Z', claimed: false };
    expect(feeStanding(listed, '2028-02-01', START)).toMatchObject({ state: 'unclaimed', active: false, canEnter: true });
    expect(feeStanding(listed, '2028-02-02', START)).toMatchObject({ state: 'listed', canEnter: false });
    expect(feeStanding({ ...listed, paidUntil: '2029-01-01' }, '2028-06-01', START)).toMatchObject({ state: 'paid', canEnter: true });
    // Listed before fees began: the year counts from the start.
    expect(feeStanding({ ...listed, listedAt: '2026-03-01' }, '2028-01-01', START).state).toBe('unclaimed');
  });

  it('gives a claimed team 30 days', () => {
    const claimed = { createdAt: '2027-02-01', listedAt: '2027-02-01', claimedAt: '2027-05-01T12:00:00Z', claimed: true };
    expect(feeStanding(claimed, '2027-05-31', START)).toMatchObject({ state: 'trial', active: true, canEnter: true });
    expect(feeStanding(claimed, '2027-06-01', START).state).toBe('listed');
  });

  it('allows 14 days of grace after the paid date', () => {
    const paid = { ...team, paidUntil: '2027-12-01' };
    expect(feeStanding(paid, '2027-12-01', START).state).toBe('paid');
    expect(feeStanding(paid, '2027-12-15', START)).toMatchObject({ state: 'grace', active: true, canEnter: true });
    expect(feeStanding(paid, '2027-12-16', START)).toMatchObject({ state: 'listed', active: false });
  });

  it('never charges school house teams', () => {
    expect(feeStanding({ ...team, free: true }, '2030-01-01', START)).toMatchObject({ state: 'free', active: true });
  });

  it('adds a year to the old date when renewed early or in grace, and from today after a gap', () => {
    expect(nextPaidUntil(null, '2027-11-10')).toBe('2028-11-10');
    expect(nextPaidUntil('2027-12-01', '2027-11-10')).toBe('2028-12-01');
    expect(nextPaidUntil('2027-12-01', '2027-12-15')).toBe('2028-12-01');
    expect(nextPaidUntil('2027-12-01', '2027-12-16')).toBe('2028-12-16');
    // Two people paying at once: the second adds another year.
    expect(nextPaidUntil(nextPaidUntil(null, '2027-11-10'), '2027-11-10')).toBe('2029-11-10');
    expect(addMonths('2028-02-29', 12)).toBe('2029-02-28');
  });
});
