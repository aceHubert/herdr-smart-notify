import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export const RUNTIMES = ['gateway', 'mod'] as const;
export type Runtime = (typeof RUNTIMES)[number];

type Config = Record<string, unknown> & { runtime: Runtime };

export class ConfigError extends Error {}

export const isRuntime = (value: unknown): value is Runtime => RUNTIMES.includes(value as Runtime);

export function loadConfig(path: string): Config {
  // 不跟随符号链接，避免把凭证写到其他位置；文件不存在时抛出 ENOENT。
  if (lstatSync(path).isSymbolicLink()) throw new ConfigError('配置文件不能是符号链接');
  const config: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (config === null || typeof config !== 'object' || Array.isArray(config) || !isRuntime((config as Config).runtime)) {
    throw new ConfigError('配置无效，请将 runtime 设为 gateway 或 mod');
  }
  return config as Config;
}

// 原子写入：先写同目录临时文件（权限 600），fsync 后替换原文件。
export function writeConfigAtomic(path: string, config: Config): void {
  const temp = join(dirname(path), `.${basename(path)}-${process.pid}-${Date.now()}`);
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeSync(fd, JSON.stringify(config, null, 2) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

// 省略 runtime 时返回当前值；运行端未变化时不改写文件。
export function selectRuntime(path: string, runtime?: string): Runtime {
  if (runtime === undefined) return loadConfig(path).runtime;
  if (!isRuntime(runtime)) throw new ConfigError('运行端必须为 gateway 或 mod');
  const config = loadConfig(path);
  if (config.runtime === runtime) return runtime;
  writeConfigAtomic(path, { ...config, runtime });
  return runtime;
}
