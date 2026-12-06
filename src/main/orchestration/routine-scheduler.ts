import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { InvokeInput, InvokeOutput } from '../../shared/ipc-contract';
import { AppError } from '../infra/errors';
import { nowIso, required } from '../infra/records';
import { createLogger } from '../infra/logger';
import { nextOccurrence } from './schedule';

type Task = InvokeOutput<'autoTasks.list'>['tasks'][number];
type Row = {
  id: string; bot_id: string | null; title: string; content: string; schedule: string; enabled: number; next_at: string | null; paused: string | null;
  device: string | null; zone: string | null; last_run_at: string | null; space_id: string | null; missed_policy: 'pause' | 'skip' | 'catch_up'; failure_count: number
};
type Started = { id: string; result: Promise<string> };
const select = `SELECT r.*,(SELECT max(planned_at_utc) FROM routine_runs WHERE routine_id=r.id AND run_id IS NOT NULL) last_run_at FROM routines r`;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const task = (r: Row): Task => ({
  id: r.id, title: r.title, content: r.content, schedule: JSON.parse(r.schedule), enabled: !!r.enabled,
  last_run_at: r.last_run_at ?? undefined, next_run_at: r.next_at ?? undefined, personal_bot: r.bot_id ? { agentId: r.bot_id } : undefined,
  space_id: r.space_id, pausedReason: r.paused ?? undefined, missed_policy: r.missed_policy
});

export class RoutineScheduler {
  private timer: NodeJS.Timeout | undefined;
  private closed = false;
  private readonly log = createLogger('routine-scheduler');
  constructor(private readonly db: Database, private readonly device: string, private readonly start: (t: Task, ledger: string) => Started,
    private readonly changed: () => void, private readonly notify?: (title: string, body: string) => void) { }
  private rows() { return this.db.prepare<Row>(select + ' ORDER BY r.id').all(); }
  private row(id: string) { return required(this.db.prepare<Row>(select + ' WHERE r.id=?').get(id), 'Routine'); }
  list() { return this.rows().map(task); }
  botList(id: string) {
    return this.rows().filter(r => r.bot_id === id).map(r => {
      const missed = this.db.prepare<{ plannedAtUtc: string }>("SELECT planned_at_utc plannedAtUtc FROM routine_runs WHERE routine_id=? AND status='missed' ORDER BY planned_at_utc DESC LIMIT 1").get(r.id);
      return {
        routineId: r.id, title: r.title, enabled: !!r.enabled, scheduleType: task(r).schedule.type, lastRunAt: r.last_run_at ?? undefined,
        pausedReason: r.paused ?? undefined, decision: missed
      };
    });
  }
  create(input: InvokeInput<'autoTasks.create'>) {
    const id = input.id ?? randomUUID(), enabled = input.enabled ?? true, next = nextOccurrence(input.schedule, new Date());
    const policy = input.missed_policy ?? 'pause';
    this.db.prepare('INSERT INTO routines (id,bot_id,title,content,schedule,enabled,next_at,device,zone,paused,space_id,missed_policy,failure_count) VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,0)')
      .run(id, input.personal_bot?.agentId ?? null, input.title ?? input.content.slice(0, 100), input.content, JSON.stringify(input.schedule), Number(enabled), enabled ? next : null, this.device, zone(), input.space_id ?? null, policy);
    this.arm();
    return task(this.row(id));
  }
  update(id: string, updates: InvokeInput<'autoTasks.update'>['updates']) {
    const row = this.row(id), previous = task(row);
    const policy = updates.missed_policy ?? previous.missed_policy ?? 'pause';
    const t = { ...previous, ...updates, content: updates.content ?? previous.content, schedule: updates.schedule ?? previous.schedule, enabled: updates.enabled ?? previous.enabled,
      space_id: updates.space_id === undefined ? previous.space_id : updates.space_id, missed_policy: policy };
    const reschedule = updates.schedule !== undefined || updates.enabled !== undefined || row.paused !== null;
    const next = t.enabled ? (reschedule ? nextOccurrence(t.schedule, new Date()) : row.next_at) : null;
    this.db.prepare('UPDATE routines SET bot_id=?,title=?,content=?,schedule=?,enabled=?,next_at=?,device=?,zone=?,paused=NULL,space_id=?,missed_policy=?,failure_count=0 WHERE id=?')
      .run(t.personal_bot?.agentId ?? null, t.title ?? t.content.slice(0, 100), t.content, JSON.stringify(t.schedule), Number(t.enabled), next, this.device, zone(), t.space_id ?? null, t.missed_policy, id);
    this.arm();
    return task(this.row(id));
  }
  remove(id: string) {
    this.db.prepare('DELETE FROM routines WHERE id=?').run(id);
    this.arm();
  }
  boot() {
    this.db.exec(`UPDATE routine_runs AS ledger SET status=run.status FROM runs AS run
      WHERE ledger.run_id=run.id AND ledger.status='running'
        AND run.status IN ('completed','failed','aborted','interrupted')`);
    const initialize = this.db.prepare('UPDATE routines SET device=?,zone=?,next_at=? WHERE id=?');
    this.db.transaction(() => {
      for (const row of this.rows().filter(r => r.device === null && r.zone === null)) {
        initialize.run(this.device, zone(), row.enabled ? nextOccurrence(task(row).schedule, new Date()) : null, row.id);
      }
    })();
    this.reconcile();
  }
  reconcile() {
    if (this.closed) return;
    const now = Date.now(), tz = zone();
    for (const row of this.rows().filter(r => r.enabled && !r.paused && r.next_at)) {
      if (row.device !== this.device || row.zone !== tz) {
        this.db.prepare('UPDATE routines SET paused=? WHERE id=?').run(row.device !== this.device ? 'device_changed' : 'timezone_changed', row.id);
        this.changed();
        continue;
      }
      const late = now - Date.parse(row.next_at!);
      if (late < 0) continue;
      if (late > 60_000) {
        this.db.transaction(() => {
          this.db.prepare("INSERT OR IGNORE INTO routine_runs VALUES (?,?,?,NULL,'missed')").run(randomUUID(), row.id, row.next_at);
          if (row.missed_policy === 'pause') this.db.prepare("UPDATE routines SET paused='missed_trigger' WHERE id=?").run(row.id);
          if (row.missed_policy === 'skip') this.advance(row);
        })();
        if (row.missed_policy === 'catch_up') this.fireDue(row, true);
        this.notify?.(row.missed_policy === 'pause' ? 'Routine paused' : 'Routine trigger missed',
          row.missed_policy === 'pause' ? `${row.title} missed its scheduled trigger` : `${row.title} applied the ${row.missed_policy} missed-trigger policy`);
        this.changed();
        continue;
      }
      this.fireDue(row);
    }
    this.arm();
  }
  private advance(row: Row) {
    const schedule = task(row).schedule, once = ['once', 'one_time'].includes(schedule.type);
    this.db.prepare('UPDATE routines SET next_at=?,enabled=? WHERE id=?').run(once ? null : nextOccurrence(schedule, new Date()), Number(!once), row.id);
  }
  private fireDue(row: Row, catchUp = false) {
    try { this.fire(row, row.next_at!, false, catchUp); }
    catch (err) {
      const code = err instanceof AppError ? err.code : 'E_ROUTINE_START';
      this.db.prepare('UPDATE routines SET paused=? WHERE id=?').run(code, row.id);
      this.log.warn('Routine paused', { routineId: row.id, code });
      this.notify?.('Routine paused', row.title);
      this.changed();
    }
  }
  replay(id: string, at?: string) {
    const row = this.row(id);
    if (row.device !== this.device || row.zone !== zone()) throw new AppError('E_ROUTINE_DRIFT', 'Rebind the routine on this device before replay');
    const due = at ?? required(this.db.prepare<{ planned: string }>("SELECT planned_at_utc planned FROM routine_runs WHERE routine_id=? AND status='missed' ORDER BY planned_at_utc DESC LIMIT 1").get(id), 'Missed trigger').planned;
    this.fire(row, due, true);
    this.arm();
  }
  triggerNow(id: string) {
    const row = this.row(id);
    if (row.device !== this.device || row.zone !== zone()) throw new AppError('E_ROUTINE_DRIFT', 'Rebind the routine on this device before running it');
    this.fire(row, new Date().toISOString(), false);
    this.arm();
  }
  private fire(row: Row, planned: string, replay: boolean, catchUp = false) {
    const started = this.db.transaction(() => {
      const existing = this.db.prepare<{ id: string; status: string }>('SELECT id,status FROM routine_runs WHERE routine_id=? AND planned_at_utc=?').get(row.id, planned);
      if (existing && existing.status !== 'missed') return;
      if (this.db.prepare("SELECT 1 FROM routine_runs WHERE routine_id=? AND status='running'").get(row.id)) {
        if (planned === row.next_at) this.advance(row);
        return;
      }
      if (replay && !existing) throw new AppError('E_ROUTINE_REPLAY', 'No missed trigger at the requested instant');
      const key = existing?.id ?? randomUUID();
      if (!existing) this.db.prepare("INSERT INTO routine_runs VALUES (?,?,?,NULL,'planned')").run(key, row.id, planned);
      const t = task(row), once = ['once', 'one_time'].includes(t.schedule.type);
      const next = once ? null : nextOccurrence(t.schedule, new Date(replay || catchUp ? Date.now() : Date.parse(planned)));
      const run = this.start(t, key);
      this.db.prepare("UPDATE routine_runs SET run_id=?,status='running' WHERE id=?").run(run.id, key);
      this.db.prepare('UPDATE routines SET enabled=?,next_at=?,paused=NULL WHERE id=?').run(Number(!once), next, row.id);
      return { key, run };
    }).immediate();
    if (started) {
      const finish = (status: string) => {
        if (!this.closed) {
          this.db.transaction(() => {
            this.db.prepare('UPDATE routine_runs SET status=? WHERE id=?').run(status, started.key);
            if (status === 'completed') this.db.prepare('UPDATE routines SET failure_count=0 WHERE id=?').run(row.id);
            else {
              const current = this.db.prepare<{ failure_count: number }>('SELECT failure_count FROM routines WHERE id=?').get(row.id);
              if (!current) return;
              this.notify?.('Routine failed', `${row.title} did not complete`);
              const next = current.failure_count + 1;
              this.db.prepare(`UPDATE routines SET failure_count=?,enabled=CASE WHEN ?>=3 THEN 0 ELSE enabled END,
                paused=CASE WHEN ?>=3 THEN coalesce(paused,'failure_limit') ELSE paused END,
                next_at=CASE WHEN ?>=3 THEN NULL ELSE next_at END WHERE id=?`).run(next, next, next, next, row.id);
              if (next >= 3) this.notify?.('Routine paused', `${row.title} failed three consecutive times`);
            }
          })();
          this.changed();
        }
      };
      void started.run.result.then(() => finish('completed'), () => finish('failed'));
      this.changed();
    }
  }
  private arm(retryDelay?: number) {
    clearTimeout(this.timer);
    if (this.closed) return;
    const row = this.db.prepare<{ next: string | null }>('SELECT min(next_at) next FROM routines WHERE enabled=1 AND paused IS NULL').get()!;
    const delay = retryDelay ?? (row.next ? Math.min(60_000, Math.max(1, Date.parse(row.next) - Date.now())) : 60_000);
    this.timer = setTimeout(() => {
      try { this.reconcile(); } catch (err) {
        this.log.error('Routine reconciliation failed', { err, at: nowIso() });
        this.arm(60_000);
      }
    }, delay).unref();
  }
  dispose() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}
