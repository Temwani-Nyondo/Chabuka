import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { MAX_SHEET_BYTES, sheetRows } from '@chabuka/shared';
import { Button, ErrorNote } from './ui';

// Picks an Excel or CSV file and hands back its rows. Nothing is uploaded: the file is read on the device and fills a
// box the person checks before saving.

export default function FileUpload({ onRows, label = 'Upload a file' }: { onRows: (rows: string[][]) => void; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const read = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      if (file.size > MAX_SHEET_BYTES) throw new Error('That file is too big. 2 MB is the most.');
      const rows = await sheetRows(file.name, new Uint8Array(await file.arrayBuffer()));
      if (!rows.length) throw new Error('That file is empty.');
      onRows(rows);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that file.');
    }
  };

  return (
    <div className="flex flex-col items-start gap-1.5">
      <input
        ref={input}
        type="file"
        className="hidden"
        accept=".xlsx,.csv,.tsv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        onChange={(e) => {
          void read(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <Button size="sm" icon={<Upload size={15} />} onClick={() => input.current?.click()}>{label}</Button>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

/** Adds what a file held under whatever is already typed. */
export const appendLines = (text: string, lines: string) => [text.trim(), lines].filter(Boolean).join('\n');
