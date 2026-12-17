import { spawnSync } from 'node:child_process';
import { chmodSync, constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { configDir, configFile, herdrAppHome, modSource, packageRoot, which } from './paths.js';

export type Log = (message: string) => void;

// gpui-kit.d.ts、jsconfig.json 由 herdr-app check 生成，仅供本地编辑器使用，不安装。
const EDITOR_FILES = new Set(['gpui-kit.d.ts', 'jsconfig.json']);

// 创建配置目录，仅在首次安装时复制示例配置，不覆盖已有凭证。
function ensureConfig(): void {
  const dir = configDir();
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o700);
  const file = configFile();
  if (!existsSync(file)) {
    copyFileSync(join(packageRoot, 'config.example.json'), file, constants.COPYFILE_EXCL);
    chmodSync(file, 0o600);
  }
}

export function installMod(log: Log): void {
  const dest = join(herdrAppHome(), 'mods/smart-notify');
  if (lstatSync(dest, { throwIfNoEntry: false })) {
    throw new Error(`已存在 ${dest}，未覆盖。升级前请先备份原插件。`);
  }
  ensureConfig();
  // 优先使用 Herdr 原生检查器验证插件。
  const herdrApp = which('herdr-app');
  if (herdrApp) {
    const check = spawnSync(herdrApp, ['check', modSource], { stdio: 'inherit' });
    if (check.status !== 0) throw new Error('herdr-app check 未通过，已停止安装。');
  } else {
    log('未找到 herdr-app，请在启用前运行 herdr-app check 进行检查。');
  }
  cpSync(modSource, dest, { recursive: true, filter: src => !EDITOR_FILES.has(basename(src)) });
  log(`插件已安装到 ${dest}`);
  log(`请在 ${configFile()} 填写推送凭证，运行 herdr-smart-notify runtime mod 启用插件。`);
  log('请在 Herdr 中显示一次面板，并保持应用运行。');
  log('安装快捷键请运行 herdr-smart-notify configure。');
}

// 网关代码随 npm 包分发，这里只准备共享配置。
export function installGateway(log: Log): void {
  ensureConfig();
  log(`配置文件位于 ${configFile()}。`);
  log('请填写推送凭证，再运行 herdr-smart-notify runtime gateway 切换到网关。');
  log('运行 herdr-smart-notify gateway --test-push 会发送一条真实测试通知。');
  log('运行 herdr-smart-notify gateway --dry-run 可试运行，不发送通知。');
}
