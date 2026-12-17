import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { Log } from './install.js';
import { binPath, configDir, configFile, which } from './paths.js';
import { loadConfig } from './runtime.js';

const LABEL = 'dev.herdr.smart-notify.gateway';
const plistPath = () => join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const domain = () => `gui/${userInfo().uid}`;

type PlistValue = string | number | boolean | string[];

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function plist(entries: Record<string, PlistValue>): string {
  const body = Object.entries(entries).map(([key, value]) => {
    let xml: string;
    if (Array.isArray(value)) xml = `<array>${value.map(v => `<string>${escape(v)}</string>`).join('')}</array>`;
    else if (typeof value === 'boolean') xml = `<${value}/>`;
    else if (typeof value === 'number') xml = `<integer>${value}</integer>`;
    else xml = `<string>${escape(value)}</string>`;
    return `  <key>${escape(key)}</key>\n  ${xml}`;
  }).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    `<plist version="1.0">\n<dict>\n${body}\n</dict>\n</plist>\n`;
}

export function enableAutostart(log: Log): void {
  if (platform() !== 'darwin') throw new Error('仅支持 macOS。');
  // npx 缓存目录可能被清理，launchd 需要稳定的安装路径。
  if (binPath.includes('/_npx/')) throw new Error('请先用 npm install -g herdr-smart-notify 全局安装，再启用自动启动。');
  const hc = which('hc');
  if (!hc) throw new Error('PATH 中未找到 hc，请先安装 Herdr Core 或将其加入 PATH。');
  // 校验 runtime 字段，配置无效时不注册自动启动。
  loadConfig(configFile());
  const path = plistPath();
  if (existsSync(path)) throw new Error(`自动启动配置 ${path} 已存在。`);
  mkdirSync(dirname(path), { recursive: true });
  const logFile = join(configDir(), 'gateway.log');
  writeFileSync(path, plist({
    Label: LABEL,
    ProgramArguments: [process.execPath, binPath, 'gateway', '--hc', hc],
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: 15,
    StandardOutPath: logFile,
    StandardErrorPath: logFile,
  }), { flag: 'wx' });
  const result = spawnSync('launchctl', ['bootstrap', domain(), path], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error('launchctl bootstrap 失败。');
  log(`已为 ${LABEL} 启用自动启动，日志保存在 ${logFile}。`);
}

export function disableAutostart(log: Log): void {
  const path = plistPath();
  if (existsSync(path)) {
    spawnSync('launchctl', ['bootout', domain(), path], { stdio: 'inherit' });
    rmSync(path);
  }
  // 停用自动启动后保留配置和凭证。
  log(`已停用 ${LABEL} 自动启动，配置文件保留不变。`);
}
