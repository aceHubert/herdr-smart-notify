import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface Presence {
  idle: number | null;
  locked: boolean;
}

async function ioreg(args: string[]): Promise<string | null> {
  try {
    return (await run('/usr/sbin/ioreg', args, { timeout: 4000, maxBuffer: 16 * 1024 * 1024 })).stdout;
  } catch {
    return null;
  }
}

// 读取键鼠空闲秒数并尝试检测锁屏，读取失败时 idle 为 null。
export async function presence(): Promise<Presence> {
  const [hid, root] = await Promise.all([ioreg(['-c', 'IOHIDSystem', '-d', '4']), ioreg(['-n', 'Root', '-d', '1'])]);
  const match = hid && /"HIDIdleTime"\s*=\s*(\d+)/.exec(hid);
  return {
    idle: match ? Number(match[1]) / 1e9 : null,
    locked: !!root && /"CGSSessionScreenIsLocked"\s*=\s*(?:Yes|true|1)(?=[,}\s]|$)/im.test(root),
  };
}
