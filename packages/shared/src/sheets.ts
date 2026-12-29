// Reading an uploaded list or fixtures file (.xlsx, .csv, .txt) into plain rows, on the device. No library: an .xlsx is a
// zip of XML files, and only the first sheet's text, numbers and dates are needed.

export const MAX_SHEET_BYTES = 2_000_000;
const MAX_ROWS = 2000;
const MAX_UNZIPPED = 20_000_000;

/** Comma, semicolon or tab separated text, with quoted cells. */
export function csvRows(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '');
  const first = body.split(/\r?\n/, 1)[0] ?? '';
  const sep = ['\t', ';', ','].map((s) => [s, first.split(s).length] as const).sort((a, b) => b[1] - a[1])[0]!;
  const delimiter = sep[1] > 1 ? sep[0] : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length && rows.length < MAX_ROWS; i += 1) {
    const c = body[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (body[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return tidy(rows);
}

const tidy = (rows: string[][]) => rows.map((r) => r.map((c) => c.replace(/\s+/g, ' ').trim())).filter((r) => r.some(Boolean));

async function inflate(data: Uint8Array): Promise<string> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_UNZIPPED) throw new Error('That file is too big.');
    parts.push(value);
  }
  return new Blob(parts as Uint8Array<ArrayBuffer>[]).text();
}

/** The named files inside a zip, read from its central directory. */
async function unzip(bytes: Uint8Array, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('That is not an Excel file.');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const out = new Map<string, string>();
  for (let i = 0; i < count && view.getUint32(at, true) === 0x02014b50; i += 1) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (!wanted(name)) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    out.set(name, method === 0 ? new TextDecoder().decode(data) : await inflate(data));
  }
  return out;
}

const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]!);
/** All the text in a shared or inline string (it can be split into runs). */
const textIn = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)].map((m) => unescape(m[1] ?? '')).join('');

/** Which cell styles show a date or a time, so 46000 reads as a day and not as a number. */
function dateStyles(styles: string): ('date' | 'time' | null)[] {
  const custom = new Map<number, string>();
  for (const m of styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(Number(m[1]), unescape(m[2]!).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase());
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
  return [...xfs.matchAll(/<xf\b[^>]*>/g)].map((m) => {
    const id = Number(/numFmtId="(\d+)"/.exec(m[0])?.[1] ?? 0);
    const code = custom.get(id);
    if (code !== undefined) return /[yd]/.test(code) ? 'date' : /[hs]/.test(code) ? 'time' : null;
    if ((id >= 14 && id <= 17) || id === 22) return 'date';
    return (id >= 18 && id <= 21) || (id >= 45 && id <= 47) ? 'time' : null;
  });
}

const two = (n: number) => String(n).padStart(2, '0');
/** Excel counts days from 30 December 1899. A date is written day first, as people here write it. */
function excelMoment(value: number, kind: 'date' | 'time'): string {
  const at = new Date(Math.round((value - 25569) * 1440) * 60_000);
  const time = `${two(at.getUTCHours())}:${two(at.getUTCMinutes())}`;
  if (kind === 'time') return time;
  const date = `${two(at.getUTCDate())}/${two(at.getUTCMonth() + 1)}/${at.getUTCFullYear()}`;
  return value % 1 ? `${date} ${time}` : date;
}

const column = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The first sheet of an .xlsx. */
export async function xlsxRows(bytes: Uint8Array): Promise<string[][]> {
  const files = await unzip(bytes, (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(n));
  const firstId = /<sheet\b[^>]*r:id="([^"]+)"/.exec(files.get('xl/workbook.xml') ?? '')?.[1];
  const rel = [...(files.get('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b[^>]*>/g)].find((m) => m[0].includes(`Id="${firstId}"`));
  const target = /Target="([^"]+)"/.exec(rel?.[0] ?? '')?.[1];
  const sheet = files.get(target ? `xl/${target.replace(/^\/?(xl\/)?/, '')}` : 'xl/worksheets/sheet1.xml') ?? files.get('xl/worksheets/sheet1.xml');
  if (sheet === undefined) throw new Error('That is not an Excel file.');
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map((m) => textIn(m[1] ?? ''));
  const styles = dateStyles(files.get('xl/styles.xml') ?? '');
  const rows: string[][] = [];
  for (const row of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    if (rows.length >= MAX_ROWS) break;
    const cells: string[] = [];
    for (const c of (row[1] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const inner = c[2] ?? '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const at = ref ? column(ref) : cells.length;
      if (at > 100) continue;
      const type = /\bt="(\w+)"/.exec(attrs)?.[1];
      const raw = unescape(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '');
      const kind = styles[Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? 0)];
      const value = type === 's' ? shared[Number(raw)] ?? '' : type === 'inlineStr' ? textIn(inner) : (!type || type === 'n') && kind && raw ? excelMoment(Number(raw), kind) : raw;
      while (cells.length < at) cells.push('');
      cells[at] = value;
    }
    rows.push(cells);
  }
  return tidy(rows);
}

export async function sheetRows(fileName: string, bytes: Uint8Array): Promise<string[][]> {
  if (bytes.length > MAX_SHEET_BYTES) throw new Error('That file is too big. 2 MB is the most.');
  if (/\.xlsx$/i.test(fileName)) return xlsxRows(bytes);
  if (/\.(csv|tsv|txt)$/i.test(fileName)) return csvRows(new TextDecoder().decode(bytes));
  throw new Error('Use an Excel file (.xlsx) or a CSV. In Excel: Save as, then pick one of those.');
}

// --- Writing a workbook ---------------------------------------------------------------------------------------------

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (data: Uint8Array) => (data.reduce((c, b) => CRC[(c ^ b) & 255]! ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0;

/** Files put together as a zip without compression, which every spreadsheet program reads. */
function zip(files: [string, string][]): Uint8Array {
  const encode = new TextEncoder();
  const body: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let at = 0;
  const header = (size: number, fields: [number, number, 2 | 4][]) => {
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    for (const [offset, value, width] of fields) if (width === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    return out;
  };
  for (const [path, text] of files) {
    const name = encode.encode(path);
    const data = encode.encode(text);
    const crc = crc32(data);
    const local = header(30, [[0, 0x04034b50, 4], [4, 20, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2]]);
    body.push(local, name, data);
    central.push(header(46, [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [42, at, 4]]), name);
    at += local.length + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = header(22, [[0, 0x06054b50, 4], [8, files.length, 2], [10, files.length, 2], [12, size, 4], [16, at, 4]]);
  const parts = [...body, ...central, end];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((offset, p) => (out.set(p, offset), offset + p.length), 0);
  return out;
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const columnName = (i: number): string => (i >= 26 ? columnName(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/**
 * An .xlsx of plain text cells, for a form to fill in. Every column is formatted as text, so what is typed stays as
 * typed instead of Excel turning 05/01 into a date in some other order.
 */
export function xlsxFile(sheets: { name: string; rows: readonly (readonly string[])[]; widths?: number[] }[]): Uint8Array {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const doc = (inner: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${inner}`;
  const worksheet = (s: { rows: readonly (readonly string[])[]; widths?: number[] }) => {
    const width = Math.max(1, ...s.rows.map((r) => r.length));
    const cols = Array.from({ length: width }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${s.widths?.[i] ?? 18}" style="1" customWidth="1"/>`).join('');
    const rows = s.rows.map((r, y) => `<row r="${y + 1}">${r.map((c, x) => `<c r="${columnName(x)}${y + 1}" t="inlineStr" s="${y ? 1 : 2}"><is><t xml:space="preserve">${xml(c)}</t></is></c>`).join('')}</row>`).join('');
    return doc(`<worksheet xmlns="${main}"><cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`);
  };
  return zip([
    ['[Content_Types].xml', doc(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join('')}</Types>`)],
    ['_rels/.rels', doc(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rels}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)],
    ['xl/workbook.xml', doc(`<workbook xmlns="${main}" xmlns:r="${rels}"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`)],
    ['xl/_rels/workbook.xml.rels', doc(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rels}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${rels}/styles" Target="styles.xml"/></Relationships>`)],
    // 0 plain, 1 text (number format 49), 2 bold heading.
    ['xl/styles.xml', doc(`<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf numFmtId="49" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" xfId="0" applyFont="1" applyNumberFormat="1"/></cellXfs></styleSheet>`)],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, worksheet(s)]),
  ]);
}

// --- What the rows mean --------------------------------------------------------------------------------------------

const headerAt = (row: string[], names: RegExp) => row.findIndex((c) => names.test(c.trim()));

/**
 * The team or player names in a file: the column headed Team, Club, Name or Player (first name and surname are joined),
 * or else the first column that holds words.
 */
export function namesFromRows(rows: string[][]): string[] {
  const head = rows[0] ?? [];
  const first = headerAt(head, /^(first ?name|given ?name)s?$/i);
  const last = headerAt(head, /^(last ?name|surname|family ?name)s?$/i);
  if (first >= 0 && last >= 0) return rows.slice(1).map((r) => `${r[first] ?? ''} ${r[last] ?? ''}`.trim()).filter(Boolean);
  const titled = headerAt(head, /^(team|club|player|side)('?s)?( ?names?)?$|^(full )?names?$/i);
  if (titled >= 0) return rows.slice(1).map((r) => r[titled] ?? '').filter(Boolean);
  const width = Math.max(0, ...rows.map((r) => r.length));
  const words = [...Array(width).keys()].find((i) => rows.filter((r) => /\p{L}{2}/u.test(r[i] ?? '')).length * 2 >= rows.length) ?? 0;
  return rows.map((r) => r[words] ?? '').filter(Boolean);
}

/** A fixtures or results file, as the lines parseGames reads. */
export function gameLinesFromRows(rows: string[][]): string {
  const head = rows[0] ?? [];
  const home = headerAt(head, /^home( ?team)?$/i);
  const away = headerAt(head, /^(away( ?team)?|visitors?)$/i);
  if (home < 0 || away < 0) return rows.map((r) => r.filter(Boolean).join(', ')).join('\n');
  const date = headerAt(head, /^(match ?)?date$/i);
  const time = headerAt(head, /^(kick[ -]?off|time|ko)$/i);
  const homeScore = headerAt(head, /^(home ?(score|goals|points)|hs|hg)$/i);
  const awayScore = headerAt(head, /^(away ?(score|goals|points)|as|ag)$/i);
  const score = headerAt(head, /^(score|result)$/i);
  return rows.slice(1).map((r) => {
    const cell = (i: number) => (i >= 0 ? (r[i] ?? '') : '');
    const result = cell(homeScore) && cell(awayScore) ? `${cell(homeScore)}-${cell(awayScore)}` : cell(score);
    return [`${cell(date)} ${cell(time)}`.trim(), cell(home), /^\d+\s*[-–:]\s*\d+$/.test(result) ? result : '', cell(away)].filter(Boolean).join(', ');
  }).join('\n');
}
