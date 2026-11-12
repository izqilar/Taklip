# web 端 USER_CENTER_NAV ↔ 运营端 user 层 resources 的「无差异映射」静态校验。
#
# 背景：产品要求——运营端 USER 视角是管理总台对 web 端的监视入口，web 端所有功能应在运营端
#       完全无差异映射。菜单 100% 前端硬编码（无后端 Menu 模型），故用静态比对即可证伪。
#
# 比对口径：
#   - 以**展示名**为主键（web 端取 userCenter.menu.<key> 的 zh-CN 值；运营端取 META(label) 字面量），
#     因为两端路由命名本就不强求一致（例：web /user/account ↔ 运营端 /account/profile）。
#   - 分组（group）单独比对，顺序差异只告警不计失败。
#
# 用法：python scripts/_web_admin_user_parity.py
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SHARED = os.path.join(ROOT, 'apps/web/src/user/shared.tsx')
RESOURCES = os.path.join(ROOT, 'apps/admin/src/config/resources.tsx')
ZH = os.path.join(ROOT, 'apps/web/src/i18n/locales/zh-CN/common.json')


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def web_nav():
    src = read(SHARED)
    block = src.split('export const USER_CENTER_NAV')[1].split('];')[0]
    out = []
    # 逐项切分（IA-1 起「流转中心」为 ungrouped 枢纽项，无 group 字段；
    # 旧正则强制要求 group 会导致跨项误配并漏掉「我的工作台」→ 必须按 { to: 独立解析）
    for chunk in re.split(r"\{\s*to:", block):
        tm = re.match(r"\s*'([^']+)'", chunk)
        if not tm:
            continue
        lm = re.search(r"labelKey:\s*'common:userCenter\.menu\.([A-Za-z0-9_]+)'", chunk)
        if not lm:
            continue
        gm = re.search(r"group:\s*'([^']+)'", chunk)
        out.append({'to': tm.group(1), 'key': lm.group(1), 'group': gm.group(1) if gm else ''})
    return out


def admin_user_resources():
    src = read(RESOURCES)
    # 截取「用户视角」注释段到 resources 数组结束
    start = src.index('===== 用户视角')
    block = src[start:]
    out = []
    # 注：允许 list 与 meta 之间夹 create/edit 行（如 user/complaints），且不限 name 前缀
    #     （账户详情在运营端叫 account/profile-user，同样属于 user 层）
    pat = (
        r"name:\s*'([^']+)',\s*\n\s*list:\s*'([^']+)',"
        r"(?:\s*\n\s*(?:create|edit):\s*'[^']+',)*"
        r"\s*\n\s*meta:\s*META\((.*?)\)\s*,\s*\n\s*\}"
    )
    for m in re.finditer(pat, block, re.S):
        name, lst, args = m.group(1), m.group(2), m.group(3)
        lm = re.match(r"'([^']*)'", args)
        label = lm.group(1) if lm else ''
        gm = re.search(r"group:\s*'([^']+)'", args)
        out.append({'name': name, 'list': lst, 'label': label, 'group': gm.group(1) if gm else ''})
    return out


def main():
    zh = json.load(open(ZH, encoding='utf-8'))
    menu_zh = zh['userCenter']['menu']
    web = web_nav()
    adm = admin_user_resources()

    if not web or not adm:
        raise SystemExit('解析失败：web=%d admin=%d' % (len(web), len(adm)))

    web_items = [{'label': menu_zh.get(w['key'], w['key']), 'group': w['group'], 'to': w['to'], 'key': w['key']} for w in web]
    adm_items = [{'label': a['label'], 'group': a['group'], 'to': a['list'], 'key': a['name']} for a in adm if a['name'] != 'user/center']

    web_labels = [w['label'] for w in web_items]
    adm_labels = [a['label'] for a in adm_items]

    missing = [w for w in web_items if w['label'] not in adm_labels]
    extra = [a for a in adm_items if a['label'] not in web_labels]

    print('web 端 USER_CENTER_NAV：%d 项（含分组入口 /user）' % len(web_items))
    print('运营端 user 层资源：%d 项（不含视角根 user/center）' % len(adm_items))
    print()
    if missing:
        print('✗ web 端有、运营端缺：')
        for w in missing:
            print('   - %-14s group=%-16s web 路由 %s' % (w['label'], w['group'], w['to']))
    else:
        print('✓ web 端功能项在运营端 100% 覆盖')
    if extra:
        print('\n△ 运营端独有（web 端无同名项，需人工确认是否应为映射项）：')
        for a in extra:
            print('   - %-14s group=%-16s 运营端路由 %s' % (a['label'], a['group'], a['to']))
    print()

    # 分组内覆盖：按 group 维度再核一次（同一展示名可能落在不同分组）
    by_group = {}
    for w in web_items:
        by_group.setdefault(w['group'], []).append(w['label'])
    gdiff = []
    for g, labels in by_group.items():
        adm_g = {a['label'] for a in adm_items if a['group'] == g}
        miss = [l for l in labels if l not in adm_g]
        if miss:
            gdiff.append((g, miss))
    if gdiff:
        print('△ 分组归属差异（运营端同名项落在不同分组）：')
        for g, miss in gdiff:
            print('   - group=%-16s 运营端该组缺：%s' % (g, '、'.join(miss)))
    else:
        print('✓ 分组归属与 web 端完全一致')

    ok = not missing
    print('\n结果：%s' % ('PASS 无差异映射' if ok else 'FAIL 存在 %d 项未映射' % len(missing)))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
