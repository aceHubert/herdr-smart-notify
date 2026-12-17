import { HERDR_SHORTCUT, type GatewayConfig } from './config.js';

export interface PushRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, string>;
}

// 构造推送请求，只允许不含凭证、查询参数或片段的 HTTPS 地址。
export function buildRequest(config: Partial<GatewayConfig>, title: string, body: string): PushRequest {
  const provider = config.provider ?? 'bark';
  const base = config.server || (provider === 'bark' ? 'https://api.day.app' : 'https://ntfy.sh');
  let endpoint: URL | null = null;
  try {
    endpoint = new URL(base);
  } catch {
    // 下方统一报错。
  }
  if (!endpoint || endpoint.protocol !== 'https:' || !endpoint.hostname || endpoint.username ||
      endpoint.password || endpoint.search || endpoint.hash || base.includes('?') || base.includes('#')) {
    throw new Error('请使用不含凭证、查询参数或片段的 HTTPS 推送地址');
  }
  const root = base.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (provider === 'bark') {
    const key = config.device_key ?? '';
    if (!key || key.startsWith('REPLACE')) throw new Error('请先设置 Bark 设备密钥 device_key');
    const payload: Record<string, string> = { device_key: key, title, body, group: 'Herdr AFK' };
    if (config.bark_url === HERDR_SHORTCUT) payload.url = HERDR_SHORTCUT;
    return { url: root + '/push', headers, body: payload };
  }
  if (provider === 'ntfy') {
    const topic = config.topic ?? '';
    if (!topic || topic.startsWith('REPLACE')) throw new Error('请先设置 ntfy 主题 topic');
    if (config.token) headers.Authorization = 'Bearer ' + config.token;
    return { url: root + '/', headers, body: { topic, title, message: body } };
  }
  throw new Error('不支持该推送服务');
}

export async function notify(config: Partial<GatewayConfig>, title: string, body: string): Promise<void> {
  const request = buildRequest(config, title, body);
  const response = await fetch(request.url, {
    method: 'POST',
    headers: request.headers,
    body: JSON.stringify(request.body),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`推送服务返回 HTTP ${response.status}`);
  if ((config.provider ?? 'bark') === 'bark') {
    const result = await response.json().catch(() => null) as { code?: number } | null;
    if (result?.code !== 200) throw new Error('Bark 拒绝了通知请求');
  }
}
