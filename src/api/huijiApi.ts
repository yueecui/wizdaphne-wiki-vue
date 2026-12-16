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

/** 带 passport 的同源 api.php 请求包装 */
export async function huijiApiFetch(input: string, init: RequestInit = {}): Promise<Response> {
    await waitHuijiPassport();
    return fetch(input, { credentials: 'same-origin', ...init });
}
