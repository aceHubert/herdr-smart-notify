import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from '../cli/paths.js';

export type Mode = 'auto' | 'mobile' | 'desktop';
export const MODES: readonly Mode[] = ['auto', 'mobile', 'desktop'];
export const HERDR_SHORTCUT = 'shortcuts://run-shortcut?name=Herdr';

export interface GatewayConfig {
  runtime: 'gateway' | 'mod';
  provider?: 'bark' | 'ntfy';
  server?: string;
  device_key?: string;
  topic?: string;
  token?: string;
  bark_url?: string;
  hc?: string;
  away_seconds: number;
  min_work_seconds: number;
  completion_ttl_seconds: number;
  attention_ttl_seconds: number;
  events: Array<'blocked' | 'done' | 'error'>;
  suppress_while_at_desk?: boolean;
  notify_when_locked?: boolean;
  cancel_resolved?: boolean;
  notify_remote?: boolean;
  [key: string]: unknown;
}

const MAX_SECONDS = 31536000;
const DURATIONS: Array<[string, number, number]> = [
  ['away_seconds', 90, 1],
  ['min_work_seconds', 300, 0],
  ['completion_ttl_seconds', 300, 1],
  ['attention_ttl_seconds', 43200, 0],
];
const EVENTS = ['blocked', 'done', 'error'];

// 与 JSON 语义一致：只有缺少字段时才使用默认值，显式 null 视为无效。
const field = (cfg: Record<string, unknown>, name: string, fallback: unknown) => (name in cfg ? cfg[name] : fallback);

// 校验共享配置并补齐默认值，无效时抛出错误（错误信息不含凭证）。
export function parseConfig(raw: unknown): GatewayConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('runtime 必须为 gateway 或 mod');
  const cfg = raw as Record<string, unknown>;
  if (cfg.runtime !== 'gateway' && cfg.runtime !== 'mod') throw new TypeError('runtime 必须为 gateway 或 mod');
  for (const [name, fallback, low] of DURATIONS) {
    const value = field(cfg, name, fallback);
    if (typeof value !== 'number' || !(value >= low && value <= MAX_SECONDS)) {
      throw new RangeError(`${name} 必须是 ${low} 到 ${MAX_SECONDS} 之间的数字`);
    }
    cfg[name] = value;
  }
  const events = field(cfg, 'events', EVENTS);
  if (!Array.isArray(events) || events.some(x => !EVENTS.includes(x))) {
    throw new TypeError('events 必须是仅包含 blocked、done 或 error 的数组');
  }
  cfg.events = events;
  for (const [name, fallback] of [
    ['suppress_while_at_desk', true],
    ['notify_when_locked', true],
    ['cancel_resolved', true],
    ['notify_remote', false],
  ] as const) {
    if (typeof field(cfg, name, fallback) !== 'boolean') throw new TypeError(`${name} 必须为布尔值`);
  }
  if (!['bark', 'ntfy'].includes(field(cfg, 'provider', 'bark') as string)) throw new TypeError('provider 必须为 bark 或 ntfy');
  if ('bark_url' in cfg && cfg.bark_url !== HERDR_SHORTCUT) throw new TypeError('不支持该 Bark 跳转链接');
  return cfg as GatewayConfig;
}

export function getConfig(): GatewayConfig {
  const path = join(configDir(), 'config.json');
  return parseConfig(JSON.parse(readFileSync(path, 'utf8')));
}

// 模式文件不存在时为自动；无法读取或内容无效时保守地静默。
export function readMode(): Mode {
  try {
    const mode = readFileSync(join(configDir(), 'mode'), 'utf8').trim();
    return (MODES as readonly string[]).includes(mode) ? mode as Mode : 'desktop';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'auto' : 'desktop';
  }
}

type AwayOptions = Pick<Partial<GatewayConfig>, 'notify_when_locked' | 'suppress_while_at_desk'>;

export function isAway(mode: Mode, idle: number | null, locked: boolean, threshold: number, cfg: AwayOptions = {}): boolean {
  if (mode !== 'auto') return mode === 'mobile';
  if (locked && (cfg.notify_when_locked ?? true)) return true;
  if (idle === null || !Number.isFinite(idle) || idle < 0) return false;
  return !(cfg.suppress_while_at_desk ?? true) || idle >= threshold;
}
