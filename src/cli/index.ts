import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GATEWAY_HELP, gatewayMain, GatewayUsageError } from '../gateway/cli.js';
import { disableAutostart, enableAutostart } from './autostart.js';
import { configure } from './configure.js';
import { installGateway, installMod, type Log } from './install.js';
import { configFile, packageRoot } from './paths.js';
import { RUNTIMES, selectRuntime } from './runtime.js';

const HELP: Record<string, string> = {
  main: `用法：herdr-smart-notify <命令> [参数]（简写 hsn）

管理 Herdr 智能通知的安装和运行端。

命令：
  runtime [gateway|mod]     查询或切换运行端
  install mod               安装 Herdr Desktop 插件
  install gateway           准备独立网关的共享配置
  gateway [选项]            运行独立网关，详见 herdr-smart-notify gateway --help
  configure                 安装通知快捷键（⌘⌥N）
  autostart enable|disable  启用或停用网关的 launchd 自动启动（仅 macOS）

选项：
  -h, --help                显示帮助并退出
  -v, --version             显示版本号并退出`,
  runtime: `用法：herdr-smart-notify runtime [gateway|mod]

查询或切换运行端。选择独立网关（gateway）或桌面插件（mod），省略时显示当前运行端。`,
  install: `用法：herdr-smart-notify install <mod|gateway>

  mod       安装 Herdr Desktop 插件到 $HERDR_APP_HOME/mods/smart-notify
  gateway   创建 ~/.config/herdr-smart-notify/config.json（已存在时保留）`,
  gateway: GATEWAY_HELP,
  configure: `用法：herdr-smart-notify configure

合并通知快捷键到 Herdr 的 keys.json，不覆盖同名冲突绑定。`,
  autostart: `用法：herdr-smart-notify autostart <enable|disable>

启用或停用独立网关的 launchd 自动启动。停用时保留配置和凭证。`,
};

class UsageError extends Error {}

interface Output {
  log: Log;
  error: Log;
}

function expect(args: string[], choices: readonly string[], topic: string): string | undefined {
  if (args.length > 1 || (args.length === 1 && !choices.includes(args[0]))) {
    throw new UsageError(`参数无效：${args.join(' ')}\n\n${HELP[topic]}`);
  }
  return args[0];
}

async function run(command: string, args: string[], out: Output): Promise<number> {
  switch (command) {
    case 'runtime': {
      const value = expect(args, RUNTIMES, 'runtime');
      try {
        out.log(selectRuntime(configFile(), value));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw new Error(`未找到配置文件 ${configFile()}，请先运行 herdr-smart-notify install mod 或 install gateway。`);
        }
        throw new Error(`无法读取或更新 ${configFile()}，请检查 JSON 格式和文件权限。`);
      }
      return 0;
    }
    case 'install': {
      const target = expect(args, ['mod', 'gateway'], 'install');
      if (!target) throw new UsageError(HELP.install);
      (target === 'mod' ? installMod : installGateway)(out.log);
      return 0;
    }
    case 'gateway':
      return gatewayMain(args);
    case 'configure':
      expect(args, [], 'configure');
      out.log(configure());
      return 0;
    case 'autostart': {
      const action = expect(args, ['enable', 'disable'], 'autostart');
      if (!action) throw new UsageError(HELP.autostart);
      (action === 'enable' ? enableAutostart : disableAutostart)(out.log);
      return 0;
    }
    default:
      throw new UsageError(`未知命令：${command}\n\n${HELP.main}`);
  }
}

// 返回退出码，便于测试。
export async function main(argv: string[], out: Output = console): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === '-h' || command === '--help') {
    (command ? out.log : out.error)(HELP.main);
    return command ? 0 : 2;
  }
  if (command === '-v' || command === '--version') {
    out.log((JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { version: string }).version);
    return 0;
  }
  if (rest.includes('-h') || rest.includes('--help')) {
    out.log(HELP[command] ?? HELP.main);
    return 0;
  }
  try {
    return await run(command, rest, out);
  } catch (error) {
    const usage = error instanceof UsageError || error instanceof GatewayUsageError;
    out.error(usage ? (error as Error).message : `失败：${(error as Error).message}`);
    return usage ? 2 : 1;
  }
}
