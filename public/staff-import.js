const fileLimit = 10 * 1024 * 1024;
export const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  const finishCell = () => {
    row.push(cell);
    cell = '';
    closed = false;
  };
  text = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (char === ',') {
      finishCell();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      finishCell();
      rows.push(row);
      row = [];
    } else if (closed) {
      if (char !== ' ' && char !== '\t') throw new Error('Check the quoting in the CSV file.');
    } else if (char === '"' && !cell) {
      quoted = true;
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error('Check the quoting in the CSV file.');
  if (cell || closed || row.length) {
    finishCell();
    rows.push(row);
  }
  return rows;
}

function workbookFiles(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder();
  const entries = new Map();
  let end = bytes.length - 22;
  while (end >= 0 && end >= bytes.length - 65557) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
    end -= 1;
  }
  if (end < 0 || end < bytes.length - 65557) throw new Error('This file is not a readable Excel workbook.');
  const count = view.getUint16(end + 10, true);
  let position = view.getUint32(end + 16, true);
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > end || view.getUint32(position, true) !== 0x02014b50) throw new Error('Invalid Excel workbook.');
    const nameLength = view.getUint16(position + 28, true);
    const start = position + 46;
    const name = decoder.decode(bytes.subarray(start, start + nameLength));
    entries.set(name, {
      method: view.getUint16(position + 10, true),
      compressed: view.getUint32(position + 20, true),
      size: view.getUint32(position + 24, true),
      header: view.getUint32(position + 42, true)
    });
    position = start + nameLength + view.getUint16(position + 30, true) + view.getUint16(position + 32, true);
  }
  return async (name, optional = false) => {
    const entry = entries.get(name);
    if (!entry && optional) return null;
    if (!entry || entry.header + 30 > bytes.length || entry.size > fileLimit) throw new Error('The Excel worksheet could not be read or is too large.');
    if (view.getUint32(entry.header, true) !== 0x04034b50) throw new Error('Invalid Excel workbook.');
    const start = entry.header + 30 + view.getUint16(entry.header + 26, true) + view.getUint16(entry.header + 28, true);
    if (start + entry.compressed > bytes.length) throw new Error('Invalid Excel workbook.');
    const content = bytes.subarray(start, start + entry.compressed);
    if (entry.method === 0) return decoder.decode(content);
    if (entry.method !== 8) throw new Error('Unsupported Excel workbook compression.');
    const reader = new Blob([content]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let decoded = '';
    let length = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return decoded + decoder.decode();
      length += value.length;
      if (length > entry.size || length > fileLimit) {
        await reader.cancel();
        throw new Error('The Excel worksheet is too large.');
      }
      decoded += decoder.decode(value, {stream: true});
    }
  };
}

const elements = (root, name) => Array.from(root.getElementsByTagNameNS('*', name));
const textNodes = (root) => elements(root, 't').map((item) => item.textContent).join('');

function xml(source) {
  const document = new DOMParser().parseFromString(source, 'application/xml');
  if (elements(document, 'parsererror').length) throw new Error('Invalid Excel worksheet data.');
  return document;
}

async function parseWorkbook(file) {
  const read = workbookFiles(await file.arrayBuffer());
  const workbook = xml(await read('xl/workbook.xml'));
  const relations = xml(await read('xl/_rels/workbook.xml.rels'));
  const sheet = elements(workbook, 'sheet')[0];
  const relationId = sheet && Array.from(sheet.attributes).find((attribute) => attribute.localName === 'id')?.value;
  const relation = elements(relations, 'Relationship').find((item) => item.getAttribute('Id') === relationId);
  const target = relation?.getAttribute('Target');
  if (!target || relation.getAttribute('TargetMode') === 'External') throw new Error('No worksheet found in the Excel file.');
  const path = new URL(target, 'https://workbook.invalid/xl/workbook.xml').pathname.slice(1);
  const stringsFile = await read('xl/sharedStrings.xml', true);
  const strings = stringsFile ? elements(xml(stringsFile), 'si').map(textNodes) : [];
  const worksheet = xml(await read(path));
  return elements(worksheet, 'row').map((row) => {
    const values = [];
    for (const cell of elements(row, 'c')) {
      const reference = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0];
      const column = reference ? Array.from(reference).reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1 : values.length;
      const type = cell.getAttribute('t');
      const value = elements(cell, 'v')[0]?.textContent || '';
      values[column] = type === 'inlineStr' ? textNodes(cell) : type === 's' ? strings[Number(value)] || '' : value;
    }
    return values;
  });
}

export async function readStaffFile(file) {
  if (!file?.size) throw new Error('Choose a CSV or Excel file.');
  if (file.size > fileLimit) throw new Error('Choose a file smaller than 10 MB.');
  const name = file.name.toLowerCase();
  if (!name.endsWith('.csv') && !name.endsWith('.xlsx')) throw new Error('Choose a CSV or .xlsx file.');
  const rows = name.endsWith('.csv') ? parseCsv(await file.text()) : await parseWorkbook(file);
  const header = rows.findIndex((row) => row.some((value) => value?.trim()));
  const columns = rows[header]?.map((value) => value?.trim().toLowerCase());
  const nameColumn = columns?.findIndex((value) => ['name', 'full name', 'display name', 'staff name'].includes(value)) ?? -1;
  const emailColumn = columns?.findIndex((value) => ['email', 'email address', 'work email'].includes(value)) ?? -1;
  if (nameColumn < 0 || emailColumn < 0) throw new Error('Include Name and Email columns in the first row.');
  const staff = [];
  for (let index = header + 1; index < rows.length; index += 1) {
    if (!rows[index].some((value) => value?.trim())) continue;
    const name = (rows[index][nameColumn] || '').trim();
    const email = (rows[index][emailColumn] || '').trim().toLowerCase();
    if (!name || !isValidEmail(email)) throw new Error('Data row ' + (index - header) + ' needs a name and valid email address.');
    staff.push({name, email});
  }
  if (!staff.length) throw new Error('Add at least one staff member below the header row.');
  return staff;
}
