# 菜单信息架构（IA）静态结构断言脚本。
#
# 对应文档：docs/庆柬云_多角色工作台菜单信息架构IA优化开发文档_v1.md §5.2
# 解析 apps/admin/src/config/resources.tsx（四视角菜单树）+ apps/admin/src/App.tsx（路由）
# + apps/web/src/user/shared.tsx（web 用户中心导航），对 IA 决策做静态防退化校验。
#
# 断言（与文档 §5.1 A1–A10 对应）：
#   A1  四视角「流转中心」均无 group（枢纽位）
#   A2  流转中心默认视图：ADMIN/AGENT 带 ?view=handled，SP/USER 不带
#   A3  单元素分组仅剩有意锚点组（ADMIN overview / AGENT databoard），其余为 0
#   A4  组名 ≠ 组内任一菜单展示名
#   A5  跨视角同名标签的图标集合 == 1（IA-16）
#   A6  视角内图标复用仅限「跨视角锁定」允许集（IA-17）
#   A7  web USER_CENTER_NAV 项数 == 运营端 user 层项数（19）
#   A8  菜单 list 全有路由（0 死菜单）；孤儿路由 == 0（白名单见 IA-12）
#   A10 resources.tsx 段注释计数（项数/组数）== 实测
#
# 用法：python scripts/_ia_struct_check.py [--json]
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESOURCES = os.path.join(ROOT, 'apps/admin/src/config/resources.tsx')
APP = os.path.join(ROOT, 'apps/admin/src/App.tsx')
SHARED = os.path.join(ROOT, 'apps/web/src/user/shared.tsx')

LAYERS = ['console', 'agent', 'provider', 'user']

# IA-12：无菜单入口的孤儿路由白名单（升级页 3 个 + 登录/首页重定向 + IA-20 的 /agent/wallet 兼容重定向）
ORPHAN_WHITELIST = {
    '/login',          # 登录页
    '/dashboard',      # 顶层重定向落点（按角色分流）
    '/agent/wallet',   # IA-20：已改为 <Navigate to="/agent/settle" replace />，兼容旧书签
    '/agent/upgrade',  # IA-12：代理商升级页（孤儿路由，显式登记）
    '/sp/upgrade',     # IA-12：服务商升级页（孤儿路由，显式登记）
    '/user/upgrade',   # IA-12：用户升级页（孤儿路由，显式登记）
    # 社交圈活动详情页：由「我的社交圈」(/user/social-circles) 二级下钻进入，无独立菜单项
    '/user/social-activities/:activityId',
}

# A3：有意保留的单元素「看数」锚点组（对应目标树 §3.1 的 经营总览(1) / 辖区经营概览(1)）
ANCHOR_SINGLE_GROUPS = {('console', 'overview'), ('agent', 'databoard')}

# A6：跨视角同名标签锁定的图标复用允许集 (view, icon, frozenset(labels))
#     这些复用由 A5（同名同图标）强制，无法在不破坏跨视角一致性的前提下拆开。
ALLOWED_ICON_DUPS = {
    ('agent', 'SafetyOutlined', frozenset({'资质审核', '员工角色'})),
    ('provider', 'SafetyOutlined', frozenset({'资质管理', '员工角色'})),
    ('provider', 'FileImageOutlined', frozenset({'我的图库', '我的请柬'})),
    ('user', 'FileImageOutlined', frozenset({'我的图库', '我的请柬'})),
    ('provider', 'FileTextOutlined', frozenset({'批量生成', '意见反馈'})),
    ('user', 'FileTextOutlined', frozenset({'批量生成', '我的反馈'})),
}


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def parse_resources():
    """返回 [{name,label,layer,group,icon,list,render}]"""
    src = read(RESOURCES)
    body = src.split('export const resources: ResourceProps[] = [', 1)[1].split('\n];', 1)[0]
    rows = []
    for entry in re.split(r'\n  \{', body):
        nm = re.search(r"name:\s*'([^']+)'", entry)
        if not nm:
            continue
        lm = re.search(r"\blist:\s*'([^']+)'", entry)
        # layer：META(...) 的第二个参数（允许 label 为字面量或 t('key') 形式）
        ly = re.search(r",\s*'(console|agent|provider|user)'\s*,", entry)
        # label：META( 后的字面量；若为 t('...') 形式则记为 None（动态键，不参与同名比对）
        mt = re.search(r"META\(\s*(?:'([^']*)'|t\('([^']+)'\))", entry)
        label = mt.group(1) if (mt and mt.group(1) is not None) else None
        gm = re.search(r"group:\s*'([^']+)'", entry)
        ic = re.search(r"icon:\s*<([A-Za-z0-9]+)", entry)
        rows.append({
            'name': nm.group(1),
            'label': label,
            'layer': ly.group(1) if ly else '?',
            'group': gm.group(1) if gm else None,
            'icon': ic.group(1) if ic else None,
            'list': lm.group(1) if lm else None,
            'render': lm is not None,
        })
    return rows


def parse_group_label():
    src = read(RESOURCES)
    block = src.split('export const GROUP_LABEL: Record<MenuGroupKey, string> = {', 1)[1].split('\n};', 1)[0]
    return dict(re.findall(r"(\w+):\s*'([^']+)'", block))


def parse_sections():
    """从段注释解析 {layer: {'items':n,'groups':m}}"""
    src = read(RESOURCES)
    out = {}
    for m in re.finditer(r'=====\s*([^\n=]+?)\s*=====', src):
        hdr = m.group(1)
        im = re.search(r'实测\s*(\d+)\s*项', hdr)
        if not im:
            continue
        layer = None
        if 'ADMIN' in hdr:
            layer = 'console'
        elif 'AGENT' in hdr:
            layer = 'agent'
        elif 'SERVICE_PROVIDER' in hdr:
            layer = 'provider'
        elif 'USER' in hdr:
            layer = 'user'
        if not layer:
            continue
        gm = re.search(r'(\d+)\s*组', hdr)
        out[layer] = {'items': int(im.group(1)), 'groups': int(gm.group(1)) if gm else None}
    return out


def parse_routes():
    src = read(APP)
    seen, out = set(), []
    for p in re.findall(r'path="([^"]+)"', src):
        if p not in seen:
            seen.add(p)
            out.append(p)
    return out


def strip_query(u):
    return u.split('?', 1)[0]


def main():
    rows = parse_resources()
    renderable = [r for r in rows if r['render']]
    glabel = parse_group_label()
    sections = parse_sections()
    routes = parse_routes()

    checks = []  # (id, ok, detail)

    def add(cid, ok, detail):
        checks.append({'id': cid, 'ok': bool(ok), 'detail': detail})

    per_view = {ly: [r for r in renderable if r['layer'] == ly] for ly in LAYERS}

    # ---- A10 段注释 == 实测 ----
    sec_ok, sec_detail = True, []
    for ly in LAYERS:
        n = len(per_view[ly])
        g = len({r['group'] for r in per_view[ly] if r['group']})
        s = sections.get(ly, {})
        if s.get('items') is not None and s['items'] != n:
            sec_ok = False
            sec_detail.append('%s 项注释 %s ≠ 实测 %d' % (ly, s['items'], n))
        if s.get('groups') is not None and s['groups'] != g:
            sec_ok = False
            sec_detail.append('%s 组注释 %s ≠ 实测 %d' % (ly, s['groups'], g))
    add('A10', sec_ok, '；'.join(sec_detail) or '四视角段注释项数/组数均与实测一致 '
        + ', '.join('%s=%d项/%d组' % (ly, len(per_view[ly]), len({r['group'] for r in per_view[ly] if r['group']})) for ly in LAYERS))

    # ---- A1 流转中心四视角均无 group ----
    hub = [r for r in renderable if r['label'] == '流转中心']
    a1_ok = len(hub) == 4 and all(r['group'] is None for r in hub) and \
        {r['layer'] for r in hub} == set(LAYERS)
    add('A1', a1_ok, '流转中心 %d 条，ungrouped=%s，视角=%s'
        % (len(hub), all(r['group'] is None for r in hub), sorted({r['layer'] for r in hub})))

    # ---- A2 流转中心默认视图 ----
    a2_bad = []
    for r in hub:
        has = r['list'] and 'view=handled' in r['list']
        if r['layer'] in ('console', 'agent') and not has:
            a2_bad.append('%s 缺 ?view=handled' % r['layer'])
        if r['layer'] in ('provider', 'user') and has:
            a2_bad.append('%s 不应带 ?view=handled' % r['layer'])
    add('A2', not a2_bad, '；'.join(a2_bad) or 'ADMIN/AGENT 带 handled、SP/USER 不带', )

    # ---- A3 单元素分组 ----
    singles = set()
    for ly in LAYERS:
        from collections import Counter
        c = Counter(r['group'] for r in per_view[ly] if r['group'])
        for g, n in c.items():
            if n == 1:
                singles.add((ly, g))
    a3_ok = singles == ANCHOR_SINGLE_GROUPS
    add('A3', a3_ok, '单元素组 %s（期望仅锚点 %s）'
        % (sorted(singles), sorted(ANCHOR_SINGLE_GROUPS)))

    # ---- A4 组名 ≠ 项名 ----
    a4_bad = []
    for ly in LAYERS:
        gmap = {}
        for r in per_view[ly]:
            if r['group'] and r['label']:
                gmap.setdefault(r['group'], []).append(r['label'])
        for g, labels in gmap.items():
            gl = glabel.get(g)
            if gl and gl in labels:
                a4_bad.append('%s/%s：组名「%s」== 项名' % (ly, g, gl))
    add('A4', not a4_bad, '；'.join(a4_bad) or '无「组名 == 组内项名」')

    # ---- A5 跨视角同名标签图标一致 ----
    lab_icons = {}
    for r in renderable:
        if r['label'] and r['icon']:
            lab_icons.setdefault(r['label'], set()).add(r['icon'])
    a5_bad = ['%s → %s' % (lab, sorted(ics)) for lab, ics in lab_icons.items() if len(ics) > 1]
    add('A5', not a5_bad, '；'.join(a5_bad) or '%d 个跨视角同名标签图标集合均为 1' % len(lab_icons))

    # ---- A6 视角内图标复用（仅允许跨视角锁定集）----
    a6_bad = []
    for ly in LAYERS:
        from collections import defaultdict
        by_icon = defaultdict(list)
        for r in per_view[ly]:
            if r['icon'] and r['label']:
                by_icon[r['icon']].append(r['label'])
        for icon, labels in by_icon.items():
            if len(labels) > 1:
                key = (ly, icon, frozenset(labels))
                if key not in ALLOWED_ICON_DUPS:
                    a6_bad.append('%s 内 %s 复用 %d 次 %s' % (ly, icon, len(labels), sorted(labels)))
    add('A6', not a6_bad, '；'.join(a6_bad) or '视角内图标复用仅限跨视角锁定允许集 %d 组' % len(ALLOWED_ICON_DUPS))

    # ---- A7 web ↔ 运营端 user 层项数一致 ----
    try:
        s = read(SHARED)
        wblock = s.split('export const USER_CENTER_NAV', 1)[1].split('];', 1)[0]
        web_n = len(re.findall(r"\{\s*to:\s*'", wblock))
    except Exception as e:  # noqa
        web_n = -1
    adm_n = len(per_view['user'])
    add('A7', web_n == adm_n, 'web USER_CENTER_NAV=%d，运营端 user 层=%d' % (web_n, adm_n))

    # ---- A8 路由完整性 + 孤儿路由 ----
    menu_routes = {strip_query(r['list']) for r in renderable if r['list']}
    dead = sorted(menu_routes - set(routes))
    covered = set(menu_routes) | ORPHAN_WHITELIST
    orphans = []
    for p in routes:
        if not p.startswith('/') or p in ('*', '/'):
            continue
        if p in covered:
            continue
        if any(p.startswith(m.rstrip('/') + '/') for m in menu_routes):
            continue
        orphans.append(p)
    a8_ok = not dead and not orphans
    add('A8', a8_ok, '死菜单 %s；孤儿路由 %s（白名单 %d 条，含 IA-12 升级页）'
        % (dead or '无', orphans or '无', len(ORPHAN_WHITELIST)))

    # ---- IA-12 白名单有效性：升级页路由确实存在 ----
    missing_upgrade = [u for u in ('/agent/upgrade', '/sp/upgrade', '/user/upgrade') if u not in routes]
    add('IA-12', not missing_upgrade, '升级页路由缺失 %s（白名单登记的路由应真实存在）'
        % (missing_upgrade or '无'))

    # ---- 输出 ----
    report = {
        'ok': all(c['ok'] for c in checks),
        'renderable_per_view': {ly: len(per_view[ly]) for ly in LAYERS},
        'groups_per_view': {ly: len({r['group'] for r in per_view[ly] if r['group']}) for ly in LAYERS},
        'checks': checks,
    }
    if '--json' in sys.argv:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print('菜单 IA 静态断言  —  resources 解析 %d 条（可渲染 %d）' % (len(rows), len(renderable)))
        print('视角项数：%s' % ', '.join('%s=%d' % (ly, len(per_view[ly])) for ly in LAYERS))
        print('')
        for c in checks:
            print('%s %-5s %s' % ('✓' if c['ok'] else '✗', c['id'], c['detail']))
        print('')
        npass = sum(1 for c in checks if c['ok'])
        print('结果：%s（%d/%d）' % ('PASS' if report['ok'] else 'FAIL', npass, len(checks)))
    sys.exit(0 if report['ok'] else 1)


if __name__ == '__main__':
    main()
