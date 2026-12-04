import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPrivateAddress } from '../src/extract/crawl';
import { detectKind } from '../src/extract/detect';
import { ExtractError } from '../src/extract/types';

/** A minimal zip archive (stored, not compressed), enough for the central-directory check. */
function zip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

let dir = '';
let n = 0;
async function fixture(content: Buffer | string): Promise<string> {
  const path = join(dir, `f${n++}`);
  await writeFile(path, content);
  return path;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sutra-detect-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('detectKind', () => {
  it('reads the type from the first bytes, not from the extension', async () => {
    const pdf = await fixture('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    expect(await detectKind(pdf, 'handbook.pdf')).toEqual({ kind: 'pdf', mime: 'application/pdf' });
    expect((await detectKind(pdf, 'renamed.txt')).kind).toBe('pdf');
  });

  it('tells Word from Excel inside the zip container', async () => {
    const docx = await fixture(zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<w:document/>' }));
    const xlsx = await fixture(zip({ '[Content_Types].xml': '<Types/>', 'xl/workbook.xml': '<workbook/>' }));
    expect((await detectKind(docx, 'letter.docx')).kind).toBe('docx');
    expect((await detectKind(xlsx, 'prices.xlsx')).kind).toBe('xlsx');
    // The extension does not matter.
    expect((await detectKind(xlsx, 'prices.docx')).kind).toBe('xlsx');
  });

  it('refuses other zip archives with a friendly message', async () => {
    const other = await fixture(zip({ 'readme.txt': 'hello' }));
    await expect(detectKind(other, 'archive.docx')).rejects.toBeInstanceOf(ExtractError);
    await expect(detectKind(other, 'archive.docx')).rejects.toMatchObject({ friendly: expect.stringContaining('zip archive') });
  });

  it('recognises CSV, Markdown, HTML and plain text', async () => {
    const csv = await fixture('Item,Price\nSilk dupatta,4500\n');
    expect(await detectKind(csv, 'prices.csv')).toEqual({ kind: 'csv', mime: 'text/csv; charset=utf-8' });
    expect((await detectKind(csv, 'prices.tsv')).kind).toBe('csv');
    const md = await fixture('# Shop guide\n\nWe open at ten.\n');
    expect((await detectKind(md, 'guide.txt')).kind).toBe('md');
    const plainMd = await fixture('No headings here.\n');
    expect((await detectKind(plainMd, 'notes.md')).kind).toBe('md');
    const html = await fixture('<!DOCTYPE html><html><body><p>Hi</p></body></html>');
    expect((await detectKind(html, 'page.txt')).kind).toBe('html');
    const txt = await fixture('﻿Plain words about silk.\n');
    expect(await detectKind(txt, 'notes.txt')).toEqual({ kind: 'txt', mime: 'text/plain; charset=utf-8' });
  });

  it('rejects images, legacy Office files and executables even when named like documents', async () => {
    const png = await fixture(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const jpeg = await fixture(Buffer.from('ffd8ffe000104a464946', 'hex'));
    const legacyDoc = await fixture(Buffer.from('d0cf11e0a1b11ae10000', 'hex'));
    const elf = await fixture(Buffer.from('7f454c46020101000000', 'hex'));
    for (const [path, name] of [[png, 'photo.pdf'], [jpeg, 'scan.txt'], [legacyDoc, 'old.doc'], [elf, 'notes.md']] as const) {
      await expect(detectKind(path, name)).rejects.toMatchObject({ message: 'binary format', friendly: expect.stringContaining('not supported') });
    }
  });

  it('rejects other binary data and empty files', async () => {
    const nul = await fixture(Buffer.from([0x68, 0x69, 0x00, 0x01, 0x02, 0x68, 0x69]));
    await expect(detectKind(nul, 'notes.txt')).rejects.toMatchObject({ message: 'binary data' });
    const empty = await fixture('');
    await expect(detectKind(empty, 'empty.txt')).rejects.toMatchObject({ message: 'empty file', friendly: 'This file is empty.' });
  });
});

describe('isPrivateAddress', () => {
  it('blocks loopback, private, link-local, CGNAT, multicast and reserved IPv4', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.254', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it('allows public IPv4', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '93.184.216.34']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it('blocks loopback, link-local, unique-local, multicast and mapped private IPv6', () => {
    for (const ip of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'FE80::ABCD']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
  });

  it('allows public IPv6', () => {
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8']) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  // Reported security bug (SSRF): the URL parser rewrites http://[::ffff:127.0.0.1]/ to the hex form
  // [::ffff:7f00:1], which isPrivateAddress does not recognise, so the crawler would fetch loopback
  // (or 169.254.169.254 as [::ffff:a9fe:a9fe]) even though private addresses are meant to be refused.
  it.fails('blocks IPv4-mapped IPv6 in the hex form the URL parser produces', () => {
    const host = new URL('http://[::ffff:127.0.0.1]:4800/').hostname.replace(/^\[|\]$/g, '');
    expect(host).toBe('::ffff:7f00:1');
    expect(isPrivateAddress(host)).toBe(true);
  });
});
