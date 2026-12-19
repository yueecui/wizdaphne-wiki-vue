/**
 * fetchWikiExtras.ts
 *
 * 把 wiki 上手工维护的「补充表」拉到本地，让 `build_mock.py` 生成出的 mock 与线上
 * 完全一致（本地开发预览 == 线上效果）。对应 `local_scripts/clean/common.py` 里
 * `character_extra` / `relic_extra` 与 `build_mock.py` 的 `equipmentExtra` /
 * `effectKinds`：它们都优先读这里落盘的快照，没拉过时回退到 `config/` 旧文件。
 *
 * 拉取的目标（wiki 页面 -> 本地文件）：
 *   Data:CharacterExtra.tabx  -> local_scripts/work/wiki/Data_CharacterExtra.tabx.json
 *   Data:EquipmentExtra.tabx  -> local_scripts/work/wiki/Data_EquipmentExtra.tabx.json
 *   Data:遗物酒.tabx          -> local_scripts/work/wiki/Data_遗物酒.tabx.json
 *   Data:角色抽取率.tabx      -> local_scripts/work/wiki/Data_角色抽取率.tabx.json
 *   Data:ShopCondition.tabx   -> local_scripts/work/wiki/Data_ShopCondition.tabx.json
 *                                （商店商品出现条件文案，上传脚本会自动追加新 id）
 *   Data:EnemyOverrideFloor.tabx -> local_scripts/work/wiki/Data_EnemyOverrideFloor.tabx.json
 *                                （强化布怪楼层 ID 到层名的精简映射）
 *   Data:MapVersionLabel.tabx -> local_scripts/work/wiki/Data_MapVersionLabel.tabx.json
 *                                （地图版本 ID 到标注文案的精简映射；页面未建时写空快照）
 *   Data:EffectKind.json      -> public/mock/EffectKindResponse.json
 *                                （包成 {"items":[扁平字典], "count", "page", "limit"}，
 *                                 与 build_mock 现有的 EffectKindResponse.json 形状一致）
 *
 * 需要 ID 登录后读取，且 UA 必须是 `Yuee-Tool/0.1`；匿名请求会被 wiki gate 拒绝。
 * 依赖环境变量 VITE_WIKI_PREFIX / WIKI_AUTHKEY / WIKI_USERNAME / WIKI_PASSWORD（见 .env）。
 *
 * 运行（在仓库根目录）：
 *   yarn fetch:wiki-extras
 * 正常接入 `[UPDATE 2] 转换为 mock`（先拉后洗）。
 */
import dotenv from 'dotenv';
import { HuijiWiki } from 'huijiwiki-api';
import { promises as fs } from 'node:fs';
import path from 'node:path';

dotenv.config();

const ROOT = process.cwd();
const MOCK_DIR = path.join(ROOT, 'public', 'mock');
const WIKI_TABX_DIR = path.join(ROOT, 'local_scripts', 'work', 'wiki');
const USER_AGENT = 'Yuee-Tool/0.1';

/** wiki 页面标题 -> 本地落盘相对路径（相对 ROOT 或 MOCK_DIR） */
const TARGETS: { title: string; out: string; asEffectKind?: boolean; optional?: boolean }[] = [
    { title: 'Data:CharacterExtra.tabx', out: path.join(WIKI_TABX_DIR, 'Data_CharacterExtra.tabx.json') },
    { title: 'Data:EquipmentExtra.tabx', out: path.join(WIKI_TABX_DIR, 'Data_EquipmentExtra.tabx.json') },
    { title: 'Data:遗物酒.tabx', out: path.join(WIKI_TABX_DIR, 'Data_遗物酒.tabx.json') },
    { title: 'Data:角色抽取率.tabx', out: path.join(WIKI_TABX_DIR, 'Data_角色抽取率.tabx.json') },
    { title: 'Data:ShopCondition.tabx', out: path.join(WIKI_TABX_DIR, 'Data_ShopCondition.tabx.json') },
    { title: 'Data:EnemyOverrideFloor.tabx', out: path.join(WIKI_TABX_DIR, 'Data_EnemyOverrideFloor.tabx.json') },
    {
        title: 'Data:MapVersionLabel.tabx',
        out: path.join(WIKI_TABX_DIR, 'Data_MapVersionLabel.tabx.json'),
        optional: true,
    },
    { title: 'Data:EffectKind.json', out: path.join(MOCK_DIR, 'EffectKindResponse.json'), asEffectKind: true },
];

/**
 * 读页面源码。自己拼 `action=query&prop=revisions` 而不是用 `bot.getPageRawTextByTitle`，
 * 是为了能多带一个时间戳参数 `_`：手工表刚改完就拉快照时，CDN / 代理可能还留着旧响应。
 * 解析沿用手册的 `cleanQueryPropRevisionsResult`；失败时退回库自带的读法。
 */
async function readPage(bot: HuijiWiki, title: string): Promise<{ content?: string } | undefined> {
    try {
        const res = await bot.get<never>({
            action: 'query',
            prop: 'revisions',
            rvprop: 'content',
            rvslots: 'main',
            titles: title,
            _: Date.now(),
        });
        const error = (res as { error?: { code?: string; info?: string } }).error;
        if (error) throw new Error(`${error.code ?? 'unknown'}: ${error.info ?? 'unknown'}`);
        const pages = await bot.cleanQueryPropRevisionsResult(res as never);
        return pages?.[title] ?? Object.values(pages ?? {})[0];
    } catch (err) {
        const detail = bot.getLastErrorMessage() || (err instanceof Error ? err.message : String(err));
        console.warn(`  ! ${title}: revisions 读取失败（${detail}），尝试库自带读法`);
        return bot.getPageRawTextByTitle(title);
    }
}

async function main(): Promise<void> {
    const prefix = process.env.VITE_WIKI_PREFIX;
    const authkey = process.env.WIKI_AUTHKEY;
    const username = process.env.WIKI_USERNAME;
    const password = process.env.WIKI_PASSWORD;
    if (!prefix || !authkey || !username || !password) {
        throw new Error('缺少环境变量 VITE_WIKI_PREFIX / WIKI_AUTHKEY / WIKI_USERNAME / WIKI_PASSWORD（见 .env.example）');
    }

    const bot = new HuijiWiki(prefix, authkey);
    bot.setUserAgent(USER_AGENT);
    if (!(await bot.apiLogin(username, password))) {
        throw new Error(`wiki 登录失败：${bot.getLastErrorMessage()}`);
    }
    console.log(`已以 ${username} 登录 wiki`);

    await fs.mkdir(WIKI_TABX_DIR, { recursive: true });
    await fs.mkdir(MOCK_DIR, { recursive: true });

    let ok = 0;
    for (const target of TARGETS) {
        const page = await readPage(bot, target.title);
        if (!page?.content) {
            if (!target.optional) {
                throw new Error(`${target.title}: 读不到页面，停止拉取以避免 mock 使用过期快照`);
            }
            console.warn(`  ! ${target.title}: 页面不存在，写入空快照`);
            await fs.writeFile(
                target.out,
                JSON.stringify(
                    { schema: { fields: [{ name: 'id', type: 'string' }, { name: 'name', type: 'string' }] }, data: [] },
                    null,
                    2,
                ),
                'utf8',
            );
            ok++;
            continue;
        }

        let text = page.content;
        if (target.asEffectKind) {
            // 扁平 {id: {name, params}} -> build_mock 期望的 {"items":[扁平字典], ...}
            const flat = JSON.parse(page.content) as Record<string, unknown>;
            const count = Object.keys(flat).length;
            text = JSON.stringify({ items: [flat], count, page: 1, limit: count }, null, 2);
        }

        await fs.writeFile(target.out, text, 'utf8');
        console.log(`  ✓ ${target.title} -> ${path.relative(ROOT, target.out)}`);
        ok++;
    }

    console.log(`\n拉取完成：${ok}/${TARGETS.length}（build_mock.py 会优先使用这些快照）`);
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
