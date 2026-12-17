// Herdr 智能通知网关。通过 Herdr Core 的 JSON-RPC 接口订阅终端状态，根据电脑空闲和锁屏状态推送通知。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { which } from '../cli/paths.js';
import { getConfig, isAway, readMode, type GatewayConfig, type Mode } from './config.js';
import { notify } from './notify.js';
import { isComplete, Policy, stateOf, type CoreEvent, type Snapshot, type Status, type TerminalRecord } from './policy.js';
import { presence, type Presence } from './presence.js';

export const log = {
  info: (message: string) => console.log(`${new Date().toISOString()} INFO ${message}`),
  warn: (message: string) => console.error(`${new Date().toISOString()} WARNING ${message}`),
};

// 可替换的外部依赖，便于测试。
export interface Deps {
  getConfig: () => GatewayConfig;
  readMode: () => Mode;
  presence: () => Promise<Presence>;
  notify: (config: GatewayConfig, title: string, body: string) => Promise<void>;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
  monitor: (hc: string, policy: Policy, signal: AbortSignal) => Promise<void>;
  dispatch: (policy: Policy, dryRun: boolean, deps: Deps) => Promise<void>;
}

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

// 逐行读取 hc connect 的输出，超过 45 秒无消息视为断开。
async function subscribe(hc: string, policy: Policy, deps: Deps, signal: AbortSignal): Promise<void> {
  const proc = spawn(hc, ['connect'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise<void>(resolve => proc.once('close', () => resolve()));
  const failed = new Promise<never>((_, reject) => proc.once('error', reject));
  failed.catch(() => {});
  try {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'events.subscribe', params: {} }) + '\n');
    const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    aborted.catch(() => {});
    while (!signal.aborted) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('读取超时'), { name: 'TimeoutError' })), 45000);
      });
      let next: IteratorResult<string>;
      try {
        next = await Promise.race([lines.next(), timeout, failed, aborted]);
      } finally {
        clearTimeout(timer);
      }
      if (next.done) throw Object.assign(new Error('Herdr Core 连接已断开'), { name: 'ConnectionError' });
      const msg = JSON.parse(next.value);
      const now = deps.now();
      if (msg.id === 1) {
        if ('error' in msg) throw new Error('Herdr Core 拒绝了订阅请求');
        policy.snapshot(msg.result as Snapshot, now, deps.readMode());
        log.info(`已订阅 ${policy.records.size} 个终端的状态`);
      } else if (msg.method === 'missed') {
        policy.snapshot(msg.params as Snapshot, now, deps.readMode());
      } else if (msg.method === 'event' && policy.ready) {
        // 仅完成事件的入队依赖模式，避免为每条 Core 消息读文件。
        const ev = msg.params as CoreEvent;
        const data = ev?.data;
        const completed = data !== null && typeof data === 'object' && isComplete(stateOf(data as TerminalRecord));
        policy.event(ev, now, completed ? deps.readMode() : 'auto');
      }
    }
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGTERM');
      const killed = await Promise.race([exited.then(() => true), delay(3000, false)]);
      if (!killed) {
        proc.kill('SIGKILL');
        await exited;
      }
    }
  }
}

export async function monitor(hc: string, policy: Policy, signal: AbortSignal, deps: Deps = defaultDeps): Promise<void> {
  while (!signal.aborted) {
    policy.ready = false;
    try {
      await subscribe(hc, policy, deps, signal);
    } catch (error) {
      if (signal.aborted) break;
      log.warn(`Herdr Core 连接中断（${errorName(error)}），将在 3 秒后重试`);
    } finally {
      policy.ready = false;
    }
    await deps.sleep(3000, signal).catch(() => {});
  }
}

async function currentPresence(deps: Deps): Promise<[Mode, number | null, boolean]> {
  const mode = deps.readMode();
  if (mode !== 'auto') return [mode, null, false];
  const { idle, locked } = await deps.presence();
  // 检测期间用户可能已切换到手动模式。
  return [deps.readMode(), idle, locked];
}

const LABELS = { blocked: '需要处理', error: '发生错误', done: '任务完成' } as const;

// runtime 不再是 gateway 时返回。
export async function dispatch(policy: Policy, dryRun: boolean, deps: Deps = defaultDeps): Promise<void> {
  for (;;) {
    let current: GatewayConfig;
    let mode: Mode;
    let away: boolean;
    try {
      current = deps.getConfig();
      if (current.runtime !== 'gateway') return;
      policy.configure(current);
      const [m, idle, locked] = await currentPresence(deps);
      mode = m;
      away = isAway(mode, idle, locked, current.away_seconds, current);
    } catch {
      await deps.sleep(3000);
      continue;
    }
    for (const [address, job] of policy.due(deps.now(), away, mode)) {
      if (!current.events.includes(job.kind)) continue;
      // 前序请求和在席检测可能耗时，发送前重新核对状态。
      try {
        const [liveMode, idle, locked] = await currentPresence(deps);
        const latest = deps.getConfig();
        if (latest.runtime !== 'gateway') return;
        policy.configure(latest);
        if (!isAway(liveMode, idle, locked, latest.away_seconds, latest)) break;
        if (!policy.ready || policy.pending.get(address) !== job || !latest.events.includes(job.kind)) continue;
        if (!policy.due(deps.now(), true, liveMode).some(([key]) => key === address)) continue;
        const status = policy.records.get(address)?.status as Status | undefined;
        const app = (typeof status?.app === 'string' && status.app) || '智能体';
        const label = LABELS[job.kind];
        if (!dryRun) await deps.notify(latest, `Herdr · ${label}`, `${app} · ${address}`);
        log.info(`${dryRun ? '试运行，未发送' : '已发送'} · ${address} · ${label}`);
        if (policy.pending.get(address) === job) policy.pending.delete(address);
      } catch (error) {
        log.warn(`推送失败（${errorName(error)}），将在 30 秒后重试`);
        job.retry = deps.now() + 30;
      }
    }
    await deps.sleep(3000);
  }
}

export interface RunOptions {
  hc?: string;
  dryRun: boolean;
}

// 插件运行时网关进程保持待机，切回网关时根据新快照重建通知策略。
export async function run(options: RunOptions, deps: Deps = defaultDeps): Promise<never> {
  let parked = false;
  for (;;) {
    let config: Partial<GatewayConfig>;
    try {
      config = deps.getConfig();
    } catch {
      config = {};
    }
    if (config.runtime !== 'gateway') {
      if (!parked) {
        log.info('网关待机中，将 runtime 设为 gateway 即可恢复');
        parked = true;
      }
      await deps.sleep(3000);
      continue;
    }
    const hc = options.hc || config.hc || which('hc');
    if (!hc) {
      log.warn('未找到 hc，请在 config.json 中设置 hc 的绝对路径');
      await deps.sleep(10000);
      continue;
    }
    parked = false;
    const policy = new Policy();
    policy.configure(config as GatewayConfig);
    const controller = new AbortController();
    const task = deps.monitor(hc, policy, controller.signal);
    try {
      await deps.dispatch(policy, options.dryRun, deps);
    } finally {
      controller.abort();
      await task.catch(() => {});
    }
  }
}

export const defaultDeps: Deps = {
  getConfig,
  readMode,
  presence,
  notify,
  sleep: (ms, signal) => delay(ms, undefined, { signal }),
  now: () => Date.now() / 1000,
  monitor: (hc, policy, signal) => monitor(hc, policy, signal),
  dispatch: (policy, dryRun, deps) => dispatch(policy, dryRun, deps),
};
