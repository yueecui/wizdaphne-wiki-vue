<template>
    <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-2">
            <NSelect
                v-model:value="mapId"
                :options="mapOptions"
                clearable
                filterable
                placeholder="地图分类"
                class="w-56!"
            />
            <NSelect
                v-model:value="versionId"
                :options="versionOptions"
                clearable
                placeholder="地图版本"
                class="w-56!"
            />
            <NInput v-model:value="keyword" clearable placeholder="搜索层名 / 地图名 / 层 ID" class="w-64!" />
            <NCheckbox v-model:checked="enemyOnly">只看有敌人的层</NCheckbox>
            <NButton size="small" type="error" @click="resetFilter">重置</NButton>
        </div>

        <div>共有 {{ filtered.length }} 层</div>

        <div v-if="filtered.length" class="flex flex-col gap-3">
            <NPagination v-model:page="page" :page-count="pageCount" />

            <div class="overflow-x-auto">
                <table class="wikitable w-full table-fixed! text-center m-0!">
                    <thead class="sticky top-0 z-10">
                        <tr>
                            <th>地图 / 层</th>
                            <th class="w-[8em]">敌人种类</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr
                            v-for="floor in pageRows"
                            :key="floor.id"
                            class="cursor-pointer hover:bg-[#3a312a]! transition-colors select-none"
                            @click="open(floor.id)"
                            @contextmenu.prevent="showMenu($event, floor)"
                        >
                            <td class="text-left">
                                <div>{{ floor.name || '（未命名）' }}</div>
                                <div class="text-xs opacity-60">
                                    {{ floor.map_name ? `${floor.map_name} · ` : '' }}ID {{ floor.id }}
                                </div>
                                <div v-if="versionIds(floor).length" class="flex flex-wrap gap-1 mt-1">
                                    <NTag
                                        v-for="id in versionIds(floor)"
                                        :key="id"
                                        size="tiny"
                                        :bordered="false"
                                        :type="versionId === id ? 'success' : 'default'"
                                    >
                                        {{ versionLabel(floor, id) }}
                                    </NTag>
                                </div>
                            </td>
                            <td>{{ floor.normal_enemies.length }} 种</td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <NPagination v-model:page="page" :page-count="pageCount" />
        </div>

        <MapFloorModal v-model:show="modal" :floor-id="currentId" :version-id="versionId" />

        <CopyTemplateMenu
            :show="menu.show"
            :x="menu.x"
            :y="menu.y"
            template="地图"
            @copy="copyTemplate"
        />
    </div>
</template>

<script setup lang="ts">
import { NButton, NCheckbox, NInput, NPagination, NSelect, NTag } from 'naive-ui';
import { computed, ref, watch } from 'vue';
import type { RawMapFloor } from '../../stores/wikiData';
import CopyTemplateMenu from './CopyTemplateMenu.vue';
import MapFloorModal from './MapFloorModal.vue';
import { useDataV2Store } from './dataV2Store';
import { usePersistentRef } from './dataV2Settings';
import { templateBody, useCopyMenu } from './useCopyMenu';

defineOptions({ name: '地图面板' });

const PAGE_SIZE = 20;

const store = useDataV2Store();

const mapId = usePersistentRef<number | null>('map.mapId', null);
const versionId = usePersistentRef<string | null>('map.versionId', null);
const keyword = usePersistentRef('map.keyword', '');
const enemyOnly = usePersistentRef('map.enemyOnly', false);

const page = ref(1);

const modal = ref(false);
const currentId = ref<number | null>(null);

const open = (id: number) => {
    currentId.value = id;
    modal.value = true;
};

// 右击行 → 复制 {{地图|层名|层ID}}（没有层名时退回地图名）
const { menu, showMenu, copyTemplate } = useCopyMenu<RawMapFloor>('地图', (row) =>
    templateBody(row.name || row.map_name, row.id),
);

const mapOptions = computed(() =>
    store.mapCategories.map((item) => ({
        value: item.id,
        label: item.town_name ? `${item.name}（${item.town_name}）` : item.name,
    })),
);

const versionOptions = computed(() => {
    const category = store.mapCategories.find((item) => item.id === mapId.value);
    return (category?.versions ?? [])
        .filter((item) => store.mapVersionHasPool(mapId.value, item.id))
        .map((item) => ({
            value: item.id,
            label: store.mapVersionLabelOf(mapId.value, item.id),
        }));
});

const versionIds = (floor: RawMapFloor) =>
    store.floorVersionIds(floor.id).filter((id) => store.floorVersionHasPool(floor.id, id));
const versionLabel = (floor: RawMapFloor, id: string) => store.mapVersionLabelOf(floor.map_id, id);

const filtered = computed(() => {
    const kw = keyword.value.trim().toLowerCase();
    const asId = /^\d+$/.test(kw);
    return store.mapFloors.filter((floor) => {
        if (enemyOnly.value && floor.normal_enemies.length + floor.notorious_enemies.length === 0) return false;
        if (mapId.value != null && floor.map_id !== mapId.value) return false;
        if (versionId.value != null && !versionIds(floor).includes(versionId.value)) return false;
        if (!kw) return true;
        if (asId) return String(floor.id).includes(kw);
        return [floor.name, floor.map_name].filter(Boolean).some((value) => String(value).toLowerCase().includes(kw));
    });
});

const pageRows = computed(() =>
    filtered.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE),
);

const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)));

watch(filtered, () => {
    page.value = 1;
});
watch(mapId, () => {
    versionId.value = null;
});
watch(versionOptions, (options) => {
    if (versionId.value && !options.some((option) => option.value === versionId.value)) versionId.value = null;
});

const resetFilter = () => {
    mapId.value = null;
    versionId.value = null;
    keyword.value = '';
    enemyOnly.value = false;
};
</script>
