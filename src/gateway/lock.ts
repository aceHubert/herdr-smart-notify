import { readFileSync, rmSync, writeFileSync } from 'node:fs';

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM 表示进程存在但属于其他用户。
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// 用 PID 文件保证单实例；记录的进程已退出时视为过期锁并接管。返回释放函数，已有实例运行时返回 null。
export function acquireLock(path: string): (() => void) | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
      const release = () => {
        try {
          if (Number(readFileSync(path, 'utf8')) === process.pid) rmSync(path);
        } catch {
          // 锁文件已被移除。
        }
      };
      process.once('exit', release);
      return release;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const pid = Number(readFileSync(path, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0 && alive(pid)) return null;
      rmSync(path, { force: true });
    }
  }
  return null;
}
