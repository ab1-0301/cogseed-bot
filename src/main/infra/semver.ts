import { AppError } from './errors';

function parse(version: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\w.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(version);
  const valid = (s: string) => s.split('.').every(v => /^[0-9A-Za-z-]+$/.test(v));
  if (!match || (match[4] && (!valid(match[4]) || match[4].split('.').some(s => /^0\d+$/.test(s)))) || (match[5] && !valid(match[5])))
    throw new AppError('E_VERSION', 'Invalid semantic version');
  return { core: match.slice(1, 4).map(BigInt), pre: match[4]?.split('.') };
}
const compare = <T extends string | bigint>(a: T, b: T) => a === b ? 0 : a > b ? 1 : -1;
export function compareVersions(first: string, second: string) {
  const a = parse(first), b = parse(second);
  for (let i = 0; i < 3; i++) {
    const diff = compare(a.core[i]!, b.core[i]!);
    if (diff) return diff;
  }
  if (!a.pre || !b.pre) return a.pre ? -1 : b.pre ? 1 : 0;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i]!, y = b.pre[i]!;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    return nx && ny ? compare(BigInt(x), BigInt(y)) : nx ? -1 : ny ? 1 : compare(x, y);
  }
  return Math.sign(a.pre.length - b.pre.length);
}
