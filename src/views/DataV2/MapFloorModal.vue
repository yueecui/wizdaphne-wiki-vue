<template>
    <ThemeConfigProvider>
        <NModal :show="show" @update:show="onShowUpdate" @esc="close" @mask-click="close">
            <div class="w-[95vw] md:w-[1080px] max-h-[88vh] m-auto flex flex-col huiji-css-hook bg-transparent!">
                <div class="flex flex-col min-h-0 bg-[#312721]! border! border-[#463d38]! rounded">
                    <div class="shrink-0 bg-[#312721] px-4 pt-3 pb-2 border-b! border-[#463d38]!">
                        <div class="flex items-start gap-3">
                            <div class="flex-1 min-w-0">
                                <div class="text-sm text-light">{{ floor?.map_name || '地图' }}</div>
                                <div class="text-2xl md:text-3xl text-light font-bold break-words">
                                    {{ floor?.name ?? '层详情' }}
                                </div>
                                <div class="text-sm text-gray-400">
                                    ID {{ floorId ?? '—' }}
                                    <template v-if="floor">· 区域 {{ floor.area_id }}</template>
                                </div>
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
                            <div class="flex items-center gap-3 shrink-0">
                                <NButton size="tiny" quaternary @click="close">关闭</NButton>
                            </div>
                        </div>
                    </div>

                    <div class="flex-1 min-h-0 overflow-y-auto thin-scrollbar p-4">
                        <NEmpty v-if="!floor" description="未选择层" />
                        <div v-else class="flex flex-col gap-4 text-sm">
                            <NTabs v-model:value="activeTab" type="card" size="small">
                                <NTabPane
                                    name="enemies"
                                    :tab="`敌人（${normalRefs.length + notoriousRefs.length}）`"
                                >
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
                                                            <template v-if="!row.relic">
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
                                                    {{ hasNotorious ? '恶名昭彰的魔物（NM）' : '定点强敌' }}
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

                                <NTabPane name="formations" :tab="`敌群（${formationGroups.length}）`">
                                    <div class="flex flex-col gap-4">
                                        <div
                                            v-for="group in formationGroups"
                                            :key="group.id"
                                            class="flex flex-col gap-2"
                                        >
                                            <div class="flex items-center gap-2">
                                                <span class="text-light font-bold">敌群 {{ group.id }}</span>
                                                <span
                                                    class="text-xs"
                                                    :class="
                                                        group.category === '常规编队'
                                                            ? 'opacity-60'
                                                            : 'text-amber-300'
                                                    "
                                                >
                                                    {{ group.category }}
                                                </span>
                                                <span class="text-xs opacity-60">{{ group.formations.length }} 行</span>
                                            </div>
                                            <MapFormationTable :formations="group.formations" />
                                        </div>
                                        <div v-if="!formationGroups.length" class="text-xs opacity-60">无</div>
                                    </div>
                                </NTabPane>
                            </NTabs>
                        </div>
                    </div>
                </div>
            </div>
        </NModal>

        <EnemyModal v-if="enemyModal" v-model:show="enemyModal" :enemy-id="enemyId" :enemy-variant-id="enemyVariantId" />
        <SkillModal v-model:show="skillModal" :identification="skillIdentification" />
    </ThemeConfigProvider>
</template>

<script setup lang="ts">
import { NButton, NEmpty, NModal, NSelect, NTabPane, NTabs, NTag } from 'naive-ui';
import { computed, ref, watch } from 'vue';
import ThemeConfigProvider from '../../layout/ThemeConfigProvider.vue';
import EnemyModal from './EnemyModal.vue';
import MapFormationTable from './MapFormationTable.vue';
import SkillModal from './SkillModal.vue';
import { useDataV2Store } from './dataV2Store';
import type { RawMapEnemyRef, RawMapFormation } from '../../stores/wikiData';
import type { RelicDoc } from './relicTypes';

defineOptions({ name: '地图层详情Modal' });

const props = defineProps<{ show: boolean; floorId: number | null; versionId?: string | null }>();
const emit = defineEmits<{ 'update:show': [value: boolean] }>();

const store = useDataV2Store();

/** 弹窗内版本独立：打开时取一次页面筛选值，之后切换不回写页面 */
const localVersionId = ref<string | null>(props.versionId ?? null);
watch(
    () => [props.show, props.floorId] as const,
    ([show]) => {
        if (show) localVersionId.value = props.versionId ?? null;
    },
    { immediate: true },
);

const floor = computed(() => (props.floorId == null ? null : (store.mapFloorById.get(props.floorId) ?? null)));
const selectedVersionIds = computed(() => store.versionIdsForSelection(localVersionId.value));
const activeVariant = computed(() =>
    localVersionId.value
        ? (floor.value?.variants ?? []).find((item) => selectedVersionIds.value.includes(item.version_id)) ?? null
        : null,
);
const versionOptions = computed(() => {
    const floorRow = floor.value;
    if (!floorRow) return [];
    const ids = new Set(
        store.floorVersionIds(floorRow.id).filter((id) => store.floorVersionHasPool(floorRow.id, id)),
    );
    if (localVersionId.value) {
        for (const id of selectedVersionIds.value) {
            if (store.floorVersionHasPool(floorRow.id, id)) ids.add(id);
        }
    }
    return store.versionOptions.filter((option) => option.ids.some((id) => ids.has(id)));
});

/** 卡片页签：敌人 / 敌群（样式对齐敌群 modal） */
const activeTab = ref('enemies');

const levelText = (enemy: RawMapEnemyRef) =>
    enemy.lv_min === enemy.lv_max ? String(enemy.lv_min) : `${enemy.lv_min}-${enemy.lv_max}`;

const enemyName = (id: number) => store.enemyNameOf(id);

/**
 * 敌群按 formation_id 分组：百分比按同一敌群计算才有参考意义。
 * 来源有两部分：
 *  - 本层自身的 formations（常规编队，写在 map.json 的层里）；
 *  - 通过 `enemyPools[].floors` 关联到本层的敌群编队：场景布怪这类 prefab
 *    布怪只写进 enemyPool、不回写 map.json，必须单独并进来，否则地图页看不到。
 * 两组都按 formation_id 归并到一起，避免同一敌群被拆成两块。
 */
const formationGroups = computed(() => {
    const groups = new Map<number, RawMapFormation[]>();
    const categories = new Map<number, string>();
    const push = (row: RawMapFormation, category: string) => {
        if (
            !selectedVersionIds.value.some((id) =>
                store.matchesMapVersion(floor.value?.map_id, id, row),
            )
        ) return;
        const list = groups.get(row.formation_id) ?? [];
        list.push(row);
        groups.set(row.formation_id, list);
        if (!categories.has(row.formation_id)) categories.set(row.formation_id, category);
    };

    // 本层自身的常规编队（build_pools 也会把它们写进 enemyPool，先记下 id 避免重复）
    const ownIds = new Set<number>();
    for (const row of floor.value?.formations ?? []) {
        ownIds.add(row.formation_id);
        push(row, '常规编队');
    }

    // 只补本层没有的编队：场景布怪等 prefab 布怪只存在于 enemyPool，靠 floors 关联到本层
    const floorId = props.floorId;
    if (floorId != null) {
        for (const pool of store.enemyPools ?? []) {
            if (!(pool.floors ?? []).some((f) => f.id === floorId)) continue;
            for (const row of pool.formations ?? []) {
                if (ownIds.has(row.formation_id)) continue;
                push(row, pool.category || '常规编队');
            }
        }
    }

    return [...groups.entries()].map(([id, formations]) => ({
        id,
        formations,
        category: categories.get(id) ?? '常规编队',
    }));
});

/** 当前版本下真正参与刷新的编队行；敌人 tab 从这里现算，和敌群弹窗保持一致 */
const versionFormations = computed(() => formationGroups.value.flatMap((group) => group.formations));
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
    for (const row of versionFormations.value) {
        for (const member of row.members) {
            add(member.notorious ? notorious : normal, member);
        }
    }
    return { normal: [...normal.values()], notorious: [...notorious.values()] };
});
const hasFormationData = computed(() => versionFormations.value.length > 0);
const normalRefs = computed(() =>
    hasFormationData.value
        ? refsFromFormations.value.normal
        : activeVariant.value?.normal_enemies ?? floor.value?.normal_enemies ?? [],
);
const notoriousRefs = computed(() =>
    hasFormationData.value
        ? refsFromFormations.value.notorious
        : activeVariant.value?.notorious_enemies ?? floor.value?.notorious_enemies ?? [],
);
const hasNotorious = computed(() => notoriousRefs.value.length > 0);

/** 普通怪物表：图鉴ID / 名字 / 种族 / 属性 / 弱点 / 遗物 */
const rows = computed(() => {
    const floorRow = floor.value;
    if (!floorRow) return [];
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
            front: store.inFrontRow(versionFormations.value, ref.enemy_id),
        };
    });
});

const enemyModal = ref(false);
const enemyId = ref<number | null>(null);
/** 从楼层点开时带上实例（变体）id，让敌人 modal 自动定位到该变体 */
const enemyVariantId = ref<number | null>(null);
/** enemy_id 是变体 id，modal 要传图鉴分类 id */
const openEnemy = (categoryId: number | null, variantId: number | null = null) => {
    if (categoryId == null) return;
    enemyId.value = categoryId;
    enemyVariantId.value = variantId;
    enemyModal.value = true;
};

const openEnemyByVariant = (id: number) => openEnemy(store.enemyCategoryIdOf(id), id);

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
