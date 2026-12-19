/**
 * uploadDataToWiki.ts
 *
 * 把清洗产物（`public/mock/*Response.json`）上传到 wiki 的 `Data:` 命名空间。
 * 参考 wakfu-wiki-vue 的 `local_scripts/updater/upload_data_to_wiki.ts`。
 *
 * 条目命名（记录级，子路径用单数）：
 *   Data:Character/<id>.json   dtype: "character"
 *   Data:Job/<id>.json         dtype: "job"
 *   Data:Skill/<id>.json       dtype: "skill"
 *   Data:Equipment/<id>.json   dtype: "equipment"
 *   Data:Item/<id>.json        dtype: "item"
 *   Data:Shop/<id>.json        dtype: "shop"
 *   Data:Relic/<id>.json       dtype: "relic"
 *   Data:Enemy/<id>.json       dtype: "enemy"
 *   Data:Map/<id>.json         dtype: "map"
 *   Data:EnemyPool/<id>.json   dtype: "enemy_pool"
 *   Data:Blessing.json        单文件（整包，`public/blessing.json`）
 *   Data:Talent.json          单文件（整包，`public/talent.gamedata.json`，由 genTalentTree 生成）
 *   Data:MapMeta.json          整表（地图分类，层在 Data:Map/<id>.json）
 *   Data:Enum.json             整表（id 字典 + effect_kind），单条目
 *
 * `Data:Version.json` **不由本脚本维护**（版本号另行处理，避免上传脚本自动把前端缓存刷掉）。
 *
 * 内容就是 mock 里的短键 JSON（`build_mock.py` 已压好、前端 `decodeDoc` 还原），
 * 记录级额外附加 `dtype`：wiki 端 `mw.huiji.db` 依它检索文档，故必须保留；
 * Lua 模块（Api/GetV2Character …）按 dtype 查询后统一包成
 * `{ items, count, page, limit }` 返回。
 *
 * 增量上传：内容不变则跳过编辑请求（缓存见下），`--force` 强制全传。
 *   缓存表 wikitext_cache（sqlite）：条目名 -> 上次上传的内容，
 *   默认 `local_scripts/work/wikitext.sqlite`，可用 `WIKI_CACHE_SQLITE_PATH` 覆盖。
 *
 * 顺序：character → job → skill → equipment → item → shop → relic →
 *       enemy → map → map_meta → enemy_pool → blessing → talent → enum
 * （各自失败互不影响，最后汇总失败数）。
 * 效果种类名表（Data:EffectKind.json）在 wiki 上手工维护，但本脚本会在 skill 阶段后
 * 把解包里出现、页面上还没有的新效果种类**追加**进去（日文名兜底，已有项不覆盖）。
 * 角色跑完后还会检查 ``Data:CharacterExtra.tabx``（手工维护的池组 / 上线 / 声优）：
 * 把本地有、表里没有的角色**插到最前面**（已有行不动、页面解析失败则跳过）；
 * 新行的 ``index`` 取最大值 + 1、``group`` 默认 -1、``release_date`` 用当天日期，
 * 风格角色沿用同角色已有行的声优。
 *
 * 装备跑完后还会检查 ``Data:EquipmentExtra.tabx``（手工维护的特典分类 / 获取途径），
 * 把本地有、页面上没有的新装备**追加**进去（已有行不动，页面解析失败则跳过）。
 *
 * 商店跑完后还会检查 ``Data:ShopCondition.tabx``（商品的出现条件文案，官方 masterdata
 * 没有对应表）：把本地 ``ShopResponse.json`` 里新出现的 ``Shop.lineup_condition_id``
 * **追加**成新行（``name`` 留空等人工补，已有行不覆盖），页面不存在时按默认表头新建。
 *
 * 敌人跑完后还会按 ``Data:EffectKind.json`` 的方式检查 ``Data:EnemyOverrideFloor.tabx``：
 * 把本地新出现的强化布怪楼层 ID **追加**进去，线上已有行（含人工填写的层名）不覆盖。
 *
 * 最后会重建 ``Data:成就.tabx``：先抓线上旧表，交给 ``build_achievement.py``
 * 合并解包 ``AchievementMasterData``（保留旧 id、补 ``uid``、追加新增条目），
 * 再整体回写；内容无变化则跳过。``--only achievement`` 可只跑这一步。
 *
 * 运行（在本仓库根目录；脚本名见 package.json 的「[UPDATE 3] 上传到 wiki」）：
 *   yarn "[UPDATE 3] 上传到 wiki"                          # 增量（默认全部记录级 + enum）
 *   yarn "[UPDATE 3] 上传到 wiki" -- --force               # 忽略缓存全部重传
 *   yarn "[UPDATE 3] 上传到 wiki" -- --only skill          # 只传一类
 *   yarn "[UPDATE 3] 上传到 wiki" -- --only achievement    # 只更新成就 tabx
 *   yarn "[UPDATE 3] 上传到 wiki" -- --only shop-condition # 只补商店出现条件 tabx
 *   yarn "[UPDATE 3] 上传到 wiki" -- --only enemy-override-floor # 只补强化布怪楼层映射 tabx
 *   yarn "[UPDATE 3] 上传到 wiki" -- --only map-version-label     # 只补地图版本标注 tabx
 *   yarn "[UPDATE 3] 上传到 wiki" -- --only skill --limit 100  # 试传前 100 条
 *   yarn "[UPDATE 3] 上传到 wiki" -- --dry-run             # 只本地预览，不登录不写 wiki
 *   yarn "[UPDATE 3] 上传到 wiki" -- --concurrency 20      # 并发数（默认 10）
 *
 * 需要的 .env：VITE_WIKI_PREFIX / WIKI_AUTHKEY / WIKI_USERNAME / WIKI_PASSWORD
 */

import dotenv from 'dotenv';
import { HuijiWiki } from 'huijiwiki-api';
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { promises as fs, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { STORY_PAGE_PREFIX, buildStoryPages, publishStoryPages } from './updateCharacterStory';

dotenv.config();

// ==================== 配置常量 ====================

/** 数据条目命名空间 */
const PAGE_NS = 'Data';
/** 编辑间隔（毫秒），每个协程内生效，避免单协程请求过快 */
const EDIT_DELAY_MS = 10;
/** 编辑失败重试次数 */
const RETRIES = 3;
/** 默认并发数（同时进行的编辑请求数） */
const DEFAULT_CONCURRENCY = 10;

const ROOT = process.cwd();
const MOCK_DIR = path.join(ROOT, 'public', 'mock');
/** 成就 tabx（线上手工页，按解包数据重建后整体回写） */
const ACHIEVEMENT_TABX_TITLE = 'Data:成就.tabx';
const ACHIEVEMENT_TABX_WORK = path.join(ROOT, 'local_scripts', 'work', 'achievement.tabx.json');
const ACHIEVEMENT_BUILD_SCRIPT = path.join(ROOT, 'local_scripts', 'clean', 'build_achievement.py');
/** 强化布怪楼层映射表（Data:EnemyOverrideFloor.tabx）：按 EffectKind 方式追补新楼层 ID */
const ENEMY_OVERRIDE_FLOOR_TITLE = 'Data:EnemyOverrideFloor.tabx';
const ENEMY_OVERRIDE_FLOOR_LOCAL = path.join(
    ROOT,
    'local_scripts',
    'work',
    'wiki',
    'Data_EnemyOverrideFloorLocal.tabx.json',
);
const ENEMY_OVERRIDE_FLOOR_SCHEMA = {
    description: {
        zh: '强化布怪楼层 ID 到层名的映射；已有行由人工维护，脚本只追加新楼层 ID。',
    },
    schema: {
        fields: [
            { name: 'id', type: 'number', title: { en: 'id', zh: '层ID' } },
            { name: 'name', type: 'string', title: { en: 'name', zh: '层名' } },
        ],
    },
};
/** 地图版本标注表（Data:MapVersionLabel.tabx）：按 EffectKind 方式追补新版本 ID */
const MAP_VERSION_LABEL_TITLE = 'Data:MapVersionLabel.tabx';
const MAP_VERSION_LABEL_LOCAL = path.join(
    ROOT,
    'local_scripts',
    'work',
    'wiki',
    'Data_MapVersionLabelLocal.tabx.json',
);
const MAP_VERSION_LABEL_SCHEMA = {
    description: {
        zh: '地图版本 ID 到标注文案的映射；已有行由人工维护，脚本只追加新版本 ID。',
    },
    schema: {
        fields: [
            { name: 'id', type: 'string', title: { en: 'id', zh: '版本ID' } },
            { name: 'name', type: 'string', title: { en: 'name', zh: '标注' } },
        ],
    },
};
/** 效果种类名表（Data:EffectKind.json）：追补解包里出现、页面上没有的新效果种类 */
const EFFECT_KIND_TITLE = 'Data:EffectKind.json';
const EFFECT_KIND_LOCAL = path.join(ROOT, 'local_scripts', 'work', 'clean', 'skill', 'effect_kinds.json');
/** 上传缓存（sqlite，默认落在已被 .gitignore 的 local_scripts/work 下） */
const CACHE_SQLITE_PATH =
    process.env.WIKI_CACHE_SQLITE_PATH ||
    path.join(ROOT, 'local_scripts', 'work', 'wikitext.sqlite');

const WIKI_PREFIX = process.env.VITE_WIKI_PREFIX;
const WIKI_AUTHKEY = process.env.WIKI_AUTHKEY;
const WIKI_USERNAME = process.env.WIKI_USERNAME;
const WIKI_PASSWORD = process.env.WIKI_PASSWORD;

/** 一类数据的上传规格 */
interface KindSpec {
    /** 记录级子路径；`null` = 单条目页面（`Data:<title>.json`） */
    sub: string | null;
    /** 单条目页面的标题（不加 .json） */
    title?: string;
    /** mock 文件名（单条目类必填） */
    file?: string;
    /** 记录级 dtype（wiki 端检索用）；单条目页面无 */
    dtype?: string;
    /** 记录 id 的短键，默认 `i` */
    idKey?: string;
    /** 整表塞在一个页面里（默认取响应 `items[0]`，或用 `field` 指定顶层键） */
    singleton?: boolean;
    /** 整份文件原样写进单条目页面（不取 `items[0]`），如 Blessing 的单文件 json */
    whole?: boolean;
    /**
     * 写进页面前去掉的顶层键（本地文件仍保留）。
     * 生成时间这类每次都变的字段留着会让页面每次重传都产生纯时间戳差异，
     * 也会让增量缓存永远不命中，如 Blessing 的 `generatedAt`。
     */
    dropKeys?: string[];
    /** 单条目页面的内容取自响应里的哪个顶层键（如 Enum 的 `enum`） */
    field?: string;
    /**
     * 取出的 `field` 是数组时，包成 `{ "<field>": [...] }` 再写入。
     * wiki 的 Data 页面只接受 JSON 对象（不允许顶层是数组），如 MapMeta。
     */
    wrapField?: boolean;
    /** 是否在默认上传列表里 */
    byDefault: boolean;
    /** 说明（日志用） */
    note?: string;
}

const KIND_NAMES = [
    'character',
    'job',
    'skill',
    'equipment',
    'item',
    'shop',
    'relic',
    'enemy',
    'map',
    'map_meta',
    'enemy_pool',
    'blessing',
    'talent',
    'enum',
] as const;
type KindName = (typeof KIND_NAMES)[number];

const KINDS: Record<KindName, KindSpec> = {
    character: {
        sub: 'Character',
        file: 'CharacterResponse.json',
        dtype: 'character',
        idKey: 'i',
        byDefault: true,
    },
    job: {
        sub: 'Job',
        file: 'JobResponse.json',
        dtype: 'job',
        idKey: 'i',
        byDefault: true,
    },
    skill: {
        sub: 'Skill',
        file: 'SkillResponse.json',
        dtype: 'skill',
        idKey: 'i',
        byDefault: true,
    },
    equipment: {
        sub: 'Equipment',
        file: 'EquipmentResponse.json',
        dtype: 'equipment',
        idKey: 'i',
        byDefault: true,
        note: '装备（含强化曲线 / 材质补强 / 图鉴编号）',
    },
    item: {
        sub: 'Item',
        file: 'ItemResponse.json',
        dtype: 'item',
        idKey: 'i',
        byDefault: true,
        note: '道具（含使用效果 / 商店价格 / 钓鱼 / 神器）',
    },
    shop: {
        sub: 'Shop',
        file: 'ShopResponse.json',
        dtype: 'shop',
        idKey: 'i',
        byDefault: true,
        note: '商店（122 家，商品内嵌在 items）',
    },
    relic: {
        sub: 'Relic',
        file: 'RelicResponse.json',
        dtype: 'relic',
        idKey: 'i',
        byDefault: true,
        note: '遗物（61 种，同组取最低阶级；含遗物酒 / 遗物之力 / 提升与降低属性）',
    },
    enemy: {
        sub: 'Enemy',
        file: 'EnemyResponse.json',
        dtype: 'enemy',
        idKey: 'i',
        byDefault: true,
        note: '敌人（分类 + 出现变体 / 能力值公式 / AI 规则 / 技能引用等级）',
    },
    map: {
        sub: 'Map',
        file: 'MapResponse.json',
        dtype: 'map',
        idKey: 'i',
        byDefault: true,
        note: '地图层（敌人配置 / 敌群站位）；地图分类见 Data:MapMeta.json',
    },
    map_meta: {
        sub: null,
        title: 'MapMeta',
        file: 'MapResponse.json',
        // 响应是 `{items, maps}`：层走 Data:Map/<id>.json，分类标签单独一页，
        // 避免每个层都重复一份地图分类信息
        field: 'maps',
        wrapField: true,
        singleton: true,
        byDefault: true,
        note: '地图分类（城镇 / 分组 / 包含层 id）',
    },
    enemy_pool: {
        sub: 'EnemyPool',
        file: 'EnemyPoolResponse.json',
        dtype: 'enemy_pool',
        idKey: 'i',
        byDefault: true,
        note: '敌群（全部编队分组，含关联层 / 队伍数与成员站位）',
    },
    blessing: {
        sub: null,
        title: 'Blessing',
        // 只有 143 条、也没有按 id 单独查询的需求：整份文件一页（不拆记录级页面）。
        // 文件是 `public/blessing.json`，所以从 MOCK_DIR 往上一级取
        file: '../blessing.json',
        whole: true,
        singleton: true,
        // 只去掉生成时间：内容没变时页面不会有纯时间戳差异，增量缓存也能命中
        dropKeys: ['generatedAt'],
        byDefault: true,
        note: '哈肯的加护（单文件：效果已展开，名字字典内嵌）',
    },
    talent: {
        sub: null,
        title: 'Talent',
        // 天赋树是一整张图（节点 / 连线 / 配色），不拆记录级页面。
        // 文件由 genTalentTree 从解包数据生成，并合并线上人工维护的名称 / 分组 / 配色 / 总点数
        file: '../talent.gamedata.json',
        whole: true,
        singleton: true,
        byDefault: true,
        note: '心器之渊天赋树（单文件：节点坐标 / 连线 / 选项权重 / 分组配色）',
    },
    enum: {
        sub: null,
        title: 'Enum',
        file: 'EnumResponse.json',
        // 响应是 `{enum, kinds}`：只上传 `enum`；`kinds` 对应 wiki 上手工维护的
        // Data:EffectKind.json（Api/GetV2Enum 直接读它），不由本脚本上传
        field: 'enum',
        singleton: true,
        byDefault: true,
        note: 'id 字典 + effect_kind 结构（kinds 手工维护）',
    },
};

/** 上传的条目 */
interface UploadEntry {
    title: string;
    text: string;
}

/** 分页响应（build_mock.py 的形状） */
interface MockPayload {
    items: Record<string, unknown>[];
    count?: number;
}

// ==================== 本地 sqlite 缓存（IHuijiwikiCache 结构） ====================

/** `DatabaseSync.prepare()` 返回的最小语句接口（node:sqlite） */
interface SqliteStatement {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
}

/**
 * `wikitext_cache` 表：条目名 -> 上次上传的内容。
 * 与 huijiwiki-api 的 `IHuijiwikiCache` 同构，传进构造函数后
 * `bot.localCache.compare()` 即可判断是否需要真的发编辑请求。
 * 每次写入直接落盘（sqlite 事务级），所以无需额外 save。
 */
export class SqliteCache {
    private db: DatabaseSync;

    constructor(file: string) {
        this.db = new DatabaseSync(file);
        this.db.exec(
            `CREATE TABLE IF NOT EXISTS wikitext_cache (
                title TEXT PRIMARY KEY,
                content TEXT NOT NULL
            )`,
        );
    }

    static open(file: string): SqliteCache {
        makeParentDirSync(file);
        return new SqliteCache(file);
    }

    private prepare(sql: string): SqliteStatement {
        return this.db.prepare(sql) as unknown as SqliteStatement;
    }

    async get(title: string): Promise<string | null> {
        const row = this.prepare('SELECT content FROM wikitext_cache WHERE title = ?').get(title) as
            | { content: string }
            | undefined;
        return row?.content ?? null;
    }

    async set(title: string, content: string): Promise<void> {
        this.prepare(
            'INSERT INTO wikitext_cache (title, content) VALUES (?, ?) ' +
                'ON CONFLICT(title) DO UPDATE SET content = excluded.content',
        ).run(title, content);
    }

    async rename(oldTitle: string, newTitle: string): Promise<void> {
        this.prepare('UPDATE wikitext_cache SET title = ? WHERE title = ?').run(newTitle, oldTitle);
    }

    async delete(title: string): Promise<void> {
        this.prepare('DELETE FROM wikitext_cache WHERE title = ?').run(title);
    }

    async compare(title: string, content: string): Promise<boolean> {
        return (await this.get(title)) === content;
    }

    close(): void {
        this.db.close();
    }
}

/** 同步建父目录（sqlite 不会自动建目录） */
function makeParentDirSync(file: string): void {
    const dir = path.dirname(file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

// ==================== 工具 ====================

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readJson = async <T>(file: string): Promise<T> => {
    const raw = await fs.readFile(file, 'utf8');
    return JSON.parse(raw) as T;
};

/** 记录级条目文本：短键 JSON + dtype（紧凑单行） */
export const serializeDoc = (doc: Record<string, unknown>, dtype: string): string =>
    JSON.stringify({ ...doc, dtype });

// ==================== 条目构造 ====================

/**
 * 构造某类的全部上传条目。
 * limit > 0 时只取前 limit 条（试传用）。
 */
export async function buildEntries(
    kind: KindName,
    options: { limit?: number } = {},
): Promise<UploadEntry[]> {
    const spec = KINDS[kind];
    const limit = options.limit && options.limit > 0 ? options.limit : 0;

    // ---- 单条目页面 ----
    if (spec.singleton) {
        const title = `${PAGE_NS}:${spec.title}.json`;
        const file = path.join(MOCK_DIR, spec.file!);
        const payload = await readJson<MockPayload & Record<string, unknown>>(file);
        const doc = spec.whole ? payload : spec.field ? payload[spec.field] : payload.items?.[0];
        if (!doc) throw new Error(`${file} 里没有 ${spec.field ?? 'items[0]'}`);

        const keys = Object.keys(doc).length;
        console.log(`  ${kind}: 单条目 ${title}（${keys} 个顶层键）`);
        const drop = new Set(spec.dropKeys ?? []);
        const body =
            drop.size > 0
                ? Object.fromEntries(Object.entries(doc).filter(([key]) => !drop.has(key)))
                : doc;
        const text =
            spec.wrapField && Array.isArray(body)
                ? JSON.stringify({ [spec.field!]: body })
                : JSON.stringify(body);
        return [{ title, text }];
    }

    // ---- 记录级页面 ----
    const payload = await readJson<MockPayload>(path.join(MOCK_DIR, spec.file!));
    if (!Array.isArray(payload.items)) throw new Error(`${spec.file} 不是 {items,count,...} 结构`);

    const idKey = spec.idKey ?? 'i';
    const all = payload.items;
    const picked = limit > 0 ? all.slice(0, limit) : all;

    const entries: UploadEntry[] = [];
    let skipped = 0;
    for (const doc of picked) {
        const id = Number(doc[idKey]);
        if (!Number.isFinite(id) || id <= 0) {
            skipped++;
            continue;
        }
        entries.push({
            title: `${PAGE_NS}:${spec.sub}/${id}.json`,
            text: serializeDoc(doc, spec.dtype!),
        });
    }

    console.log(
        `  ${kind}: ${all.length} 条记录` +
            `${picked.length !== all.length ? `（取前 ${picked.length} 条）` : ''}` +
            ` / 上传 ${entries.length} 个条目` +
            `${skipped ? `（${skipped} 条无有效 id 已跳过）` : ''}`,
    );
    return entries;
}

// ==================== 上传 ====================

/**
 * 并发上传：共享游标把 entries 分配给 concurrency 个协程；
 * 每个协程独立完成「取任务 → 增量比较 / 重试编辑 → 更新计数」。
 * huijiwiki-api 内部对 badtoken 有跨请求协调，多协程并发调用 editPage 是安全的。
 */
export async function uploadEntries(
    bot: HuijiWiki,
    entries: UploadEntry[],
    options: { useCache: boolean; concurrency: number },
): Promise<{ uploaded: number; skipped: number; failed: number }> {
    const total = entries.length;
    let uploaded = 0;
    let skipped = 0;
    let failed = 0;
    let done = 0;
    let next = 0;

    const uploadOne = async (title: string, text: string): Promise<'uploaded' | 'skipped' | 'failed'> => {
        // 增量：内容与缓存一致则跳过（不发请求）
        if (options.useCache && (await bot.localCache.compare(title, text))) return 'skipped';

        let lastErr: unknown;
        for (let attempt = 1; attempt <= RETRIES; attempt++) {
            try {
                const res = await bot.editPage(title, text, { summary: '更新数据条目' });
                if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
                await bot.localCache.set(title, text);
                await sleep(EDIT_DELAY_MS);
                return 'uploaded';
            } catch (err) {
                lastErr = err;
                if (attempt < RETRIES) await sleep(1500 * attempt);
            }
        }
        console.error(`  × ${title} 上传失败: ${lastErr instanceof Error ? lastErr.message : lastErr}`);
        return 'failed';
    };

    const worker = async (): Promise<void> => {
        for (;;) {
            const index = next++;
            if (index >= total) return;
            const { title, text } = entries[index];

            const result = await uploadOne(title, text);
            if (result === 'uploaded') uploaded++;
            else if (result === 'skipped') skipped++;
            else failed++;

            done++;
            if (done % 200 === 0 || done === total) {
                console.log(
                    `  进度 ${done}/${total}（上传 ${uploaded} / 跳过 ${skipped} / 失败 ${failed}）`,
                );
            }
        }
    };

    const workerCount = Math.max(1, Math.min(options.concurrency, total));
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return { uploaded, skipped, failed };
}

// ==================== 手工补充表：Data:EquipmentExtra.tabx ====================

/** wiki 上手工维护的装备补充表（特典分类 soucate / 获取途径 sou） */
const EQUIP_EXTRA_TITLE = 'Data:EquipmentExtra.tabx';

/** tabx 页面结构（`Data:*` 命名空间里的 JSON） */
interface TabxPage {
    description?: Record<string, string>;
    schema: { fields: Array<{ name: string; type: string; title?: Record<string, string> }> };
    data: unknown[][];
}

/**
 * 把本地装备里**新出现**的条目追加到 ``Data:EquipmentExtra.tabx``。
 *
 * 这一页是手工维护的数据源（`Api/GetV2Equipment` 的 `extra` 就从它来），
 * 所以只做「追加」：
 *   * 已在页面里的行原样保留（本地名字 / 分类不一致也不改，人工为准）；
 *   * 页面里多出来的行不删（可能是还没进解包的装备）；
 *   * 页面解析失败直接报错，不覆盖。
 */
export async function syncEquipmentExtra(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ added: number; total: number }> {
    const page = await bot.getPageRawTextByTitle(EQUIP_EXTRA_TITLE);
    if (!page?.content) throw new Error(`读不到页面 ${EQUIP_EXTRA_TITLE}`);

    let tabx: TabxPage;
    try {
        tabx = JSON.parse(page.content) as TabxPage;
    } catch {
        throw new Error(`${EQUIP_EXTRA_TITLE} 不是合法 JSON，已跳过（不覆盖手工数据）`);
    }
    if (!Array.isArray(tabx.data) || !Array.isArray(tabx.schema?.fields)) {
        throw new Error(`${EQUIP_EXTRA_TITLE} 缺少 schema.fields / data，已跳过`);
    }

    const fields = tabx.schema.fields.map((field) => field.name);
    const idIndex = fields.indexOf('id');
    if (idIndex < 0) throw new Error(`${EQUIP_EXTRA_TITLE} 的 schema 里没有 id 字段`);

    const known = new Set(tabx.data.map((row) => Number(row[idIndex])));
    const payload = await readJson<MockPayload>(path.join(MOCK_DIR, 'EquipmentResponse.json'));

    const added: unknown[][] = [];
    for (const doc of payload.items ?? []) {
        const id = Number(doc.i);
        if (!Number.isFinite(id) || id <= 0 || known.has(id)) continue;
        added.push(
            fields.map((name) => {
                switch (name) {
                    case 'id':
                        return id;
                    case 'n':
                        return doc.zh ?? null;
                    case 'soucate':
                        return Number(doc.so) || 0;
                    // 页面里多个来源用 `;` 连接（接口那边按 `;` 拆回数组）
                    case 'sou':
                        return (doc.su as string[] | undefined)?.join(';') || null;
                    default:
                        return null;
                }
            }),
        );
        known.add(id);
    }

    if (added.length === 0) {
        console.log(`  ${EQUIP_EXTRA_TITLE}: 没有新装备（现有 ${tabx.data.length} 行）`);
        return { added: 0, total: tabx.data.length };
    }

    tabx.data.push(...added);
    const total = tabx.data.length;
    console.log(
        `  ${EQUIP_EXTRA_TITLE}: 追加 ${added.length} 件新装备 -> ${total} 行` +
            `（${added.map((row) => row[idIndex]).join(', ')}）`,
    );
    if (options.dryRun) return { added: added.length, total };

    const res = await bot.editPage(EQUIP_EXTRA_TITLE, JSON.stringify(tabx, null, 4), {
        summary: `追加 ${added.length} 件新装备`,
    });
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    return { added: added.length, total };
}

// ==================== 手工补充表：Data:CharacterExtra.tabx ====================

/** wiki 上手工维护的角色补充表（池组 / 上线日期 / 声优 / banner） */
const CHARACTER_EXTRA_TITLE = 'Data:CharacterExtra.tabx';

/** 日期按表里的写法生成：`##YYYY-MM-DD` */
const formatReleaseDate = (date: Date) => {
    const pad = (value: number) => String(value).padStart(2, '0');
    return `##${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * 把本地角色里**新出现**的角色补到 ``Data:CharacterExtra.tabx`` 的最前面一行。
 *
 * 这张表是手工维护的数据源（`Api/GetV2Extra.characterExtra` 从它来），所以只做「追加」：
 *   * 已有 id 的行原样保留（人工改过的池组 / 日期 / 声优以线上为准）；
 *   * 觉醒版（`hd`，…0099 / …0100）只在角色 modal 里切换，不进这张表；
 *   * 新行的 `index` 取现有最大值 + 1，`group` 默认 -1（限定池），
 *     `release_date` 用当天日期，`banner` 留空待人工补；
 *   * 风格角色（同一角色的另一套造型）沿用同角色已有行的声优。
 */
export async function syncCharacterExtra(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ added: number; total: number }> {
    const page = await bot.getPageRawTextByTitle(CHARACTER_EXTRA_TITLE);
    if (!page?.content) throw new Error(`读不到页面 ${CHARACTER_EXTRA_TITLE}`);

    let tabx: TabxPage;
    try {
        tabx = JSON.parse(page.content) as TabxPage;
    } catch {
        throw new Error(`${CHARACTER_EXTRA_TITLE} 不是合法 JSON，已跳过（不覆盖手工数据）`);
    }
    if (!Array.isArray(tabx.data) || !Array.isArray(tabx.schema?.fields)) {
        throw new Error(`${CHARACTER_EXTRA_TITLE} 缺少 schema.fields / data，已跳过`);
    }

    const fields = tabx.schema.fields.map((field) => field.name);
    const col = (name: string) => fields.indexOf(name);
    const idIndex = col('id');
    if (idIndex < 0) throw new Error(`${CHARACTER_EXTRA_TITLE} 的 schema 里没有 id 字段`);
    const nameIndex = col('name');
    const voiceIndex = col('character_voice');
    const indexIndex = col('index');

    const known = new Set(tabx.data.map((row) => Number(row[idIndex])));
    /** 同角色名的声优：风格角色沿用该角色已有行的 CV */
    const voiceByName = new Map<string, string>();
    let maxIndex = 0;
    for (const row of tabx.data) {
        const name = nameIndex >= 0 ? row[nameIndex] : null;
        const voice = voiceIndex >= 0 ? row[voiceIndex] : null;
        if (typeof name === 'string' && name && typeof voice === 'string' && voice && !voiceByName.has(name)) {
            voiceByName.set(name, voice);
        }
        const index = Number(indexIndex >= 0 ? row[indexIndex] : 0);
        if (Number.isFinite(index) && index > maxIndex) maxIndex = index;
    }

    const payload = await readJson<MockPayload>(path.join(MOCK_DIR, 'CharacterResponse.json'));
    const today = formatReleaseDate(new Date());
    const added: unknown[][] = [];
    let nextIndex = maxIndex + 1;

    for (const doc of payload.items ?? []) {
        const id = Number(doc.i);
        if (!Number.isFinite(id) || id <= 0 || known.has(id)) continue;
        // 觉醒版只在角色 modal 的版本切换里出现，不写进补充表
        if (doc.hd) continue;

        const name = typeof doc.zh === 'string' ? doc.zh : '';
        if (!name) continue;
        const style = typeof doc.sty === 'string' ? doc.sty : '';
        const styled = style !== '' && style !== '基本';

        added.push(
            fields.map((field) => {
                switch (field) {
                    case 'id':
                        return id;
                    case 'index':
                        return nextIndex++;
                    case 'key':
                        return styled ? `${style}${name}` : name;
                    case 'name':
                        return name;
                    case 'style':
                        return styled ? style : null;
                    case 'group':
                        return -1;
                    case 'release_date':
                        return today;
                    case 'character_voice':
                        return voiceByName.get(name) ?? null;
                    default:
                        // banner 等其余列留给人工补
                        return null;
                }
            }),
        );
        known.add(id);
    }

    if (added.length === 0) {
        console.log(`  ${CHARACTER_EXTRA_TITLE}: 没有新角色（现有 ${tabx.data.length} 行）`);
        return { added: 0, total: tabx.data.length };
    }

    // 表里新角色在上、编号从大到小，所以倒序插到最前面
    tabx.data.unshift(...[...added].reverse());
    const total = tabx.data.length;
    console.log(
        `  ${CHARACTER_EXTRA_TITLE}: 追加 ${added.length} 个新角色 -> ${total} 行` +
            `（${added.map((row) => row[idIndex]).join(', ')}）`,
    );
    if (options.dryRun) return { added: added.length, total };

    const res = await bot.editPage(CHARACTER_EXTRA_TITLE, JSON.stringify(tabx, null, 4), {
        summary: `追加 ${added.length} 个新角色`,
    });
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    return { added: added.length, total };
}

// ==================== 手工补充表：Data:ShopCondition.tabx ====================

/** wiki 上手工维护的商店「出现条件」文案表（`Api/GetV2Extra.shopCondition` 从它来） */
const SHOP_CONDITION_TITLE = 'Data:ShopCondition.tabx';

/** 新建页面时用的表头（之后由人补文案） */
const SHOP_CONDITION_SCHEMA = {
    description: { zh: '由上传脚本生成：name 留空 = 还没录文案，前端会退回显示条件 id' },
    schema: {
        fields: [
            { name: 'id', type: 'number', title: { en: 'id', zh: '条件ID' } },
            { name: 'name', type: 'string', title: { en: 'name', zh: '出现条件' } },
        ],
    },
};

/**
 * 把本地商店里**新出现**的 `Shop.lineup_condition_id` 追加到 ``Data:ShopCondition.tabx``。
 *
 * 官方 masterdata 里没有这些 id 的文案表（见 `docs/07-shops.md` §4），所以这张表是纯人工
 * 维护的：脚本只保证「新 id 一定有行」，`name` 留空等人补，补好的行一律不覆盖。
 *   * 页面不存在 / 内容为空：按 `SHOP_CONDITION_SCHEMA` 整表新建；
 *   * 页面解析失败：报错跳过，不覆盖手工数据；
 *   * 页面里多出来的行不删（可能是还没进解包的条件）。
 */
export async function syncShopCondition(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ added: number; total: number; created: boolean }> {
    const payload = await readJson<MockPayload>(path.join(MOCK_DIR, 'ShopResponse.json'));
    /** 本地出现的全部条件 id（按出现顺序，方便人工对着表补文案） */
    const localIds: number[] = [];
    const seen = new Set<number>();
    for (const shop of payload.items ?? []) {
        for (const item of (shop.it as Record<string, unknown>[] | undefined) ?? []) {
            const id = Number(item.cd);
            if (!Number.isFinite(id) || id <= 0 || seen.has(id)) continue;
            seen.add(id);
            localIds.push(id);
        }
    }

    const page = await bot.getPageRawTextByTitle(SHOP_CONDITION_TITLE);
    let tabx: TabxPage;
    let created = false;
    let addedIds: number[] = [];

    if (!page?.content?.trim()) {
        if (localIds.length === 0) {
            console.log(`  ${SHOP_CONDITION_TITLE}: 页面不存在、本地也没有条件 id，跳过`);
            return { added: 0, total: 0, created: false };
        }
        // 首次：按默认表头新建，把本地条件全部写进去（name 由人工补）
        tabx = { ...SHOP_CONDITION_SCHEMA, data: localIds.map((id) => [id, null]) } as TabxPage;
        addedIds = localIds;
        created = true;
        console.log(`  ${SHOP_CONDITION_TITLE}: 页面不存在，新建 ${localIds.length} 行`);
    } else {
        try {
            tabx = JSON.parse(page.content) as TabxPage;
        } catch {
            throw new Error(`${SHOP_CONDITION_TITLE} 不是合法 JSON，已跳过（不覆盖手工数据）`);
        }
        if (!Array.isArray(tabx.data) || !Array.isArray(tabx.schema?.fields)) {
            throw new Error(`${SHOP_CONDITION_TITLE} 缺少 schema.fields / data，已跳过`);
        }
        const fields = tabx.schema.fields.map((field) => field.name);
        const idIndex = fields.indexOf('id');
        if (idIndex < 0) throw new Error(`${SHOP_CONDITION_TITLE} 的 schema 里没有 id 字段`);

        const known = new Set(tabx.data.map((row) => Number(row[idIndex])));
        addedIds = localIds.filter((id) => !known.has(id));
        if (addedIds.length === 0) {
            console.log(`  ${SHOP_CONDITION_TITLE}: 没有新条件（现有 ${tabx.data.length} 行）`);
            return { added: 0, total: tabx.data.length, created: false };
        }
        tabx.data.push(...addedIds.map((id) => [id, null] as unknown[]));
        console.log(
            `  ${SHOP_CONDITION_TITLE}: 追加 ${addedIds.length} 个新条件 -> ${tabx.data.length} 行` +
                `（${addedIds.join(', ')}）`,
        );
    }

    const total = tabx.data.length;
    if (options.dryRun) return { added: addedIds.length, total, created };

    const res = await bot.editPage(SHOP_CONDITION_TITLE, JSON.stringify(tabx, null, 4), {
        summary: created ? `新建商店出现条件表（${total} 行）` : `追加 ${addedIds.length} 个新条件`,
    });
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    return { added: addedIds.length, total, created };
}

// ==================== 手工补充表：Data:EnemyOverrideFloor.tabx ====================

/**
 * 把本地新出现的强化布怪楼层 ID 追加到 ``Data:EnemyOverrideFloor.tabx``。
 *
 * 行为与 ``Data:EffectKind.json`` 一致：线上已有行一律保留（人工填写的 layer name 不覆盖），
 * 只补本地表里还没有的 ID；页面不存在时按本地表整表新建。本地源由分析脚本生成在
 * ``local_scripts/work/wiki/Data_EnemyOverrideFloorLocal.tabx.json``。
 */
export async function syncEnemyOverrideFloor(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ added: number; total: number; created: boolean }> {
    if (!existsSync(ENEMY_OVERRIDE_FLOOR_LOCAL)) {
        console.log(
            `  ${ENEMY_OVERRIDE_FLOOR_TITLE}: 本地缺少 ${ENEMY_OVERRIDE_FLOOR_LOCAL}，跳过`,
        );
        return { added: 0, total: 0, created: false };
    }

    const local = await readJson<{
        schema?: TabxPage['schema'];
        data?: unknown[][];
    }>(ENEMY_OVERRIDE_FLOOR_LOCAL);
    const localRows: unknown[][] = [];
    for (const row of local.data ?? []) {
        const id = Number(row?.[0]);
        if (!Number.isFinite(id) || id <= 0) continue;
        localRows.push([id, row?.[1] ?? null]);
    }
    if (localRows.length === 0) {
        console.log(`  ${ENEMY_OVERRIDE_FLOOR_TITLE}: 本地表为空，跳过`);
        return { added: 0, total: 0, created: false };
    }

    const page = await bot.getPageRawTextByTitle(ENEMY_OVERRIDE_FLOOR_TITLE);
    let tabx: TabxPage;
    let created = false;
    let addedIds: number[] = [];

    if (!page?.content?.trim()) {
        tabx = {
            description: ENEMY_OVERRIDE_FLOOR_SCHEMA.description,
            schema: local.schema ?? ENEMY_OVERRIDE_FLOOR_SCHEMA.schema,
            data: localRows,
        } as TabxPage;
        created = true;
        addedIds = localRows.map((row) => Number(row[0]));
        console.log(`  ${ENEMY_OVERRIDE_FLOOR_TITLE}: 页面不存在，新建 ${localRows.length} 行`);
    } else {
        try {
            tabx = JSON.parse(page.content) as TabxPage;
        } catch {
            throw new Error(`${ENEMY_OVERRIDE_FLOOR_TITLE} 不是合法 JSON，已跳过（不覆盖手工数据）`);
        }
        if (!Array.isArray(tabx.data) || !Array.isArray(tabx.schema?.fields)) {
            throw new Error(`${ENEMY_OVERRIDE_FLOOR_TITLE} 缺少 schema.fields / data，已跳过`);
        }
        const fields = tabx.schema.fields.map((field) => field.name);
        const idIndex = fields.indexOf('id');
        const nameIndex = fields.indexOf('name');
        if (idIndex < 0 || nameIndex < 0) {
            throw new Error(`${ENEMY_OVERRIDE_FLOOR_TITLE} 的 schema 缺少 id / name 字段`);
        }

        const known = new Map<number, unknown[]>();
        for (const row of tabx.data) {
            const id = Number(row[idIndex]);
            if (Number.isFinite(id) && !known.has(id)) known.set(id, row);
        }
        for (const row of localRows) {
            const id = Number(row[0]);
            if (known.has(id)) continue;
            const values = fields.map((field) => {
                if (field === 'id') return id;
                if (field === 'name') return row[1];
                return null;
            });
            tabx.data.push(values);
            known.set(id, values);
            addedIds.push(id);
        }

        if (addedIds.length === 0) {
            console.log(
                `  ${ENEMY_OVERRIDE_FLOOR_TITLE}: 没有新楼层（现有 ${tabx.data.length} 行）`,
            );
            return { added: 0, total: tabx.data.length, created: false };
        }
        console.log(
            `  ${ENEMY_OVERRIDE_FLOOR_TITLE}: 追加 ${addedIds.length} 个楼层 -> ${tabx.data.length} 行` +
                `（${addedIds.join(', ')}）`,
        );
    }

    const total = tabx.data.length;
    if (options.dryRun) return { added: addedIds.length, total, created };

    const res = await bot.editPage(
        ENEMY_OVERRIDE_FLOOR_TITLE,
        JSON.stringify(tabx, null, 4),
        { summary: created ? `新建强化布怪楼层映射表（${total} 行）` : `追加 ${addedIds.length} 个强化布怪楼层` },
    );
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    return { added: addedIds.length, total, created };
}

/**
 * 把本地新出现的地图版本 ID 追加到 ``Data:MapVersionLabel.tabx``。
 *
 * 线上已有行的标注文案一律保留，只补本地表里还没有的版本 ID；页面不存在时按
 * 本地源整表新建。本地源由 ``build_map.py`` 生成在
 * ``local_scripts/work/wiki/Data_MapVersionLabelLocal.tabx.json``。
 */
export async function syncMapVersionLabel(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ added: number; total: number; created: boolean }> {
    if (!existsSync(MAP_VERSION_LABEL_LOCAL)) {
        console.log(`  ${MAP_VERSION_LABEL_TITLE}: 本地缺少 ${MAP_VERSION_LABEL_LOCAL}，跳过`);
        return { added: 0, total: 0, created: false };
    }

    const local = await readJson<{ schema?: TabxPage['schema']; data?: unknown[][] }>(MAP_VERSION_LABEL_LOCAL);
    const localRows: unknown[][] = [];
    for (const row of local.data ?? []) {
        const id = String(row?.[0] ?? '').trim();
        if (!id) continue;
        localRows.push([id, row?.[1] ?? null]);
    }
    if (localRows.length === 0) {
        console.log(`  ${MAP_VERSION_LABEL_TITLE}: 本地表为空，跳过`);
        return { added: 0, total: 0, created: false };
    }

    const page = await bot.getPageRawTextByTitle(MAP_VERSION_LABEL_TITLE);
    let tabx: TabxPage;
    let created = false;
    let addedIds: string[] = [];

    if (!page?.content?.trim()) {
        tabx = {
            description: MAP_VERSION_LABEL_SCHEMA.description,
            schema: local.schema ?? MAP_VERSION_LABEL_SCHEMA.schema,
            data: localRows,
        } as TabxPage;
        created = true;
        addedIds = localRows.map((row) => String(row[0]));
        console.log(`  ${MAP_VERSION_LABEL_TITLE}: 页面不存在，新建 ${localRows.length} 行`);
    } else {
        try {
            tabx = JSON.parse(page.content) as TabxPage;
        } catch {
            throw new Error(`${MAP_VERSION_LABEL_TITLE} 不是合法 JSON，已跳过（不覆盖手工数据）`);
        }
        if (!Array.isArray(tabx.data) || !Array.isArray(tabx.schema?.fields)) {
            throw new Error(`${MAP_VERSION_LABEL_TITLE} 缺少 schema.fields / data，已跳过`);
        }
        const fields = tabx.schema.fields.map((field) => field.name);
        const idIndex = fields.indexOf('id');
        const nameIndex = fields.indexOf('name');
        if (idIndex < 0 || nameIndex < 0) {
            throw new Error(`${MAP_VERSION_LABEL_TITLE} 的 schema 缺少 id / name 字段`);
        }

        const known = new Set<string>();
        for (const row of tabx.data) {
            const id = String(row[idIndex] ?? '').trim();
            if (id) known.add(id);
        }
        for (const row of localRows) {
            const id = String(row[0]);
            if (known.has(id)) continue;
            const values = fields.map((field) => {
                if (field === 'id') return id;
                if (field === 'name') return row[1];
                return null;
            });
            tabx.data.push(values);
            known.add(id);
            addedIds.push(id);
        }

        if (addedIds.length === 0) {
            console.log(
                `  ${MAP_VERSION_LABEL_TITLE}: 没有新版本（现有 ${tabx.data.length} 行）`,
            );
            return { added: 0, total: tabx.data.length, created: false };
        }
        console.log(
            `  ${MAP_VERSION_LABEL_TITLE}: 追加 ${addedIds.length} 个版本 -> ${tabx.data.length} 行` +
                `（${addedIds.join(', ')}）`,
        );
    }

    const total = tabx.data.length;
    if (options.dryRun) return { added: addedIds.length, total, created };

    const res = await bot.editPage(
        MAP_VERSION_LABEL_TITLE,
        JSON.stringify(tabx, null, 4),
        { summary: created ? `新建地图版本标注表（${total} 行）` : `追加 ${addedIds.length} 个地图版本` },
    );
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    return { added: addedIds.length, total, created };
}

// ==================== 效果种类名表：Data:EffectKind.json ====================

/** 解包 `effect_kinds.json` 里单个效果种类的形状（只取需要的两个字段） */
interface LocalEffectKind {
    id: number;
    name_jp?: string | null;
    name?: string | null;
    params?: string[] | null;
}

/**
 * 把解包里出现、但 wiki 手工维护的 ``Data:EffectKind.json`` 还没有的效果种类补进去。
 *
 * 前端 ``effectKinds`` 直接读这张表；缺了某项时，技能详情里只能退回技能自带的日文
 * ``kind_name``（如新技能 194013000 的 kind 3490「抵抗ダウン」）。这里按解包日文名
 * 给缺的项补一条兜底名，之后人工再改成中文；已有项一律不动，不覆盖手改的中文名 /
 * 参数名。本地源是 ``skill.py`` 产出的 ``effect_kinds.json``（只含实际出现的种类）。
 */
async function syncEffectKind(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ added: number; total: number }> {
    if (!existsSync(EFFECT_KIND_LOCAL)) {
        console.log(`  ${EFFECT_KIND_TITLE}: 本地缺少 ${EFFECT_KIND_LOCAL}（先跑 [UPDATE 1] 清洗），跳过`);
        return { added: 0, total: 0 };
    }

    const page = await bot.getPageRawTextByTitle(EFFECT_KIND_TITLE);
    if (!page?.content) throw new Error(`读不到页面 ${EFFECT_KIND_TITLE}`);

    let wiki: Record<string, { name?: string; params?: string[] | null }>;
    try {
        wiki = JSON.parse(page.content);
    } catch {
        throw new Error(`${EFFECT_KIND_TITLE} 不是合法 JSON，已跳过（不覆盖手工数据）`);
    }
    if (!wiki || typeof wiki !== 'object' || Array.isArray(wiki)) {
        throw new Error(`${EFFECT_KIND_TITLE} 顶层不是对象，已跳过`);
    }

    const local = await readJson<Record<string, LocalEffectKind>>(EFFECT_KIND_LOCAL);

    const added: string[] = [];
    for (const [id, kind] of Object.entries(local)) {
        if (id in wiki) continue;
        const name = kind?.name_jp || kind?.name || `效果 #${id}`;
        const entry: { name: string; params?: string[] | null } = { name };
        if (kind?.params) entry.params = kind.params;
        wiki[id] = entry;
        added.push(id);
    }

    if (added.length === 0) {
        console.log(`  ${EFFECT_KIND_TITLE}: 没有新效果种类（现有 ${Object.keys(wiki).length} 种）`);
        return { added: 0, total: Object.keys(wiki).length };
    }

    // 页面原本是紧凑单行 JSON，保持紧凑写回以缩小 diff
    const total = Object.keys(wiki).length;
    console.log(
        `  ${EFFECT_KIND_TITLE}: 追加 ${added.length} 个新效果种类 -> ${total} 种（${added.join(', ')}）`,
    );
    if (options.dryRun) return { added: added.length, total };

    const res = await bot.editPage(EFFECT_KIND_TITLE, JSON.stringify(wiki), {
        summary: `追加 ${added.length} 个新效果种类`,
    });
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    return { added: added.length, total };
}

// ==================== 成就 tabx：Data:成就.tabx ====================

/** 结构化比较：对象按 key 排序，忽略 JSON 空白与 key 顺序 */
const canonicalJson = (value: unknown): string =>
    JSON.stringify(value, (_key, val) => {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
            const obj = val as Record<string, unknown>;
            return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
        }
        return val;
    });

/**
 * 用解包数据重建 ``Data:成就.tabx`` 并回写。
 *
 * 线上这页是旧表（含短 id / sub / comment）；先抓下来落到 work，交给
 * ``build_achievement.py`` 按解包 ``AchievementMasterData`` 合并（保留旧 id、
 * 补 ``uid``、追加新增条目），再整体上传。内容没变则跳过。
 */
async function syncAchievementTabx(
    bot: HuijiWiki,
    options: { dryRun?: boolean } = {},
): Promise<{ rows: number; changed: boolean }> {
    const page = await bot.getPageRawTextByTitle(ACHIEVEMENT_TABX_TITLE);
    if (!page?.content) throw new Error(`读不到页面 ${ACHIEVEMENT_TABX_TITLE}`);
    mkdirSync(path.dirname(ACHIEVEMENT_TABX_WORK), { recursive: true });
    await fs.writeFile(ACHIEVEMENT_TABX_WORK, page.content, 'utf8');

    // 读取上一步落盘的线上 tabx，合并解包数据（dry-run 只预览，不落盘）
    execFileSync(
        'python',
        options.dryRun ? [ACHIEVEMENT_BUILD_SCRIPT] : [ACHIEVEMENT_BUILD_SCRIPT, '--write'],
        { cwd: ROOT, stdio: 'inherit', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } },
    );

    if (options.dryRun) {
        console.log(`  [dry-run] 已构建 ${ACHIEVEMENT_TABX_TITLE}，跳过上传`);
        return { rows: 0, changed: false };
    }

    const built = await fs.readFile(ACHIEVEMENT_TABX_WORK, 'utf8');
    const parse = (text: string): TabxPage | null => {
        try {
            return JSON.parse(text) as TabxPage;
        } catch {
            return null;
        }
    };
    const before = parse(page.content);
    const after = parse(built);
    const rows = after?.data?.length ?? 0;

    if (before && after && canonicalJson(before) === canonicalJson(after)) {
        console.log(`  ${ACHIEVEMENT_TABX_TITLE}: 无变化（${rows} 行）`);
        return { rows, changed: false };
    }

    const res = await bot.editPage(ACHIEVEMENT_TABX_TITLE, built, { summary: '按解包数据更新成就' });
    if (res.error) throw new Error(res.error.info ?? JSON.stringify(res.error));
    console.log(`  ${ACHIEVEMENT_TABX_TITLE}: 已更新（${rows} 行）`);
    return { rows, changed: true };
}

// ==================== 主逻辑 ====================

const parseArgs = () => {
    const argv = process.argv.slice(2);
    const valueOf = (flag: string): string | undefined => {
        const index = argv.indexOf(flag);
        return index >= 0 ? argv[index + 1] : undefined;
    };

    const only = valueOf('--only');
    const extraOnly = ['achievement', 'shop-condition', 'enemy-override-floor', 'map-version-label'];
    if (only && !(only in KINDS) && !extraOnly.includes(only)) {
        throw new Error(`--only 需要以下之一: ${[...Object.keys(KINDS), ...extraOnly].join(', ')}`);
    }

    const concurrencyRaw = valueOf('--concurrency');
    const concurrency = concurrencyRaw == null ? DEFAULT_CONCURRENCY : Number(concurrencyRaw);
    if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new Error('--concurrency 需要一个正整数');
    }

    const limitRaw = valueOf('--limit');
    const limit = limitRaw == null ? 0 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 0) throw new Error('--limit 需要一个非负整数');

    const kinds: KindName[] = only
        ? only in KINDS
            ? [only as KindName]
            : []
        : KIND_NAMES.filter((name) => KINDS[name].byDefault);

    return {
        kinds,
        concurrency,
        limit,
        force: argv.includes('--force'),
        dryRun: argv.includes('--dry-run'),
        achievement: !only || only === 'achievement',
        // 商店跑完顺带补条件表；单独跑时用 --only shop-condition
        shopCondition: only ? only === 'shop-condition' : kinds.includes('shop'),
        // 敌人跑完顺带补楼层映射表；单独跑时用 --only enemy-override-floor
        enemyOverrideFloor: only
            ? only === 'enemy' || only === 'enemy-override-floor'
            : kinds.includes('enemy'),
        // 地图跑完顺带补版本标注表；单独跑时用 --only map-version-label
        mapVersionLabel: only ? only === 'map' || only === 'map-version-label' : kinds.includes('map'),
    };
};

/** 角色背景故事（Data:角色故事/<风格><角色名>.json）：基础版 + 特殊风格版，觉醒版跳过 */
async function syncCharacterStory(
    bot: HuijiWiki,
    options: { dryRun: boolean; concurrency?: number; force?: boolean },
): Promise<void> {
    const pages = await buildStoryPages();
    console.log(`  角色故事页面：${pages.length} 个`);
    if (pages.length === 0) return;

    if (options.dryRun) {
        const sample = JSON.stringify(pages[0].page, null, 2);
        console.log(`  [dry-run] ${pages[0].title}（共 ${pages.length} 个）预览:`);
        console.log(sample.length > 600 ? `${sample.slice(0, 600)}…` : sample);
        return;
    }

    const { uploaded, skipped, failed } = await publishStoryPages(bot, pages, {
        concurrency: options.concurrency,
        useCache: !options.force,
    });
    console.log(`  本类完成: 上传 ${uploaded} / 跳过 ${skipped} / 失败 ${failed}`);
    if (failed > 0) throw new Error(`${failed} 个角色故事页面失败`);
}

async function main(): Promise<void> {
    const {
        kinds,
        concurrency,
        limit,
        force,
        dryRun,
        achievement,
        shopCondition,
        enemyOverrideFloor,
        mapVersionLabel,
    } = parseArgs();

    if (!WIKI_PREFIX || !WIKI_AUTHKEY) {
        throw new Error('缺少环境变量 VITE_WIKI_PREFIX / WIKI_AUTHKEY（见 .env.example）');
    }

    console.log(`命名空间: ${PAGE_NS}:  并发: ${concurrency}  模式: ${dryRun ? 'dry-run' : '上传'}`);

    if (!dryRun) console.log(`缓存: ${CACHE_SQLITE_PATH}`);

    // dry-run 不建缓存库（避免无意义地写工作区）
    const cache = dryRun ? null : SqliteCache.open(CACHE_SQLITE_PATH);
    const bot = new HuijiWiki(WIKI_PREFIX, WIKI_AUTHKEY, cache ? { cache } : {});

    if (!dryRun) {
        if (!WIKI_USERNAME || !WIKI_PASSWORD) {
            throw new Error('缺少环境变量 WIKI_USERNAME / WIKI_PASSWORD（见 .env.example）');
        }
        console.log('登录 wiki...');
        if (!(await bot.apiLogin(WIKI_USERNAME, WIKI_PASSWORD))) {
            throw new Error(`wiki 登录失败（${bot.getLastErrorMessage() || '未知原因'}），请检查 .env`);
        }
    }

    let failedTotal = 0;

    for (const kind of kinds) {
        console.log(`\n===== ${kind} =====${KINDS[kind].note ? ` (${KINDS[kind].note})` : ''}`);
        const entries = await buildEntries(kind, { limit });
        if (entries.length === 0) continue;

        if (dryRun) {
            const sample = entries[0].text;
            const preview = sample.length > 400 ? `${sample.slice(0, 400)}…` : sample;
            console.log(`  [dry-run] ${entries[0].title}（共 ${entries.length} 条）预览:`);
            console.log(`    ${preview}`);
            continue;
        }

        const { uploaded, skipped, failed } = await uploadEntries(bot, entries, {
            useCache: !force,
            concurrency,
        });
        failedTotal += failed;
        console.log(`  本类完成: 上传 ${uploaded} / 跳过 ${skipped} / 失败 ${failed}`);
    }

    // 角色手工补充表（Data:CharacterExtra.tabx）：新角色补到最前面一行
    if (kinds.includes('character')) {
        console.log(`\n===== character-extra (${CHARACTER_EXTRA_TITLE}) =====`);
        try {
            await syncCharacterExtra(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(`  × ${CHARACTER_EXTRA_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`);
        }
    }

    // 角色背景故事（Data:角色故事/<风格><角色名>.json）：基础版 + 特殊风格版，觉醒版跳过
    if (kinds.includes('character')) {
        console.log(`\n===== character-story (${STORY_PAGE_PREFIX}) =====`);
        try {
            await syncCharacterStory(bot, { dryRun, concurrency, force });
        } catch (err) {
            failedTotal++;
            console.error(`  × 角色故事同步失败: ${err instanceof Error ? err.message : err}`);
        }
    }

    // 装备手工补充表（Data:EquipmentExtra.tabx）：追加本地有、页面上没有的新装备
    if (kinds.includes('equipment')) {
        console.log(`\n===== equipment-extra (${EQUIP_EXTRA_TITLE}) =====`);
        try {
            await syncEquipmentExtra(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(`  × ${EQUIP_EXTRA_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`);
        }
    }

    // 商店手工补充表（Data:ShopCondition.tabx）：把本地新出现的条件 id 追加进去
    if (shopCondition) {
        console.log(`\n===== shop-condition (${SHOP_CONDITION_TITLE}) =====`);
        try {
            await syncShopCondition(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(`  × ${SHOP_CONDITION_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`);
        }
    }

    // 强化布怪楼层映射表：按 EffectKind 方式补本地新出现的楼层 ID，线上已有行不动
    if (enemyOverrideFloor) {
        console.log(`\n===== enemy-override-floor (${ENEMY_OVERRIDE_FLOOR_TITLE}) =====`);
        try {
            await syncEnemyOverrideFloor(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(
                `  × ${ENEMY_OVERRIDE_FLOOR_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`,
            );
        }
    }

    // 地图版本标注表：按 EffectKind 方式补本地新出现的版本 ID，线上已有文案不动
    if (mapVersionLabel) {
        console.log(`\n===== map-version-label (${MAP_VERSION_LABEL_TITLE}) =====`);
        try {
            await syncMapVersionLabel(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(
                `  × ${MAP_VERSION_LABEL_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`,
            );
        }
    }

    // 效果种类名表（Data:EffectKind.json）：把解包里出现、页面上没有的新效果种类补进去
    if (kinds.includes('skill')) {
        console.log(`\n===== effect-kind (${EFFECT_KIND_TITLE}) =====`);
        try {
            await syncEffectKind(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(`  × ${EFFECT_KIND_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`);
        }
    }

    // 成就 tabx（Data:成就.tabx）：按解包重建后整体回写
    if (achievement) {
        console.log(`\n===== achievement (${ACHIEVEMENT_TABX_TITLE}) =====`);
        try {
            await syncAchievementTabx(bot, { dryRun });
        } catch (err) {
            failedTotal++;
            console.error(`  × ${ACHIEVEMENT_TABX_TITLE} 同步失败: ${err instanceof Error ? err.message : err}`);
        }
    }

    cache?.close();
    console.log(failedTotal > 0 ? `\n完成，但有 ${failedTotal} 个条目失败` : '\n全部完成');
    if (failedTotal > 0) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((err) => {
        console.error('脚本执行失败:', err);
        process.exitCode = 1;
    });
}
