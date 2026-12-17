// 网关通知状态机。通知策略参考 Argon-Sky/herdr-afk-notify。
import type { GatewayConfig, Mode } from './config.js';

export type Kind = 'blocked' | 'error' | 'done';

export interface Status {
  state?: string;
  app?: string;
  [key: string]: unknown;
}

// Herdr Core 推送的终端记录，只声明用到的字段。
export interface TerminalRecord {
  address?: unknown;
  state?: string;
  reason?: string;
  created_ms?: unknown;
  status?: Status | unknown;
  status_ms?: unknown;
  [key: string]: unknown;
}

export interface Job {
  kind: Kind;
  at: number;
  duration: number;
  retry: number;
}

export interface Snapshot {
  seq: number;
  terminals: TerminalRecord[];
}

export interface CoreEvent {
  seq: number;
  type?: string;
  terminal?: string;
  data?: unknown;
}

const ATTENTION = new Set(['blocked', 'error']);
const COMPLETE = new Set(['idle', 'done']);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function stateOf(record: TerminalRecord | undefined): string | undefined {
  const status = record?.status;
  return isObject(status) && typeof status.state === 'string' ? status.state : undefined;
}

export const isComplete = (state: string | undefined) => state !== undefined && COMPLETE.has(state);
const isAttention = (state: string | undefined): state is 'blocked' | 'error' =>
  state !== undefined && ATTENTION.has(state);
// SSH 远端终端地址带 <machine>/ 前缀，本机终端为裸 ID。
const isRemote = (address: string) => address.includes('/');

function timestamp(record: TerminalRecord, now: number): number {
  const ms = record.status_ms;
  return typeof ms === 'number' && ms > 0 ? Math.min(now, ms / 1000) : now;
}

export class Policy {
  cancelResolved = true;
  notifyRemote = false;
  readonly records = new Map<string, TerminalRecord>();
  readonly pending = new Map<string, Job>();
  readonly started = new Map<string, number>();
  seq = -1;
  ready = false;

  constructor(public minWork = 300, public completionTtl = 300, public attentionTtl = 43200) {}

  configure(cfg: GatewayConfig): void {
    this.minWork = cfg.min_work_seconds;
    this.completionTtl = cfg.completion_ttl_seconds;
    this.attentionTtl = cfg.attention_ttl_seconds;
    this.cancelResolved = cfg.cancel_resolved ?? true;
    this.notifyRemote = cfg.notify_remote ?? false;
    if (!this.notifyRemote) {
      for (const address of [...this.pending.keys()]) {
        if (isRemote(address)) this.pending.delete(address);
      }
    }
  }

  remove(address: string): void {
    this.records.delete(address);
    this.pending.delete(address);
    this.started.delete(address);
  }

  update(address: string, rec: TerminalRecord, now: number, fresh = false, mode: Mode = 'auto'): void {
    if (rec.state === 'finished' || rec.reason === 'signaled' || rec.reason === 'spawn_pending') {
      this.remove(address);
      return;
    }
    const prev = this.records.get(address);
    let old = stateOf(prev);
    const next = stateOf(rec);
    if (prev && prev.created_ms !== rec.created_ms) {
      this.remove(address);
      old = undefined;
    }
    this.records.set(address, rec);
    if (old === next) return;
    // Core 不报告已读状态，完成态之间切换时保留原通知及其过期时间。
    if (isComplete(old) && isComplete(next)) return;
    const at = timestamp(rec, now);
    // 每个终端仅保留一条通知。关闭自动取消时，新通知仍会替换之前的提醒。
    const pending = this.pending.get(address);
    if (pending && (this.cancelResolved || pending.kind === 'done')) this.pending.delete(address);
    if (next === 'working') {
      if (!this.started.has(address)) this.started.set(address, at);
      return;
    }
    const start = this.started.get(address);
    if (!isAttention(next)) this.started.delete(address);
    if (isRemote(address) && !this.notifyRemote) {
      this.pending.delete(address);
      return;
    }
    if (isAttention(next)) {
      // 启动时恢复未处理的请求，仅在观测到状态变化时生成完成通知。
      this.pending.set(address, { kind: next, at: now, duration: 0, retry: 0 });
    } else if (isComplete(next) && (isAttention(old) || old === 'working') && start !== undefined && !fresh) {
      const duration = Math.max(0, at - start);
      if (mode !== 'auto' || duration >= this.minWork) {
        this.pending.set(address, { kind: 'done', at, duration, retry: 0 });
      }
    }
  }

  snapshot(payload: Snapshot, now: number, mode: Mode = 'auto'): void {
    if (!isObject(payload) || !Array.isArray(payload.terminals) || typeof payload.seq !== 'number') {
      throw new TypeError('快照格式无效');
    }
    const items = new Map<string, TerminalRecord>();
    for (const rec of payload.terminals) {
      if (isObject(rec) && typeof rec.address === 'string') items.set(rec.address, rec);
    }
    for (const address of [...this.records.keys()]) {
      if (!items.has(address)) this.remove(address);
    }
    for (const [address, rec] of items) {
      this.update(address, rec, now, !this.records.has(address), mode);
    }
    this.seq = payload.seq;
    this.ready = true;
  }

  event(ev: CoreEvent, now: number, mode: Mode = 'auto'): void {
    if (!isObject(ev) || typeof ev.seq !== 'number') throw new TypeError('事件格式无效');
    if (ev.seq <= this.seq) return;
    this.seq = ev.seq;
    const { terminal: address, type, data } = ev;
    if (!address) return;
    if ((type === 'created' || type === 'restarted') && isObject(data)) {
      if (type === 'restarted') this.remove(address);
      this.update(address, data, now, !this.records.has(address), mode);
    } else if (type === 'removed' || type === 'finished' || type === 'lost') {
      this.remove(address);
    } else if (type === 'status' && isObject(data)) {
      const current = this.records.get(address);
      if (!current) return;
      const rec: TerminalRecord = { ...current };
      for (const key of ['status', 'status_ms', 'records', 'reported']) {
        if (key in data) rec[key] = data[key];
      }
      if (!('status_ms' in data) && stateOf(rec) !== stateOf(current)) rec.status_ms = Math.trunc(now * 1000);
      this.update(address, rec, now, false, mode);
    }
  }

  // 返回当前可发送的通知，同时移除已失效的通知。
  due(now: number, away: boolean, mode: Mode = 'auto'): Array<[string, Job]> {
    const result: Array<[string, Job]> = [];
    for (const [address, job] of [...this.pending]) {
      if (isRemote(address) && !this.notifyRemote) {
        this.pending.delete(address);
        continue;
      }
      const state = stateOf(this.records.get(address));
      let valid = job.kind === 'done'
        ? isComplete(state)
        : this.records.has(address) && (!this.cancelResolved || state === job.kind);
      // 静默期间不按时间淘汰。切回自动时按原始事件时间和实际任务时长复核。
      if (mode === 'auto') {
        let ttl: number;
        if (job.kind === 'done') {
          valid = valid && job.duration >= this.minWork;
          ttl = this.completionTtl;
        } else {
          ttl = this.attentionTtl;
        }
        if (ttl > 0 && now - job.at > ttl) valid = false;
      }
      if (!valid) this.pending.delete(address);
      else if (this.ready && mode !== 'desktop' && away && now >= job.retry) result.push([address, job]);
    }
    return result;
  }
}
