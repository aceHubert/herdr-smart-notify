import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { validateConfig } from '../mod/policy.js';
import { TIMINGS, formatDuration, withTiming } from '../mod/timings.js';

test('四项时间预设与共享配置和运行时校验保持一致', () => {
  const schema = JSON.parse(readFileSync(new URL('../config.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(TIMINGS.map(t => t.key), [
    'away_seconds', 'min_work_seconds', 'completion_ttl_seconds', 'attention_ttl_seconds',
  ]);
  for (const {key, defaultValue, options} of TIMINGS) {
    const field = schema.properties[key];
    assert.equal(defaultValue, field.default);
    assert.ok(options.includes(defaultValue));
    for (const value of options) {
      assert.ok(value >= field.minimum && value <= field.maximum);
      const next = withTiming({runtime: 'mod'}, key, value);
      assert.equal(next[key], value);
      assert.equal(validateConfig(next), next);
    }
  }
});

test('预设紧凑显示，非整分和自定义秒数不被四舍五入', () => {
  assert.deepEqual([0, 10, 90, 300, 43200, 86400, 62.5, null].map(formatDuration),
    ['不限', '10秒', '90秒', '5分钟', '12小时', '24小时', '62.5秒', '—']);
});

test('说明按当前时长给出场景，明确不限和时间边界', () => {
  const [away, work, done, attention] = TIMINGS;
  assert.match(away.example(90), /90秒/);
  assert.match(work.example(10), /5秒.*不会提醒.*10秒/);
  assert.match(work.example(0), /不限/);
  assert.match(done.example(300), /5分钟.*补发/);
  assert.match(attention.example(0), /不限.*第二天/);
  assert.match(attention.example(3600), /1小时.*不会补发/);
  for (const item of TIMINGS) {
    for (const seconds of item.options) assert.ok(item.example(seconds).includes(formatDuration(seconds)));
  }
});

test('切换时保留密钥、测试用的十秒门槛和其他自定义字段', () => {
  const current = Object.freeze({
    runtime: 'mod', device_key: 'test-key', min_work_seconds: 10, away_seconds: 47,
    attention_ttl_seconds: 0, extra: {label: '保留'},
  });
  const next = withTiming(current, 'completion_ttl_seconds', 600);
  assert.deepEqual(next, {...current, completion_ttl_seconds: 600});
  assert.notEqual(withTiming(current, 'min_work_seconds', 10), current);
  assert.equal(withTiming(current, 'min_work_seconds', 0).min_work_seconds, 0);
});

test('拒绝越权字段、非预设时长和不能设为不限的时间项', () => {
  for (const key of ['__proto__', 'device_key', 'runtime', 'unknown']) {
    assert.throws(() => withTiming({}, key, 60));
  }
  for (const seconds of ['90', null, true, -1, NaN, Infinity, 0, 47]) {
    assert.throws(() => withTiming({}, 'away_seconds', seconds));
  }
  assert.throws(() => withTiming({}, 'completion_ttl_seconds', 0));
});
