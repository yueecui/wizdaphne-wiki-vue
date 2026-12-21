<template>
    <ThemeConfigProvider>
        <NModal :show="show" @update:show="onShowUpdate" @esc="close" @mask-click="close">
            <div class="w-[95vw] md:w-[1080px] max-h-[88vh] m-auto flex flex-col huiji-css-hook bg-transparent!">
                <div class="flex flex-col min-h-0 bg-[#312721]! border! border-[#463d38]! rounded">
                    <div class="shrink-0 bg-[#312721] px-4 pt-3 pb-2 border-b! border-[#463d38]!">
                        <div class="flex items-start gap-3">
                            <div class="flex-1 min-w-0">
                                <div class="text-2xl md:text-3xl text-light font-bold break-words">
                                    敌群 {{ poolId ?? '—' }}
                                </div>
                                <div class="flex flex-wrap items-center gap-2 text-sm text-gray-400">
                                    <span>ID {{ poolId ?? '—' }}</span>
                                    <template v-if="pool">
                                        <span>{{ pool.category || '常规编队' }}</span>
                                        <NTag v-if="hasNotorious" size="tiny" type="error" :bordered="false">
                                            {{ activeVariant?.notorious_label || pool.notorious_label || '恶名昭彰的魔物' }}
                                        </NTag>
                                    </template>
                                </div>
                                <div v-if="pool" class="text-sm text-gray-400 mt-2">
                                    <template v-if="pool.floors.length">
                                        <template v-for="(floor, index) in pool.floors" :key="floor.id">
                                            <span v-if="index" class="mx-1 opacity-60">/</span>
                                            <a
                                                class="cursor-pointer text-blue-400 hover:underline"
                                                @click="openFloor(floor.id)"
                                            >
                                                {{ floor.map_name }} · {{ floor.name }}
                                            </a>
                                        </template>
                                    </template>
                                    <template v-else>无关联地图</template>
                                    <div class="mt-2 flex items-center gap-2">
                                        <span class="text-xs opacity-60">版本</span>
                                        <NSelect
                                            v-model:value="localVersionId"
                                            :options="versionOptions"
                                            clearable
                                            filterable
                                            size="small"
                                            placeholder="地图版本"
                                            class="w-56!"
                                        />
                                    </div>
                                </div>
                            </div>
                            <div class="flex items-center gap-3 shrink-0">
                                <NButton
                                    v-if="canEdit"
                                    size="tiny"
                                    quaternary
                                    @click="showRaw = !showRaw"
                                >
                                    {{ showRaw ? '隐藏 JSON' : '原始 JSON' }}
                                </NButton>
                                <NButton size="tiny" quaternary @click="close">关闭</NButton>
                            </div>
                        </div>
                    </div>

                    <div class="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-4">
                        <NEmpty v-if="!pool" description="未选择敌群" />
                        <div v-else class="flex flex-col text-sm">
                            <NTabs v-model:value="activeTab" type="card" size="small">
                                <NTabPane name="enemies" :tab="`敌人（${rows.length + notoriousRefs.length}）`">
                                    <div class="flex flex-col gap-4">
                                        <div class="flex flex-col gap-2">
                                            <table v-if="rows.length" class="wikitable w-full m-0! text-center">
                                                <thead>
                                                    <tr>
                                                        <th class="w-[5em]">图鉴ID</th>
                                                        <th class="w-[12em]">名字</th>
                                                        <th class="w-[8em]">种族</th>
                                                        <th class="w-[8em]">属性</th>
                                                        <th class="w-[8em]">弱点</th>
                                                        <th>遗物</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    <tr v-for="row in rows" :key="row.id">
                                                        <td class="whitespace-nowrap">
                                                            <template v-if="row.no != null">{{ row.no }}</template>
                                                            <span v-else class="opacity-40">—</span>
                                                        </td>
                                                        <td class="text-left">
                                                            <a
                                                                class="cursor-pointer text-blue-400 hover:underline"
                                                                @click="openEnemy(row.categoryId, row.id)"
                                                            >
                                                                {{ row.name }}
                                                            </a>
                                                            <!-- 变体专属名（例如 1033 的「人斩罗刹月桃」） -->
                                                            <div v-if="row.alias" class="text-xs text-amber-200/90">
                                                                {{ row.alias }}
                                                            </div>
                                                        </td>
                                                        <td class="whitespace-nowrap">{{ row.race }}</td>
                                                        <td class="whitespace-nowrap" :class="row.attrs === '—' ? 'opacity-40' : undefined">
                                                            {{ row.attrs }}
                                                        </td>
                                                        <td class="whitespace-nowrap" :class="row.weaks === '—' ? 'opacity-40' : undefined">
                                                            {{ row.weaks }}
                                                        </td>
                                                        <td class="text-left">
                                                            <template v-if="!pool.floors.length">
                                                                <span class="text-xs opacity-60">（未关联地图）</span>
                                                            </template>
                                                            <template v-else-if="!row.relic">
                                                                <span class="text-xs opacity-60">（无遗物）</span>
                                                            </template>
                                                            <template v-else-if="!row.front">
                                                                <span class="text-xs opacity-60">（不会出现在第一排）</span>
                                                            </template>
                                                            <template v-else>
                                                                <a
                                                                    class="cursor-pointer hover:text-light"
                                                                    @click="openSkill(row.relic)"
                                                                >
                                                                    {{ row.relic.name ?? '—' }}
                                                                </a>
                                                            </template>
                                                        </td>
                                                    </tr>
                                                </tbody>
                                            </table>
                                            <div v-else class="text-xs opacity-60">无</div>
                                        </div>

                                        <div v-if="notoriousRefs.length" class="flex flex-col gap-2">
                                            <div class="flex items-center gap-2">
                                                <span class="text-light font-bold">
                                                    {{ hasNotorious ? '恶名昭彰的魔物（NM）' : '强敌' }}
                                                </span>
                                                <span class="text-xs opacity-60">{{ notoriousRefs.length }} 种</span>
                                            </div>
                                            <div class="flex flex-wrap gap-1">
                                                <NTag
                                                    v-for="enemy in notoriousRefs"
                                                    :key="enemy.enemy_id"
                                                    size="small"
                                                    type="error"
                                                    :bordered="false"
                                                    class="cursor-pointer!"
                                                    @click="openEnemyByVariant(enemy.enemy_id)"
                                                >
                                                    {{ enemyName(enemy.enemy_id) }} Lv{{ levelText(enemy) }}
                                                </NTag>
                                            </div>
                                        </div>
                                    </div>
                                </NTabPane>

                                <NTabPane name="formations" :tab="`敌群（${formations.length}）`">
                                    <div class="flex flex-col gap-2">
                                        <MapFormationTable :formations="formations" />
                                    </div>
                                </NTabPane>

                                <NTabPane name="spawns" :tab="`场景点位（${sceneSpawns.length}）`">
                                    <div v-if="sceneSpawns.length" class="flex flex-col gap-2">
                                        <table class="wikitable w-full m-0! text-center">
                                            <thead>
                                                <tr>
                                                    <th>楼层</th>
                                                    <th>固定ID</th>
                                                    <th>对象</th>
                                                    <th>概率</th>
                                                    <th>27×27 格坐标</th>
                                                    <th>标记</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                <tr v-for="(spawn, index) in sceneSpawns" :key="index">
                                                    <td class="text-left whitespace-nowrap" :title="`楼层ID ${spawn.floor_id ?? '—'}`">
                                                        {{ floorLabel(spawn) }}
                                                    </td>
                                                    <td class="whitespace-nowrap">{{ spawn.fixed_id || '—' }}</td>
                                                    <td class="text-left">{{ spawn.game_object || '—' }}</td>
                                                    <td class="whitespace-nowrap">{{ spawn.probability ?? '—' }}</td>
                                                    <td class="text-left whitespace-nowrap">{{ gridPositionsText(spawn) }}</td>
                                                    <td class="whitespace-nowrap">
                                                        <template v-if="spawn.is_notorious || spawn.is_arena">
                                                            <NTag v-if="spawn.is_notorious" size="tiny" type="error" :bordered="false">NM</NTag>
                                                            <NTag v-if="spawn.is_arena" size="tiny" type="warning" :bordered="false">竞技场</NTag>
                                                        </template>
                                                        <span v-else class="opacity-40">—</span>
                                                    </td>
                                                </tr>
                                            </tbody>
                                        </table>
                                        <div class="text-xs opacity-60">
                                            27×27 格坐标 = (坐标 + 原点偏移) / 3；带 * 表示超出该层地图范围。NM 行来自刷新调度，概率为权重。
                                        </div>
                                    </div>
                                    <NEmpty v-else description="无场景布怪点位" />
                                </NTabPane>
                            </NTabs>

                            <pre
                                v-if="showRaw"
                                class="shrink-0 mt-4 text-xs p-2 rounded bg-black/20 whitespace-pre-wrap break-all"
                            >{{ raw }}</pre>
                        </div>
                    </div>
                </div>
            </div>
        </NModal>

        <EnemyModal v-model:show="enemyModal" :enemy-id="enemyId" :enemy-variant-id="enemyVariantId" />
        <MapFloorModal v-model:show="floorModal" :floor-id="floorId" :version-id="localVersionId" />
        <SkillModal v-model:show="skillModal" :identification="skillIdentification" />
    </ThemeConfigProvider>
</template>

<script setup lang="ts">
import { NButton, NEmpty, NModal, NSelect, NTabPane, NTabs, NTag } from 'naive-ui';
import { computed, ref, watch } from 'vue';
import { MwConfig } from '../../huiji/MwConfig';
import ThemeConfigProvider from '../../layout/ThemeConfigProvider.vue';
import { useWikiDataStore } from '../../stores/wikiData';
import type { RawMapEnemyRef, RawMapFormation, RawSceneSpawn } from '../../stores/wikiData';
import EnemyModal from './EnemyModal.vue';
import MapFloorModal from './MapFloorModal.vue';
import MapFormationTable from './MapFormationTable.vue';
import SkillModal from './SkillModal.vue';
import { useDataV2Store } from './dataV2Store';
import type { RelicDoc } from './relicTypes';

defineOptions({ name: '敌群详情Modal' });

const props = defineProps<{ show: boolean; poolId: number | null; versionId?: string | null }>();
const emit = defineEmits<{ 'update:show': [value: boolean] }>();

const store = useDataV2Store();
const wiki = useWikiDataStore();
const canEdit = MwConfig.getInstance().canEdit;

const showRaw = ref(false);
/** 原始文档（IndexedDB 里存的那份，长键，含 members[].pos_x/pos_y） */
const raw = computed(() => {
    const id = props.poolId;
    if (id == null) return '';
    const doc = wiki.enemyPools.find((row) => row.id === id);
    return doc ? JSON.stringify(doc, null, 1) : '';
});

/** 弹窗内版本独立：打开时取一次页面筛选值，之后切换不回写页面 */
const localVersionId = ref<string | null>(props.versionId ?? null);
watch(
    () => [props.show, props.poolId] as const,
    ([show]) => {
        if (show) localVersionId.value = props.versionId ?? null;
    },
    { immediate: true },
);

const pool = computed(() => (props.poolId == null ? null : (store.enemyPoolById.get(props.poolId) ?? null)));
const selectedVersionIds = computed(() => store.versionIdsForSelection(localVersionId.value));
const sceneSpawns = computed(() => pool.value?.scene_spawns ?? []);
const floorLabel = (spawn: RawSceneSpawn) => {
    const parts = [spawn.map_name, spawn.floor_name].filter(Boolean);
    return parts.length ? [...new Set(parts)].join(' / ') : String(spawn.floor_id ?? '—');
};
const gridPositionsText = (spawn: RawSceneSpawn) =>
    (spawn.grid_positions ?? [])
        .map((point) => `(${point.x}, ${point.y})${point.in_map === false ? '*' : ''}`)
        .join(' / ') || '—';

const activeVariant = computed(() =>
    localVersionId.value
        ? (pool.value?.variants ?? []).find((item) => selectedVersionIds.value.includes(item.version_id)) ?? null
        : null,
);

const poolMapIds = computed(() => {
    const ids = new Set<number>();
    for (const floor of pool.value?.floors ?? []) {
        const mapId = store.mapFloorById.get(floor.id)?.map_id;
        if (mapId != null) ids.add(mapId);
    }
    return [...ids];
});

const rowsOfVersion = (selection: string | null) => {
    const ids = store.versionIdsForSelection(selection);
    if (!ids.length) return pool.value?.formations ?? [];
    return (pool.value?.formations ?? []).filter((row) =>
        ids.some((id) => poolMapIds.value.some((mapId) => store.matchesMapVersion(mapId, id, row))),
    );
};

/** 只列这个敌群真正有编队 / 敌人明细的版本，避免空版本显示合并敌人却没有编队 */
const versionOptions = computed(() => {
    const poolRow = pool.value;
    if (!poolRow) return [];
    const ids = new Set(store.poolVersionIds(poolRow));
    if (localVersionId.value) {
        for (const id of selectedVersionIds.value) {
            if (store.poolVersionHasData(poolRow, id)) ids.add(id);
        }
    }
    return store.versionOptions.filter((option) => option.ids.some((id) => ids.has(id)));
});

/** 版本选择同时认 version_id 与版本上标注的 condition_ids */
const formations = computed(() => {
    const rows = activeVariant.value?.formations?.length ? activeVariant.value.formations : pool.value?.formations ?? [];
    if (!localVersionId.value) return rows;
    return rowsOfVersion(localVersionId.value);
});

const refsFromFormations = computed(() => {
    const normal = new Map<number, RawMapEnemyRef>();
    const notorious = new Map<number, RawMapEnemyRef>();
    const add = (bucket: Map<number, RawMapEnemyRef>, member: RawMapFormation['members'][number]) => {
        const current = bucket.get(member.enemy_id);
        if (current) {
            current.lv_min = Math.min(current.lv_min, member.lv_min);
            current.lv_max = Math.max(current.lv_max, member.lv_max);
            current.rows += 1;
            return;
        }
        bucket.set(member.enemy_id, {
            enemy_id: member.enemy_id,
            lv_min: member.lv_min,
            lv_max: member.lv_max,
            rows: 1,
        });
    };
    for (const row of formations.value) {
        for (const member of row.members) {
            add(member.notorious ? notorious : normal, member);
        }
    }
    return { normal: [...normal.values()], notorious: [...notorious.values()] };
});
const hasFormationData = computed(() => formations.value.length > 0);
const normalRefs = computed(() => {
    if (hasFormationData.value) return refsFromFormations.value.normal;
    // 选了版本却没有编队时不再回退到合并列表，避免敌人与敌群信息不一致
    return localVersionId.value ? activeVariant.value?.normal_enemies ?? [] : pool.value?.normal_enemies ?? [];
});
const notoriousRefs = computed(() => {
    if (hasFormationData.value) return refsFromFormations.value.notorious;
    return localVersionId.value ? activeVariant.value?.notorious_enemies ?? [] : pool.value?.notorious_enemies ?? [];
});
const hasNotorious = computed(
    () => notoriousRefs.value.length > 0 || (activeVariant.value?.notorious ?? pool.value?.notorious ?? false),
);

/** 卡片页签：敌人 / 敌群（样式对齐敌人 modal） */
const activeTab = ref('enemies');

const rows = computed(() => {
    const poolRow = pool.value;
    if (!poolRow) return [];
    return normalRefs.value.map((ref) => {
        const hit = store.enemyVariantById.get(ref.enemy_id);
        const enemy = hit?.enemy;
        const no = enemy?.no ?? null;
        return {
            id: ref.enemy_id,
            categoryId: enemy?.id ?? null,
            no,
            name: enemyName(ref.enemy_id),
            // 变体专属名（与分类不同名的形态），没有则空
            alias: store.enemyVariantName(hit?.variant),
            race: enemy?.race.name ?? '—',
            attrs: (enemy?.attribute ?? []).map((item) => item.name).filter(Boolean).join(' / ') || '—',
            weaks: (enemy?.weak ?? []).map((item) => item.name).filter(Boolean).join(' / ') || '—',
            relic: no == null ? null : (store.relicByMonsterNo.get(no) ?? null),
            front: store.inFrontRow(formations.value, ref.enemy_id),
        };
    });
});

const levelText = (enemy: RawMapEnemyRef) =>
    enemy.lv_min === enemy.lv_max ? String(enemy.lv_min) : `${enemy.lv_min}-${enemy.lv_max}`;

const enemyName = (id: number) => store.enemyNameOf(id);

const enemyModal = ref(false);
const enemyId = ref<number | null>(null);
/** 从敌群点开时带上实例（变体）id，让敌人 modal 自动定位到该变体 */
const enemyVariantId = ref<number | null>(null);

const openEnemy = (categoryId: number | null, variantId: number | null = null) => {
    if (categoryId == null) return;
    enemyId.value = categoryId;
    enemyVariantId.value = variantId;
    enemyModal.value = true;
};

/** 列表里的 enemy_id 是变体 id，modal 要传图鉴分类 id + 实例 id */
const openEnemyByVariant = (id: number) => openEnemy(store.enemyCategoryIdOf(id), id);

const floorModal = ref(false);
const floorId = ref<number | null>(null);
const openFloor = (id: number) => {
    floorId.value = id;
    floorModal.value = true;
};

const skillModal = ref(false);
const skillIdentification = ref<number | null>(null);
const openSkill = (relic: RelicDoc | null) => {
    if (relic?.skill_id == null) return;
    skillIdentification.value = relic.skill_id;
    skillModal.value = true;
};

const close = () => emit('update:show', false);
const onShowUpdate = (value: boolean) => emit('update:show', value);
</script>
