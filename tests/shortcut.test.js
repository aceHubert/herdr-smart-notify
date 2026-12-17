import test from 'node:test';
import assert from 'node:assert/strict';
import { toggleDock } from '../mod/shortcut.js';
import { barkKey, makePush, validateConfig, withHerdrShortcut } from '../mod/policy.js';

test('只给 Bark 添加明确配置的跳转链接，不允许附带终端或设备参数', () => {
  const cfg = {runtime: 'mod', device_key: 'test-key'};
  const body = options => JSON.parse(makePush({...cfg, ...options}, '测试', '内容').options.body);
  assert.equal(body({}).url, undefined);
  const enabled = withHerdrShortcut(cfg, true);
  assert.equal(body(enabled).url, 'shortcuts://run-shortcut?name=Herdr');
  assert.equal(body({...enabled, provider: 'ntfy', topic: 'demo'}).url, undefined);
  assert.deepEqual(withHerdrShortcut(enabled, false), cfg);
  assert.equal(cfg.bark_url, undefined);
  for (const url of ['herdr://', 'herdr://open', 'dev.herdr.herdr://', 'herdrapp://', 'shortcuts://run-shortcut?name=Herdr&input=clipboard']) {
    assert.equal(body({bark_url: url}).url, undefined);
    assert.throws(() => validateConfig({...cfg, bark_url: url}));
  }
  assert.throws(() => validateConfig({...cfg, bark_url: 'herdr://open?terminal=t42'}));
});

const dock = {id: 'notify', content: {mod: 'smart-notify'}};
const panel = (hidden, active) => ({
  id: 'panel', hidden, children: [{id: 'panel-body', type: 'stack', active, children: [dock]}],
});

test('从其他标签页或已隐藏的侧栏切到通知面板，重复操作收起', () => {
  for (const root of [panel(false, 'files'), panel(true, 'notify')]) {
    const calls = [];
    assert.equal(toggleDock(root, (...args) => calls.push(args)), true);
    assert.deepEqual(calls, [
      ['layout.select', {stack: 'panel-body', child: 'notify'}],
      ['layout.show', {id: 'panel'}],
    ]);
  }
  const calls = [];
  assert.equal(toggleDock(panel(false, 'notify'), (...args) => calls.push(args)), true);
  assert.deepEqual(calls, [['layout.hide', {id: 'panel'}]]);
});

test('独立停靠块用自身编号切换，找不到停靠块才打开浮层', () => {
  const calls = [];
  const run = (...args) => calls.push(args);
  assert.equal(toggleDock({children: [dock]}, run), true);
  assert.equal(toggleDock({}, run), false);
  assert.deepEqual(calls, [['layout.toggle', {id: 'notify'}]]);
});

test('Bark 输入接受单独的密钥和当前服务链接，不接受跨域、查询串及占位符', () => {
  assert.equal(barkKey(' key_TEST-123 '), 'key_TEST-123');
  assert.equal(barkKey('https://api.day.app/key_TEST-123/'), 'key_TEST-123');
  assert.equal(barkKey('https://example.com/base/abc', 'https://example.com/base/'), 'abc');
  for (const invalid of ['', 'REPLACE_WITH_BARK_KEY', 'https://api.day.app/', 'https://other.test/abc',
    'http://api.day.app/abc', 'https://api.day.app/abc/title', 'abc?debug', 'foo bar']) {
    assert.throws(() => barkKey(invalid));
  }
});
