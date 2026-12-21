"""Clean the skill category (all 3,031 identifications, flagged).

Input : ``out/masterdata``
        ``Skill``                        skill level rows (id = identification*100 + level)
        ``CharacterSkill``               job -> skill unlock table
        ``Character``                    unique / inherit / potential skills
        ``CharacterSelfRestraintSkill``  discipline (克己) skills
        ``Equipment`` / ``EquipSetSkills`` / ``RelicSkill`` / ``FateAdditionalSkills``
        ``SkillEffectGroup``              effect group (verified by FK closure)
        ``SkillSubEffect``                one applied effect / debuff
        ``SkillSubEffectKind``            effect kind dictionary
        ``SkillDamageEffect`` / ``SkillTarget``
        ``SkillActivateTiming`` / ``SkillActivateTimingCondition``  发动时机

Output: ``local_scripts/work/clean/skill/``
        ``skills.json``        one entry per identification (no level payload)
        ``skill_levels.json``  identification -> [per-level cost + effect numbers]
        ``effect_kinds.json``  effect kind id -> japanese label + usage count
        ``activate_timing_kinds.json``  发动时机条件 kind -> label + usage count

Filtering is NOT applied: every identification is emitted with flags
(``player`` / ``test`` / ``level0``), so the caller decides what to show.

    python skill.py
    python skill.py --limit 50        # only the first N identifications (probe)
"""

from __future__ import annotations

import argparse
import collections
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import CLEAN, load, names, skill_identification, text, write_json  # noqa: E402

KIND_NAMES = {
    1: "普通攻击",
    2: "攻击技能",
    3: "辅助技能",
    4: "攻击魔法",
    5: "回复魔法",
    6: "强化魔法",
    7: "妨碍魔法",
    20: "设置陷阱",
    90: "特殊",
}

#: 效果种类名不在生成阶段写死：保留客户端日文 ``name``，
#: 中文由 Wiki 上的 ``Data:EffectKind.json``（``Api/GetV2Enum`` 的 ``kinds``）在前端覆盖。
#: 参数名一律按位置写成「参数1 / 参数2 …」，不做任何推断。

#: ``SkillSubEffectExtensionParam.params`` 的小数值一律视为配置系数，不按效果种类展开：
#: 它们会误命中 ``SkillSubEffect`` 里同号的模板行（例：围猎之楔 3050 的 [50,120,30]
#: 被误读成「会心伤害提升」「防御」，明镜止水 1180 的 [3020,3030,...] 被误读成异常状态）。
#: 只有 7 位以上的值才可能是真实子效果行 id。

TEST_NAME = re.compile(r"テスト|テスト|test|Test|空データ")

#: 敌人 / 武器的普通攻击在官方表里没有真名，只有 ``通常攻撃_近_前列抽選_1回攻撃`` 这类占位名，
#: 个别行还错填了中文（216200020 = 狼的普攻，zhs 竟是「坚守不退」，那是 踏み止まり 的译名）。
#: 这些行一律显示成「普通攻击」；段数 / 属性看 ``description``。
#: 注意 ``通常攻撃時クリティカル``（关于普攻的被动）不算占位名，不会被匹配。
NORMAL_ATTACK = re.compile(r"^通常攻撃(_|$)")
NORMAL_ATTACK_NAME = "普通攻击"

#: ``SkillEffectGroup.display_name`` 里不少是占位符（"-" / "—" / 空），这类不能当作技能名。
_DISPLAY_NAME_PLACEHOLDER = {"", "-", "—", "‐", "~"}

#: 发动时机条件 kind（``SkillActivateTimingCondition.kind``）没有随包的枚举名，
#: 这里只收录已经验证过的几条；其余一律输出 ``条件<kind>``，
#: 由 wiki 的 ``Data:ActivateTimingKind.json`` 在前端覆盖。
#:
#: 470「使用技能种类」：参数值就是 ``Skill.skill_kind``（1 普通攻击 / 2 攻击技能 /
#: 3 辅助技能 / 4 攻击魔法 / 5 回复魔法 / 6 强化魔法 / 7 妨碍魔法 …）。依据：
#: 精准一击 56164701 两组参数 1 / 2 与描述「通常攻撃と攻撃スキル使用時」逐字对应；
#: 56166201「暗属性范围法术强化」= 4（攻击魔法）、140212060「百烈拳」= 1（普通攻击）、
#: 56167301「献身之盾」= 2~7（除普攻外的全部技能种类），7 个引用全部自洽。
#:
#: 440「触发概率」：只有精准一击一处，15 = 15%，与描述「低確率」对应，仍属推断。
ACT_CONDITION_KINDS = {
    440: {"name": "触发概率", "params": ["概率%"], "uncertain": True},
    470: {"name": "使用技能种类", "params": ["技能种类(= Skill.skill_kind)"], "uncertain": False},
}


def activate_timing(gid: int, groups: dict, timings: dict, conds: dict,
                    counter: collections.Counter) -> dict | None:
    """效果组 ``activate_timing_id`` -> 发动时机 payload（含条件链）。

    ``SkillEffectGroup.activate_timing_id`` 是「这个效果什么时候生效」的唯一来源
    （例：精准一击的两个组分别对应「普通攻击时」「攻击技能时」，效果内容完全一样）。
    丢掉它，两个组就退化成两条一模一样的重复效果。
    """
    timing_id = (groups.get(gid) or {}).get("activate_timing_id")
    if not timing_id:
        return None
    out = {"id": timing_id, "effect_group": gid}
    row = timings.get(timing_id)
    if not row:
        return out                       # 悬空引用：保留 id 便于对照
    out["timing"] = row.get("activate_timing")
    for key in ("require_num", "target_method", "select_target"):
        if row.get(key):
            out[key] = row[key]
    conditions = []
    for cid in row.get("activate_timing_condition_ids") or []:
        c = conds.get(cid)
        if not c:
            continue
        kind = c.get("kind")
        if kind is not None:
            counter[kind] += 1
        conditions.append({
            "id": cid,
            "kind": kind,
            "kind_name": (ACT_CONDITION_KINDS.get(kind) or {}).get("name"),
            "params": list(c.get("params") or []) or None,
            "is_reverse": bool(c.get("is_reverse")),
        })
    if conditions:
        out["conditions"] = conditions
    return out


def display_name_zh(dn) -> str | None:
    """从效果组的 ``display_name``（{ja,zhs,zht,en}）取中文名；占位符返回 None。"""
    if not isinstance(dn, dict):
        return None
    zh = dn.get("zhs") or dn.get("zht")
    if not zh or str(zh).strip() in _DISPLAY_NAME_PLACEHOLDER:
        return None
    return str(zh).strip()


#: 动作名（效果组 ``display_name``）的最大长度：超长的一整句是描述不是名字
#: （例「Arch Shadow Lord摆出十亿斩击的架势。」），拿来当页签会把界面撑爆。
_ACTION_NAME_MAX = 16
_SENTENCE_END = ("。", "！", "？", "!", "?", ".")


def action_name(dn) -> tuple[str | None, str | None]:
    """从效果组的 ``display_name`` 取「动作名」（中文, 日文）。

    与技能名兜底不同：这里会丢掉过长 / 带句末标点的描述句，宁可让前端显示
    「动作 N」，也不要把一整句话塞进页签。
    """
    if not isinstance(dn, dict):
        return None, None

    def pick(value):
        if not value:
            return None
        label = str(value).strip()
        if label in _DISPLAY_NAME_PLACEHOLDER:
            return None
        if len(label) > _ACTION_NAME_MAX or label.endswith(_SENTENCE_END):
            return None
        return label

    return pick(dn.get("zhs") or dn.get("zht")), pick(dn.get("ja"))


def ident_of(value: int, by_row: dict, known: set) -> int | None:
    """技能引用 -> identification。

    行 id（``Skill.id``）的编号规则**并不统一**，不能靠除法：
    * 多数是 ``identification*100 + level``（``500000001``）；
    * 单行技能的行 id 直接等于 identification（``997801``）；
    * 装备给的被动技能那批是 ``identification + level - 1``
      （石化耐性 identification 52120701，Lv3 的行 id 是 52120703）。

    所以先查「行 id -> identification」表，再退到 identification 本身。
    """
    if not value:
        return None
    ident = by_row.get(value)
    if ident is not None:
        return ident
    if value in known:
        return value
    # 老式行 id（ident*100+level）：引用写的行不存在时兜底
    if value // 100 in known:
        return value // 100
    return None


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--limit", type=int, default=0, help="only the first N identifications")
    args = ap.parse_args(argv)

    skills = load("Skill")
    by_ident: dict[int, list] = collections.defaultdict(list)
    for r in skills:
        # 官方表把个别技能行写进了别的 identification（见 common.SKILL_IDENT_FIXES），
        # 这里按行 id 纠正后再归组，否则两行会被并成同一个技能、名字只取到第一行。
        by_ident[skill_identification(r)].append(r)
    for rows in by_ident.values():
        rows.sort(key=lambda r: r.get("level") or 0)
    known = set(by_ident)
    #: 行 id（``Skill.id``）-> identification。引用方写的是行 id，规则不统一，只能查表
    skill_by_row: dict[int, int] = {
        r["id"]: skill_identification(r) for r in skills if r.get("id")
    }

    # ---------- effect chain ----------
    groups = {r["id"]: r for r in load("SkillEffectGroup")}
    subs = {r["id"]: r for r in load("SkillSubEffect")}
    # 子效果的扩展参数（以 SkillSubEffect.id 为键，params 大多又是别的 sub effect id）
    ext_params = {r["id"]: r.get("params") or None for r in load("SkillSubEffectExtensionParam")}
    kinds = {r["id"]: r for r in load("SkillSubEffectKind")}
    damage = {r["id"]: r for r in load("SkillDamageEffect")}
    targets = {r["id"]: r for r in load("SkillTarget")}
    # 发动时机：SkillEffectGroup.activate_timing_id -> SkillActivateTiming -> 条件
    timings = {r["id"]: r for r in load("SkillActivateTiming")}
    timing_conds = {r["id"]: r for r in load("SkillActivateTimingCondition")}
    # kind 2790「敵のバフ数によってStepReplace」的 param_1 指向这张表：
    # replace_id -> step（敌人能力提升效果数量档）-> 实际执行的技能效果组
    step_replaces: dict[int, dict[int, dict]] = collections.defaultdict(dict)
    for r in load("SkillStepReplace"):
        step_replaces[r["replace_id"]][r["step"]] = r

    # ---------- 召唤 ----------
    # ``EnemyFriendLayout`` 每行是一个被召唤出来的 Enemy 实例（位置 / 等级），
    # 通过 ``friend_layout_id`` 聚合。召唤技在 ``SkillSubEffect`` 里用
    # kind 6000「仲間呼び」表示，其 ``param_1`` 指向 ``friend_layout_id``
    # （例如 211206000「召集伙伴」→ 6000 的 param_1 = 112000000 = 布局 id，
    # 与技能 id 自身无关）。
    # 注意：``friend_layout_id`` 属于「敌人布局」命名空间，与「技能 identification」
    # 可能撞号（如敌人 112000000 的布局 id 与玩家咒文 BADIOS 的 identification
    # 同为 112000000）。因此只能以 6000 的 ``param_1`` 去查 ``friend_layout_id``，
    # 绝不能直接把 ``friend_layout_id`` 当成技能 id 来 join，否则会把敌人布局
    # 错挂到编号恰好相同的玩家技能上。
    enemy_rows = {r["id"]: r for r in load("Enemy")}
    # key = (变体 id, 分类 id, 等级)。保留变体 id（EnemyFriendLayout.enemy_id），
    # 这样前端能直接跳到游戏里实际被召唤的那个变体，而不是默认落到分类的第一个变体
    summon_units: dict[int, dict[tuple[int, int, int], int]] = collections.defaultdict(
        lambda: collections.defaultdict(int))
    for r in load("EnemyFriendLayout"):
        enemy = enemy_rows.get(r.get("enemy_id")) or {}
        category = enemy.get("category_id")
        if not r.get("friend_layout_id") or not category:
            continue
        variant = r.get("enemy_id")
        summon_units[r["friend_layout_id"]][(variant, category, r.get("level") or 0)] += 1

    #: ident -> 该技能 6000 子效果里出现的 friend_layout_id（第二种挂法用）
    summon_layout_of: dict[int, list[int]] = collections.defaultdict(list)
    for ident, rows in by_ident.items():
        for r in rows:
            for group_id in r.get("skill_effect_group_ids") or []:
                for sub_id in (groups.get(group_id) or {}).get("sub_effect_ids") or []:
                    sub = subs.get(sub_id) or {}
                    layout_id = sub.get("param_1")
                    if sub.get("kind") == 6000 and layout_id and layout_id not in summon_layout_of[ident]:
                        summon_layout_of[ident].append(layout_id)

    # ---------- who references what ----------
    sources: dict[int, set] = collections.defaultdict(set)

    def ref(value, label):
        i = ident_of(value, skill_by_row, known)
        if i is not None:
            sources[i].add(label)

    chars = load("Character")
    for c in chars:
        for u in c.get("unique_skill_ids") or []:
            ref(u, "unique")
        for k in ("skill_identification_1", "skill_identification_2"):
            ref(c.get(k), "inherit")
        for k in ("sub_skill_identification_1", "sub_skill_identification_2"):
            ref(c.get(k), "potential")
    for r in load("CharacterSelfRestraintSkill"):
        ref(r.get("skill_identification"), "discipline")
    for r in load("CharacterSkill"):
        ref(r.get("skill_id"), "job")
    for e in load("Equipment"):
        for x in e.get("standard_skill_ids") or []:
            ref(x, "equipment")
        ref(e.get("attack_skill_id"), "equipment")
    for r in load("EquipSetSkills"):
        ref(r.get("skill_identification"), "equip_set")
    for r in load("RelicSkill"):
        ref(r.get("relic_skill_identification_1"), "relic")
        ref(r.get("relic_skill_identification_2"), "relic")
    for r in load("FateAdditionalSkills"):
        ref(r.get("skill_identification"), "bond")
    # 角色隐退后得到的「XX 的才能」（1930150xx）；缘角色则是羁绊技能（193316xxx）
    for r in load("FateCharacterStatuses"):
        label = "fate" if r.get("character_type") == "Character::Character" else "bond"
        ref(r.get("default_skill_id"), label)

    # job that learns the skill (CharacterSkill + Skill.learnable_job_id)
    job_of: dict[int, set] = collections.defaultdict(set)
    learn_of: dict[int, list] = collections.defaultdict(list)
    for r in load("CharacterSkill"):
        i = ident_of(r.get("skill_id"), skill_by_row, known)
        if i is not None:
            job_of[i].add(r["job_id"])
            learn_of[i].append({"job": r["job_id"], "get_lv": r.get("get_lv")})
    for r in skills:
        if r.get("learnable_job_id"):
            ident = skill_identification(r)
            job_of[ident].add(r["learnable_job_id"])
            learn_of[ident].append(
                {"job": r["learnable_job_id"], "get_lv": None})

    # ---------- build ----------
    #: identification -> 召唤出来的单位（分类 / 等级 / 数量）
    # 唯一来源：技能 6000 子效果的 param_1 → friend_layout_id → 被召唤单位。
    summon_by_ident: dict[int, list[dict]] = collections.defaultdict(list)
    for ident, layout_ids in summon_layout_of.items():
        units: dict[tuple[int, int, int], int] = collections.defaultdict(int)
        for layout_id in layout_ids:
            for (variant, category, level), count in (summon_units.get(layout_id) or {}).items():
                units[(variant, category, level)] += count
        for (variant, category, level), count in units.items():
            summon_by_ident[ident].append(
                {"category": category, "variant": variant, "level": level, "count": count})

    idents = sorted(by_ident)
    if args.limit:
        idents = idents[: args.limit]

    entries, levels_out = [], {}
    display_name_filled = 0
    kind_count = collections.Counter()
    #: 发动时机条件 kind 的使用次数（生成 activate_timing_kinds.json 用）
    cond_kind_count = collections.Counter()
    #: kind -> 用到的最后一个 param 序号（用于生成「参数N」占位名）
    kind_param_span = collections.defaultdict(int)

    for ident in idents:
        rows = by_ident[ident]
        base = next((r for r in rows if (r.get("level") or 0) >= 1), rows[0])
        max_level = max((r.get("level") or 0) for r in rows)

        entry = {"identification": ident}
        entry.update(names(base))
        # 解包 ``Skill.name`` 只有日文（无 zhs）时，改用语效果组 ``SkillEffectGroup.display_name``
        # （它带完整本地化 ja/zhs/zht/en）。很多新技能的中文名只在效果组里，Skill.name 是日文。
        raw_name = base.get("name")
        if not (isinstance(raw_name, dict) and (raw_name.get("zhs") or raw_name.get("zht"))):
            # 解包 Skill.name 缺中文时，回退到效果组 ``SkillEffectGroup.display_name``
            # （带 ja/zhs/zht/en）。占位符（"-" 等）会跳过，保留原本的日文名。
            for gid in (base.get("skill_effect_group_ids") or []):
                grp = groups.get(gid)
                if not grp:
                    continue
                zh = display_name_zh(grp.get("display_name"))
                if zh:
                    entry["name"] = zh
                    display_name_filled += 1
                    break
                # 兜底一层子效果组（child_effect_group_id）
                child = grp.get("child_effect_group_id")
                if child:
                    cgrp = groups.get(child)
                    zh = display_name_zh(cgrp.get("display_name")) if cgrp else None
                    if zh:
                        entry["name"] = zh
                        display_name_filled += 1
                        break
        if not entry["name"]:
            entry["name"] = f"# {ident}"          # 5 enemy skills have empty names
        # 普攻占位名统一成「普通攻击」（见 NORMAL_ATTACK 的注释）；name_jp 保留原始占位名
        if NORMAL_ATTACK.search(str(entry.get("name_jp") or "")):
            entry["name"] = NORMAL_ATTACK_NAME
        kind = base.get("skill_kind")
        entry["kind"] = kind
        entry["kind_name"] = KIND_NAMES.get(kind)
        entry["max_level"] = max_level
        entry["is_passive"] = (base.get("use_timing") == 5)

        desc, desc_lang = text(base.get("description"))
        detail, detail_lang = text(base.get("detail_description"))
        entry["description"] = desc
        if desc_lang and desc_lang not in ("zhs", "zht"):
            entry["description_lang"] = desc_lang
        entry["detail_description"] = detail

        entry["sources"] = sorted(sources.get(ident, ()))
        entry["player"] = bool(entry["sources"])
        entry["jobs"] = sorted(job_of.get(ident, ()))
        units = sorted(summon_by_ident.get(ident, ()),
                       key=lambda unit: (-unit["count"], unit["category"]))
        if units:
            entry["summons"] = units
        #: "Lv 3 盗贼" style unlock conditions (CharacterSkill.get_lv)
        learn_map: dict[int, int | None] = {}
        for x in learn_of.get(ident, ()):
            j, g = x["job"], x["get_lv"]
            if j not in learn_map or (learn_map[j] is None and g is not None):
                learn_map[j] = g
        entry["learn"] = [{"job": j, "get_lv": g}
                          for j, g in sorted(learn_map.items(),
                                             key=lambda p: (p[0], p[1] if p[1] is not None else 99))]
        entry["job_limited"] = [j for j in (base.get("job_limited_ids") or []) if j]
        entry["equipment_limited"] = [e for e in (base.get("equipment_limited_ids") or []) if e]
        entry["tags"] = base.get("skill_tag_ids") or []

        raw_name = base.get("name")
        nm_ja = raw_name.get("ja") if isinstance(raw_name, dict) else raw_name
        test = (bool(TEST_NAME.search(str(nm_ja or "")))
                or 997000 < ident < 1000000
                or 999000000 <= ident < 1000000000)
        entry["flags"] = {
            "test": test,
            "level0": max_level == 0,
            "player": entry["player"],
        }

        # per-level payload
        lv_rows = []
        for r in rows:
            lv = r.get("level") or 0
            item = {"level": lv, "cost": r.get("cost"), "cost_kind": r.get("cost_kind"),
                    "use_timing": r.get("use_timing")}
            if r.get("use_limit"):
                item["use_limit"] = r["use_limit"]
            if r.get("hate"):
                item["hate"] = r["hate"]
            # 0 = 近距离，不能被当成空值跳过
            if r.get("range_type") is not None:
                item["range_type"] = r["range_type"]
            if r.get("skill_condition_ids"):
                item["skill_condition_ids"] = r["skill_condition_ids"]
            lv_desc, lv_lang = text(r.get("description"))
            if lv_desc and lv_desc != desc:
                item["description"] = lv_desc
                if lv_lang and lv_lang not in ("zhs", "zht"):
                    item["description_lang"] = lv_lang
            #: 有些技能的每个等级名字不同（如「隙ダメージ上書き90%」），引用时需要按等级取名字
            lv_name, lv_name_lang = text(r.get("name"))
            if lv_name and lv_name != entry["name"]:
                item["name"] = lv_name
                if lv_name_lang and lv_name_lang not in ("zhs", "zht"):
                    item["name_lang"] = lv_name_lang

            gids = [g for g in (r.get("skill_effect_group_ids") or []) if g]
            if gids:
                item["effect_group"] = gids[0]
            if r.get("passive_skill_effect_group_ids"):
                item["passive_effect_groups"] = r["passive_skill_effect_group_ids"]

            dmg, sub = [], []

            # 顶层效果组 = 一个「动作」：``SkillEffectGroup.display_name`` 就是动作名
            # （例：213300070 的三个组 = 集中 / 更加集中 / 豪雪击打）。技能有多个
            # 动作时前端在详情里分页显示；只有一个动作时不输出 actions（内容与
            # level 自身的 damage / sub_effects 完全相同，白占体积）。
            top_gids: list[int] = []
            for g in list(gids) + list(r.get("passive_skill_effect_group_ids") or []):
                if g and g not in top_gids:
                    top_gids.append(g)
            #: 子组 -> 所属顶层动作下标（child_effect_group_id 链归到父动作）
            group_action: dict[int, int] = {}
            for action_index, tid in enumerate(top_gids):
                stack, seen_top = [tid], set()
                while stack:
                    cur = stack.pop()
                    if cur in seen_top:
                        continue
                    seen_top.add(cur)
                    group_action.setdefault(cur, action_index)
                    child = (groups.get(cur) or {}).get("child_effect_group_id")
                    if child:
                        stack.append(child)
            action_dmg: list[list] = [[] for _ in top_gids]
            action_sub: list[list] = [[] for _ in top_gids]
            #: 顶层动作 -> 发动时机 payload（activate_timing_id 唯一的用途就在这里）
            action_timing: list[list[dict]] = [[] for _ in top_gids]
            for action_index, tid in enumerate(top_gids):
                payload = activate_timing(tid, groups, timings, timing_conds, cond_kind_count)
                if payload:
                    action_timing[action_index].append(payload)

            def brief_params(s):
                """param_1..7，裁掉尾部连续的 0，避免带一堆空位。"""
                params = [s.get(f"param_{i}") for i in range(1, 8)]
                used = [i + 1 for i, v in enumerate(params) if v]
                return params[: used[-1]] if used else None

            def sub_brief(sid, with_children=True):
                """被引用的 sub effect 的展示摘要；只向下展开一层，防止环。"""
                s = subs.get(sid)
                if not s:
                    return None
                k = s.get("kind")
                if k is not None:
                    kind_count[k] += 1
                tgt = targets.get(s.get("skill_target_id")) or {}
                brief = {
                    "id": sid,
                    "kind": k,
                    "kind_name": text((kinds.get(k) or {}).get("name"))[0],
                    "params": brief_params(s),
                    "strength": s.get("strength"),
                    "turn": s.get("turn"),
                    "target": s.get("skill_target_id"),
                    "target_text": text(tgt.get("convert_text"))[0],
                    # 效果量（恢复量）：参照能力值 × 百分比 + 阈值窗口。
                    # 被参数引用的效果（例：6800 -> 1000 HP回復）只有带上这些数字，
                    # 才能显示「恢复量 · 神力 19%」，否则只剩一个效果名。
                    "calc_reference_parameter": s.get("calc_reference_parameter"),
                    "calc_reference_parameter_2": s.get("calc_reference_parameter_2"),
                    "calc_reference_parameter_rate": s.get("calc_reference_parameter_rate"),
                    "calc_reference_parameter_rate_2": s.get("calc_reference_parameter_rate_2"),
                    "calc_valid_cap_parameter_value": s.get("calc_valid_cap_parameter_value"),
                    "calc_valid_start_parameter_value": s.get("calc_valid_start_parameter_value"),
                }
                if with_children:
                    kids = [sub_brief(x, False) for x in (s.get("child_sub_effect_ids") or [])]
                    kids = [x for x in kids if x]
                    if kids:
                        brief["children"] = kids
                return brief

            def param_ref(v):
                """参数值指向别的效果时的展示摘要（sub effect id / 扩展参数行 id）。"""
                brief = sub_brief(v, with_children=False)
                if brief:
                    return brief
                # SkillSubEffectExtensionParam 行：
                # 整行都是 7 位以上的行 id 且都能查到 -> 当作效果列表展开；
                # 否则就是配置系数（100 / 200 / 310 / 3020 …），按数值逐项列出
                ext = ext_params.get(v) or []
                ids = [i for i in ext if i and i >= 1000000]
                kids = [sub_brief(i, with_children=False) for i in ids]
                base = {"id": v, "kind": None, "kind_name": "扩展参数", "strength": None,
                        "turn": None, "target": None, "target_text": None}
                if ext and len(ids) == len(ext) and all(kids):
                    return {**base, "params": None, "children": kids}
                if ext:
                    return {**base, "params": list(ext)}
                return None

            def sub_entry(sid, origin):
                """One SkillSubEffect row -> display payload (params = 数值1..7)."""
                s = subs.get(sid)
                if not s:
                    return None
                k = s.get("kind")
                kind_count[k] += 1
                tgt = targets.get(s.get("skill_target_id")) or {}
                item_sub = {
                    # 原始行 id：校准时按它回溯 SkillSubEffect（brief 版一直有，这里以前漏了）
                    "id": sid,
                    "kind": k,
                    "kind_name": text((kinds.get(k) or {}).get("name"))[0],
                    "strength": s.get("strength"),
                    "turn": s.get("turn"),
                    "target": s.get("skill_target_id"),
                    "target_text": text(tgt.get("convert_text"))[0],
                    "from": origin,
                    # apply (施加) check: which stat scales the chance, the base
                    # rate, and the stat window that maps to 0..100%
                    "reference_parameter": s.get("reference_parameter"),
                    "reference_parameter_rate": s.get("reference_parameter_rate"),
                    "abnormal_valid_start_parameter_value":
                        s.get("abnormal_valid_start_parameter_value"),
                    "abnormal_valid_cap_parameter_value":
                        s.get("abnormal_valid_cap_parameter_value"),
                    "force_apply": s.get("force_apply"),
                    "is_ignore_resist": s.get("is_ignore_resist"),
                    # 施加率的抵抗类型 / 子效果 / 目标种族限制
                    "reference_resist": s.get("reference_resist"),
                    "child_sub_effect_ids": s.get("child_sub_effect_ids") or None,
                    "target_race_ids": s.get("target_race_ids") or None,
                    # 效果量（恢复量等）：参照属性 × 百分比，带阈值窗口
                    "calc_reference_parameter": s.get("calc_reference_parameter"),
                    "calc_reference_parameter_2": s.get("calc_reference_parameter_2"),
                    "calc_reference_parameter_rate": s.get("calc_reference_parameter_rate"),
                    "calc_reference_parameter_rate_2": s.get("calc_reference_parameter_rate_2"),
                    "calc_valid_cap_parameter_value": s.get("calc_valid_cap_parameter_value"),
                    "calc_valid_start_parameter_value": s.get("calc_valid_start_parameter_value"),
                }
                params = [s.get(f"param_{i}") for i in range(1, 8)]
                used = [i + 1 for i, v in enumerate(params) if v]
                if used:
                    # 尾部连续的 0 只是空位，不要带出去（前端会把它们渲染成「参数N = 0」）
                    item_sub["params"] = params[: used[-1]]
                    if k is not None:
                        kind_param_span[k] = max(kind_param_span[k], used[-1])
                    # 参数里指向别的效果的 id（指定技能 / 系数组 …）：
                    # 把被引用效果的数据一起带出来，前端在下面按缩进行显示
                    # 只认 7 位数以上的值：普通数值（百分比 / 个数 / 种类 id）不是行 id
                    refs = {}
                    for i, value in enumerate(params, 1):
                        brief = param_ref(value) if value and value >= 1000000 else None
                        if brief:
                            refs[str(i)] = brief
                    if refs:
                        item_sub["param_refs"] = refs
                    # kind 2790 的 param_1 是 SkillStepReplace.replace_id：
                    # 按 step（敌人能力提升效果数量的档位）切换到不同的技能效果组，
                    # 这里把每一档真正生效的效果一并带出来，前端才能显示档位差异
                    if k == 2790 and params[0] in step_replaces:
                        steps = []
                        for step, row in sorted(step_replaces[params[0]].items()):
                            grp = groups.get(row.get("effect_group_id")) or {}
                            effects = [
                                brief
                                for brief in (
                                    sub_brief(sid, False)
                                    for sid in grp.get("sub_effect_ids") or []
                                )
                                if brief
                            ]
                            steps.append({
                                "step": step,
                                "effect_group": row.get("effect_group_id"),
                                "effects": effects or None,
                            })
                        item_sub["step_replace"] = steps
                # 扩展参数：SkillSubEffectExtensionParam 以 sub effect id 为键
                ext = ext_params.get(sid)
                if ext:
                    item_sub["extension_params"] = ext
                    # 7 位以上才可能是真 sub effect 行 id；小数值仅是配置系数，
                    # 不能拿去查同号的模板行（围猎之楔的「防御」就是这么来的）。
                    ext_effects = [sub_brief(x) for x in ext if x and x >= 1000000]
                    ext_effects = [x for x in ext_effects if x]
                    numeric = [x for x in ext if not (x and x >= 1000000)]
                    if numeric:
                        ext_effects.append({
                            "id": sid,
                            "kind": None,
                            "kind_name": "扩展参数",
                            "params": numeric,
                            "strength": None,
                            "turn": None,
                            "target": None,
                            "target_text": None,
                        })
                    if ext_effects:
                        item_sub["extension_effects"] = ext_effects
                # 子效果的展开版（保留 id 版给需要对照原始数据的地方）
                kids = [sub_brief(x) for x in (s.get("child_sub_effect_ids") or [])]
                kids = [x for x in kids if x]
                if kids:
                    item_sub["child_sub_effects"] = kids
                return item_sub

            # 真正的效果（伤害 / 子效果）可能不在直接效果组里，而是放在
            # ``child_effect_group_id`` 指向的子组（例：194000050 的直接组只有
            # child_effect_group_id，子组才有 damage_effect_ids / sub_effect_ids）。
            # 不走这一步会导致「能造成伤害 / 有附加效果」的技能清洗后丢失这些信息。
            # 这里用 BFS 顺着 child_effect_group_id 把所有相关效果组都纳入处理。
            proc_gids: list[int] = list(gids) + list(r.get("passive_skill_effect_group_ids") or [])
            seen_gids = set(proc_gids)
            i = 0
            while i < len(proc_gids):
                cgrp = groups.get(proc_gids[i]) or {}
                child = cgrp.get("child_effect_group_id")
                if child and child not in seen_gids:
                    seen_gids.add(child)
                    proc_gids.append(child)
                i += 1
            for gid in proc_gids:
                grp = groups.get(gid) or {}
                #: 该效果组所属的顶层动作（没挂到任何顶层组时为 None）
                action_index = group_action.get(gid)
                for did in grp.get("damage_effect_ids") or []:
                    d = damage.get(did)
                    if not d:
                        continue
                    tgt = targets.get(d.get("skill_target_id")) or {}
                    dmg.append({
                        "attack_rate": d.get("attack_rate"),
                        "attack_rate_both_hands": d.get("attack_rate_both_hands"),
                        "add_damage_rate": d.get("add_damage_rate"),
                        "add_critical_rate": d.get("add_critical_rate"),
                        "valid_cap_parameter_value": d.get("valid_cap_parameter_value"),
                        "valid_cap_parameter_value_both_hands":
                            d.get("valid_cap_parameter_value_both_hands"),
                        "valid_start_parameter_value": d.get("valid_start_parameter_value"),
                        # which stat the attack rate is a percentage of (SkillReferenceParamType)
                        "reference_parameter": d.get("reference_parameter"),
                        "reference_parameter_2": d.get("reference_parameter_2"),
                        "damage_type": d.get("damage_type"),
                        # element attribute ids (1 fire .. 7 untyped, 99 physical, 999 none)
                        "aptitude_ids": d.get("aptitude_ids") or [],
                        "attack_type": d.get("attack_type"),
                        "fixed_damage": d.get("fixed_damage"),
                        "hit_rate": d.get("hit_rate"),
                        "damage_count": d.get("damage_count"),
                        "only_once": d.get("only_once"),
                        "target": d.get("skill_target_id"),
                        "target_text": text(tgt.get("convert_text"))[0],
                    })
                    if action_index is not None:
                        action_dmg[action_index].append(dmg[-1])
                    # damage-scoped sub effects (防御贯穿 / 准备状态特效 ...)
                    for sid in d.get("sub_effect_ids") or []:
                        s_item = sub_entry(sid, "damage")
                        if s_item:
                            # 合并列表去重，但每个动作各自保留一份（同组共享的效果不能丢）
                            if s_item not in sub:
                                sub.append(s_item)
                            if action_index is not None and s_item not in action_sub[action_index]:
                                action_sub[action_index].append(s_item)
                    # 攻击开始时先挂上的效果（准备状态 / 攻击前触发）
                    for sid in d.get("attack_start_sub_effect_ids") or []:
                        s_item = sub_entry(sid, "attack_start")
                        if s_item:
                            if s_item not in sub:
                                sub.append(s_item)
                            if action_index is not None and s_item not in action_sub[action_index]:
                                action_sub[action_index].append(s_item)
                for sid in (grp.get("sub_effect_ids") or []) + (grp.get("turn_end_sub_effect_ids") or []):
                    s_item = sub_entry(sid, "effect_group")
                    if s_item:
                        if s_item not in sub:
                            sub.append(s_item)
                        if action_index is not None and s_item not in action_sub[action_index]:
                            action_sub[action_index].append(s_item)

            # 多动作技能：每个动作一页（前端按 actions 分页），名字来自效果组。
            # 合并规则：顶层组若「动作名 + 伤害 + 子效果」完全一样、只有 activate_timing_id
            # 不同（例：精准一击 56164701 / 56164702 分别挂「普通攻击时」「攻击技能时」），
            # 就并成一个动作，把各组的发动时机列在同一个动作下，避免出现两条一模一样的页签。
            merged: list[dict] = []
            for action_index, tid in enumerate(top_gids):
                dn = (groups.get(tid) or {}).get("display_name") or {}
                zh, ja = action_name(dn)
                entry_key = (zh, ja, json.dumps([action_dmg[action_index],
                                                 action_sub[action_index]],
                                                sort_keys=True, ensure_ascii=False))
                for group in merged:
                    if group["key"] == entry_key:
                        group["ids"].append(tid)
                        break
                else:
                    merged.append({"key": entry_key, "ids": [tid], "name": zh,
                                   "name_jp": ja, "index": action_index})
            if len(merged) > 1:
                actions = []
                for group in merged:
                    index = group["index"]
                    action = {"id": group["ids"][0]}
                    if group["name"]:
                        action["name"] = group["name"]
                    if group["name_jp"]:
                        action["name_jp"] = group["name_jp"]
                    if len(group["ids"]) > 1:      # 合并了多个只差发动时机的效果组
                        action["effect_groups"] = group["ids"]
                    timings_of_action = [p for tid in group["ids"]
                                         for p in action_timing[top_gids.index(tid)]]
                    if timings_of_action:
                        action["activate_timing"] = timings_of_action
                    if action_dmg[index]:
                        action["damage"] = action_dmg[index]
                    if action_sub[index]:
                        action["sub_effects"] = action_sub[index]
                    actions.append(action)
                item["actions"] = actions

            # 发动时机：效果「什么时候生效」（普攻时 / 攻击技能时 / …）。
            # 多动作技能给每个动作各自一份，这里再按顶层组顺序给 level 一份完整列表
            # （单动作技能只有这一份，也是 56164701 唯一能区分两个效果组的信息）。
            flat_timing = [p for lst in action_timing for p in lst]
            if flat_timing:
                item["activate_timing"] = flat_timing

            if dmg:
                item["damage"] = dmg
            if sub:
                item["sub_effects"] = sub
            lv_rows.append(item)

        entries.append(entry)
        levels_out[str(ident)] = lv_rows

    def param_labels(k):
        """参数名按位置写「参数N」；人工修正请在 Wiki 的 Data:EffectKind.json 里做。

        结构是**纯字符串数组**（``["参数1", "参数2"]``），不再是 ``[{"name": …}]``：
        末尾 ``%`` 表示百分数，末尾 ``@xx`` 表示该值是某个枚举的 id（见前端 REF_TAG）。
        """
        span = kind_param_span.get(k, 0)
        return [f"参数{i + 1}" for i in range(span)] or None

    # effect kind dictionary (only kinds that actually occur)
    kind_dict = {}
    for k, n in kind_count.most_common():
        row = kinds.get(k) or {}
        ja, _ = text(row.get("name"))
        kind_dict[str(k)] = {
            "id": k,
            "name_jp": ja,
            "name": ja,
            "category": row.get("category"),
            "primary_category": row.get("primary_category"),
            "count": n,
            # param_1..7 名; None = 该效果没有参数
            "params": param_labels(k),
            # 互斥 / 互相移除的效果种类（暂无可读枚举，前端先显示 id）
            "invalid_kinds": row.get("invalid_sub_effect_kinds") or None,
            "remove_kinds": row.get("remove_sub_effect_kinds") or None,
        }

    # 某些 kind 只作为「互斥 / 移除」关系被引用，并不出现在任何子效果主体里，
    # 上面的 kind_count 遍历会漏掉它们；这里把所有被引用到的 kind 补进字典，
    # 否则前端拿不到名字（只能显示 id / 日文），手工表也看不到、无法补译名。
    referenced = set()
    for entry in kind_dict.values():
        for f in ("invalid_kinds", "remove_kinds"):
            for rk in entry.get(f) or []:
                referenced.add(rk)
    for rk in sorted(referenced):
        if str(rk) not in kind_dict:
            row = kinds.get(rk) or {}
            ja, _ = text(row.get("name"))
            kind_dict[str(rk)] = {
                "id": rk,
                "name_jp": ja,
                "name": ja,
                "category": row.get("category"),
                "primary_category": row.get("primary_category"),
                "count": 0,
                "params": param_labels(rk),
                "invalid_kinds": row.get("invalid_sub_effect_kinds") or None,
                "remove_kinds": row.get("remove_sub_effect_kinds") or None,
            }

    # 发动时机条件字典：解包没有枚举名，只输出实际用到的 kind，名字留给人工表覆盖。
    # 与 effect_kinds.json 分开存：两套 kind 编号互不相干（440 / 470 在子效果表里不存在），
    # 混在一起会被前端当成子效果种类名查到。
    cond_kind_dict = {}
    for k, n in cond_kind_count.most_common():
        meta = ACT_CONDITION_KINDS.get(k) or {}
        cond_kind_dict[str(k)] = {
            "id": k,
            "name_jp": meta.get("name_jp"),
            "name": meta.get("name") or f"条件{k}",
            "params": meta.get("params"),
            "count": n,
            # True = 名字按技能描述推断，尚未由官方枚举确认
            "uncertain": bool(meta.get("uncertain")),
        }

    out_dir = os.path.join(CLEAN, "skill")
    write_json(os.path.join(out_dir, "skills.json"), entries)
    write_json(os.path.join(out_dir, "skill_levels.json"), levels_out)
    write_json(os.path.join(out_dir, "effect_kinds.json"), kind_dict)
    write_json(os.path.join(out_dir, "activate_timing_kinds.json"), cond_kind_dict)

    player = [e for e in entries if e["player"]]
    test = [e for e in entries if e["flags"]["test"]]
    lv0 = [e for e in entries if e["flags"]["level0"]]
    total_levels = sum(len(v) for v in levels_out.values())

    # coverage of the curated label dictionary, measured on player skills only
    top20 = {v["id"] for v in list(kind_dict.values())[:20]}
    p_sub = p_hit = 0
    for e in player:
        for lv in levels_out[str(e["identification"])]:
            for s in lv.get("sub_effects") or []:
                p_sub += 1
                p_hit += s.get("kind") in top20
    allc = sum(v["count"] for v in kind_dict.values()) or 1
    top20_all = sum(v["count"] for v in list(kind_dict.values())[:20])
    print(f"{len(entries)} skills ({total_levels} level rows): player={len(player)}, "
          f"test={len(test)}, level0={len(lv0)} -> {out_dir}")
    print(f"  effect kinds: {len(kind_dict)} used; top20 covers {top20_all / allc:.1%} of all "
          f"sub-effects, {p_hit / (p_sub or 1):.1%} of player sub-effects")
    print(f"  named kinds: {sum(1 for v in kind_dict.values() if v['name'])} / {len(kind_dict)}")
    if display_name_filled:
        print(f"  技能名兜底（来自 SkillEffectGroup.display_name）：{display_name_filled} 个技能")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
