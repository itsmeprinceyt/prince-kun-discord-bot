import { deflateRawSync } from "zlib";

/**
 * @brief Minimal, dependency-free XLSX (SpreadsheetML) writer.
 *
 * Produces a valid Office Open XML workbook containing a single sheet with a
 * bold header row plus text and number cells. It intentionally replaces the
 * unmaintained `exceljs` package, which was the only source of the deprecated
 * transitive packages (glob@7, inflight, rimraf@2, fstream, lodash.isequal) and
 * of the remaining `uuid` security advisory in this project.
 */

export interface XlsxColumn {
  /** Column heading rendered in the first row. */
  header: string;
  /** Key used to look the value up on each row object. */
  key: string;
  /** Column width in Excel character units. */
  width?: number;
}

export type XlsxCellValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | undefined;

export type XlsxRow = Record<string, XlsxCellValue>;

/** Escape a value for safe inclusion in XML text or attribute content. */
function escapeXml(value: string): string {
  return (
    value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
      // XML 1.0 forbids most control characters outright, so strip them.
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
  );
}

/** Convert a zero-based column index into spreadsheet letters (0 -> A, 26 -> AA). */
function columnLetter(index: number): string {
  let letter = "";
  let n = index;
  while (n >= 0) {
    letter = String.fromCharCode((n % 26) + 65) + letter;
    n = Math.floor(n / 26) - 1;
  }
  return letter;
}

/** Sanitise a sheet name to the characters Excel accepts (max 31 chars). */
function sheetName(name: string): string {
  const cleaned = name
    .replace(/[\\/?*\[\]:]/g, " ")
    .replace(/^'+/, "")
    .trim();
  return (cleaned || "Sheet1").slice(0, 31);
}

function buildSheetXml(columns: XlsxColumn[], rows: XlsxRow[]): string {
  const parts: string[] = [];

  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push(
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  );

  parts.push("<cols>");
  columns.forEach((column, index) => {
    if (typeof column.width !== "number") return;
    parts.push(
      `<col min="${index + 1}" max="${index + 1}" width="${column.width}" customWidth="1"/>`,
    );
  });
  parts.push("</cols>");

  parts.push("<sheetData>");

  // Header row. Style 1 is the bold font defined in styles.xml.
  parts.push('<row r="1">');
  columns.forEach((column, index) => {
    const ref = `${columnLetter(index)}1`;
    parts.push(
      `<c r="${ref}" s="1" t="inlineStr"><is><t xml:space="preserve">${escapeXml(column.header)}</t></is></c>`,
    );
  });
  parts.push("</row>");

  rows.forEach((row, rowIndex) => {
    const excelRow = rowIndex + 2;
    parts.push(`<row r="${excelRow}">`);

    columns.forEach((column, columnIndex) => {
      const ref = `${columnLetter(columnIndex)}${excelRow}`;
      const raw = row[column.key];

      if (raw === null || raw === undefined || raw === "") return;

      if (typeof raw === "number") {
        if (!Number.isFinite(raw)) return;
        parts.push(`<c r="${ref}"><v>${raw}</v></c>`);
        return;
      }

      if (typeof raw === "bigint") {
        parts.push(`<c r="${ref}"><v>${raw.toString()}</v></c>`);
        return;
      }

      const text = typeof raw === "boolean" ? String(raw) : raw;
      parts.push(
        `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`,
      );
    });

    parts.push("</row>");
  });

  parts.push("</sheetData>");
  parts.push("</worksheet>");

  return parts.join("");
}

function buildStylesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<fonts count="2">',
    '<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
    '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>',
    "</fonts>",
    '<fills count="2">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    "</fills>",
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="2">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    "</cellXfs>",
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    "</styleSheet>",
  ].join("");
}

const CONTENT_TYPES_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
  '<Default Extension="xml" ContentType="application/xml"/>',
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
  "</Types>",
].join("");

const ROOT_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
  "</Relationships>",
].join("");

const WORKBOOK_RELS_XML = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  "</Relationships>",
].join("");

function buildWorkbookXml(name: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    "<sheets>",
    `<sheet name="${escapeXml(name)}" sheetId="1" r:id="rId1"/>`,
    "</sheets>",
    "</workbook>",
  ].join("");
}

/** Lookup table for the CRC-32 checksum used by the ZIP container. */
const CRC_TABLE: Int32Array = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let bit = 0; bit < 8; bit++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = -1;
  for (let i = 0; i < buffer.length; i++) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Buffer;
}

/**
 * @brief Pack files into a ZIP archive (deflate compressed).
 *
 * An XLSX file is just a ZIP archive of XML parts, so this is all the container
 * handling the workbook needs.
 */
function buildZip(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // 1980-01-01 00:00:00 is the canonical empty DOS timestamp.
  const dosTime = 0;
  const dosDate = (1 << 5) | 1;

  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, "utf8");
    const raw = entry.data;
    const compressed = deflateRawSync(raw);
    const checksum = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filenames
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuffer, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuffer);

    offset += localHeader.length + nameBuffer.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);

  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}

/**
 * @brief Build an XLSX workbook and return it as a Buffer ready for upload.
 *
 * @param name    Sheet (tab) name.
 * @param columns Column definitions, rendered as the bold header row.
 * @param rows    Row data keyed by each column's `key`.
 */
export function buildXlsx(
  name: string,
  columns: XlsxColumn[],
  rows: XlsxRow[],
): Buffer {
  return buildZip([
    {
      name: "[Content_Types].xml",
      data: Buffer.from(CONTENT_TYPES_XML, "utf8"),
    },
    { name: "_rels/.rels", data: Buffer.from(ROOT_RELS_XML, "utf8") },
    {
      name: "xl/workbook.xml",
      data: Buffer.from(buildWorkbookXml(sheetName(name)), "utf8"),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: Buffer.from(WORKBOOK_RELS_XML, "utf8"),
    },
    { name: "xl/styles.xml", data: Buffer.from(buildStylesXml(), "utf8") },
    {
      name: "xl/worksheets/sheet1.xml",
      data: Buffer.from(buildSheetXml(columns, rows), "utf8"),
    },
  ]);
}
