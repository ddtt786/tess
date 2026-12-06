import { Parser } from 'tar';
import type { TarEntry } from './types.ts';

/**
 * Parses an .ent file or tar archive (gzip allowed) into `{ name, data }` entries, skipping directories.
 *
 * @param bytes - tar archive bytes
 * @returns file names and their bytes
 *
 * @example
 * const buffer = fs.readFileSync('project.ent');
 * const entries = await readTar(buffer);
 * const projectJson = entries.find(e => e.name === 'project.json');
 */
export function readTar(bytes: Buffer): Promise<TarEntry[]> {
  return new Promise((resolve, reject) => {
    const entries: TarEntry[] = [];
    const parser = new Parser({
      onReadEntry: (entry) => {
        if (entry.type !== 'File') {
          entry.resume();
          return;
        }
        const chunks: Buffer[] = [];
        entry.on('data', (chunk: Buffer) => chunks.push(chunk));
        entry.on('end', () => entries.push({ name: entry.path, data: Buffer.concat(chunks) }));
        entry.on('error', reject);
      },
    });
    parser.on('error', reject);
    parser.on('end', () => resolve(entries));
    parser.end(bytes);
  });
}
