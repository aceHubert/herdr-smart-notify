import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/herdr-smart-notify.js', import.meta.url));
const source = fileURLToPath(new URL('../mod', import.meta.url));
const config = { runtime: 'mod', device_key: 'fake-key', away_seconds: 90, custom: { unicode: '测试' } };

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'smart-notify-cli-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, '.config/herdr-smart-notify/config.json');
  mkdirSync(join(home, '.config/herdr-smart-notify'), { recursive: true });
  writeFileSync(path, JSON.stringify(config));
  // PATH 只保留 node 所在目录，避免调用本机的 herdr-app。
  const env = { HOME: home, HERDR_APP_HOME: join(home, 'herdr-app'), PATH: join(process.execPath, '..') };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8', timeout: 5000 });
  const read = () => JSON.parse(readFileSync(path, 'utf8'));
  return { home, path, run, read };
}

test('查询运行端', t => {
  const { run } = fixture(t);
  const result = run('runtime');
  assert.deepEqual([result.status, result.stdout.trim()], [0, 'mod']);
});

test('切换运行端保留其他字段并设置 600 权限，不输出凭证', t => {
  const { path, run, read } = fixture(t);
  const result = run('runtime', 'gateway');
  assert.deepEqual([result.status, result.stdout.trim()], [0, 'gateway']);
  assert.deepEqual(read(), { ...config, runtime: 'gateway' });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.doesNotMatch(result.stdout + result.stderr, /fake-key/);
  assert.equal(run('runtime', 'mod').status, 0);
  assert.deepEqual(read(), config);
});

test('无效运行端不修改配置', t => {
  const { run, read } = fixture(t);
  assert.notEqual(run('runtime', 'both').status, 0);
  assert.deepEqual(read(), config);
});

test('JSON 格式错误时保留原文件', t => {
  const { path, run } = fixture(t);
  writeFileSync(path, '{invalid');
  assert.notEqual(run('runtime', 'mod').status, 0);
  assert.equal(readFileSync(path, 'utf8'), '{invalid');
});

test('缺少配置文件时提示且不创建', t => {
  const { path, run } = fixture(t);
  rmSync(path);
  const result = run('runtime', 'gateway');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /未找到配置文件/);
  assert.equal(existsSync(path), false);
});

test('中文帮助和版本号', t => {
  const { run } = fixture(t);
  assert.match(run('--help').stdout, /运行端/);
  assert.match(run('runtime', '--help').stdout, /运行端/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(run('--version').stdout.trim(), pkg.version);
  assert.equal(run('unknown').status, 2);
});

test('运行端未变化时不改写文件', t => {
  const { path, run } = fixture(t);
  const before = statSync(path, { bigint: true }).mtimeNs;
  assert.equal(run('runtime', 'mod').status, 0);
  assert.equal(statSync(path, { bigint: true }).mtimeNs, before);
});

test('install mod 复制插件文件、创建配置，重复安装时拒绝覆盖', t => {
  const { home, path, run } = fixture(t);
  rmSync(path);
  const result = run('install', 'mod');
  assert.equal(result.status, 0, result.stderr);
  const list = dir => readdirSync(dir, { recursive: true }).sort();
  const expected = list(source).filter(name => !['gpui-kit.d.ts', 'jsconfig.json'].includes(name));
  assert.ok(expected.includes('main.js') && expected.includes('mod.json'));
  assert.deepEqual(list(join(home, 'herdr-app/mods/smart-notify')), expected);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).runtime, 'mod');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(run('install', 'mod').status, 1);
});

test('install gateway 保留已有配置，缺少时创建示例配置', t => {
  const { path, run, read } = fixture(t);
  assert.equal(run('install', 'gateway').status, 0);
  assert.deepEqual(read(), config);
  rmSync(path);
  assert.equal(run('install', 'gateway').status, 0);
  assert.equal(read().runtime, 'mod');
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('gateway --mode 写入模式文件，参数冲突时不读取配置', t => {
  const { home, path, run } = fixture(t);
  const result = run('gateway', '--mode', 'mobile');
  assert.deepEqual([result.status, result.stdout.trim()], [0, 'mobile']);
  assert.equal(readFileSync(join(home, '.config/herdr-smart-notify/mode'), 'utf8'), 'mobile\n');
  assert.equal(run('gateway', '--mode', 'bad').status, 2);
  rmSync(path);
  const conflict = run('gateway', '--dry-run', '--test-push');
  assert.equal(conflict.status, 2);
  assert.match(conflict.stderr, /--dry-run/);
  assert.match(conflict.stderr, /--test-push/);
  assert.match(run('gateway', '--help').stdout, /--dry-run/);
});
