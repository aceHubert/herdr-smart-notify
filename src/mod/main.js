import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { agents, exec, home, theme, window, checking, readTextFile } from 'herdr';
import { Policy, isAway, parsePresence, makePush, validateConfig } from './policy.js';

// Prevent multiple copies of this module in the same JS module instance from sending.
// Install only one docked copy; separate app processes are not coordinated here.
let owner = null;
const clock = () => Date.now()/1000;
const configDir = () => home() + '/.config/herdr-smart-notify';
async function config() {
  const text=await readTextFile(configDir()+'/config.json');
  if(text===null) throw Error('Configuration missing');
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
  if (!r.ok) throw Error('Push HTTP failure');
  if (req.provider==='bark' && (await r.json()).code!==200) throw Error('Bark rejected push');
}
export default class SmartNotify extends View {
  init(_props,cx) {
    this.policy=new Policy(); this.mode='auto'; this.status='Checking configuration'; this.busy=false; this.closed=false; this.count=0; this.away=false;
    if (checking()) return;
    cx.timer.every(3000,(cx)=>this.tick(cx));
    this.tick(cx);
  }
  close() { this.closed=true; if(owner===this) owner=null; }
  tick(cx) {
    if(this.busy || this.closed) return;
    if(owner && owner!==this) { this.status='Another mod copy is active'; cx.notify(); return; }
    owner=this; this.busy=true;
    cx.spawn(async (cx)=>{
      try {
        const cfg=await config();
        if(this.closed) return;
        if(cfg.runtime!=='mod') { this.status='Disabled: runtime is not mod'; this.policy=new Policy(); return; }
        this.mode=await readMode();
        const presence=await readPresence();
        if(this.closed) return;
        const now=clock(), all=agents();
        this.count=all.length; this.policy.observe(all,now,cfg);
        this.away=isAway(this.mode,presence,cfg.away_seconds??90);
        const w=window();
        // Only acknowledge a completion when the corresponding desktop agent is focused
        // and this window is active, visible, and physical input is recent.
        if (!this.away && !presence.locked && presence.idle!==null && presence.idle<15 && w?.active && w?.visible) {
          for(const a of all) if(a.focused===true) this.policy.acknowledgeCompletion(a.address);
        }
        this.status=this.away?'Away · push enabled':presence.idle===null&&this.mode==='auto'?'Presence unknown · muted':'At desk · muted';
        for(const [id,job] of this.policy.due(now,this.away,cfg)) {
          if(this.closed || owner!==this) break;
          // Refresh live state and configuration immediately before each send.
          const latest=await config();
          if(this.closed || latest.runtime!=='mod') break;
          const mode=await readMode(); const p=await readPresence();
          if(this.closed || !isAway(mode,p,latest.away_seconds??90)) break;
          this.policy.observe(agents(),clock(),latest);
          if(this.policy.pending.get(id)!==job || !this.policy.due(clock(),true,latest).some(([key])=>key===id)) continue;
          const label={blocked:'Needs you',error:'Error',done:'Done'}[job.kind];
          try {
            await push(latest,'Herdr · '+label,(this.policy.records.get(id)?.app??'Agent')+' · '+id);
            if(this.policy.pending.get(id)===job) this.policy.pending.delete(id);
          } catch { job.retry=clock()+30; this.status='Push failed · retry scheduled'; }
        }
      } catch { this.status='Configuration or Herdr API unavailable · muted'; }
      finally { this.busy=false; if(!this.closed) cx.notify(); }
    });
  }
  setMode(mode,cx) {
    if(!['auto','desktop','mobile'].includes(mode)) return;
    cx.spawn(async(cx)=>{
      try {
        // Fixed command; arguments passed separately, no user-supplied shell interpolation.
        const result=await exec('/bin/sh',['-c','umask 077; printf "%s\\n" "$1" > "$2/mode"','sh',mode,configDir()],{timeout:2000});
        if(typeof result.code==='number' && result.code!==0) throw Error('Mode write failed');
        this.mode=mode; this.tick(cx);
      } catch { this.status='Cannot write mode'; }
      cx.notify();
    });
  }
  render(cx) {
    const t=theme();
    return v_flex().size_full().bg(t.surface).p(8).gap(4).text_size(12)
      .child(div().text_color(t.foreground).child('Smart Notify · '+this.status))
      .child(h_flex().gap(5).children(['auto','desktop','mobile'].map(mode=>
        div().id('mode-'+mode).p(4).bg(this.mode===mode?t.selected:t.raised)
          .text_color(t.foreground).on_click((_event,cx)=>this.setMode(mode,cx)).child(mode))))
      .child(div().text_color(t.muted).child(`${this.count} agents · ${this.policy?.pending.size??0} pending`));
  }
}
