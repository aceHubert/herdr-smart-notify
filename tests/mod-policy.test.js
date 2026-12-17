import test from 'node:test';
import assert from 'node:assert/strict';
import {Policy, isAway, parsePresence, makePush, validateConfig, ruleEnabled, withRule, pushHistory, pruneHistory, HISTORY_TTL_MS} from '../mod/policy.js';
const cfg={runtime:'mod',min_work_seconds:60,completion_ttl_seconds:300,attention_ttl_seconds:0,events:['blocked','done','error']};
function setup(config=cfg){const p=new Policy(); const observe=(status,t,extra={})=>p.observe([{address:'t7',app:'codex',status,since:t*1000,...extra}],t,config);observe('working',100); return {p,observe};}
test('blocked is deferred at desk and sent away',()=>{const {p,observe}=setup();observe('blocked',110);assert.equal(p.due(110,false,cfg).length,0);assert.equal(p.due(200,true,cfg)[0][1].kind,'blocked');});
test('resolved request cancels',()=>{const {p,observe}=setup();observe('blocked',110);observe('working',120);assert.equal(p.due(200,true,cfg).length,0);});
test('long turn done then viewed becomes idle',()=>{const {p,observe}=setup();observe('done',165);assert.equal(p.due(165,true,cfg)[0][1].duration,65);observe('idle',166);assert.equal(p.due(166,true,cfg).length,0);});
test('short turn stays quiet',()=>{const {p,observe}=setup();observe('done',130);assert.equal(p.due(200,true,cfg).length,0);});
test('working idle completion expires',()=>{const {p,observe}=setup();observe('idle',165);assert.equal(p.due(165,true,cfg).length,1);assert.equal(p.due(466,true,cfg).length,0);});
test('blocked time included in long turn',()=>{const {p,observe}=setup();observe('blocked',120);observe('working',150);observe('done',165);assert.equal(p.due(165,true,cfg)[0][1].duration,65);});
test('initial done is quiet but unresolved blocked is kept',()=>{const p=new Policy();p.observe([{address:'t1',status:'done'},{address:'t2',status:'blocked'}],100,cfg);assert.deepEqual(p.due(100,true,cfg).map(x=>x[0]),['t2']);});
test('dedup while status unchanged',()=>{const {p,observe}=setup();observe('blocked',110);p.pending.delete('t7');observe('blocked',115);assert.equal(p.due(200,true,cfg).length,0);});
test('removed agent cancels',()=>{const {p,observe}=setup();observe('error',110);p.observe([],111,cfg);assert.equal(p.due(200,true,cfg).length,0);});
test('filtered events and retry',()=>{const {p,observe}=setup();observe('error',110);assert.equal(p.due(200,true,{...cfg,events:['blocked']}).length,0);p.pending.get('t7').retry=230;assert.equal(p.due(200,true,cfg).length,0);assert.equal(p.due(230,true,cfg).length,1);});
test('auto presence, overrides, unknown fail closed',()=>{assert.deepEqual(parsePresence('"HIDIdleTime" = 91000000000'),{idle:91,locked:false});assert.equal(isAway('auto',{idle:91,locked:false},90),true);assert.equal(isAway('auto',{idle:0,locked:true},90),true);assert.equal(isAway('auto',{idle:null,locked:false},90),false);assert.equal(isAway('desktop',{idle:1000,locked:true},90),false);assert.equal(isAway('mobile',{idle:0,locked:false},90),true);});
test('push requests contain only intended metadata',()=>{const r=makePush({provider:'bark',device_key:'example-test'},'Title','Agent · t7');assert.equal(r.url,'https://api.day.app/push');assert.deepEqual(JSON.parse(r.options.body),{device_key:'example-test',title:'Title',body:'Agent · t7',group:'Herdr AFK'});const n=makePush({provider:'ntfy',topic:'example-topic',token:'test'},'Title','Body');assert.equal(n.options.headers.Authorization,'Bearer test');assert.throws(()=>makePush({server:'http://example.com',device_key:'test'},'x','y'));});
test('invalid config rejects',()=>{assert.throws(()=>validateConfig({...cfg,runtime:'both'}));assert.throws(()=>validateConfig({...cfg,away_seconds:-1}));assert.throws(()=>validateConfig({...cfg,events:['unknown']}));assert.equal(validateConfig(cfg),cfg);});

test('六个规则默认开启，逐一切换时保留其他设置和原始配置', () => {
  const original = Object.freeze({runtime:'mod', device_key:'fake', extra:{version:1}});
  const keys = ['blocked', 'done', 'error', 'suppress_while_at_desk', 'cancel_resolved', 'notify_when_locked'];
  for (const key of keys) {
    assert.equal(ruleEnabled(original, key), true);
    const off = withRule(original, key, false);
    if (off.events) Object.freeze(off.events);
    for (const other of keys) assert.equal(ruleEnabled(off, other), other !== key);
    const on = withRule(off, key, true);
    assert.equal(ruleEnabled(off, key), false);
    assert.equal(ruleEnabled(on, key), true);
    assert.equal(on.device_key, original.device_key);
    assert.deepEqual(on.extra, original.extra);
    assert.deepEqual(withRule(on, key, true), on);
    assert.equal(validateConfig(on), on);
  }
  assert.deepEqual(withRule({...cfg, events:[]}, 'error', true).events, ['error']);
  assert.throws(() => withRule(cfg, 'runtime', false));
  assert.throws(() => withRule(cfg, 'done', 'false'));
});

test('布尔规则拒绝非布尔配置', () => {
  for (const key of ['suppress_while_at_desk', 'cancel_resolved', 'notify_when_locked', 'notify_remote']) {
    for (const value of [0, 1, 'false', null]) assert.throws(() => validateConfig({...cfg, [key]:value}));
  }
});

test('锁屏即时推送与在桌静默独立生效，检测失败时保持静默', () => {
  const wait = {notify_when_locked:false};
  const atDesk = {suppress_while_at_desk:false};
  assert.equal(isAway('auto', {idle:1, locked:true}, 90, wait), false);
  assert.equal(isAway('auto', {idle:90, locked:true}, 90, wait), true);
  assert.equal(isAway('auto', {idle:0, locked:false}, 90, atDesk), true);
  assert.equal(isAway('auto', {idle:null, locked:false}, 90, atDesk), false);
  assert.equal(isAway('auto', {idle:null, locked:true}, 90, wait), false);
  assert.equal(isAway('auto', {idle:null, locked:true}, 90, atDesk), true);
  assert.equal(isAway('desktop', {idle:1, locked:true}, 90, atDesk), false);
  assert.equal(isAway('mobile', {idle:null, locked:false}, 90, wait), true);
});

test('关闭自动取消后保留通知的重试及过期时间', () => {
  const keep = {...cfg, cancel_resolved:false, attention_ttl_seconds:30};
  const {p, observe} = setup(keep);
  observe('blocked', 110);
  const job = p.pending.get('t7');
  job.retry = 135;
  observe('working', 115);
  observe('working', 120);
  observe('idle', 125);
  assert.deepEqual(p.due(130, true, keep), []);
  assert.equal(p.due(135, true, keep)[0][1], job);
  assert.deepEqual(p.due(141, true, keep), []);
  assert.equal(p.pending.size, 0);
});

test('更新的通知替换旧记录，已读完成仍会取消', () => {
  const keep = {...cfg, cancel_resolved:false};
  const {p, observe} = setup(keep);
  observe('blocked', 110);
  observe('error', 120);
  observe('working', 130);
  assert.equal(p.due(140, true, keep)[0][1].kind, 'error');
  observe('done', 165);
  assert.deepEqual(p.due(165, true, keep).map(([, job]) => job.kind), ['done']);
  observe('idle', 170);
  assert.equal(p.pending.size, 0);
});

test('终端移除或重新开启取消时清理已解决的待发请求', () => {
  const keep = {...cfg, cancel_resolved:false};
  const {p, observe} = setup(keep);
  observe('blocked', 110);
  observe('working', 120);
  assert.equal(p.due(125, true, keep).length, 1);
  assert.deepEqual(p.due(130, true, cfg), []);
  assert.equal(p.pending.size, 0);
  observe('error', 140);
  observe('working', 145);
  p.observe([], 150, keep);
  assert.equal(p.pending.size, 0);
});

const timed = {...cfg, away_seconds:90, min_work_seconds:60, completion_ttl_seconds:30, attention_ttl_seconds:30};

function task(mode, state, seconds = 5) {
  const p = new Policy();
  p.observe([{address:'t1', status:'working'}], 100, timed, mode);
  p.observe([{address:'t1', status:state}], 100 + seconds, timed, mode);
  return p;
}

test('短任务仅在自动模式下受最短时长限制，静默不发送，始终推送忽略在席状态', () => {
  for (const state of ['done', 'idle']) {
    assert.equal(task('auto', state).pending.size, 0);
    assert.equal(task('auto', state, 60).due(160, true, timed, 'auto').length, 1);
    const quiet = task('desktop', state);
    assert.equal(quiet.pending.size, 1);
    assert.deepEqual(quiet.due(105, true, timed, 'desktop'), []);
    const always = task('mobile', state);
    const allowed = isAway('mobile', {idle:0, locked:false}, timed.away_seconds, timed);
    assert.equal(always.due(105, allowed, timed, 'mobile')[0][1].duration, 5);
  }
});

test('静默和始终推送不让排队提醒按时间过期，切回自动后按实际时间复核', () => {
  for (const state of ['done', 'blocked', 'error']) {
    for (const mode of ['desktop', 'mobile']) {
      const p = task(mode, state, 60);
      const job = p.pending.get('t1');
      assert.equal(p.due(191, true, timed, mode).length, mode === 'mobile' ? 1 : 0);
      assert.equal(p.pending.get('t1'), job);
      assert.equal(p.due(191, true, timed, 'mobile').length, 1);
      assert.deepEqual(p.due(191, true, timed, 'auto'), []);
      assert.equal(p.pending.size, 0);
    }
  }
});

test('由静默或始终推送切回自动时，复核已排队任务的时长和开启的事件', () => {
  for (const mode of ['desktop', 'mobile']) {
    const p = task(mode, 'done');
    assert.equal(p.pending.size, 1);
    assert.deepEqual(p.due(106, true, timed, 'auto'), []);
    assert.equal(p.pending.size, 0);
    const long = task(mode, 'done', 60);
    assert.deepEqual(long.due(160, true, {...timed, events:[]}, 'auto'), []);
    assert.equal(long.due(161, true, timed, 'auto').length, 1);
  }
});

test('始终推送保留发送资格、事件过滤、重试、取消和去重规则', () => {
  const p = task('desktop', 'blocked');
  const job = p.pending.get('t1');
  job.retry = 200;
  assert.deepEqual(p.due(199, true, timed, 'mobile'), []);
  assert.deepEqual(p.due(200, false, timed, 'mobile'), []);
  assert.deepEqual(p.due(200, true, {...timed, events:[]}, 'mobile'), []);
  assert.equal(p.due(200, true, timed, 'mobile')[0][1], job);
  p.observe([{address:'t1', status:'blocked'}], 201, timed, 'mobile');
  assert.equal(p.pending.get('t1'), job);
  p.observe([{address:'t1', status:'working'}], 202, timed, 'mobile');
  assert.equal(p.pending.size, 0);
});

test('notify_remote 默认关闭忽略 SSH 远端终端，开启后允许推送并支持热切换', () => {
  assert.equal(ruleEnabled(cfg, 'notify_remote'), false);
  const enabledCfg = withRule(cfg, 'notify_remote', true);
  assert.equal(ruleEnabled(enabledCfg, 'notify_remote'), true);
  assert.equal(validateConfig(enabledCfg), enabledCfg);
  const p = new Policy();
  p.observe([
    {address:'hubertdemacbook-pro/t2k', app:'antigravity', status:'working', since:100000},
    {address:'t1', app:'antigravity', status:'working', since:100000},
  ], 100, cfg);
  p.observe([
    {address:'hubertdemacbook-pro/t2k', app:'antigravity', status:'blocked', since:110000},
    {address:'lejian_test_server/t1w', app:'codex', status:'error', since:110000},
    {address:'t1', app:'antigravity', status:'blocked', since:110000},
  ], 110, cfg);
  assert.deepEqual([...p.records.keys()], ['t1']);
  assert.deepEqual(p.due(200, true, cfg).map(([id]) => id), ['t1']);
  // 开启 notify_remote 后，远端终端进入推送队列；关闭后立即清理。
  p.observe([
    {address:'hubertdemacbook-pro/t2k', app:'antigravity', status:'blocked', since:110000},
    {address:'t1', app:'antigravity', status:'blocked', since:110000},
  ], 210, enabledCfg);
  assert.deepEqual(p.due(210, true, enabledCfg).map(([id]) => id), ['t1', 'hubertdemacbook-pro/t2k']);
  assert.deepEqual(p.due(211, true, cfg).map(([id]) => id), ['t1']);
  assert.equal(p.pending.has('hubertdemacbook-pro/t2k'), false);
});

test('内存推送历史最多保留 24 小时内最近 10 条且忽略原因不重复刷屏', () => {
  const base = 1_700_000_000_000;
  const history = [];
  for (let i = 1; i <= 12; i++) pushHistory(history, {status: 'sent', id: i, at: base + i * 1000});
  assert.equal(history.length, 10);
  assert.deepEqual(history.map(x => x.id), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  // 超过 24 小时的记录自动清理，恰好 24 小时内的保留。
  pruneHistory(history, base + HISTORY_TTL_MS + 10 * 1000);
  assert.deepEqual(history.map(x => x.id), [12, 11, 10]);

  const ignored = [];
  const p = new Policy(item => pushHistory(ignored, item));
  // 远端终端持续停在 blocked 状态，只记录 1 次忽略。
  p.observe([{address: 'hubertdemacbook-pro/t2k', app: 'antigravity', status: 'blocked'}], 100, cfg);
  p.observe([{address: 'hubertdemacbook-pro/t2k', app: 'antigravity', status: 'blocked'}], 103, cfg);
  // 本机短任务完成 -> 忽略（短任务）。
  p.observe([{address: 't1', app: 'codex', status: 'working', since: 100000}], 100, cfg);
  p.observe([{address: 't1', app: 'codex', status: 'done', since: 110000}], 110, cfg);
  // 本机 blocked -> working -> 忽略（已解决）。
  p.observe([{address: 't2', app: 'codex', status: 'blocked'}], 120, cfg);
  p.observe([{address: 't2', app: 'codex', status: 'working'}], 125, cfg);
  // 本机长任务完成 -> 已查看 -> 忽略（已查看）。
  p.observe([{address: 't3', app: 'codex', status: 'working', since: 100000}], 100, cfg);
  p.observe([{address: 't3', app: 'codex', status: 'done', since: 170000}], 170, cfg);
  p.acknowledgeCompletion('t3', 175);
  assert.deepEqual(ignored.map(x => [x.address, x.kind, x.reason]), [
    ['t3', 'done', '已查看'],
    ['t2', 'blocked', '已解决'],
    ['t1', 'done', '短任务'],
    ['hubertdemacbook-pro/t2k', 'blocked', '远程终端'],
  ]);
});
