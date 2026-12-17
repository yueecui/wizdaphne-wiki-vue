/**
 * 灰机 DragonPit 4.0 起，`api.php` 对纯匿名请求加闸：
 * 必须先在页面里等待 `window.huijiPassportReady`（换发 `huiji_passport` cookie），
 * 再用同源 `/api.php` + `credentials: 'same-origin'` 发起请求。
 *
 * 站点未部署 passport 时 `window.huijiPassportReady` 为 undefined，
 * 用 `Promise.resolve` 包裹可避免报错，也不会阻塞请求。
 */
type HuijiWindow = Window & {
    huijiPassportReady?: Promise<unknown>;
};

export async function waitHuijiPassport(): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
        await Promise.resolve((window as HuijiWindow).huijiPassportReady);
    } catch {
        // 换发失败也继续发请求，由闸门返回具体错误码（huiji-gate-*）
    }
}

async function fetchWithPassport(input: string, init: RequestInit): Promise<Response> {
    await waitHuijiPassport();
    return fetch(input, { credentials: 'same-origin', ...init });
}

/** 给 GET 请求追加时间戳，用于绕开 CDN 缓存的错误响应 */
function withCacheBuster(input: string): string {
    return `${input}${input.includes('?') ? '&' : '?'}_=${Date.now()}`;
}

/**
 * 带 passport 的同源 api.php 请求包装。
 *
 * 闸门拒绝时仍返回 HTTP 200（响应头带 `MediaWiki-API-Error`），
 * 若首次命中 `huiji-gate-denied`（护照换发竞态 / 缓存了旧的拒绝响应），
 * 等护照就绪后带时间戳重试一次。
 */
export async function huijiApiFetch(input: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetchWithPassport(input, init);
    if (res.headers.get('MediaWiki-API-Error') !== 'huiji-gate-denied') return res;

    const method = (init.method ?? 'GET').toUpperCase();
    if (method !== 'GET') return res;

    try {
        await res.body?.cancel();
    } catch {
        // 忽略取消响应体的失败
    }
    return fetchWithPassport(withCacheBuster(input), init);
}

/**
 * 解析 api.php 的 JSON 响应：HTTP 200 也可能是 `{ error: { code, info } }`，
 * 这里统一转成异常，避免调用方直接读字段时抛出难以定位的 `undefined.map`。
 */
export async function readHuijiApiJson<T>(res: Response): Promise<T> {
    if (!res.ok) throw new Error(`api.php HTTP ${res.status}`);

    let data: unknown;
    try {
        data = await res.json();
    } catch {
        throw new Error('api.php 返回的不是 JSON');
    }

    const err = (data as { error?: { code?: unknown; info?: unknown } } | null)?.error;
    if (err && typeof err.code === 'string') {
        const info = typeof err.info === 'string' ? err.info : '';
        const prefix = err.code.startsWith('huiji-gate-') ? '灰机 API 闸门拒绝' : 'API 错误';
        throw new Error(`${prefix}（${err.code}）${info ? `：${info}` : ''}`);
    }

    return data as T;
}
