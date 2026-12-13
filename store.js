import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Small JSON-file database for bookings. Pass file=null for an in-memory store (tests). */
export function createStore(file) {
  let data = { bookings: [] };
  if (file && existsSync(file)) {
    try { const parsed = JSON.parse(readFileSync(file, 'utf8')); if (Array.isArray(parsed.bookings)) data = parsed; }
    catch (err) { console.error('Could not read database file, starting empty:', err.message); }
  }
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, file);
  };
  return {
    bookings: () => data.bookings,
    get: id => data.bookings.find(b => b.id === id) || null,
    add(booking) { data.bookings.push(booking); save(); return booking; },
    update(id, patch) { const b = this.get(id); if (!b) return null; Object.assign(b, patch); save(); return b; }
  };
}
