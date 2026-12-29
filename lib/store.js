// A small file with settings or marks. It is written to a new file first, so a crash never leaves half a file.
import fs from 'node:fs';

export function readFile(file, empty) {
  try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return o && typeof o === 'object' && !Array.isArray(o) ? { ...empty, ...o } : empty; } catch { return empty; }
}
export function writeFile(file, data) { fs.writeFileSync(`${file}.new`, JSON.stringify(data)); fs.renameSync(`${file}.new`, file); }
