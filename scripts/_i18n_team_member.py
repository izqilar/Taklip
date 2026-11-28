# -*- coding: utf-8 -*-
"""六语新增顶层 team.member* 标准文案（入团用户身份改造 D-07，避开雇佣语义）。
按行插入到顶层 `"team": {`（缩进 2）段末尾；LF 换行；幂等；json.loads 自检。
"""
import io, json, sys

LOCALES = {
    'zh-CN': {'member': '团队成员', 'members': '团队成员', 'join': '加入团队', 'memberRole': '团队岗位'},
    'en':    {'member': 'Team member', 'members': 'Team members', 'join': 'Join team', 'memberRole': 'Team role'},
    'kk-CN': {'member': 'Команда мүшесі', 'members': 'Команда мүшелері', 'join': 'Командаға қосылу', 'memberRole': 'Командадағы рөл'},
    'ky-CN': {'member': 'Команда мүчөсү', 'members': 'Команда мүчөлөрү', 'join': 'Командага кошулуу', 'memberRole': 'Командагы рол'},
    'ug':    {'member': 'كوماندا ئەزاسى', 'members': 'كوماندا ئەزالىرى', 'join': 'كوماندىغا قوشۇلۇش', 'memberRole': 'كوماندىدىكى رولى'},
    'uz-CN': {'member': "Jamoa a'zosi", 'members': "Jamoa a'zolari", 'join': "Jamoaga qo'shilish", 'memberRole': 'Jamoa roli'},
}
BASE = 'apps/admin/src/i18n/locales/{loc}/common.json'
ANCHOR = '  "team": {'  # 顶层 team（缩进 2），区别于 pages.team（缩进 4）


def insert(path, values):
    raw = io.open(path, 'r', encoding='utf-8', newline='').read()
    obj = json.loads(raw)  # 先校验原文件合法
    team = obj.get('team', {})
    if all(('member' in team) and k in team for k in values):
        return False  # 幂等
    nl = '\r\n' if '\r\n' in raw else '\n'
    lines = raw.split(nl)
    # 定位顶层 team 段
    start = next((i for i, l in enumerate(lines) if l == ANCHOR), None)
    if start is None:
        raise RuntimeError('top-level team anchor not found: ' + path)
    # 找段结束（depth 归零）
    depth = 0
    end = None
    for i in range(start, len(lines)):
        depth += lines[i].count('{') - lines[i].count('}')
        if depth == 0 and i > start:
            end = i
            break
    if end is None:
        raise RuntimeError('team block end not found: ' + path)
    # 生成要插入的行（缩进 4），插在收尾行 `  }` 之前。
    # 注意：team 是文件最后一个顶层段，收尾无逗号 → 插入块最后一行也不能带逗号。
    block = []
    for k, v in values.items():
        if k in team:
            continue
        block.append('    ' + json.dumps(k, ensure_ascii=False) + ': ' + json.dumps(v, ensure_ascii=False))
    if not block:
        return False
    # 除最后一行外都补尾逗号（原有最后一个 key 行本无逗号，需给它补一个）
    block_with_commas = [b + ',' for b in block[:-1]] + [block[-1]]
    # 给插入点前一行（原最后一个 key）补逗号
    insert_at = end
    if insert_at > 0 and not lines[insert_at - 1].rstrip().endswith(','):
        lines[insert_at - 1] = lines[insert_at - 1] + ','
    new_lines = lines[:insert_at] + block_with_commas + lines[insert_at:]
    new = nl.join(new_lines)
    json.loads(new)  # 自检
    io.open(path, 'w', encoding='utf-8', newline='').write(new)
    return True


changed = 0
for loc, values in LOCALES.items():
    p = BASE.format(loc=loc)
    if insert(p, values):
        changed += 1
        print(loc, 'inserted')
    else:
        print(loc, 'skipped (already present)')
print('changed:', changed)
