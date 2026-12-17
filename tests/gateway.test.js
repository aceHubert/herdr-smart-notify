import assert from 'node:assert/strict';
import test from 'node:test';
import { isAway, parseConfig } from '../dist/gateway/config.js';
import { buildRequest } from '../dist/gateway/notify.js';
import { Policy } from '../dist/gateway/policy.js';
import { defaultDeps, dispatch, run } from '../dist/gateway/service.js';

const SHORTCUT = 'shortcuts://run-shortcut?name=Herdr';

// 按顺序返回给定值，模拟 Python 测试中的 side_effect。
const sequence = values => {
  const queue = [...values];
  const fn = () => {
    fn.calls++;
    if (!queue.length) throw new Error('调用次数超出预期');
    return queue.shift();
  };
  fn.calls = 0;
  return fn;
};
const recorder = (impl = async () => {}) => {
  const fn = async (...args) => {
    fn.calls.push(args);
    return impl(...args);
  };
  fn.calls = [];
  return fn;
};
const deps = overrides => ({ ...defaultDeps, sleep: async () => {}, ...overrides });

test('规则开关必须为布尔值', () => {
  for (const field of ['suppress_while_at_desk', 'notify_when_locked', 'cancel_resolved', 'notify_remote']) {
    for (const value of [true, false, 0, 1, 'false', null]) {
      const raw = { runtime: 'gateway', [field]: value };
      if (typeof value === 'boolean') assert.equal(parseConfig(raw)[field], value);
      else assert.throws(() => parseConfig(raw), new RegExp(field));
    }
  }
});

test('配置补齐默认值并校验时长、事件和推送服务', () => {
  const cfg = parseConfig({ runtime: 'gateway' });
  assert.deepEqual([cfg.away_seconds, cfg.min_work_seconds, cfg.completion_ttl_seconds, cfg.attention_ttl_seconds],
    [90, 300, 300, 43200]);
  assert.deepEqual(cfg.events, ['blocked', 'done', 'error']);
  assert.throws(() => parseConfig({ runtime: 'both' }), /runtime/);
  assert.throws(() => parseConfig({ runtime: 'gateway', away_seconds: 0 }), /away_seconds/);
  assert.throws(() => parseConfig({ runtime: 'gateway', away_seconds: true }), /away_seconds/);
  assert.throws(() => parseConfig({ runtime: 'gateway', events: ['done', 'other'] }), /events/);
  assert.throws(() => parseConfig({ runtime: 'gateway', provider: 'pushover' }), /provider/);
  assert.throws(() => parseConfig({ runtime: 'gateway', bark_url: 'herdr://' }), /Bark/);
});

test('手动模式覆盖自动规则', () => {
  const opts = { suppress_while_at_desk: false, notify_when_locked: false };
  assert.equal(isAway('desktop', 150, true, 90, opts), false);
  assert.equal(isAway('mobile', null, false, 90, opts), true);
});

test('自动模式遵循锁屏和空闲检测', () => {
  let opts = { notify_when_locked: false };
  assert.equal(isAway('auto', 5, true, 90, opts), false);
  assert.equal(isAway('auto', 90, true, 90, opts), true);
  assert.equal(isAway('auto', null, true, 90, opts), false);
  assert.equal(isAway('auto', null, true, 90), true);
  opts = { suppress_while_at_desk: false };
  assert.equal(isAway('auto', 0, false, 90, opts), true);
  for (const idle of [null, -1, NaN, Infinity]) assert.equal(isAway('auto', idle, false, 90, opts), false);
  assert.equal(isAway('auto', null, false, 90), false);
  assert.equal(isAway('auto', 90, false, 90), true);
  assert.equal(isAway('auto', 0, true, 90), true);
  assert.equal(isAway('desktop', 1000, true, 90), false);
});

test('Bark 跳转链接仅允许 Herdr 快捷指令', () => {
  for (const link of [undefined, 'herdr://', 'herdr://open', 'dev.herdr.herdr://', 'herdrapp://',
    'herdr://open?terminal=t1', SHORTCUT + '&input=clipboard', SHORTCUT]) {
    const { url, body } = buildRequest({ device_key: 'demo', bark_url: link }, '测试', '内容');
    assert.equal(url, 'https://api.day.app/push');
    assert.equal(body.url, link === SHORTCUT ? SHORTCUT : undefined);
  }
  const ntfy = buildRequest({ provider: 'ntfy', topic: 'demo', token: 'secret', bark_url: SHORTCUT }, '测试', '内容');
  assert.equal(ntfy.url, 'https://ntfy.sh/');
  assert.equal('url' in ntfy.body, false);
  assert.equal(ntfy.headers.Authorization, 'Bearer secret');
});

test('推送地址必须是不含凭证、查询参数或片段的 HTTPS', () => {
  for (const server of ['http://x.test', 'https://u:p@x.test', 'https://x.test?a=1', 'https://x.test#f', 'nope']) {
    assert.throws(() => buildRequest({ device_key: 'demo', server }, 't', 'b'), /HTTPS/);
  }
  assert.throws(() => buildRequest({ device_key: 'REPLACE_WITH_BARK_KEY' }, 't', 'b'), /device_key/);
  assert.throws(() => buildRequest({ provider: 'ntfy' }, 't', 'b'), /topic/);
  assert.equal(buildRequest({ device_key: 'k', server: 'https://bark.test//' }, 't', 'b').url, 'https://bark.test/push');
});

function policyFixture() {
  const p = new Policy(60, 300);
  let n = 0;
  p.snapshot({ seq: 0, terminals: [{ address: 't7', state: 'live', status: { state: 'working' }, status_ms: 100000 }] }, 100);
  const change = (state, t, mode = 'auto') =>
    p.event({ seq: ++n, type: 'status', terminal: 't7', data: { status: { state }, status_ms: t * 1000 } }, t, mode);
  const due = (t, away = true) => p.due(t, away);
  return { p, change, due };
}

test('Policy：离开后发送暂存的待处理提醒', () => {
  const { change, due } = policyFixture();
  change('blocked', 110);
  assert.deepEqual(due(110, false), []);
  assert.equal(due(200)[0][1].kind, 'blocked');
});

test('Policy：已解决的提醒被取消', () => {
  const { change, due } = policyFixture();
  change('blocked', 110);
  change('working', 120);
  assert.deepEqual(due(200), []);
});

test('Policy：保留的待处理提醒沿用原始过期时间', () => {
  const { p, change, due } = policyFixture();
  p.cancelResolved = false;
  p.attentionTtl = 50;
  change('blocked', 110);
  change('working', 120);
  change('working', 125);
  change('idle', 130);
  assert.deepEqual(due(135, false), []);
  assert.equal(due(140)[0][1].kind, 'blocked');
  assert.deepEqual(due(161), []);
});

test('Policy：重新开启自动取消后丢弃已解决的提醒', () => {
  const { p, change, due } = policyFixture();
  p.cancelResolved = false;
  change('error', 110);
  change('working', 120);
  assert.equal(due(130)[0][1].kind, 'error');
  p.cancelResolved = true;
  assert.deepEqual(due(140), []);
});

test('Policy：保留的提醒会被替换或随终端移除', () => {
  const { p, change, due } = policyFixture();
  p.cancelResolved = false;
  change('error', 110);
  change('working', 120);
  change('done', 175);
  assert.equal(due(180)[0][1].kind, 'done');
  change('blocked', 190);
  change('working', 200);
  p.snapshot({ seq: 6, terminals: [] }, 201);
  assert.deepEqual(due(202), []);
});

test('Policy：长任务生成完成提醒并按时过期', () => {
  const { change, due } = policyFixture();
  change('idle', 165);
  assert.equal(due(165)[0][1].duration, 65);
  change('done', 166);
  assert.equal(due(166)[0][1].at, 165);
  assert.deepEqual(due(466), []);
});

test('Policy：短任务不生成完成提醒', () => {
  const { change, due } = policyFixture();
  change('done', 130);
  assert.deepEqual(due(130), []);
});

test('Policy：手动模式忽略最短时长和有效期，但保留重试间隔', () => {
  const { p, change } = policyFixture();
  p.attentionTtl = 1;
  change('done', 101, 'desktop');
  assert.deepEqual(p.due(500, false, 'desktop'), []);
  assert.equal(p.due(501, true, 'mobile')[0][1].duration, 1);
  change('blocked', 502, 'mobile');
  p.pending.get('t7').retry = 510;
  assert.deepEqual(p.due(509, true, 'mobile'), []);
  assert.equal(p.due(510, true, 'mobile')[0][1].kind, 'blocked');
  change('working', 511, 'mobile');
  assert.equal(p.pending.size, 0);
  change('idle', 512, 'mobile');
  assert.equal(p.due(900, true, 'mobile')[0][1].kind, 'done');
});

test('Policy：切回自动时复核过短或过期的手动提醒', () => {
  const { p, change, due } = policyFixture();
  change('done', 101, 'desktop');
  assert.ok(p.pending.size);
  assert.deepEqual(due(102), []);
  assert.equal(p.pending.size, 0);
  change('working', 103, 'desktop');
  change('done', 163, 'desktop');
  assert.ok(due(463).length);
  assert.deepEqual(due(464), []);
  p.attentionTtl = 5;
  change('error', 465, 'desktop');
  assert.deepEqual(p.due(999, false, 'desktop'), []);
  assert.ok(p.pending.size);
  assert.deepEqual(due(1000), []);
  assert.equal(p.pending.size, 0);
});

test('Policy：始终推送模式的快照保留短任务完成，但不补发初始完成', () => {
  const { p } = policyFixture();
  const records = ['t7', 'new'].map(address => ({ address, status: { state: 'done' } }));
  p.snapshot({ seq: 10, terminals: records }, 101, 'mobile');
  assert.deepEqual([...p.pending.keys()], ['t7']);
});

test('Policy：断开期间不发送，重连快照取消旧提醒', () => {
  const { p, change, due } = policyFixture();
  change('error', 120);
  p.ready = false;
  assert.deepEqual(due(200), []);
  p.snapshot({ seq: 0, terminals: [{ address: 't7', state: 'live', status: { state: 'working' }, status_ms: 180000 }] }, 200);
  assert.deepEqual(due(201), []);
});

test('Policy：启动时不补发已有完成状态', () => {
  const p = new Policy();
  p.snapshot({ seq: 1, terminals: [
    { address: 't1', state: 'live', status: { state: 'done' } },
    { address: 't2', state: 'live', status: { state: 'blocked' } },
  ] }, 100);
  assert.deepEqual(p.due(100, true).map(([address]) => address), ['t2']);
});

test('Policy：重复状态、恢复后完成、不限有效期和终端移除', () => {
  let f = policyFixture();
  f.change('blocked', 110);
  f.p.pending.clear();
  f.change('blocked', 115);
  assert.deepEqual(f.due(200), []);

  f = policyFixture();
  f.change('blocked', 120);
  f.change('working', 150);
  f.change('done', 165);
  assert.equal(f.due(165)[0][1].duration, 65);

  f = policyFixture();
  f.p.attentionTtl = 0;
  f.change('blocked', 110);
  assert.equal(f.due(90000)[0][1].kind, 'blocked');

  f = policyFixture();
  f.change('blocked', 110);
  f.p.event({ seq: 2, type: 'removed', terminal: 't7', data: {} }, 120);
  assert.deepEqual(f.due(200), []);
});

test('Policy：notify_remote 默认关闭忽略 SSH 远端终端，开启后允许推送并支持热切换', () => {
  const p = new Policy(60, 300);
  p.snapshot({ seq: 1, terminals: [
    { address: 'hubertdemacbook-pro/t2k', state: 'live', status: { state: 'blocked' }, status_ms: 100000 },
    { address: 't1', state: 'live', status: { state: 'working' }, status_ms: 100000 },
  ] }, 100);
  assert.deepEqual(p.due(100, true), []);
  p.event({ seq: 2, type: 'created', terminal: 'lejian_test_server/t1w', data: { address: 'lejian_test_server/t1w', state: 'live', status: { state: 'error' } } }, 110);
  assert.equal(p.seq, 2);
  assert.deepEqual(p.due(110, true), []);
  // 开启 notify_remote 后，后续远端状态变化正常入队推送。
  p.configure(parseConfig({ runtime: 'gateway', notify_remote: true }));
  p.event({ seq: 3, type: 'status', terminal: 'hubertdemacbook-pro/t2k', data: { status: { state: 'error' } } }, 115);
  p.event({ seq: 4, type: 'status', terminal: 't1', data: { status: { state: 'blocked' } } }, 120);
  assert.deepEqual(p.due(120, true).map(([address]) => address), ['hubertdemacbook-pro/t2k', 't1']);
  // 热切回关闭后，立即移除远端待推送，仅保留本机。
  p.configure(parseConfig({ runtime: 'gateway', notify_remote: false }));
  assert.deepEqual(p.due(121, true).map(([address]) => address), ['t1']);
});

test('dispatch：手动模式跳过在席检测，发送前复查模式', async () => {
  const active = { runtime: 'gateway', min_work_seconds: 300, completion_ttl_seconds: 1,
    attention_ttl_seconds: 1, away_seconds: 90, events: ['done'] };
  for (const [initial, latest, sends] of [['desktop', 'desktop', 0], ['mobile', 'mobile', 1],
    ['mobile', 'desktop', 0], ['mobile', 'auto', 0]]) {
    const p = new Policy();
    const working = { address: 't1', status: { state: 'working' } };
    p.snapshot({ seq: 1, terminals: [working] }, 100);
    p.update('t1', { ...working, status: { state: 'done' } }, 101, false, initial);
    const configs = [...Array(initial === 'desktop' ? 1 : 2).fill(active), { runtime: 'mod' }];
    const sense = recorder(async () => ({ idle: 120, locked: false }));
    const notify = recorder();
    await dispatch(p, false, deps({ getConfig: sequence(configs), presence: sense,
      readMode: sequence([initial, latest, latest]), notify }));
    assert.equal(notify.calls.length, sends, `${initial}→${latest}`);
    assert.equal(sense.calls.length, Number(latest === 'auto'));
    assert.equal(p.pending.size > 0, latest === 'desktop');
  }
});

test('dispatch：中文通知标题，未知 Agent 显示为智能体', async () => {
  const active = { runtime: 'gateway', min_work_seconds: 0, completion_ttl_seconds: 300,
    attention_ttl_seconds: 0, away_seconds: 90, events: ['blocked', 'error', 'done'] };
  for (const [state, label] of [['blocked', '需要处理'], ['error', '发生错误'], ['done', '任务完成']]) {
    const policy = new Policy(0);
    const now = Date.now() / 1000;
    const terminal = { address: 't1', status: { state: 'working' } };
    policy.snapshot({ seq: 1, terminals: [terminal] }, now - 1);
    policy.update('t1', { ...terminal, status: { state } }, now);
    const notify = recorder();
    await dispatch(policy, false, deps({ getConfig: sequence([active, active, { runtime: 'mod' }]),
      presence: async () => ({ idle: 120, locked: false }), readMode: () => 'auto', notify }));
    assert.deepEqual(notify.calls, [[active, `Herdr · ${label}`, '智能体 · t1']]);
  }
});

test('dispatch：推送前复查 runtime，试运行不发送', async () => {
  const active = { runtime: 'gateway', min_work_seconds: 300, completion_ttl_seconds: 300,
    attention_ttl_seconds: 0, away_seconds: 90, events: ['blocked'] };
  for (const [dryRun, latest, expected] of [[true, active, 0], [false, { runtime: 'mod' }, 0], [false, active, 1]]) {
    const policy = new Policy();
    policy.snapshot({ seq: 1, terminals: [{ address: 't1', status: { state: 'blocked', app: 'codex' } }] }, Date.now() / 1000);
    const notify = recorder();
    // 首次读取时允许发送，第二次模拟推送前切换运行端，下一轮退出。
    await dispatch(policy, dryRun, deps({ getConfig: sequence([active, latest, { runtime: 'mod' }]),
      presence: async () => ({ idle: 120, locked: false }), readMode: () => 'auto', notify }));
    assert.equal(notify.calls.length, expected);
    if (expected) assert.deepEqual(notify.calls[0].slice(1), ['Herdr · 需要处理', 'codex · t1']);
    assert.equal(policy.pending.has('t1'), latest.runtime === 'mod');
  }
});

test('dispatch：推送失败 30 秒后重试', async () => {
  const active = { runtime: 'gateway', min_work_seconds: 0, completion_ttl_seconds: 300,
    attention_ttl_seconds: 0, away_seconds: 90, events: ['blocked'] };
  const policy = new Policy();
  policy.snapshot({ seq: 1, terminals: [{ address: 't1', status: { state: 'blocked' } }] }, 1000);
  await dispatch(policy, false, deps({ getConfig: sequence([active, active, { runtime: 'mod' }]),
    presence: async () => ({ idle: 120, locked: false }), readMode: () => 'auto', now: () => 1000,
    notify: async () => { throw new Error('network'); } }));
  assert.equal(policy.pending.get('t1').retry, 1030);
});

test('dispatch：插件模式下不做在席检测', async () => {
  const presence = recorder();
  await dispatch(new Policy(), true, deps({ getConfig: () => ({ runtime: 'mod' }), presence }));
  assert.equal(presence.calls.length, 0);
});

test('run：插件模式待机，切回网关后订阅，再次切换时停止订阅', async () => {
  const active = { runtime: 'gateway', min_work_seconds: 300, completion_ttl_seconds: 300, attention_ttl_seconds: 0 };
  const parked = { runtime: 'mod' };
  let resolveStarted;
  const started = new Promise(resolve => { resolveStarted = resolve; });
  let cancelled = false;
  const monitor = recorder((_hc, _policy, signal) => {
    resolveStarted();
    return new Promise(resolve => signal.addEventListener('abort', () => { cancelled = true; resolve(); }));
  });
  const stop = new Error('stop');
  await assert.rejects(run({ hc: '/fake/hc', dryRun: true }, deps({
    getConfig: sequence([parked, active, parked]),
    monitor,
    dispatch: async () => { await started; },
    sleep: async () => { if (cancelled) throw stop; },
  })), stop);
  assert.equal(monitor.calls.length, 1);
  assert.equal(monitor.calls[0][0], '/fake/hc');
  assert.ok(cancelled);
});
