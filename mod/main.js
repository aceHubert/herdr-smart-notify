import { View } from 'gpui-kit';
import { InputState } from 'gpui-base';
import { agents, exec, home, window, checking, readTextFile, writeTextFile, props, layout, run, closeOverlay } from 'herdr';
import { toggleDock } from './shortcut.js';
import { Policy, isAway, parsePresence, makePush, validateConfig, ruleEnabled, withRule, barkKey,
  HERDR_SHORTCUT, withHerdrShortcut, pushHistory, pruneHistory } from './policy.js';
import { panel } from './panel.js';
import { withTiming } from './timings.js';

// 同一个运行环境只允许一份面板负责推送。
let owner = null;
const clock = () => Date.now()/1000;
const configDir = () => home() + '/.config/herdr-smart-notify';
async function config() {
  const text=await readTextFile(configDir()+'/config.json');
  if(text===null) throw Error('缺少配置文件');
  return validateConfig(JSON.parse(text));
}
async function readMode() {
  try {
    const text=await readTextFile(configDir()+'/mode');
    if(text===null) return 'auto';
    const mode=text.trim();
    return ['auto','desktop','mobile'].includes(mode)?mode:'desktop';
  } catch { return 'desktop'; }
}
async function readPresence() {
  try {
    const r=await exec('/bin/sh',['-c','/usr/sbin/ioreg -c IOHIDSystem -d 4; /usr/sbin/ioreg -n Root -d 1'],{timeout:5000});
    return parsePresence(r.stdout);
  } catch { return {idle:null,locked:false}; }
}
async function push(cfg,title,body) {
  const req=makePush(cfg,title,body);
  const r=await fetch(req.url,req.options);
  if (!r.ok) throw Error('推送请求失败');
  if (req.provider==='bark' && (await r.json()).code!==200) throw Error('Bark 拒绝了推送请求');
}

export default class SmartNotify extends View {
  init(_props, cx) {
    this.history = [];
    this.policy = this.makePolicy();
    this.mode = 'auto';
    this.state = 'Loading';
    this.presenceLabel = '正在检测…';
    this.width = 368;
    this.showSettings = false;
    this.working = this.blocked = 0;
    this.busy = this.closed = this.saving = false;
    if (checking()) return;
    const overlay = props()?.overlay;
    if (overlay && toggleDock(layout(), run)) {
      closeOverlay(overlay);
      return;
    }
    cx.timer.every(3000, cx => this.tick(cx));
    this.tick(cx);
  }

  makePolicy() {
    return new Policy(item => this.recordHistory({status: 'ignored', ...item}));
  }

  recordHistory(entry) {
    pushHistory(this.history, entry);
  }

  close() {
    this.closed = true;
    this.keyInput?.release();
    if (owner === this) owner = null;
  }

  get pending() {
    if (!this.cfg || this.cfg.runtime !== 'mod') return '—';
    let count = 0;
    for (const job of this.policy.pending.values()) {
      if (ruleEnabled(this.cfg, job.kind)) count++;
    }
    return count;
  }

  tick(cx) {
    if (this.busy || this.closed || this.saving) return;
    if (owner && owner !== this) {
      this.state = 'Standby';
      this.presenceLabel = '其他面板正在监听';
      cx.notify();
      return;
    }
    owner = this;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        const cfg = await config();
        const mode = await readMode();
        // 静默时仍用实际输入判断已读，始终推送无需查询键鼠状态。
        const presence = mode === 'mobile' ? null : await readPresence();
        // 保存期间开始的旧轮询不能覆盖刚写入的模式或规则。
        if (this.closed || this.saving || this.refresh) return;
        this.cfg = cfg;
        this.mode = mode;
        const all = agents();
        this.working = all.filter(a => a.status === 'working').length;
        this.blocked = all.filter(a => a.status === 'blocked').length;
        const credential = cfg.provider === 'ntfy' ? cfg.topic : cfg.device_key;
        this.configured = typeof credential === 'string' && !!credential.trim() && !credential.startsWith('REPLACE');
        if (cfg.runtime !== 'mod') {
          this.state = 'Standby';
          this.presenceLabel = '已切换到独立网关';
          this.policy = this.makePolicy();
          return;
        }
        this.state = 'Active';
        const threshold = mode === 'auto' ? cfg.away_seconds ?? 90 : undefined;
        const allowed = isAway(mode, presence, threshold, cfg);
        this.presenceLabel = !allowed ? '已静默' : this.configured ? '允许推送' : '待配置推送';
        if (mode === 'auto') {
          const location = presence.locked ? '已锁屏' : presence.idle === null ? '状态未知'
            : presence.idle >= threshold ? '已离开' : '在电脑前';
          this.presenceLabel = location + ' · ' + this.presenceLabel;
        }
        const now = clock();
        this.policy.observe(all, now, cfg, mode);
        const w = window();
        if (!allowed && presence && !presence.locked && presence.idle !== null && presence.idle < 15 && w?.active && w?.visible) {
          for (const a of all) if (a.focused) this.policy.acknowledgeCompletion(a.address, now);
        }
        const due = this.policy.due(now, allowed && this.configured, cfg, mode);
        for (const [id, job] of due) {
          // 在每次发送前重新检查运行端、在席状态和规则，避免排队期间设置改变。
          const liveMode = await readMode();
          const current = liveMode === 'auto' ? await readPresence() : null;
          const latest = await config();
          if (this.closed || owner !== this || this.saving || this.refresh || latest.runtime !== 'mod' ||
              !isAway(liveMode, current, liveMode === 'auto' ? latest.away_seconds ?? 90 : undefined, latest)) break;
          this.policy.observe(agents(), clock(), latest, liveMode);
          if (this.policy.pending.get(id) !== job || !this.policy.due(clock(), true, latest, liveMode).some(([key]) => key === id)) continue;
          const label = {blocked: '需要处理', error: '发生错误', done: '任务完成'}[job.kind];
          const app = this.policy.records.get(id)?.app?.trim();
          const name = !app || app === 'Agent' ? '智能体' : app;
          try {
            await push(latest, 'Herdr · ' + label, name + ' · ' + id);
            this.recordHistory({status: 'sent', kind: job.kind, name, address: id, at: Date.now()});
            if (this.policy.pending.get(id) === job) this.policy.pending.delete(id);
          } catch (err) {
            this.recordHistory({status: 'failed', kind: job.kind, name, address: id,
              reason: err?.message || '推送失败', at: Date.now()});
            job.retry = clock() + 30;
            this.presenceLabel = '推送失败 · 30 秒后重试';
          }
        }
      } catch {
        this.cfg = null;
        this.state = 'Paused';
        this.presenceLabel = '暂不可用 · 已静默';
      } finally {
        this.busy = false;
        pruneHistory(this.history, Date.now());
        if (!this.closed) {
          if (this.refresh) { this.refresh = false; this.tick(cx); }
          cx.notify();
        }
      }
    });
  }

  save(cx, action) {
    if (this.saving || this.closed || !this.cfg) return;
    this.saving = true;
    this.warning = '';
    cx.notify();
    cx.spawn(async cx => {
      try {
        await action();
      } catch {
        this.warning = '保存失败，请检查配置后重试。';
      } finally {
        this.saving = false;
        if (!this.closed) {
          if (this.busy) this.refresh = true;
          else this.tick(cx);
          cx.notify();
        }
      }
    });
  }

  setMode(mode, cx) {
    if (mode === this.mode || !['auto', 'desktop', 'mobile'].includes(mode)) return;
    this.save(cx, async () => {
      const path = configDir() + '/mode';
      await writeTextFile(path, mode + '\n', await readTextFile(path));
      this.mode = mode;
    });
  }

  setRule(key, enabled, cx) {
    this.updateConfig(current => withRule(current, key, enabled), cx);
  }

  setTiming(key, seconds, cx) {
    this.updateConfig(current => withTiming(current, key, seconds), cx);
  }

  selectPage(settings, cx) {
    if (this.closed || settings === this.showSettings) return;
    this.showSettings = settings;
    this.timingHelpKey = null;
    this.ruleHelpKey = null;
    this.showPhoneHelp = false;
    this.testMessage = '';
    this.keyMessage = '';
    if (this.showSettings) {
      // 不回填已保存的密钥。关闭设置时释放草稿及其编辑历史。
      this.keyInput = InputState.new({placeholder: '输入新密钥或粘贴 Bark 设备链接'});
      this.keyInput.set_masked(true);
      this.keyInput.on('submit', (_event, cx) => this.saveKey(cx));
      this.keyInput.on('change', (_event, cx) => { this.keyMessage = ''; cx.notify(); });
    } else {
      this.keyInput.release();
      this.keyInput = null;
    }
    cx.notify();
  }

  saveKey(cx) {
    if (!this.cfg || this.cfg.provider === 'ntfy' || this.saving || !this.keyInput) return;
    const input = this.keyInput;
    const server = this.cfg.server;
    let key;
    try {
      key = barkKey(input.value(), server);
    } catch {
      this.keyMessage = '请检查密钥或 Bark 设备链接';
      cx.notify();
      return;
    }
    this.updateConfig(current => {
      if (current.provider === 'ntfy' || current.server !== server) throw Error('推送服务已变更');
      return {...current, device_key: key};
    }, cx, () => {
      if (this.closed || this.keyInput !== input) return;
      input.set_value('');
      input.blur();
      this.configured = true;
      this.keyMessage = '设备密钥已保存';
      this.testMessage = '';
    });
  }

  setShortcut(enabled, cx) {
    this.testMessage = '';
    this.updateConfig(current => withHerdrShortcut(current, enabled), cx);
  }

  testShortcut(cx) {
    if (this.testing || this.saving || this.closed || !this.configured ||
        this.cfg?.provider === 'ntfy' || this.cfg?.bark_url !== HERDR_SHORTCUT) return;
    this.testing = true;
    this.testMessage = '';
    cx.notify();
    cx.spawn(async cx => {
      try {
        const latest = await config();
        // 只在用户主动测试时发一条固定文案，不读取任务内容，不自动重试。
        if (this.closed || latest.bark_url !== HERDR_SHORTCUT || (latest.provider ?? 'bark') !== 'bark' ||
            latest.server !== this.cfg?.server || latest.device_key !== this.cfg?.device_key) {
          this.testMessage = '配置已变化，请重新测试';
          return;
        }
        await push(latest, 'Smart Notify · 跳转测试', '点按运行 Herdr 快捷指令');
        this.recordHistory({status: 'sent', kind: 'test', name: 'Smart Notify', address: '跳转测试', at: Date.now()});
        this.testMessage = 'Bark 已接受，请在手机上点按通知';
      } catch (err) {
        this.recordHistory({status: 'failed', kind: 'test', name: 'Smart Notify', address: '跳转测试',
          reason: err?.message || '发送失败', at: Date.now()});
        this.testMessage = '发送失败，请检查 Bark 配置和网络';
      } finally {
        this.testing = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  openConfig(cx) {
    cx.spawn(async cx => {
      try {
        const result = await exec('/usr/bin/open', ['-t', configDir() + '/config.json'], {timeout: 5000});
        if (result.code !== 0) throw Error();
        this.warning = '';
      } catch {
        this.warning = '无法打开配置文件，请检查 ~/.config/herdr-smart-notify/config.json';
      }
      if (!this.closed) cx.notify();
    });
  }

  updateConfig(update, cx, saved) {
    this.save(cx, async () => {
      // 基于最新原文做原子替换，其他进程更新配置后拒绝覆盖。
      const path = configDir() + '/config.json';
      const original = await readTextFile(path);
      const current = validateConfig(JSON.parse(original));
      const next = update(current);
      if (next !== current) await writeTextFile(path, JSON.stringify(next, null, 2) + '\n', original);
      this.cfg = next;
      saved?.();
    });
  }

  render() { return panel(this); }
}
