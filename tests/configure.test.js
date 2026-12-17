import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/bin/herdr-smart-notify.js', import.meta.url));
const shortcut = 'cmd-alt-n';
const action = 'mod.open:smart-notify';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'smart-notify-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const keys = join(home, 'keys.json');
  const write = value => writeFileSync(keys, JSON.stringify(value));
  const read = () => readFileSync(keys, 'utf8');
  const run = (...args) => spawnSync(process.execPath, [cli, 'configure', ...args], {
    env: { ...process.env, HOME: home, HERDR_APP_HOME: home }, encoding: 'utf8', timeout: 5000,
  });
  write({ global: { 'cmd-alt-t': 'mod.open:plane-herdr' }, terminal: { 'cmd-v': 'terminal.paste' } });
  return { keys, run, read, write };
}

test('合并快捷键，保留其他按键和分区，重复执行不改写', t => {
  const { keys, run, read } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(read()), {
    global: { 'cmd-alt-t': 'mod.open:plane-herdr', [shortcut]: action },
    terminal: { 'cmd-v': 'terminal.paste' }, 'mod:smart-notify': { [shortcut]: action },
  });
  const before = statSync(keys, { bigint: true }).mtimeNs;
  assert.equal(run().status, 0);
  assert.equal(statSync(keys, { bigint: true }).mtimeNs, before);
});

test('keys.json 不存在时新建', t => {
  const { keys, run, read } = fixture(t);
  rmSync(keys);
  assert.equal(run().status, 0);
  assert.equal(JSON.parse(read()).global[shortcut], action);
});

test('快捷键冲突时拒绝写入', t => {
  const { run, read, write } = fixture(t);
  write({ 'mod:smart-notify': { [shortcut]: 'app.help' } });
  const before = read();
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /快捷键冲突/);
  assert.equal(read(), before);
});

test('不再接受 --t3 参数', t => {
  const { run, read } = fixture(t);
  const before = read();
  assert.equal(run('--t3').status, 2);
  assert.equal(read(), before);
});
