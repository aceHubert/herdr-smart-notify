import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configDir } from '../cli/paths.js';
import { MODES, type GatewayConfig, type Mode } from './config.js';
import { acquireLock } from './lock.js';
import { defaultDeps, run, type Deps } from './service.js';

export const GATEWAY_HELP = `用法：herdr-smart-notify gateway [选项]

运行独立网关：通过 Herdr Core 订阅终端状态，按电脑空闲和锁屏状态推送通知。

选项：
  --hc <路径>        指定 hc 可执行文件的路径
  --dry-run          只记录待推送事件，不发送通知
  --test-push        立即发送一条真实测试通知并退出
  --presence         显示键鼠空闲秒数和锁屏状态并退出
  --mode <模式>      切换模式并退出（auto 自动，mobile 始终推送，desktop 静默）
  -h, --help         显示帮助并退出`;

export class GatewayUsageError extends Error {}

interface GatewayArgs {
  hc?: string;
  dryRun: boolean;
  testPush: boolean;
  presence: boolean;
  mode?: Mode;
}

export function parseGatewayArgs(argv: string[]): GatewayArgs {
  const args: GatewayArgs = { dryRun: false, testPush: false, presence: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
    const value = () => {
      const v = inline ?? argv[++i];
      if (v === undefined) throw new GatewayUsageError(`${flag} 需要参数值`);
      return v;
    };
    switch (flag) {
      case '--hc': args.hc = value(); break;
      case '--dry-run': args.dryRun = true; break;
      case '--test-push': args.testPush = true; break;
      case '--presence': args.presence = true; break;
      case '--mode': {
        const mode = value();
        if (!(MODES as readonly string[]).includes(mode)) throw new GatewayUsageError('--mode 只能为 auto、mobile 或 desktop');
        args.mode = mode as Mode;
        break;
      }
      default: throw new GatewayUsageError(`未知参数：${arg}`);
    }
  }
  if (args.dryRun && args.testPush) throw new GatewayUsageError('--dry-run 和 --test-push 不能同时使用');
  return args;
}

// 返回退出码。网关常驻时不返回。
export async function gatewayMain(argv: string[], deps: Deps = defaultDeps): Promise<number> {
  const args = parseGatewayArgs(argv);
  const dir = configDir();
  if (args.presence) {
    const { idle, locked } = await deps.presence();
    console.log(JSON.stringify({ idle, locked }));
    return 0;
  }
  if (args.mode) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'mode'), args.mode + '\n');
    console.log(args.mode);
    return 0;
  }
  let config: GatewayConfig;
  try {
    config = deps.getConfig();
  } catch (error) {
    throw new Error(`配置缺失或无效（${(error as Error).name}），请检查 ${join(dir, 'config.json')}`);
  }
  if (args.testPush) {
    try {
      await deps.notify(config, 'Herdr · 测试通知', '智能通知推送测试');
    } catch (error) {
      throw new Error(`推送失败（${(error as Error).message}）`);
    }
    console.log('推送服务已接受测试通知');
    return 0;
  }
  const release = acquireLock(join(dir, 'gateway.lock'));
  if (!release) throw new Error('网关已在运行。');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      release();
      process.exit(0);
    });
  }
  return run({ hc: args.hc, dryRun: args.dryRun }, deps);
}
