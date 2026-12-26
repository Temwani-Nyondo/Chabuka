import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { fetchFeeReport, type FeeReport } from '../lib/fees';
import { Card, ListRow, Section } from './ui';

export default function AdminFees() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [report, setReport] = useState<FeeReport | null>(null);
  useEffect(() => {
    if (token) fetchFeeReport(token).then(setReport).catch(() => undefined);
  }, [token]);
  if (!report?.leagues.length) return null;
  return (
    <Section title={report.on ? 'Yearly fees' : 'Yearly fees (not switched on)'}>
      <Card>
        {report.leagues.map((l) => (
          <ListRow key={l.id} to={`/leagues/${l.id}`} title={l.name} sub={`${l.teams} teams: ${l.paid} paid, ${l.free} free for now, ${l.unclaimed} unclaimed, ${l.due} due`} chevron />
        ))}
      </Card>
    </Section>
  );
}
