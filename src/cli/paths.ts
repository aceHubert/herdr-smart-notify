import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 包根目录。编译产物位于 dist/<模块>/，向上两级即为包根。
export const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
export const modSource = join(packageRoot, 'mod');
export const binPath = join(packageRoot, 'dist/bin/herdr-smart-notify.js');

// 每次调用时读取 HOME，便于测试和多用户环境。
export const configDir = () => join(homedir(), '.config/herdr-smart-notify');
export const configFile = () => join(configDir(), 'config.json');
export const herdrAppHome = () => process.env.HERDR_APP_HOME || join(homedir(), '.config/herdr-app');

// 在 PATH 中查找可执行文件，找不到时返回 null。
export function which(name: string): string | null {
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // 继续查找下一个目录。
    }
  }
  return null;
}
