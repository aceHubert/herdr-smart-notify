// 纯通知策略，独立于 Herdr、GPUI 和网络。
const attention = s => s === 'blocked' || s === 'error';
const complete = s => s === 'idle' || s === 'done';
const events = ['blocked', 'done', 'error'];
const switchDefaults = {
  suppress_while_at_desk: true,
  cancel_resolved: true,
  notify_when_locked: true,
  notify_remote: false,
};
const switches = Object.keys(switchDefaults);
// 只允许不含终端和设备信息的启动链接，未配置时不改变 Bark 的点击行为。
export const HERDR_SHORTCUT = 'shortcuts://run-shortcut?name=Herdr';

export function withHerdrShortcut(cfg, enabled) {
  if ((cfg.provider ?? 'bark') !== 'bark' || typeof enabled !== 'boolean') {
    throw Error('请先选择 Bark 推送服务');
  }
  const next = {...cfg};
  if (enabled) next.bark_url = HERDR_SHORTCUT;
  else delete next.bark_url;
  return next;
}

// 只从已配置的 Bark 服务地址提取设备密钥，不把粘贴的域名保存成推送目标。
export function barkKey(input, server) {
  const base = (server || 'https://api.day.app').replace(/\/+$/, '') + '/';
  const value = input.trim();
  const key = value.startsWith(base) ? value.slice(base.length).replace(/\/$/, '') : value;
  if (!/^[a-zA-Z0-9_-]{1,256}$/.test(key) || key.startsWith('REPLACE')) {
    throw Error('请填写设备密钥，或粘贴当前 Bark 服务的设备链接');
  }
  return key;
}

export function ruleEnabled(cfg, key) {
  if (events.includes(key)) return (cfg.events ?? events).includes(key);
  if (switches.includes(key)) return cfg[key] ?? switchDefaults[key];
  throw Error('Invalid rule: ' + key);
}

export function withRule(cfg, key, enabled) {
  if (typeof enabled !== 'boolean') throw Error('Invalid rule value');
  if (ruleEnabled(cfg, key) === enabled) return cfg;
  if (switches.includes(key)) return {...cfg, [key]:enabled};
  const current = cfg.events ?? events;
  return {...cfg, events:enabled ? [...current, key] : current.filter(event => event !== key)};
}

function allowsDuration(mode, cfg, duration) {
  return mode !== 'auto' || duration >= (cfg.min_work_seconds ?? 300);
}

export const MAX_HISTORY = 10;
export const HISTORY_TTL_MS = 24 * 60 * 60 * 1000;

export function pruneHistory(list, now = Date.now(), ttlMs = HISTORY_TTL_MS, limit = MAX_HISTORY) {
  let write = 0;
  for (let i = 0; i < list.length && write < limit; i++) {
    const item = list[i];
    if (typeof item?.at === 'number' && now - item.at > ttlMs) continue;
    list[write++] = item;
  }
  list.length = write;
  return list;
}

export function pushHistory(list, entry, limit = MAX_HISTORY, ttlMs = HISTORY_TTL_MS) {
  list.unshift(entry);
  return pruneHistory(list, typeof entry?.at === 'number' ? entry.at : Date.now(), ttlMs, limit);
}

function appName(app) {
  const name = typeof app === 'string' ? app.trim() : '';
  return !name || name === 'Agent' ? '智能体' : name;
}

export class Policy {
  constructor(onIgnore = null) {
    this.records = new Map();
    this.pending = new Map();
    this.ignoredRemote = new Map();
    this.onIgnore = onIgnore;
  }
  _ignore(address, kind, reason, app, now) {
    this.onIgnore?.({address, kind, reason, name: appName(app), at: Math.round(now * 1000)});
  }
  observe(agents, now, cfg, mode = 'auto') {
    const seen = new Set();
    const seenRemote = new Set();
    const allowRemote = ruleEnabled(cfg, 'notify_remote');
    for (const a of agents) {
      if (typeof a.address !== 'string' || !a.address) continue;
      const state = typeof a.status === 'string' ? a.status : a.status?.state;
      if (!state) continue;
      const app = typeof a.app === 'string' ? a.app : 'Agent';
      // 默认忽略 SSH 远端终端（带 <machine>/ 前缀），开启 notify_remote 后纳入推送。
      if (!allowRemote && a.address.includes('/')) {
        seenRemote.add(a.address);
        const prev = this.ignoredRemote.get(a.address);
        this.ignoredRemote.set(a.address, state);
        if (prev !== state) {
          if (attention(state)) this._ignore(a.address, state, '远程终端', app, now);
          else if (prev && (prev === 'working' || attention(prev)) && complete(state)) {
            this._ignore(a.address, 'done', '远程终端', app, now);
          }
        }
        continue;
      }
      seen.add(a.address);
      const old = this.records.get(a.address);
      if (old?.state === state) { old.app = app; continue; }
      // Official AgentInfo.since is epoch milliseconds; fall back to first observation.
      const at = typeof a.since === 'number' && Number.isFinite(a.since) && a.since > 0 ? Math.min(now,a.since/1000) : now;
      const started = state === 'working' ? (old?.started ?? at) : attention(state) ? old?.started : undefined;
      const record = { state, at, app, started };
      this.records.set(a.address, record);
      if (old && complete(old.state) && complete(state)) {
        // In Desktop's agent view, reading Done on any client changes it to Idle.
        if(old.state === 'done' && state === 'idle') this.acknowledgeCompletion(a.address, now);
        continue;
      }
      // 每个终端只保留一条通知。关闭自动取消时保留原有时间和重试进度，
      // 直到同一终端出现新通知，或该请求过期、终端被移除。
      if (attention(state)) {
        this.pending.set(a.address, {kind:state, at:now, retry:0, duration:0});
        if (!ruleEnabled(cfg, state)) this._ignore(a.address, state, '事件已关闭', app, now);
      } else if (complete(state) && old?.started !== undefined && (old.state === 'working' || attention(old.state))) {
        const duration = Math.max(0, at - old.started);
        if (allowsDuration(mode, cfg, duration)) {
          this.pending.set(a.address, {kind:'done', at, retry:0, duration});
          if (!ruleEnabled(cfg, 'done')) this._ignore(a.address, 'done', '事件已关闭', app, now);
        } else {
          this._ignore(a.address, 'done', '短任务', app, now);
        }
      } else if (ruleEnabled(cfg, 'cancel_resolved') || !attention(this.pending.get(a.address)?.kind)) {
        const dropped = this.pending.get(a.address);
        if (dropped) {
          this.pending.delete(a.address);
          this._ignore(a.address, dropped.kind, '已解决', app, now);
        }
      }
    }
    for (const id of this.ignoredRemote.keys()) if (!seenRemote.has(id)) this.ignoredRemote.delete(id);
    for (const id of this.records.keys()) {
      if (!seen.has(id)) {
        const dropped = this.pending.get(id);
        const app = this.records.get(id)?.app;
        this.records.delete(id);
        this.pending.delete(id);
        if (dropped) this._ignore(id, dropped.kind, !allowRemote && id.includes('/') ? '远程终端' : '终端已关闭', app, now);
      }
    }
  }
  acknowledgeCompletion(address, now = Date.now() / 1000) {
    const job = this.pending.get(address);
    if (job?.kind === 'done') {
      this.pending.delete(address);
      this._ignore(address, 'done', '已查看', this.records.get(address)?.app, now);
    }
  }
  due(now, canSend, cfg, mode = 'auto') {
    const out=[];
    const allowRemote = ruleEnabled(cfg, 'notify_remote');
    for (const [id, job] of this.pending) {
      const app = this.records.get(id)?.app;
      if (!allowRemote && id.includes('/')) {
        this.pending.delete(id);
        this._ignore(id, job.kind, '远程终端', app, now);
        continue;
      }
      const state = this.records.get(id)?.state;
      const done = job.kind === 'done';
      // 切回自动时按原始时长和入队时间复核；静默和始终推送不套用时间限制。
      const valid = done ? complete(state) && allowsDuration(mode, cfg, job.duration)
        : state === job.kind || !ruleEnabled(cfg, 'cancel_resolved');
      const ttl = mode !== 'auto' ? 0 : done ? (cfg.completion_ttl_seconds ?? 300) : (cfg.attention_ttl_seconds ?? 43200);
      const expired = ttl > 0 && now - job.at > ttl;
      if (!valid || expired) {
        this.pending.delete(id);
        this._ignore(id, job.kind, expired ? '已过期' : (done && !allowsDuration(mode, cfg, job.duration) ? '短任务' : '已解决'), app, now);
      } else if (mode !== 'desktop' && canSend && now >= job.retry && ruleEnabled(cfg, job.kind)) out.push([id,job]);
    }
    return out;
  }
}
export function isAway(mode, presence, threshold, cfg = {}) {
  if (mode !== 'auto') return mode === 'mobile';
  if (presence.locked && ruleEnabled(cfg, 'notify_when_locked')) return true;
  if (!Number.isFinite(presence.idle) || presence.idle < 0) return false;
  return !ruleEnabled(cfg, 'suppress_while_at_desk') || presence.idle >= threshold;
}
export function parsePresence(text) {
  const idle = text.match(/"HIDIdleTime"\s*=\s*(\d+)/);
  return {idle: idle ? Number(idle[1])/1e9 : null, locked: /"CGSSessionScreenIsLocked"\s*=\s*(?:Yes|true|1)(?=[,}\s]|$)/i.test(text)};
}
export function makePush(cfg, title, body) {
  const provider = cfg.provider ?? 'bark';
  const base = (cfg.server || (provider==='bark'?'https://api.day.app':'https://ntfy.sh')).replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/@?#]+(?:\/[^\s?#]*)?$/i.test(base)) throw Error('HTTPS required');
  const headers={'Content-Type':'application/json'};
  let url, payload;
  if (provider==='bark') {
    if (!cfg.device_key || cfg.device_key.startsWith('REPLACE')) throw Error('请先设置 Bark 设备密钥');
    url=base+'/push'; payload={device_key:cfg.device_key,title,body,group:'Herdr AFK'};
    if (cfg.bark_url === HERDR_SHORTCUT) payload.url = HERDR_SHORTCUT;
  } else if (provider==='ntfy') {
    if (!cfg.topic || cfg.topic.startsWith('REPLACE')) throw Error('Configure ntfy topic');
    url=base+'/'; payload={topic:cfg.topic,title,message:body};
    if (cfg.token) headers.Authorization='Bearer '+cfg.token;
  } else throw Error('Unknown provider');
  return {url, options:{method:'POST',headers,body:JSON.stringify(payload)}, provider};
}

export function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || !['gateway','mod'].includes(cfg.runtime)) throw Error('Invalid runtime');
  if (!['bark','ntfy'].includes(cfg.provider??'bark')) throw Error('Invalid provider');
  if (cfg.bark_url !== undefined && cfg.bark_url !== HERDR_SHORTCUT) throw Error('不支持该 Bark 跳转链接');
  for (const [key,defaultValue,min] of [['away_seconds',90,1],['min_work_seconds',300,0],['completion_ttl_seconds',300,1],['attention_ttl_seconds',43200,0]]) {
    const value=cfg[key]??defaultValue;
    if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>31536000) throw Error('Invalid '+key);
  }
  if(cfg.events!==undefined && (!Array.isArray(cfg.events)||cfg.events.some(e=>!events.includes(e)))) throw Error('Invalid events');
  for (const key of switches) {
    if (cfg[key] !== undefined && typeof cfg[key] !== 'boolean') throw Error('Invalid ' + key);
  }
  return cfg;
}
