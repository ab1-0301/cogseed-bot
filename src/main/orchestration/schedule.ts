import { z } from 'zod';
import { AppError } from '../infra/errors';

const hour = z.number().int().min(0).max(23), minute = z.number().int().min(0).max(59);
const calendar = z.discriminatedUnion('type', [
  z.object({ type: z.literal('cron'), cron: z.string().min(1) }),
  z.object({ type: z.literal('interval'), minutes: z.number().positive().max(525600) }),
  z.object({ type: z.literal('once'), at: z.string().datetime({ offset: true }) }),
  z.object({ type: z.literal('one_time'), at: z.string().datetime({ offset: true }) }),
  z.object({ type: z.literal('daily'), hour, minute }),
  z.object({ type: z.literal('weekly'), weekday: z.number().int().min(0).max(6), hour, minute }),
  z.object({ type: z.literal('monthly'), day: z.number().int().min(1).max(31), hour, minute })]);
function field(raw: string, min: number, max: number) {
  const values = new Set<number>();
  for (const term of raw.split(',')) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/([1-9]\d*))?$/.exec(term);
    if (!match) throw new AppError('E_CRON', 'Invalid cron field');
    const start = match[1] === '*' ? min : Number(match[1]);
    const end = match[2] ? Number(match[2]) : match[1] === '*' || match[3] ? max : start;
    if (start < min || end > max || start > end) throw new AppError('E_CRON', 'Cron field out of range');
    for (let i = start; i <= end; i += Number(match[3] ?? 1)) values.add(i);
  }
  return [...values].sort((a, b) => a - b);
}
export function nextOccurrence(spec: { type: string }, after: Date): string | null {
  const s = calendar.parse(spec);
  if (s.type === 'once' || s.type === 'one_time') return new Date(s.at).toISOString();
  if (s.type === 'interval') return new Date(after.getTime() + Math.max(1000, Math.round(s.minutes * 60_000))).toISOString();
  const expression = s.type === 'cron' ? s.cron : `${s.minute} ${s.hour} ${s.type === 'monthly' ? s.day : '*'} * ${s.type === 'weekly' ? s.weekday : '*'}`;
  const tokens = expression.trim().split(/\s+/);
  if (tokens.length !== 5) throw new AppError('E_CRON', 'Expected five cron fields');
  const minutes = field(tokens[0]!, 0, 59), hours = field(tokens[1]!, 0, 23), days = field(tokens[2]!, 1, 31), months = field(tokens[3]!, 1, 12), week = field(tokens[4]!, 0, 7).map(d => d % 7);
  const day = new Date(after);
  day.setHours(0, 0, 0, 0);
  for (let i = 0; i <= 366 * 8; i++, day.setDate(day.getDate() + 1)) {
    const dom = days.includes(day.getDate()), dow = week.includes(day.getDay());
    if (!months.includes(day.getMonth() + 1) || !(tokens[2] === '*' || tokens[4] === '*' ? dom && dow : dom || dow)) continue;
    for (const h of hours) for (const m of minutes) {
      const candidate = new Date(day);
      candidate.setHours(h, m, 0, 0);
      if (candidate.getHours() === h && candidate > after) return candidate.toISOString();
    }
  }
  throw new AppError('E_CRON', 'Cron expression has no possible occurrence');
}
