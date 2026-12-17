import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { herdrAppHome, modSource } from './paths.js';

type Json = Record<string, unknown>;

const bindings = join(modSource, 'keys.json');
const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';

function mergeKeys(source: string): string {
  const current: unknown = JSON.parse(source);
  if (!isObject(current)) throw Error('keys.json 必须是配置对象');
  for (const [section, entries] of Object.entries(JSON.parse(readFileSync(bindings, 'utf8')) as Record<string, Record<string, string>>)) {
    if (!Object.hasOwn(current, section)) current[section] = {};
    const target = current[section];
    if (!isObject(target)) throw Error('快捷键分区无效：' + section);
    for (const [key, action] of Object.entries(entries)) {
      if (Object.hasOwn(target, key) && target[key] !== action) {
        throw Error('快捷键冲突，请先调整 ' + section + ' 中的 ' + key);
      }
      target[key] = action;
    }
  }
  return json(current);
}


// 把通知快捷键合并到 Herdr 的 keys.json，有冲突时不写入；内容不变时不改写文件。
export function configure(): string {
  const path = join(herdrAppHome(), 'keys.json');
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw Error('仅支持普通文件：' + path);
  const original = info ? readFileSync(path, 'utf8') : '{}';
  const updated = mergeKeys(original);
  if (updated !== original) {
    const temp = path + '.smart-notify-' + process.pid;
    writeFileSync(temp, updated, { flag: 'wx', mode: info?.mode ?? 0o600 });
    renameSync(temp, path);
  }
  return '已配置通知快捷键。';
}
