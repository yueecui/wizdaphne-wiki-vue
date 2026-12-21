"""把解包侧的地图产物（map_v3）转成前端长键数据：``data/map.json`` / ``data/enemyPool.json``。

数据来源（解包仓库）::

    <src>/floors.json                       { maps: [...], floors: [...] }  层为单位
    <src>/unclassified.json                 { pools: [...] }                挂不到层的编队池（敌群）
    <UNPACK>/out/dungeon_spawn/enemies_all.json  场景布怪 prefab 的刷怪点与 positionList
    <MD>/EventMaster.json                   活动 / 常驻版本
    <MD>/DungeonNotoriousRepopEnemy.json    NM 编队 -> 刷新调度
    <MD>/DungeonNotoriousPosition.json      NM 调度 -> 刷新楼层
    <MD>/EnemyFormation.json                编队 -> condition_id

``scene_spawns`` 同时收录 prefab 场景布怪点与 NM 调度刷新点：后者由
``DungeonNotoriousRepopEnemy`` / ``DungeonNotoriousPosition`` 展开，一名敌群可有多点。

只保留页面需要的字段，敌人一律只留 ``enemy_id``，名称 / 属性由前端查敌人模块。
地图版本以 EventMaster 调度为主，未覆盖的 condition_id 作为条件版本保留；
敌群顶层仍保留旧字段，新增 ``variants`` 表达版本维度的敌人差异。
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import MD, UNPACK, WIKI_TABX_DIR  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
#: 构建数据放在解包仓库的 `map_v3/`（已入库，由 tools/map_export.py 生成）
DEFAULT_SRC = os.path.join(UNPACK, "map_v3")
DEFAULT_OUT = os.path.join(ROOT, "data")


def read_json(path: str):
    with open(path, encoding="utf8") as fh:
        return json.load(fh)


def maybe_read_json(path: str) -> list[dict]:
    if not os.path.isfile(path):
        return []
    try:
        return read_json(path)
    except (OSError, ValueError):
        return []


def write_json(path: str, data) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf8") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))


def write_map_version_label_source(ctx: dict, floors_src: dict, pools_src: dict) -> str:
    """写本地追补源：线上 ``Data:MapVersionLabel.tabx`` 已有文案保留，只补新版本 ID。

    除了 ``map.versions``，楼层 / 敌群编队里出现的 condition_id 也要补进来：
    这些条件版本可能没有关联地图， UPDATE 3 仍应把它们写进标注表。
    """
    labels: dict[str, str] = {}
    for versions in ctx["versions_by_map"].values():
        for version in versions:
            labels.setdefault(version["id"], version["label"])

    def add_version_id(version_id, label: str | None = None) -> None:
        if not version_id:
            return
        version_id = str(version_id)
        if version_id in labels:
            return
        labels[version_id] = label or ctx.get("labels", {}).get(version_id, version_id)

    def add_condition(condition_id) -> None:
        if not condition_id:
            return
        try:
            numeric = int(condition_id)
        except (TypeError, ValueError):
            return
        if not numeric:
            return
        add_version_id(f"cond_{numeric}", f"条件 {numeric}")

    for floor in floors_src.get("floors") or []:
        for version_id in floor.get("version_ids") or []:
            add_version_id(version_id)
        for variant in floor.get("variants") or []:
            add_version_id(variant.get("version_id"))
        for row in floor.get("formations") or []:
            add_version_id(row.get("version_id"))
            add_condition(row.get("conditionId") or row.get("condition_id"))
    for pool in pools_src.get("pools") or []:
        for row in pool.get("rows") or []:
            add_version_id(row.get("version_id"))
            add_condition(row.get("conditionId") or row.get("condition_id"))

    path = os.path.join(WIKI_TABX_DIR, "Data_MapVersionLabelLocal.tabx.json")
    write_json(path, {
        "description": {
            "zh": "地图版本 ID 到标注文案的映射；已有行由人工维护，脚本只追加新版本 ID。",
        },
        "schema": {
            "fields": [
                {"name": "id", "type": "string", "title": {"en": "id", "zh": "版本ID"}},
                {"name": "name", "type": "string", "title": {"en": "name", "zh": "标注"}},
            ],
        },
        "data": [[version_id, labels[version_id]] for version_id in sorted(labels)],
    })
    return path


def name_text(value) -> str:
    if isinstance(value, str):
        return value
    if not isinstance(value, dict):
        return ""
    for key in ("zhs", "ja", "en"):
        if value.get(key):
            return str(value[key])
    return ""


def floor_label_index(floors_src: dict) -> dict[int, tuple[str, str]]:
    """楼层 ID -> (楼层名, 地图名)，优先用现有 map_v3 中文名，旧数据兜底。

    map_v3 会跳过少量楼层（如 502101 / 550501），这里从主数据补回；
    2 与 100001 是特殊 prefab 前缀，主数据没有 zhs 名，给展示用兜底文案。
    """
    result: dict[int, tuple[str, str]] = {}
    for floor in floors_src["floors"]:
        result[int(floor["id"])] = (
            str(floor.get("name") or ""),
            str(floor.get("mapName") or ""),
        )

    md_floors = maybe_read_json(os.path.join(MD, "DungeonFloor.json"))
    md_maps = maybe_read_json(os.path.join(MD, "DungeonSelect.json"))
    map_names = {
        int(row["id"]): name_text(row.get("name"))
        for row in md_maps
        if row.get("id") is not None
    }
    for row in md_floors:
        floor_id = int(row["id"]) if row.get("id") is not None else 0
        if not floor_id or floor_id in result:
            continue
        label = name_text(row.get("name"))
        if not label:
            continue
        map_id = int(row.get("dungeon_id") or 0)
        result[floor_id] = (label, map_names.get(map_id, ""))

    result.setdefault(2, ("序章", "序章"))
    result.setdefault(100001, ("开幕", "开幕"))
    return result


def norm_levels(lo: int, hi: int) -> tuple[int, int]:
    """等级区间可能出现 low>high（深层敌人 level 固定 80 + maxLevel 35~75），统一成升序。"""
    if lo > hi:
        lo, hi = hi, lo
    return lo, hi


def build_version_context(floors_src: dict, pools_src: dict) -> dict:
    """生成地图版本、condition_id 归属与展示名。

    - 显式版本来自 EventMaster：活动版 / 常驻版 + schedule_id。
    - 显式版本的 condition_id 来自对应的 NM 调度编队。
    - 其他 condition_id 作为条件版本保留，避免把不同刷新分支混在一起。
    """
    floor_map_by_id = {floor["id"]: floor["mapId"] for floor in floors_src["floors"]}
    valid_map_ids = {item["id"] for item in floors_src["maps"]}

    versions_by_map: dict[int, list[dict]] = {}
    version_index: dict[int, dict[str, dict]] = {}
    owners: dict[int, dict[int, str]] = {}
    labels: dict[str, str] = {"default": "默认"}

    def add_version(map_id: int, version: dict) -> None:
        if map_id not in valid_map_ids:
            return
        index = version_index.setdefault(map_id, {})
        if version["id"] in index:
            return
        index[version["id"]] = version
        versions_by_map.setdefault(map_id, []).append(version)
        labels[version["id"]] = version["label"]

    def add_owner(map_id: int, condition_id: int, version_id: str) -> None:
        if map_id in valid_map_ids:
            owners.setdefault(map_id, {})[int(condition_id)] = version_id

    for map_id in valid_map_ids:
        add_version(
            map_id,
            {
                "id": "default",
                "label": "默认",
                "kind": "default",
                "schedule_id": 0,
                "event_id": 0,
                "is_permanent": True,
                "mission_group_id": 0,
                "floor_ids": [],
                "condition_ids": [],
            },
        )

    events = maybe_read_json(os.path.join(MD, "EventMaster.json"))
    schedules = maybe_read_json(os.path.join(MD, "DungeonNotoriousSchedule.json"))
    positions = maybe_read_json(os.path.join(MD, "DungeonNotoriousPosition.json"))
    repops = maybe_read_json(os.path.join(MD, "DungeonNotoriousRepopEnemy.json"))
    formations = maybe_read_json(os.path.join(MD, "EnemyFormation.json"))

    schedule_to_notorious: dict[int, list[int]] = {}
    for row in schedules:
        schedule_id = row.get("schedule_id")
        if schedule_id:
            schedule_to_notorious.setdefault(int(schedule_id), []).append(int(row["id"]))
    notorious_floor_ids: dict[int, set[int]] = {}
    for row in positions:
        nid = row.get("notorious_schedule_id")
        floor_id = row.get("floor_id")
        if nid and floor_id:
            notorious_floor_ids.setdefault(int(nid), set()).add(int(floor_id))
    notorious_formations: dict[int, set[int]] = {}
    for row in repops:
        nid = row.get("notorious_schedule_id")
        formation_id = row.get("enemy_formation_id")
        if nid and formation_id:
            notorious_formations.setdefault(int(nid), set()).add(int(formation_id))
    conditions_by_formation: dict[int, set[int]] = {}
    for row in formations:
        formation_id = row.get("formation_id")
        condition_id = row.get("condition_id")
        if formation_id and condition_id:
            conditions_by_formation.setdefault(int(formation_id), set()).add(int(condition_id))

    # 事件 -> 地图：优先 dungeon_id，其次用 NM 刷新楼层反查地图。
    event_candidates: dict[int, dict] = {}
    for event in events:
        schedule_id = int(event.get("schedule_id") or 0)
        map_ids: set[int] = set()
        if event.get("dungeon_id"):
            map_ids.add(int(event["dungeon_id"]))
        for nid in schedule_to_notorious.get(schedule_id, []):
            for floor_id in notorious_floor_ids.get(nid, set()):
                map_id = floor_map_by_id.get(floor_id)
                if map_id:
                    map_ids.add(map_id)
        for map_id in map_ids:
            if map_id not in valid_map_ids:
                continue
            key = (map_id, schedule_id, name_text(event.get("name")))
            priority = (1 if event.get("mission_group_id") else 0, 1 if event.get("dungeon_id") else 0, int(event["id"]))
            old = event_candidates.get(key)
            if old and old["priority"] >= priority:
                continue
            event_candidates[key] = {
                "priority": priority,
                "map_id": map_id,
                "event_id": int(event["id"]),
                "schedule_id": schedule_id,
                "name": name_text(event.get("name")),
                "is_permanent": bool(event.get("is_permanent")),
                "mission_group_id": int(event.get("mission_group_id") or 0),
            }

    version_condition_candidates: dict[str, dict[int, set[int]]] = {}
    for candidate in event_candidates.values():
        version_id = (
            f"permanent_{candidate['event_id']}"
            if candidate["is_permanent"]
            else f"event_{candidate['event_id']}"
        )
        floor_ids: set[int] = set()
        for nid in schedule_to_notorious.get(candidate["schedule_id"], []):
            floor_ids.update(notorious_floor_ids.get(nid, set()))
        condition_ids: set[int] = set()
        for nid in schedule_to_notorious.get(candidate["schedule_id"], []):
            for formation_id in notorious_formations.get(nid, set()):
                condition_ids.update(conditions_by_formation.get(formation_id, set()))
        add_version(
            candidate["map_id"],
            {
                "id": version_id,
                "label": (
                    f"{'常驻版' if candidate['is_permanent'] else '活动版'}：{candidate['name']}"
                    if candidate["name"]
                    else ('常驻版' if candidate['is_permanent'] else '活动版')
                ),
                "kind": "permanent" if candidate["is_permanent"] else "event",
                "schedule_id": candidate["schedule_id"],
                "event_id": candidate["event_id"],
                "is_permanent": candidate["is_permanent"],
                "mission_group_id": candidate["mission_group_id"],
                "floor_ids": sorted(floor_ids),
                "condition_ids": sorted(condition_ids),
            },
        )
        version_condition_candidates.setdefault(version_id, {}).setdefault(candidate["map_id"], set()).update(condition_ids)

    # condition 同时属于多个显式版本时，归常驻版；否则归唯一出现版本。
    condition_counts: dict[int, dict[str, int]] = {}
    for version_id, by_map in version_condition_candidates.items():
        for condition_ids in by_map.values():
            for condition_id in condition_ids:
                condition_counts.setdefault(condition_id, {})
                condition_counts[condition_id][version_id] = condition_counts[condition_id].get(version_id, 0) + 1
    for condition_id, counts in condition_counts.items():
        if not counts:
            continue
        versions = [version_index[map_id][version_id] for map_id in version_index for version_id in version_index[map_id] if version_id in counts]
        permanent = next((item for item in versions if item.get("is_permanent")), None)
        chosen = permanent or min(versions, key=lambda item: item["id"])
        for map_id, version_index_map in version_index.items():
            if chosen["id"] in version_index_map:
                add_owner(map_id, condition_id, chosen["id"])
                break

    # 按最终归属回写显式版本的 condition_ids，避免活动版残留常驻版条件。
    for map_id, versions in versions_by_map.items():
        for version in versions:
            version["condition_ids"] = sorted(
                condition_id
                for condition_id, version_id in owners.get(map_id, {}).items()
                if version_id == version["id"]
            )

    # 收集所有出现的 condition_id，未归属者做条件版本。
    conditions_by_map: dict[int, set[int]] = {}
    for floor in floors_src["floors"]:
        map_id = floor["mapId"]
        for row in floor.get("formations") or []:
            if row.get("conditionId"):
                conditions_by_map.setdefault(map_id, set()).add(int(row["conditionId"]))
    for pool in pools_src.get("pools") or []:
        map_ids = {
            floor_map_by_id.get(item["id"])
            for item in (pool.get("floors") or [])
            if floor_map_by_id.get(item["id"])
        }
        for row in pool.get("rows") or []:
            if not row.get("conditionId"):
                continue
            for map_id in map_ids:
                conditions_by_map.setdefault(map_id, set()).add(int(row["conditionId"]))

    for map_id, condition_ids in conditions_by_map.items():
        for condition_id in sorted(condition_ids):
            if condition_id in owners.get(map_id, {}):
                continue
            version_id = f"cond_{condition_id}"
            add_version(
                map_id,
                {
                    "id": version_id,
                    "label": f"条件 {condition_id}",
                    "kind": "condition",
                    "schedule_id": 0,
                    "event_id": 0,
                    "is_permanent": False,
                    "mission_group_id": 0,
                    "floor_ids": [],
                    "condition_ids": [condition_id],
                },
            )
            add_owner(map_id, condition_id, version_id)

    add_default_owner = {
        "id": "default",
        "label": "默认",
        "kind": "default",
        "schedule_id": 0,
        "event_id": 0,
        "is_permanent": True,
        "mission_group_id": 0,
        "floor_ids": [],
        "condition_ids": [],
    }
    return {
        "versions_by_map": versions_by_map,
        "version_index": version_index,
        "owners": owners,
        "labels": labels,
        "default_version": add_default_owner,
        "floor_map_by_id": floor_map_by_id,
    }


def version_id_of(condition_id: int, map_id: int | None, ctx: dict) -> str:
    if not condition_id:
        return "default"
    if map_id is not None and condition_id in ctx["owners"].get(map_id, {}):
        return ctx["owners"][map_id][condition_id]
    return f"cond_{condition_id}"


def version_label_of(version_id: str, ctx: dict) -> str:
    return ctx["labels"].get(version_id, version_id)


def version_order(map_id: int | None, ctx: dict) -> list[str]:
    if map_id is None:
        return []
    return [item["id"] for item in ctx["versions_by_map"].get(map_id, [])]


def notorious_formation_floors() -> dict[int, set[int]]:
    """NM 编队 ID -> 确定刷新楼层集合。

    `EnemyLayout.is_notorious` 标记成员是不是 NM，但布怪编队号（如 7015080000）
    不一定等于真实楼层；先用 DungeonNotoriousRepopEnemy / Position 反查权威楼层。
    同条件（`condition_id`）的 NM 变体编队（如 7015084000~9000）没有单独调度行，
    但和普通 NM 共用刷新条件，按条件继承同一批确定楼层。
    """
    repop_path = os.path.join(MD, "DungeonNotoriousRepopEnemy.json")
    position_path = os.path.join(MD, "DungeonNotoriousPosition.json")
    formation_path = os.path.join(MD, "EnemyFormation.json")
    if not os.path.isfile(repop_path) or not os.path.isfile(position_path):
        return {}
    floors_by_schedule: dict[int, set[int]] = {}
    for row in read_json(position_path):
        schedule_id = row.get("notorious_schedule_id")
        floor_id = row.get("floor_id")
        if schedule_id and floor_id:
            floors_by_schedule.setdefault(int(schedule_id), set()).add(int(floor_id))
    out: dict[int, set[int]] = {}
    for row in read_json(repop_path):
        formation_id = row.get("enemy_formation_id")
        schedule_id = row.get("notorious_schedule_id")
        if not formation_id or not schedule_id:
            continue
        out.setdefault(int(formation_id), set()).update(
            floors_by_schedule.get(int(schedule_id), set())
        )

    if not os.path.isfile(formation_path):
        return out
    conditions_by_formation: dict[int, set[int]] = {}
    formation_ids_by_condition: dict[int, set[int]] = {}
    for row in read_json(formation_path):
        formation_id = row.get("formation_id")
        condition_id = row.get("condition_id")
        if not formation_id or not condition_id:
            continue
        conditions_by_formation.setdefault(int(formation_id), set()).add(int(condition_id))
        formation_ids_by_condition.setdefault(int(condition_id), set()).add(int(formation_id))
    for formation_id, conditions in conditions_by_formation.items():
        if formation_id in out:
            continue
        inherited: set[int] = set()
        for condition_id in conditions:
            for other_id in formation_ids_by_condition.get(condition_id, set()):
                inherited.update(out.get(other_id, set()))
        if inherited:
            out[formation_id] = inherited
    return out


def notorious_spawn_index() -> dict[int, list[dict]]:
    """NM 敌群的刷新点位，按 formation_id 归并，复用 scene_spawns 结构。

    ``DungeonNotoriousRepopEnemy`` 把编队接到 ``notorious_schedule_id``，
    ``DungeonNotoriousPosition`` 给出该调度下所有候选楼层与坐标（x/z 为 0..78，
    每 3 单位一格）。同 condition 的 NM 变体编队没有单独调度行，按条件继承。
    一个调度可以对应多个候选点，所以这里是一对多点位，``probability`` 是权重。
    """
    repop_path = os.path.join(MD, "DungeonNotoriousRepopEnemy.json")
    position_path = os.path.join(MD, "DungeonNotoriousPosition.json")
    formation_path = os.path.join(MD, "EnemyFormation.json")
    if not (os.path.isfile(repop_path) and os.path.isfile(position_path)):
        return {}

    positions_by_schedule: dict[int, list[dict]] = {}
    for row in read_json(position_path):
        schedule_id = row.get("notorious_schedule_id")
        if not schedule_id:
            continue
        positions_by_schedule.setdefault(int(schedule_id), []).append(row)

    formation_schedules: dict[int, set[int]] = {}
    for row in read_json(repop_path):
        formation_id = row.get("enemy_formation_id")
        schedule_id = row.get("notorious_schedule_id")
        if not formation_id or not schedule_id:
            continue
        formation_schedules.setdefault(int(formation_id), set()).add(int(schedule_id))

    if os.path.isfile(formation_path):
        conditions_by_formation: dict[int, set[int]] = {}
        formation_ids_by_condition: dict[int, set[int]] = {}
        for row in read_json(formation_path):
            formation_id = row.get("formation_id")
            condition_id = row.get("condition_id")
            if not formation_id or not condition_id:
                continue
            conditions_by_formation.setdefault(int(formation_id), set()).add(int(condition_id))
            formation_ids_by_condition.setdefault(int(condition_id), set()).add(int(formation_id))
        for formation_id, conditions in conditions_by_formation.items():
            if formation_id in formation_schedules:
                continue
            inherited: set[int] = set()
            for condition_id in conditions:
                for other_id in formation_ids_by_condition.get(condition_id, set()):
                    inherited.update(formation_schedules.get(other_id, set()))
            if inherited:
                formation_schedules[formation_id] = inherited

    floor_path = os.path.join(MD, "DungeonFloor.json")
    floor_sizes: dict[int, tuple[int, int]] = {}
    if os.path.isfile(floor_path):
        for row in read_json(floor_path):
            if row.get("id") is None:
                continue
            floor_sizes[int(row["id"])] = (int(row.get("x") or 27), int(row.get("y") or 27))

    result: dict[int, list[dict]] = {}
    for formation_id, schedule_ids in formation_schedules.items():
        rows: list[dict] = []
        seen: set[tuple[int | None, float, float]] = set()
        for schedule_id in sorted(schedule_ids):
            for position in positions_by_schedule.get(schedule_id, []):
                raw = position.get("position") or {}
                try:
                    x = float(raw.get("x", 0))
                    y = float(raw.get("y", 0))
                    z = float(raw.get("z", 0))
                except (TypeError, ValueError):
                    continue
                floor_id = int(position.get("floor_id") or 0) or None
                key = (floor_id, x, z)
                if key in seen:
                    continue
                seen.add(key)
                width, height = floor_sizes.get(floor_id, (27, 27)) if floor_id else (27, 27)
                grid_x = int(round(x / 3))
                grid_y = int(round(z / 3))
                rows.append({
                    "floor_id": floor_id,
                    "fixed_id": int(position.get("id") or 0),
                    "game_object": f"NM调度 {schedule_id}",
                    "probability": int(position.get("weight") or 0),
                    "transform": {"x": x, "y": y, "z": z},
                    "positions": [],
                    "grid_positions": [{
                        "x": grid_x,
                        "y": grid_y,
                        "in_map": 0 <= grid_x < width and 0 <= grid_y < height,
                    }],
                    "monster_house_id": 0,
                    "gimmick_id": 0,
                    "is_notorious": True,
                    "is_arena": False,
                })
        if rows:
            rows.sort(key=lambda item: (item["floor_id"] or 0, item["fixed_id"], item["game_object"]))
            result[formation_id] = rows
    return result


def enemy_ref(row: dict) -> dict:
    level = row.get("level") or [0, 0]
    lo = level[0] if len(level) > 0 else 0
    hi = level[1] if len(level) > 1 else 0
    lo, hi = norm_levels(lo, hi)
    return {
        "enemy_id": row["enemyId"],
        "lv_min": lo,
        "lv_max": hi,
        "rows": row.get("formationRows", 0),
    }


def enemy_ref_from_member(row: dict) -> dict:
    lo, hi = norm_levels(row.get("level", 0), row.get("maxLevel", 0))
    return {"enemy_id": row["enemyId"], "lv_min": lo, "lv_max": hi, "rows": 1}


def add_enemy_bucket(bucket: dict, enemy_id: int, lo: int, hi: int) -> None:
    current = bucket.get(enemy_id)
    if current is None:
        bucket[enemy_id] = {"enemy_id": enemy_id, "lv_min": lo, "lv_max": hi, "rows": 1}
    else:
        current["lv_min"] = min(current["lv_min"], lo)
        current["lv_max"] = max(current["lv_max"], hi)
        current["rows"] += 1


def member(row: dict) -> dict:
    pos = row.get("position") or [0, 0]
    lo, hi = norm_levels(row.get("level", 0), row.get("maxLevel", 0))
    return {
        "enemy_id": row["enemyId"],
        "lv_min": lo,
        "lv_max": hi,
        "pos_x": pos[0] if len(pos) > 0 else 0,
        "pos_y": pos[1] if len(pos) > 1 else 0,
        "notorious": bool(row.get("isNotorious")),
        "wanted": bool(row.get("isWanted")),
        "hate": bool(row.get("hasHate")),
    }


def formation(row: dict, ctx: dict, map_id: int | None = None) -> dict:
    lv = row.get("levelRange") or [0, 0]
    lo = lv[0] if len(lv) > 0 else 0
    hi = lv[1] if len(lv) > 1 else 0
    lo, hi = norm_levels(lo, hi)
    condition_id = int(row.get("conditionId") or 0)
    version_id = version_id_of(condition_id, map_id, ctx)
    return {
        "formation_id": row["formationId"],
        "row_id": row["rowId"],
        "layout_id": row["layoutId"],
        "weight": row.get("weight", 0),
        "lv_min": lo,
        "lv_max": hi,
        "escape": row.get("escapeDifficulty", 0),
        "surprise": row.get("surpriseRate", 0),
        "preemption": row.get("preemptionRate", 0),
        "exp_rate": row.get("expRate", 0),
        "drop_id": row.get("dropId", 0),
        "special_drop_id": row.get("specialDropId", 0),
        "drop_probability": row.get("dropProbability", 0),
        "trap_id": row.get("trapId", 0),
        "rare_trap_id": row.get("rareTrapId", 0),
        "condition_id": condition_id,
        "version_id": version_id,
        "version_label": version_label_of(version_id, ctx),
        "respawn_kind": row.get("respawnKind", 0),
        "symbol_id": row.get("enemySymbolId", 0),
        "symbol_kind": row.get("enemySymbolKind", 0),
        "grade_id": row.get("availableGradeId", 0),
        "friend_prob": row.get("friendlyProbability", 0),
        "covert": row.get("covertCollection", 0),
        "win_condition": row.get("battleWinConditionKind", 0),
        "members": [member(item) for item in (row.get("members") or [])],
    }


def floor_doc(row: dict, ctx: dict) -> dict:
    map_id = row["mapId"]
    formations = row.get("formations") or []
    version_rows: dict[str, list[dict]] = {}
    for formation_row in formations:
        condition_id = int(formation_row.get("conditionId") or 0)
        version_id = version_id_of(condition_id, map_id, ctx)
        version_rows.setdefault(version_id, []).append(formation_row)
    variants = []
    for version_id in version_order(map_id, ctx):
        if version_id not in version_rows:
            continue
        normal: dict[int, dict] = {}
        notorious: dict[int, dict] = {}
        for formation_row in version_rows[version_id]:
            for item in formation_row.get("members") or []:
                lo, hi = norm_levels(item.get("level", 0), item.get("maxLevel", 0))
                bucket = notorious if item.get("isNotorious") else normal
                add_enemy_bucket(bucket, item["enemyId"], lo, hi)
        variants.append({
            "version_id": version_id,
            "version_label": version_label_of(version_id, ctx),
            "normal_enemies": sorted(normal.values(), key=lambda item: item["enemy_id"]),
            "notorious_enemies": sorted(notorious.values(), key=lambda item: item["enemy_id"]),
            "formation_ids": sorted({item["formationId"] for item in version_rows[version_id]}),
        })
    return {
        "id": row["id"],
        "name": row["name"],
        "map_id": map_id,
        "map_name": row["mapName"],
        "area_id": row["areaId"],
        "scene_name": row.get("sceneName") or "",
        "ceiling": bool(row.get("existCeiling")),
        "floor_attribute": row.get("floorAttribute", 0),
        "enemy_placement": row.get("enemyPlacement") or [0, 0],
        "bgm": row.get("bgm") or "",
        "version_ids": sorted(version_rows),
        "variants": variants,
        "normal_enemies": [enemy_ref(item) for item in (row.get("normalEnemies") or [])],
        "notorious_enemies": [enemy_ref(item) for item in (row.get("notoriousEnemies") or [])],
        "formations": [formation(item, ctx, map_id) for item in formations],
    }


def summarize_rows(rows: list[dict], group: dict, ctx: dict, map_id: int | None) -> dict:
    ranges: list[list[int]] = []
    normal: dict[int, dict] = {}
    notorious: dict[int, dict] = {}
    notorious_flag = False
    for row in rows:
        level = row.get("levelRange") or [0, 0]
        lo = level[0] if len(level) > 0 else 0
        hi = level[1] if len(level) > 1 else 0
        lo, hi = norm_levels(lo, hi)
        pair = [lo, hi]
        if pair not in ranges:
            ranges.append(pair)
        seen: set[int] = set()
        for item in row.get("members") or []:
            enemy_id = item["enemyId"]
            if enemy_id in seen:
                continue
            seen.add(enemy_id)
            is_notorious = bool(item.get("isNotorious"))
            if is_notorious:
                notorious_flag = True
            e_lo, e_hi = norm_levels(item.get("level", 0), item.get("maxLevel", 0))
            add_enemy_bucket(notorious if is_notorious else normal, enemy_id, e_lo, e_hi)
    ranges.sort()
    return {
        "row_count": len(rows),
        "lv_ranges": ranges,
        "normal_enemies": sorted(normal.values(), key=lambda item: item["enemy_id"]),
        "notorious_enemies": sorted(notorious.values(), key=lambda item: item["enemy_id"]),
        "notorious": notorious_flag,
        "notorious_label": "恶名昭彰的魔物" if notorious_flag else "",
        "formations": [formation(row, ctx, map_id) for row in rows],
    }


def pool_doc(formation_id: int, group: dict, category: str, ctx: dict) -> dict:
    """一条 = 一个编队分组；``variants`` 按版本拆出成员差异，旧字段仍为合并视图。"""
    rows = sorted(group["rows"].values(), key=lambda item: item.get("rowId", 0))
    summary = summarize_rows(rows, group, ctx, group.get("map_id"))
    variants = []
    for version_id in group.get("version_order", []):
        version_rows = sorted(
            group["version_rows"].get(version_id, {}).values(),
            key=lambda item: item.get("rowId", 0),
        )
        if not version_rows:
            continue
        variant_summary = summarize_rows(version_rows, group, ctx, group.get("map_id"))
        # formations 已在顶层按行带 version_id，variant 不再重复同一份大数组。
        variant_summary.pop("formations", None)
        variants.append({
            "version_id": version_id,
            "version_label": version_label_of(version_id, ctx),
            **variant_summary,
        })
    return {
        "id": formation_id,
        "category": category,
        "version_ids": group.get("version_order", []),
        "variants": variants,
        **summary,
        "floors": sorted(group["floors"].values(), key=lambda item: item["id"]),
        "scene_spawns": ctx.get("scene_spawns", {}).get(formation_id, []),
    }


def build_pools(floors_src: dict, pools_src: dict, ctx: dict) -> list[dict]:
    """所有编队分组：层里出现的 + 挂不到层的池，合并成同一份清单。"""
    groups: dict[int, dict] = {}
    floor_map_by_id = ctx["floor_map_by_id"]

    def group_of(formation_id: int) -> dict:
        if formation_id not in groups:
            groups[formation_id] = {
                "rows": {}, "floors": {}, "version_rows": {}, "version_order": [],
                "map_id": None,
            }
        return groups[formation_id]

    def add_floor_ref(group: dict, floor: dict) -> None:
        group["floors"].setdefault(
            floor["id"],
            {"id": floor["id"], "name": floor.get("name", ""), "map_name": floor.get("mapName", "")},
        )
        if group.get("map_id") is None:
            map_id = floor_map_by_id.get(floor["id"])
            if map_id:
                group["map_id"] = map_id

    def add_row(row: dict, floor: dict | None = None, extra_floors: list[dict] | None = None) -> None:
        group = group_of(row["formationId"])
        group["rows"].setdefault(row["rowId"], row)
        if floor is not None:
            add_floor_ref(group, floor)
        for linked in extra_floors or []:
            add_floor_ref(group, linked)
        condition_id = int(row.get("conditionId") or 0)
        version_id = version_id_of(condition_id, group.get("map_id"), ctx)
        if version_id not in group["version_rows"]:
            group["version_rows"][version_id] = {}
            group["version_order"].append(version_id)
        group["version_rows"][version_id].setdefault(row["rowId"], row)

    def reassign_group_versions(group: dict) -> None:
        # 未挂层编队的 map_id 可能在 prefab/NM 楼层补齐后才确定，需重新归类。
        group["version_rows"] = {}
        group["version_order"] = []
        for row in group["rows"].values():
            condition_id = int(row.get("conditionId") or 0)
            version_id = version_id_of(condition_id, group.get("map_id"), ctx)
            if version_id not in group["version_rows"]:
                group["version_rows"][version_id] = {}
                group["version_order"].append(version_id)
            group["version_rows"][version_id].setdefault(row["rowId"], row)

    for floor in floors_src["floors"]:
        for row in floor.get("formations") or []:
            add_row(row, floor)
    # 挂不到层的编队池：prefab 布怪带上明确的关联层，其余没有可确定关联的层
    for pool in pools_src.get("pools") or []:
        for row in pool.get("rows") or []:
            add_row(row, extra_floors=pool.get("floors") or [])
    # prefab 主对象可能同时布在同一族多个楼层；这里只补展示关联，不改动 floors.json 的归层归属
    prefab_floor_links = pools_src.get("prefabMasterFloors") or {}
    for formation_id, group in groups.items():
        for linked in prefab_floor_links.get(str(formation_id), []):
            add_floor_ref(group, linked)

    # NM 编队号不等于楼层号：用专用调度表补齐可确定关联的真实刷新楼层。
    floor_by_id = {floor["id"]: floor for floor in floors_src["floors"]}
    for formation_id, floor_ids in notorious_formation_floors().items():
        group = groups.get(formation_id)
        if group is None:
            continue
        for floor_id in sorted(floor_ids):
            floor = floor_by_id.get(floor_id)
            if floor is not None:
                add_floor_ref(group, floor)

    for group in groups.values():
        reassign_group_versions(group)

    prefab_ids = set(pools_src.get("prefabMasterIds") or [])
    return [
        pool_doc(
            formation_id,
            product,
            "场景布怪" if formation_id in prefab_ids else "常规编队",
            ctx,
        )
        for formation_id, product in sorted(groups.items())
    ]


def prefab_spawn_index() -> dict[int, list[dict]]:
    """场景布怪 prefab 的刷怪点，按 master_id（= formation_id）归并。

    来源 ``out/dungeon_spawn/enemies_all.json`` 由解包侧 ``probe_prefab_enemy.py``
    从 MonoBehaviour 的 Transform / ``positionList`` 提取。这里只保留站点展示需要的
    字段，不改动解包产物；文件不存在时返回空表，老数据也能继续构建。

    ``positions`` 是原始编队/巡逻偏移，``grid_positions`` 才是刷怪点的 27x27 地图格坐标，
    由 GameObject Transform 换算得到，不叠加 ``positions``。
    """
    path = os.path.join(UNPACK, "out", "dungeon_spawn", "enemies_all.json")
    if not os.path.isfile(path):
        return {}
    data = read_json(path)

    def number_list(source, fields: tuple[str, ...]) -> dict | None:
        if not isinstance(source, dict):
            return None
        result = {}
        for key in fields:
            try:
                result[key] = float(source.get(key, 0))
            except (TypeError, ValueError):
                return None
        return result

    result: dict[int, list[dict]] = {}
    for bucket in (data if isinstance(data, dict) else {}).values():
        for spawn in bucket.get("spawn_points") or []:
            try:
                master_id = int(spawn.get("master_id") or 0)
            except (TypeError, ValueError):
                continue
            if not master_id:
                continue
            positions = []
            for point in spawn.get("positions") or []:
                value = number_list(point, ("x", "y"))
                if value is not None:
                    positions.append(value)
            grid_positions = []
            for point in spawn.get("grid_positions") or []:
                value = number_list(point, ("x", "y"))
                if value is None:
                    continue
                value["x"] = int(value["x"])
                value["y"] = int(value["y"])
                value["in_map"] = bool(point.get("in_map"))
                grid_positions.append(value)
            result.setdefault(master_id, []).append({
                "floor_id": int(spawn.get("floor_id") or 0) or None,
                "fixed_id": int(spawn.get("fixed_id") or 0),
                "game_object": str(spawn.get("game_object") or ""),
                "probability": int(spawn.get("probability") or 0),
                "transform": number_list(spawn.get("transform"), ("x", "y", "z")),
                "positions": positions,
                "grid_positions": grid_positions,
                "monster_house_id": int(spawn.get("monster_house_id") or 0),
                "gimmick_id": int(spawn.get("gimmick_id") or 0),
                "is_notorious": bool(spawn.get("is_notorious")),
                "is_arena": bool(spawn.get("is_arena")),
            })
    for rows in result.values():
        rows.sort(key=lambda item: (item["floor_id"] or 0, item["fixed_id"], item["game_object"]))
    return result


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--src", default=DEFAULT_SRC)
    ap.add_argument("--out", default=DEFAULT_OUT)
    args = ap.parse_args(argv)

    floors_src = read_json(os.path.join(args.src, "floors.json"))
    pools_src = read_json(os.path.join(args.src, "unclassified.json"))
    ctx = build_version_context(floors_src, pools_src)
    scene_spawns = prefab_spawn_index()
    for formation_id, rows in notorious_spawn_index().items():
        scene_spawns.setdefault(formation_id, []).extend(rows)
    floor_labels = floor_label_index(floors_src)
    for rows in scene_spawns.values():
        rows.sort(key=lambda item: (item["floor_id"] or 0, item["fixed_id"], item["game_object"]))
        for row in rows:
            floor_name, map_name = floor_labels.get(row.get("floor_id"), ("", ""))
            row["floor_name"] = floor_name
            row["map_name"] = map_name
    ctx["scene_spawns"] = scene_spawns
    label_source = write_map_version_label_source(ctx, floors_src, pools_src)

    maps = []
    for item in floors_src["maps"]:
        map_id = item["id"]
        maps.append({
            "id": map_id,
            "name": item["name"],
            "kind": item.get("kind") or 0,
            "group_id": item.get("groupId") or 0,
            "town_name": item.get("townName") or "",
            "floor_ids": item.get("floorIds") or [],
            "versions": ctx["versions_by_map"].get(map_id, []),
        })
    floors = [floor_doc(item, ctx) for item in floors_src["floors"]]
    pools = build_pools(floors_src, pools_src, ctx)

    write_json(os.path.join(args.out, "map.json"), {"maps": maps, "floors": floors})
    write_json(os.path.join(args.out, "enemyPool.json"), {"pools": pools})

    for name in ("map.json", "enemyPool.json"):
        size = os.path.getsize(os.path.join(args.out, name))
        print(f"  {name:18} {size / 1024:.0f} KB")
    print(f"maps {len(maps)} / floors {len(floors)} / pools {len(pools)} -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(__import__("sys").argv[1:]))
