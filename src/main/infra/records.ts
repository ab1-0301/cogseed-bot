import { AppError } from './errors';

export function required<T>(row: T | undefined, resource: string): T {
  if (row === undefined) throw new AppError('E_NOT_FOUND', resource + ' not found');
  return row;
}

// Short literal terms have no trigram postings. SQL identifiers come from the caller.
export function textSearch(table: string, columns: string[], query: string) {
  const words = query.trim().split(/\s+/u).filter(Boolean).slice(0, 32);
  if (!words.length) throw new AppError('E_QUERY', 'Search terms are required');
  const long = words.filter(w => Array.from(w).length >= 3);
  const short = words.filter(w => Array.from(w).length < 3);
  const clauses = long.length ? [table + ' MATCH ?'] : [];
  const args = long.length ? [long.map(w => '"' + w.replaceAll('"', '""') + '"').join(' AND ')] : [];
  for (const word of short) {
    clauses.push('(' + columns.map(c => 'instr(lower(' + c + '),lower(?))>0').join(' OR ') + ')');
    args.push(...columns.map(() => word));
  }
  return { where: clauses.join(' AND '), args, order: long.length ? 'rank,' : '', indexed: !!long.length };
}

export const nowIso = () => new Date().toISOString();
