// Pure notification policy; independent of Herdr, GPUI and networking.
const attention = s => s === 'blocked' || s === 'error';
const complete = s => s === 'idle' || s === 'done';
export class Policy {
  constructor() { this.records = new Map(); this.pending = new Map(); }
  observe(agents, now, cfg) {
    const seen = new Set();
    for (const a of agents) {
      if (typeof a.address !== 'string' || !a.address) continue;
      const state = typeof a.status === 'string' ? a.status : a.status?.state;
      if (!state) continue;
      seen.add(a.address);
      const old = this.records.get(a.address);
      const app = typeof a.app === 'string' ? a.app : 'Agent';
      if (old?.state === state) { old.app = app; continue; }
      // Official AgentInfo.since is epoch milliseconds; fall back to first observation.
      const at = typeof a.since === 'number' && Number.isFinite(a.since) && a.since > 0 ? Math.min(now,a.since/1000) : now;
      const started = state === 'working' ? (old?.started ?? at) : attention(state) ? old?.started : undefined;
      const record = { state, at, app, started };
      this.records.set(a.address, record);
      if (old && complete(old.state) && complete(state)) {
        // In Desktop's agent view, reading Done on any client changes it to Idle.
        if(old.state === 'done' && state === 'idle') this.acknowledgeCompletion(a.address);
        continue;
      }
      this.pending.delete(a.address);
      if (attention(state)) this.pending.set(a.address, {kind:state, at:now, retry:0, duration:0});
      else if (complete(state) && old?.started !== undefined && (old.state === 'working' || attention(old.state)) && at-old.started >= (cfg.min_work_seconds ?? 300)) {
        this.pending.set(a.address, {kind:'done', at, retry:0, duration:at-old.started});
      }
    }
    for (const id of this.records.keys()) if (!seen.has(id)) { this.records.delete(id); this.pending.delete(id); }
  }
  acknowledgeCompletion(address) {
    if (this.pending.get(address)?.kind === 'done') this.pending.delete(address);
  }
  due(now, away, cfg) {
    const out=[];
    for (const [id, job] of this.pending) {
      const state = this.records.get(id)?.state;
      const valid = job.kind === 'done' ? complete(state) : state === job.kind;
      const ttl = job.kind === 'done' ? (cfg.completion_ttl_seconds ?? 300) : (cfg.attention_ttl_seconds ?? 43200);
      if (!valid || (ttl > 0 && now-job.at > ttl)) this.pending.delete(id);
      else if (away && now >= job.retry && (cfg.events??['blocked','done','error']).includes(job.kind)) out.push([id,job]);
    }
    return out;
  }
}
export function isAway(mode, presence, threshold) {
  return mode === 'mobile' || (mode === 'auto' && (presence.locked || (presence.idle !== null && presence.idle >= threshold)));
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
    if (!cfg.device_key || cfg.device_key.startsWith('REPLACE')) throw Error('Configure Bark key');
    url=base+'/push'; payload={device_key:cfg.device_key,title,body,group:'Herdr AFK'};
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
  for (const [key,defaultValue,min] of [['away_seconds',90,1],['min_work_seconds',300,0],['completion_ttl_seconds',300,1],['attention_ttl_seconds',43200,0]]) {
    const value=cfg[key]??defaultValue;
    if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>31536000) throw Error('Invalid '+key);
  }
  if(cfg.events!==undefined && (!Array.isArray(cfg.events)||cfg.events.some(e=>!['blocked','done','error'].includes(e)))) throw Error('Invalid events');
  return cfg;
}
