/**
 * @fileoverview Writes the compat template object file (.eo).
 *
 * An Entry object file is a gzipped tar holding `object/object.json`. The
 * output is byte-stable: fixed ids, mtime 0 and a gzip header without a time.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildTemplate } from './src/page/compat.ts';

const BLOCK = 512;

function tarEntry(name: string, data: Buffer): Buffer {
  const header = Buffer.alloc(BLOCK);
  const put = (text: string, at: number, length: number) => header.write(text, at, length, 'utf8');
  const octal = (value: number, length: number) => value.toString(8).padStart(length - 1, '0');
  put(name, 0, 100);
  put(octal(0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(data.length, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  put('        ', 148, 8);
  put('0', 156, 1);
  put('ustar', 257, 6);
  put('00', 263, 2);
  let sum = 0;
  for (const byte of header) sum += byte;
  put(`${octal(sum, 7)}\0`, 148, 8);
  const pad = Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK);
  return Buffer.concat([header, data, pad]);
}

/** The template as the bytes Entry's object upload takes. */
export function compatTemplateBytes(): Buffer {
  const json = Buffer.from(JSON.stringify(buildTemplate()), 'utf8');
  const tar = Buffer.concat([tarEntry('object/object.json', json), Buffer.alloc(BLOCK * 2)]);
  return zlib.gzipSync(tar, { level: 9 });
}

export function writeCompatTemplate(file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, compatTemplateBytes());
}

if (import.meta.main) {
  const out = process.argv[2] ?? path.resolve(import.meta.dirname, '../../assets/tessapi/tessapi.eo');
  writeCompatTemplate(out);
  console.log(`tessapi 템플릿: ${path.relative(process.cwd(), out)}`);
}
