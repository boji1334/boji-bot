import {crc32, deflateRawSync} from 'node:zlib';

const relationship = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

export function zipPreviewParts(parts) {
  const local = [], central = [];
  let offset = 0;
  for (const [part, xml] of Object.entries(parts)) {
    const name = Buffer.from(part), bytes = Buffer.from(xml), compressed = deflateRawSync(bytes), sum = crc32(bytes);
    const header = Buffer.alloc(30), entry = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(8, 8);
    header.writeUInt32LE(sum, 14); header.writeUInt32LE(compressed.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(sum, 16); entry.writeUInt32LE(compressed.length, 20); entry.writeUInt32LE(bytes.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += header.length + name.length + compressed.length;
  }
  const metadata = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(metadata.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, metadata, end]);
}

// Synthetic workbook with the same scale as the UI report, but no real data.
export function previewWorkbookFixture() {
  const titles = ['先看这里', '逐种子记录', ...Array.from({length: 22}, (_, i) => `对照 ${i + 1}`), '隐藏工作表'];
  const names = titles.map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"${i === 24 ? ' state="hidden"' : ''}/>`).join('');
  const rel = (id, kind, path) => `<Relationship Id="${id}" Type="${relationship}/${kind}" Target="${path}"/>`;
  const links = titles.map((_, i) => rel(`rId${i + 1}`, 'worksheet', `${i === 1 ? '/xl/' : ''}worksheets/sheet${i + 1}.xml`));
  const types = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
  const parts = {
    '[Content_Types].xml': `<Types xmlns="${types}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
      ['workbook.xml', 'styles.xml', 'sharedStrings.xml', ...titles.map((_, i) => `worksheets/sheet${i + 1}.xml`)].map((name, i) => `<Override PartName="/xl/${name}" ContentType="${contentType}${['sheet.main','styles','sharedStrings'][i] || 'worksheet'}+xml"/>`).join('') + '</Types>',
    '_rels/.rels': `<Relationships xmlns="${packageRel}">${rel('rId1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${relationship}"><sheets>${names}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRel}">${links.join('')}${rel('strings','sharedStrings','sharedStrings.xml')}${rel('styles','styles','styles.xml')}</Relationships>`,
    'xl/sharedStrings.xml': `<sst xmlns="${ns}"><si><r><t>合成</t></r><r><t>汇总</t></r></si><si><t>文字 &lt;原样&gt;</t></si></sst>`,
    'xl/styles.xml': `<styleSheet xmlns="${ns}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="10"/></cellXfs></styleSheet>`,
  };
  const summary = '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
    '<row r="3"><c r="A3" s="1"><v>0.4015</v></c><c r="B3"><f>4+5</f><v>9</v></c><c r="C3"><f>3+7</f></c></row>';
  const seedRows = Array.from({length: 1749}, (_, i) => {
    const row = i + 1, label = i === 1748 ? '最后一行验收' : `记录 ${row}`;
    return `<row r="${row}"><c r="A${row}" t="inlineStr"><is><t>${label}</t></is></c><c r="AA${row}"><v>${(3440 + i) / 100}</v></c></row>`;
  }).join('');
  for (let i = 0; i < titles.length; i++) {
    parts[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet xmlns="${ns}"><sheetData>${i === 0 ? summary : i === 1 ? seedRows : ''}</sheetData></worksheet>`;
  }
  return zipPreviewParts(parts);
}
