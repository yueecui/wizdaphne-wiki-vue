<template>
    <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-2">
            <NSelect
                v-model:value="versionId"
                :options="versionOptions"
                clearable
                filterable
                placeholder="地图版本"
                class="w-56!"
            />
            <NInput
                v-model:value="keyword"
                clearable
                placeholder="敌群 ID / 地图名 / 层名"
                class="w-64!"
            />
            <NButton size="small" type="error" @click="resetFilter">重置</NButton>
        </div>

        <div>共有 {{ filtered.length }} 个符合条件的敌群</div>

        <div v-if="filtered.length" class="flex flex-col gap-3">
            <NPagination v-model:page="page" :page-count="pageCount" />

            <div class="overflow-x-auto">
                <table class="wikitable w-full table-fixed! text-center m-0!">
                    <thead class="sticky top-0 z-10">
                        <tr>
                            <th class="w-[9em]">敌群</th>
                            <th class="w-[8em]">分类</th>
                            <th class="w-[5em]">队伍数</th>
                            <th class="w-[22em]">关联地图 / 层</th>
                            <th>敌人预览</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr
                            v-for="pool in pageRows"
                            :key="pool.id"
                            class="cursor-pointer hover:bg-[#3a312a]! transition-colors select-none"
                            @click="open(pool.id)"
                        >
                            <td class="whitespace-nowrap">{{ pool.id }}</td>
                            <td class="whitespace-nowrap">
                                <div class="flex flex-wrap items-center justify-center gap-1">
                                    <span>{{ pool.category || '常规编队' }}</span>
                                    <NTag
                                        v-if="pool.notorious"
                                        size="tiny"
                                        type="error"
                                        :bordered="false"
                                    >
                                        {{ pool.notorious_label || '恶名昭彰的魔物' }}
                                    </NTag>
                                </div>
                            </td>
                            <td>{{ pool.row_count }}</td>
                            <td class="text-left">
                                <div
                                    class="break-words"
                                    :class="pool.floors.length ? undefined : 'opacity-40'"
                                >
                                    {{ floorText(pool) }}
                                </div>
                            </td>
                            <td class="text-left">
                                <div class="flex flex-wrap items-center gap-1">
                                    <NTag
                                        v-for="enemy in previewEnemies(pool)"
                                        :key="enemy.enemy_id"
                                        size="small"
                                        :bordered="false"
                                        class="cursor-pointer!"
                                        @click.stop="openEnemy(enemy.enemy_id)"
                                    >
                                        {{ store.enemyNameOf(enemy.enemy_id) }}
                                    </NTag>
                                    <span v-if="restCount(pool) > 0" class="text-xs opacity-60">
                                        +{{ restCount(pool) }}
                                    </span>
                                    <span v-if="!pool.normal_enemies.length && !pool.notorious_enemies.length" class="opacity-40">
                                        —
                                    </span>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <NPagination v-model:page="page" :page-count="pageCount" />
        </div>

        <EnemyPoolModal v-model:show="modal" :pool-id="currentId" :version-id="versionId" />
        <EnemyModal v-model:show="enemyModal" :enemy-id="enemyId" />
    </div>
</template>

<script setup lang="ts">
import { NButton, NInput, NPagination, NSelect, NTag } from 'naive-ui';
import { computed, ref, watch } from 'vue';
import EnemyModal from './EnemyModal.vue';
import EnemyPoolModal from './EnemyPoolModal.vue';
import { useDataV2Store } from './dataV2Store';
import { usePersistentRef } from './dataV2Settings';
import type { RawEnemyPool, RawMapEnemyRef } from '../../stores/wikiData';

defineOptions({ name: '敌群面板' });

const PAGE_SIZE = 20;
/** 列表里敌人预览最多显示多少个，剩下的用 +N 收尾 */
const PREVIEW_LIMIT = 10;

const store = useDataV2Store();

const keyword = usePersistentRef('pool.keyword', '');
const versionId = usePersistentRef<string | null>('pool.versionId', null);
const page = ref(1);

const modal = ref(false);
const currentId = ref<number | null>(null);

const open = (id: number) => {
    currentId.value = id;
    modal.value = true;
};

const enemyModal = ref(false);
const enemyId = ref<number | null>(null);
/** 列表里的 enemy_id 是变体 id，modal 要传图鉴分类 id */
const openEnemy = (id: number) => {
    const categoryId = store.enemyCategoryIdOf(id);
    if (categoryId == null) return;
    enemyId.value = categoryId;
    enemyModal.value = true;
};

const availableVersionIds = computed(
    () => new Set(store.enemyPools.flatMap((pool) => store.poolVersionIds(pool))),
);

const versionOptions = computed(() => {
    const seen = new Map<string, string>();
    for (const category of store.mapCategories) {
        for (const version of category.versions ?? []) {
            if (!availableVersionIds.value.has(version.id)) continue;
            seen.set(version.id, store.mapVersionLabelOf(category.id, version.id));
        }
    }
    return [...seen.entries()].map(([value, label]) => ({ value, label }));
});

const filtered = computed(() => {
    const kw = keyword.value.trim().toLowerCase();
    return store.enemyPools.filter((pool) => {
        if (versionId.value != null && !store.poolVersionIds(pool).includes(versionId.value)) return false;
        if (!kw) return true;
        if (String(pool.id).includes(kw)) return true;
        if (pool.notorious_label?.toLowerCase().includes(kw)) return true;
        return pool.floors.some((floor) => `${floor.map_name} ${floor.name}`.toLowerCase().includes(kw));
    });
});

const pageRows = computed(() =>
    filtered.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE),
);

const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)));

watch(filtered, () => {
    page.value = 1;
});
watch(versionOptions, (options) => {
    if (versionId.value && !options.some((option) => option.value === versionId.value)) versionId.value = null;
});

/** 只显示能确定的层；同一地图的多个层合并，避免长串重复地图名 */
const floorText = (pool: RawEnemyPool) => {
    if (!pool.floors.length) return '—';
    const byMap = new Map<string, string[]>();
    for (const floor of pool.floors) {
        const names = byMap.get(floor.map_name) ?? [];
        names.push(floor.name);
        byMap.set(floor.map_name, names);
    }
    return [...byMap.entries()]
        .map(([mapName, names]) => `${mapName} · ${names.join(' / ')}`)
        .join('；');
};

/** 敌人预览：优先取当前版本明细，旧缓存 / 条件版本没有 variants 时按 formation 现算 */
const activeVariant = (pool: RawEnemyPool) =>
    versionId.value ? (pool.variants ?? []).find((item) => item.version_id === versionId.value) ?? null : null;

const matchesRowVersion = (pool: RawEnemyPool, row: RawEnemyPool['formations'][number]) => {
    const version = versionId.value;
    if (!version) return true;
    return pool.floors.some((floor) =>
        store.matchesMapVersion(store.mapFloorById.get(floor.id)?.map_id ?? null, version, row),
    );
};

const versionRefs = (pool: RawEnemyPool) => {
    const variant = activeVariant(pool);
    if (variant) return { normal: variant.normal_enemies, notorious: variant.notorious_enemies };

    const normal = new Map<number, RawMapEnemyRef>();
    const notorious = new Map<number, RawMapEnemyRef>();
    const add = (bucket: Map<number, RawMapEnemyRef>, id: number, lo: number, hi: number) => {
        const current = bucket.get(id);
        if (current) {
            current.lv_min = Math.min(current.lv_min, lo);
            current.lv_max = Math.max(current.lv_max, hi);
            current.rows += 1;
            return;
        }
        bucket.set(id, { enemy_id: id, lv_min: lo, lv_max: hi, rows: 1 });
    };
    for (const row of pool.formations ?? []) {
        if (!matchesRowVersion(pool, row)) continue;
        for (const member of row.members) {
            add(member.notorious ? notorious : normal, member.enemy_id, member.lv_min, member.lv_max);
        }
    }
    return { normal: [...normal.values()], notorious: [...notorious.values()] };
};

const previewEnemies = (pool: RawEnemyPool): RawMapEnemyRef[] => {
    const refs = versionRefs(pool);
    return [...refs.normal, ...refs.notorious].slice(0, PREVIEW_LIMIT);
};

const restCount = (pool: RawEnemyPool) => {
    const refs = versionRefs(pool);
    return Math.max(0, refs.normal.length + refs.notorious.length - PREVIEW_LIMIT);
};

const resetFilter = () => {
    versionId.value = null;
    keyword.value = '';
};
</script>
