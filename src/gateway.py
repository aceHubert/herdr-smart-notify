#!/usr/bin/env python3
"""Independent adaptation of the AFK notification policy in Argon-Sky/herdr-afk-notify.
Uses the public herdr-core JSON-RPC protocol, not TUI hooks. Python 3.9+.
"""
import argparse
import fcntl
import asyncio
import json
import logging
import re
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

HOME = Path.home() / '.config/herdr-smart-notify'
LOG = logging.getLogger('afk')
ATTENTION = {'blocked', 'error'}
COMPLETE = {'idle', 'done'}


def state_of(record):
    s = record.get('status')
    return s.get('state') if isinstance(s, dict) else None


def timestamp(record, now):
    ms = record.get('status_ms')
    return min(now, ms / 1000) if isinstance(ms, (int, float)) and ms > 0 else now


class Policy:
    def __init__(self, min_work=300, completion_ttl=300, attention_ttl=43200):
        self.min_work = min_work
        self.completion_ttl = completion_ttl
        self.attention_ttl = attention_ttl
        self.records = {}
        self.pending = {}
        self.started = {}
        self.seq = -1
        self.ready = False

    def remove(self, address):
        self.records.pop(address, None)
        self.pending.pop(address, None)
        self.started.pop(address, None)

    def update(self, address, rec, now, fresh=False):
        if rec.get('state') == 'finished' or rec.get('reason') in {'signaled', 'spawn_pending'}:
            self.remove(address)
            return
        prev = self.records.get(address, {})
        old, new = state_of(prev), state_of(rec)
        if prev and prev.get('created_ms') != rec.get('created_ms'):
            self.remove(address)
            old = None
        self.records[address] = rec
        if old == new:
            return
        at = timestamp(rec, now)
        if new == 'working':
            self.started.setdefault(address, at)
            self.pending.pop(address, None)
            return
        start = self.started.get(address)
        if new not in ATTENTION:
            self.started.pop(address, None)
        if old in COMPLETE and new in COMPLETE:
            # Desktop attention is not observable from the Core feed. Preserve
            # the original completion until the short TTL expires.
            return
        self.pending.pop(address, None)
        if new in ATTENTION:
            # On startup recover outstanding requests, but do not invent completions.
            self.pending[address] = dict(kind=new, at=now, duration=0, retry=0)
        elif new in COMPLETE and old in (ATTENTION | {'working'}) and start is not None and not fresh:
            duration = max(0, at - start)
            if duration >= self.min_work:
                self.pending[address] = dict(kind='done', at=at, duration=duration, retry=0)

    def snapshot(self, payload, now):
        items = {r['address']: r for r in payload['terminals'] if isinstance(r.get('address'), str)}
        for address in list(self.records):
            if address not in items:
                self.remove(address)
        for address, rec in items.items():
            self.update(address, rec, now, fresh=address not in self.records)
        self.seq = payload['seq']
        self.ready = True

    def event(self, ev, now):
        if ev['seq'] <= self.seq:
            return
        self.seq = ev['seq']
        address, typ, data = ev.get('terminal'), ev.get('type'), ev.get('data')
        if not address:
            return
        if typ in {'created', 'restarted'} and isinstance(data, dict):
            if typ == 'restarted':
                self.remove(address)
            self.update(address, data, now, fresh=address not in self.records)
        elif typ in {'removed', 'finished', 'lost'}:
            self.remove(address)
        elif typ == 'status' and address in self.records and isinstance(data, dict):
            rec = dict(self.records[address])
            rec.update({k: data[k] for k in ('status', 'status_ms', 'records', 'reported') if k in data})
            if 'status_ms' not in data and state_of(rec) != state_of(self.records[address]):
                rec['status_ms'] = int(now * 1000)
            self.update(address, rec, now)

    def due(self, now, away):
        for address, job in list(self.pending.items()):
            state = state_of(self.records.get(address, {}))
            valid = state in COMPLETE if job['kind'] == 'done' else state == job['kind']
            ttl = self.completion_ttl if job['kind'] == 'done' else self.attention_ttl
            # 0 attention TTL means keep unresolved requests indefinitely.
            if not valid or (ttl > 0 and now - job['at'] > ttl):
                self.pending.pop(address, None)
            elif self.ready and away and now >= job['retry']:
                yield address, job


def presence():
    """Fail closed when HID state cannot be read; lock detection is best effort."""
    def read(args):
        return subprocess.check_output(['/usr/sbin/ioreg', *args], text=True, timeout=4)
    try:
        raw = read(['-c', 'IOHIDSystem', '-d', '4'])
        m = re.search(r'"HIDIdleTime"\s*=\s*(\d+)', raw)
        idle = int(m.group(1)) / 1e9 if m else None
    except (OSError, subprocess.SubprocessError):
        idle = None
    try:
        raw = read(['-n', 'Root', '-d', '1'])
        locked = bool(re.search(r'"CGSSessionScreenIsLocked"\s*=\s*(?:Yes|true|1)(?=[,}\s]|$)', raw, re.I))
    except (OSError, subprocess.SubprocessError):
        locked = False
    return idle, locked


def get_config():
    path = HOME / 'config.json'
    if not path.exists():
        raise FileNotFoundError(f'Create {path} using config.example.json first.')
    cfg = json.loads(path.read_text())
    if not isinstance(cfg, dict) or cfg.get('runtime') not in {'gateway','mod'}:
        raise ValueError('runtime must be gateway or mod')
    for name, default, low in (('away_seconds',90,1),('min_work_seconds',300,0),
            ('completion_ttl_seconds',300,1),('attention_ttl_seconds',43200,0)):
        val = cfg.get(name, default)
        if isinstance(val, bool) or not isinstance(val,(int,float)) or not low <= val <= 31536000:
            raise ValueError(f'Invalid {name}')
        cfg[name] = val
    events = cfg.get('events', ['blocked','done','error'])
    if not isinstance(events,list) or any(x not in ('blocked','done','error') for x in events):
        raise ValueError('Invalid events')
    cfg['events'] = events
    if cfg.get('provider','bark') not in ('bark','ntfy'):
        raise ValueError('Invalid provider')
    return cfg


def read_mode():
    try:
        mode = (HOME / 'mode').read_text().strip()
    except FileNotFoundError:
        return 'auto'
    except OSError:
        return 'desktop'
    return mode if mode in ('auto','mobile','desktop') else 'desktop'


def is_away(mode, idle, locked, threshold):
    return mode == 'mobile' or (mode == 'auto' and (locked or (idle is not None and idle >= threshold)))


def notify(config, title, body):
    provider = config.get('provider', 'bark')
    base = config.get('server') or ('https://api.day.app' if provider == 'bark' else 'https://ntfy.sh')
    endpoint = urlsplit(base)
    if endpoint.scheme != 'https' or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment:
        raise ValueError('Push server must use HTTPS')
    if provider == 'bark':
        key = config.get('device_key', '')
        if not key or key.startswith('REPLACE'):
            raise ValueError('Set device_key first')
        url = base.rstrip('/') + '/push'
        payload = dict(device_key=key, title=title, body=body, group='Herdr AFK')
    elif provider == 'ntfy':
        topic = config.get('topic', '')
        if not topic or topic.startswith('REPLACE'):
            raise ValueError('Set topic first')
        url = base.rstrip('/') + '/'
        payload = dict(topic=topic, title=title, message=body)
    else:
        raise ValueError('Unknown push provider')
    headers = {'Content-Type': 'application/json'}
    if provider == 'ntfy' and config.get('token'):
        headers['Authorization'] = 'Bearer ' + config['token']
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers=headers, method='POST')
    with urllib.request.urlopen(req, timeout=8) as response:
        if provider == 'bark' and json.loads(response.read()).get('code') != 200:
            raise RuntimeError('Bark rejected notification')


async def monitor(hc, p):
    while True:
        p.ready = False
        proc = None
        try:
            proc = await asyncio.create_subprocess_exec(hc, 'connect', stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, limit=16*1024*1024)
            request = {'jsonrpc':'2.0','id':1,'method':'events.subscribe','params':{}}
            proc.stdin.write((json.dumps(request)+'\n').encode())
            await proc.stdin.drain()
            while True:
                line = await asyncio.wait_for(proc.stdout.readline(), timeout=45)
                if not line:
                    raise ConnectionError('Core disconnected')
                msg = json.loads(line)
                now = time.time()
                if msg.get('id') == 1:
                    if 'error' in msg:
                        raise RuntimeError('Core subscription refused')
                    p.snapshot(msg['result'], now)
                    LOG.info('Subscribed: %d terminals', len(p.records))
                elif msg.get('method') == 'missed':
                    p.snapshot(msg['params'], now)
                elif msg.get('method') == 'event' and p.ready:
                    p.event(msg['params'], now)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError, asyncio.TimeoutError) as e:
            LOG.warning('Core connection interrupted (%s); retrying', type(e).__name__)
        finally:
            p.ready = False
            if proc and proc.returncode is None:
                try:
                    proc.terminate()
                except ProcessLookupError:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=3)
                except asyncio.TimeoutError:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    await proc.wait()
        await asyncio.sleep(3)


async def dispatch(p, dry_run):
    while True:
        # Keep thresholds live; changes to min_work affect subsequent transitions.
        try:
            current = get_config()
            if current['runtime'] != 'gateway':
                return
            p.min_work = current['min_work_seconds']
            p.completion_ttl = current['completion_ttl_seconds']
            p.attention_ttl = current['attention_ttl_seconds']
            idle, locked = await asyncio.to_thread(presence)
            away = current['runtime'] == 'gateway' and is_away(read_mode(), idle, locked, current['away_seconds'])
        except (OSError, ValueError, TypeError):
            away = False
            current = {}
        for addr, job in list(p.due(time.time(), away)):
            if job['kind'] not in current.get('events', []):
                continue
            # Revalidate after any earlier request or asynchronous presence check.
            try:
                idle, locked = await asyncio.to_thread(presence)
                latest = get_config()
                if latest['runtime'] != 'gateway':
                    return
                if not is_away(read_mode(), idle, locked, latest['away_seconds']):
                    break
                if not p.ready or p.pending.get(addr) is not job or job['kind'] not in latest['events']:
                    continue
                if not any(k == addr for k, _ in p.due(time.time(), True)):
                    continue
                app = (p.records[addr].get('status') or {}).get('app') or 'Agent'
                label = {'blocked':'Needs you', 'error':'Error', 'done':'Done'}[job['kind']]
                title = f'Herdr · {label}'
                body = f'{app} · {addr}'
                if not dry_run:
                    await asyncio.to_thread(notify, latest, title, body)
                LOG.info('%s %s %s', 'Would send' if dry_run else 'Sent', addr, job['kind'])
                if p.pending.get(addr) is job:
                    p.pending.pop(addr, None)
            except Exception as e:
                LOG.warning('Push failed (%s); retry in 30s', type(e).__name__)
                job['retry'] = time.time()+30
        await asyncio.sleep(3)


async def run(args):
    # Keep the process/LaunchAgent alive, but disconnect from Core in mod mode.
    # Recreate policy from a fresh snapshot when gateway mode is selected again.
    parked = False
    while True:
        try:
            config = get_config()
        except (OSError, ValueError, TypeError):
            config = {}
        if config.get('runtime') != 'gateway':
            if not parked:
                LOG.info('Gateway standby; select runtime gateway to resume')
                parked = True
            await asyncio.sleep(3)
            continue
        hc = args.hc or config.get('hc') or shutil.which('hc')
        if not hc:
            LOG.warning('hc not found: set absolute path in config.json')
            await asyncio.sleep(10)
            continue
        parked = False
        p = Policy(config['min_work_seconds'], config['completion_ttl_seconds'], config['attention_ttl_seconds'])
        task = asyncio.create_task(monitor(hc, p))
        try:
            await dispatch(p, args.dry_run)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hc')
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--presence', action='store_true')
    parser.add_argument('--test-push', action='store_true')
    parser.add_argument('--mode', choices=['auto','mobile','desktop'])
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    if args.presence:
        print(presence()); return
    if args.mode:
        HOME.mkdir(parents=True, exist_ok=True)
        (HOME / 'mode').write_text(args.mode+'\n'); print(args.mode); return
    try:
        config = get_config()
    except (OSError, ValueError, TypeError) as e:
        raise SystemExit(f'Invalid or missing config: {type(e).__name__}. See {HOME}/config.json')
    if args.test_push:
        try:
            notify(config,'Herdr AFK test','Push delivery test')
        except Exception as e:
            raise SystemExit(f'Push failed: {type(e).__name__}')
        print('Push accepted by server'); return
    with (HOME / 'gateway.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit('Gateway is already running.')
        try:
            asyncio.run(run(args))
        except KeyboardInterrupt:
            pass

if __name__ == '__main__':
    main()
