import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LIFECYCLES } from '@chabuka/shared';

// A state is changed through a change set (lifecycle.ts), which checks what it read. The only other way allowed is a
// single update that says which state it expects to find. Anything else can overwrite what someone else just did.

const DIR = new URL('./', import.meta.url);
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts') && !/\.test\.ts$|esting\.ts$/.test(f));

export function blindWrites(source: string, tables: string[]): string[] {
  const bad: string[] = [];
  for (const m of source.matchAll(/\.from\('(\w+)'\)\s*\.update\(/g)) {
    if (!tables.includes(m[1]!)) continue;
    const statement = source.slice(m.index, source.indexOf(';', m.index));
    const set = statement.slice(statement.indexOf('.update('));
    if (!/\bstatus\b\s*[:,}]/.test(set.split(/\)\s*\.(?:eq|in|neq|is|lt|select)\(/)[0]!)) continue;
    if (!/\.(eq|in|neq)\('status'/.test(set)) bad.push(statement.replace(/\s+/g, ' ').slice(0, 160));
  }
  return bad;
}

describe('one door', () => {
  it('knows a blind status write when it sees one', () => {
    expect(blindWrites(`await svc.from('matches').update({ status: 'live' }).eq('id', id);`, ['matches'])).toHaveLength(1);
    expect(blindWrites(`await svc.from('matches').update({ status }).eq('id', id);`, ['matches'])).toHaveLength(1);
    expect(blindWrites(`await svc.from('matches').update({ status: 'live' }).eq('id', id).eq('status', 'open');`, ['matches'])).toHaveLength(0);
    expect(blindWrites(`await svc.from('matches').update({ title: 'x' }).eq('id', id);`, ['matches'])).toHaveLength(0);
  });

  it('nothing in the API changes a state without saying what it expects to find', () => {
    const tables = Object.keys(LIFECYCLES);
    expect(tables).toContain('matches');
    expect(files.flatMap((f) => blindWrites(fs.readFileSync(new URL(f, DIR), 'utf8'), tables).map((w) => `${f}: ${w}`))).toEqual([]);
  });
});
