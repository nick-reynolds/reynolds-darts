// Safe copy of the live database: node deploy/backup.js [folder]. Keeps the newest 14.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const root = join(import.meta.dirname, '..');
const folder = process.argv[2] || join(root, 'data', 'backups');
mkdirSync(folder, { recursive: true });
const file = join(folder, `darts-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
new DatabaseSync(process.env.DB_FILE || join(root, 'data', 'darts.db'), { readOnly: true }).prepare('VACUUM INTO ?').run(file);
readdirSync(folder).filter((f) => /^darts-.*\.db$/.test(f)).sort().slice(0, -14).forEach((f) => rmSync(join(folder, f)));
console.log(`Saved ${file}`);
