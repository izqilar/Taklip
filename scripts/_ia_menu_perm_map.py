# 生成 docs/菜单-权限映射清单.md（IA-22）。
#
# 目的：菜单分组键（MenuGroupKey，~21 个）与功能权限域（PERM_DOMAINS，10 个）是两套并行分类体系，
#       改菜单时无法评估权限影响面。本脚本把 resources.tsx 的每个可渲染菜单项映射到
#       「权限域 + 关键权限点 + 数据作用域」，产出可复查清单，并可随代码重跑以保持不失效（G5）。
#
# 用法：python scripts/_ia_menu_perm_map.py [--check]
#   --check  仅校验映射覆盖（当前 117 项全部有归属）+ 树形声明映射守门，不写文件
#
# 权限配置树形化（方案 §5.1）：在映射清单之外额外生成前端静态真源
#   apps/admin/src/config/menuPermDeclarations.ts（菜单分组 → 菜单项 → 权限原子键）。
# 生成规则见下方 build_declarations()；红线项保留但由 UI 灰显，授权裁决仍只在 server。
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESOURCES = os.path.join(ROOT, 'apps/admin/src/config/resources.tsx')
PERM_GROUPS = os.path.join(ROOT, 'apps/admin/src/config/permGroups.ts')
STAFF_ROLES = os.path.join(ROOT, 'packages/core/src/staff-roles.ts')
OUT = os.path.join(ROOT, 'docs/菜单-权限映射清单.md')
DECL_OUT = os.path.join(ROOT, 'apps/admin/src/config/menuPermDeclarations.ts')

LAYERS = ['console', 'agent', 'provider', 'user']
DECL_LAYERS = ['console', 'agent', 'provider']  # D5：web 用户端不纳入权限树
DECL_ORG = {'console': 'CONSOLE', 'agent': 'AGENT', 'provider': 'PROVIDER'}
# 权限域 → 优先挂载的菜单分组；同层无该分组时回落到同域首个菜单，再无则进虚拟分组（D1）
DOMAIN_GROUP = {
    'user': 'system', 'provider': 'qualification', 'content': 'servicecontent',
    'order': 'orderfulfill', 'finance': 'finance', 'coupon': 'finance',
    'feedback': 'feedback', 'message': 'message', 'system': 'system', 'data': 'databoard',
    # 代理商治理（方案 §12）：总台 agent:* 三件套优先挂到 org 分组的代理商管理菜单
    'agent': 'org',
}
LAYER_NAME = {'console': 'ADMIN 总台', 'agent': 'AGENT 代理商', 'provider': 'SP 服务商', 'user': 'USER 用户（运营端 = web 用户中心）'}

# 每个菜单项 → (权限域, 关键权限点/说明)。权限域取自 config/permGroups.ts 的 11 域（含 agent 代理商治理）。
MENU_MAP = {
    # ── ADMIN 总台（ALL）──
    'admin/dashboard': ('data', '看板只读'),
    'admin/gallery': ('content', '平台图库资源管理'),
    'admin/agents': ('agent', 'agent:review / agent:qualification / agent:upgrade（代理商主体管理）'),
    'admin/provider-review': ('provider', 'provider:review'),
    'admin/users': ('user', 'user:view / user:edit'),
    'admin/zombie-users': ('user', 'user:delete（回收站恢复/彻底删除）'),
    'admin/templates': ('content', 'template:review'),
    'admin/orders': ('order', 'order:view / order:handle'),
    'admin/wallets': ('finance', 'finance:view'),
    'admin/withdrawals': ('finance', 'withdrawal:review / withdrawal:operate'),
    'admin/messages': ('message', 'announce:review / message:send'),
    'admin/service-evaluations': ('feedback', 'feedback:handle（服务评价处理）'),
    'admin/business-feedback': ('feedback', 'appeal:arbitrate（业务反馈仲裁）'),
    'admin/qualifications': ('provider', 'provider:review / provider:upgrade'),
    'admin/flow-tickets': ('system', '跨域流转编排（只读留痕）'),
    'admin/regions': ('system', 'region:manage'),
    'admin/roles': ('system', 'role:manage'),
    'account/profile': ('user', '本人账户（SELF）'),
    'admin/settings': ('system', 'settings:manage'),
    'admin/fonts': ('content', '字体资源上传/管理'),
    'admin/placeholders': ('content', '占位符模板管理'),
    'admin/audit-logs': ('system', '审计日志查看'),
    'admin/redline-words': ('content', '内容红线规则'),
    'admin/service-review': ('content', 'content:offline'),
    'admin/work-review': ('content', '作品审核'),
    'admin/invest': ('provider', '招商线索处理'),
    'admin/pool': ('provider', '意向池维护'),
    'admin/settle': ('finance', 'finance:reconcile'),
    'admin/fee-config': ('finance', '分账费率配置'),
    'admin/contracts': ('finance', '平台合同（结算关联）'),
    'admin/team': ('system', '组织/团队管理'),
    'admin/profile-tags': ('system', '画像字典（平台级配置）'),
    'admin/platform-dicts': ('system', '字典管理（部门/角色/岗位/键值对，平台级配置）'),
    'admin/org-posts': ('system', '岗位字典（平台级配置）'),
    'admin/role-templates': ('system', 'role:manage（角色模板配置）'),
    'admin/org-depts': ('system', '组织部门（平台级配置）'),
    'admin/ai-providers': ('system', 'settings:manage（AI 接入配置）'),
    # ── AGENT 代理商（REGION，自有资产/账户为本人）──
    'agent/dashboard': ('data', '辖区看板'),
    'agent/gallery': ('content', '自有图库'),
    'agent/providers': ('provider', 'provider:review（辖区）'),
    'agent/apply': ('provider', '入驻审批（辖区）'),
    'agent/qualification': ('provider', 'provider:qualification'),
    'agent/contract': ('provider', '辖区合同'),
    'agent/template-review': ('content', 'template:review（辖区）'),
    'agent/service-review': ('content', 'content:offline（辖区）'),
    'agent/users': ('user', 'user:view（辖区）'),
    'agent/orders': ('order', 'order:view（辖区）'),
    'agent/feedback': ('feedback', 'feedback:handle'),
    'agent/complaints': ('feedback', 'feedback:handle'),
    'agent/flow-tickets': ('system', '跨域流转（辖区可见）'),
    'agent/invest': ('provider', '招商（辖区）'),
    'agent/pool': ('provider', '意向池（辖区）'),
    'agent/wallet-own': ('finance', 'wallet:own / wallet:withdraw（本人）'),
    'agent/settle': ('finance', 'finance:view'),
    'agent/withdraw-review': ('finance', 'withdrawal:review（辖区初审）'),
    'agent/notices': ('message', 'announce:review'),
    'agent/messages': ('message', 'message:send'),
    'agent/team': ('system', '组织/团队管理'),
    'agent/roles': ('system', 'role:manage'),
    'agent/qualification-profile': ('provider', 'provider:qualification（自身资质）'),
    'agent/business-apply': ('provider', 'provider:upgrade（业务申请）'),
    'agent/role-apply': ('provider', 'provider:upgrade（岗位申请）'),
    'agent/agency-contract': ('agent', '代理商合同管理（自身域，无 agent 原子挂载）'),
    'agent/org-posts': ('system', '岗位字典（组织级只读）'),
    'agent/role-templates': ('system', 'role:manage（角色模板配置）'),
    'agent/org-depts': ('system', '组织部门（组织级）'),
    'agent/org-audit': ('system', '操作日志（组织级只读）'),
    'account/profile-agent': ('user', '本人账户（SELF）'),
    # ── SP 服务商（自有 SELF / 团队 ORG）──
    'sp/studio': ('data', '工作台看板'),
    'sp/orders': ('order', 'order:handle'),
    'sp/schedule': ('order', '履约档期'),
    'sp/clients': ('order', '客户/履约'),
    'sp/gallery': ('content', '自有图库'),
    'sp/works': ('content', '自有请柬作品'),
    'sp/invitations/fields': ('content', '名单模板'),
    'sp/invitations/lists': ('content', '宾客名单'),
    'sp/invitations/generate': ('content', '批量生成'),
    'sp/invitations/groups': ('content', '营销分组'),
    'sp/recycle': ('content', '回收站'),
    'sp/templates': ('content', 'template:publish'),
    'sp/services': ('content', '服务上架/管理'),
    'sp/feedback': ('feedback', 'feedback:handle'),
    'sp/complaints': ('feedback', 'feedback:handle'),
    'sp/apply': ('provider', 'provider:upgrade（升档申请）'),
    'sp/qualification': ('provider', 'provider:qualification'),
    'sp/contract': ('provider', '合同签署/管理'),
    'sp/flow-tickets': ('system', '跨域流转（本人发起）'),
    'sp/wallet': ('finance', 'wallet:own'),
    'sp/withdraw': ('finance', 'wallet:withdraw'),
    'sp/income': ('finance', 'finance:view'),
    'sp/notices': ('message', '公告查看'),
    'sp/messages': ('message', '消息查看'),
    'sp/team': ('system', '组织/团队管理（ORG）'),
    'sp/roles': ('system', 'role:manage（ORG）'),
    'sp/qualification-apply': ('provider', 'provider:qualification（资质申请）'),
    'sp/org-posts': ('system', '岗位字典（组织级只读）'),
    'sp/role-templates': ('system', '角色模板（组织级）'),
    'sp/org-depts': ('system', '组织部门（组织级）'),
    'sp/org-audit': ('system', '操作日志（组织级只读）'),
    'account/profile-provider': ('user', '本人账户（SELF）'),
    # ── USER 用户（SELF）──
    'user/dashboard': ('data', '个人看板'),
    'user/providers': ('order', '我的服务商'),
    'user/orders': ('order', 'order:view'),
    'user/gallery': ('content', '自有图库'),
    'user/works': ('content', '自有请柬'),
    'user/invitations/fields': ('content', '名单模板'),
    'user/social-circles': ('content', '社交圈'),
    'user/invitations/lists': ('content', '宾客名单'),
    'user/invitations/jobs': ('content', '批量生成'),
    'user/recycle': ('content', '回收站'),
    'user/reviews': ('feedback', '评价（本人已发）'),
    'user/complaints': ('feedback', 'feedback:handle（本人已发）'),
    'user/notices': ('message', '公告查看'),
    'user/messages': ('message', '消息查看'),
    'user/flow-tickets': ('system', '跨域流转（本人发起）'),
    'user/wallet': ('finance', 'wallet:own'),
    'user/coupons': ('coupon', 'coupon:view'),
    'user/apply': ('provider', 'provider:upgrade（申请加入/入驻）'),
    'account/profile-user': ('user', '本人账户（SELF）'),
}

# 作用域：默认按视角，自有资产/账户项覆盖为「本人」
SELF_ITEMS = {
    'account/profile', 'account/profile-agent', 'account/profile-provider', 'account/profile-user',
    'agent/gallery', 'agent/wallet-own',
    'sp/studio', 'sp/gallery', 'sp/works', 'sp/wallet', 'sp/withdraw', 'sp/income',
    'sp/invitations/fields', 'sp/invitations/lists', 'sp/invitations/generate', 'sp/invitations/groups',
    'sp/orders', 'sp/schedule', 'sp/clients', 'sp/templates', 'sp/services', 'sp/recycle',
    'sp/feedback', 'sp/complaints', 'sp/apply', 'sp/qualification', 'sp/contract',
}
ORG_ITEMS = {'sp/team', 'sp/roles', 'agent/team', 'agent/roles'}

DOMAIN_LABEL = {
    'user': '用户与账号', 'provider': '入驻与服务商', 'agent': '代理商治理', 'content': '服务与内容', 'order': '订单与履约',
    'finance': '财务', 'coupon': '优惠券与权益', 'feedback': '评价与申诉', 'message': '消息与公告',
    'system': '组织与系统', 'data': '数据导出',
}
DOMAIN_ORDER = ['user', 'provider', 'agent', 'content', 'order', 'finance', 'coupon', 'feedback', 'message', 'system', 'data']


def read(p):
    with open(p, encoding='utf-8') as f:
        return f.read()


def parse_resources():
    src = read(RESOURCES)
    body = src.split('export const resources: ResourceProps[] = [', 1)[1].split('\n];', 1)[0]
    rows = []
    for entry in re.split(r'\n  \{', body):
        nm = re.search(r"name:\s*'([^']+)'", entry)
        if not nm:
            continue
        lm = re.search(r"\blist:\s*'([^']+)'", entry)
        if not lm:
            continue  # 视角根（无 list）不渲染，不纳入映射
        ly = re.search(r",\s*'(console|agent|provider|user)'\s*,", entry)
        mt = re.search(r"META\(\s*(?:'([^']*)'|t\('([^']+)'\))", entry)
        label = mt.group(1) if (mt and mt.group(1) is not None) else '(i18n)'
        gm = re.search(r"group:\s*'([^']+)'", entry)
        rows.append({'name': nm.group(1), 'label': label, 'layer': ly.group(1) if ly else '?',
                     'group': gm.group(1) if gm else None})
    return rows


def parse_group_label():
    src = read(RESOURCES)
    block = src.split('export const GROUP_LABEL: Record<MenuGroupKey, string> = {', 1)[1].split('\n};', 1)[0]
    return dict(re.findall(r"(\w+):\s*'([^']+)'", block))


def scope_of(r):
    if r['name'] in ORG_ITEMS:
        return '组织（ORG）'
    if r['name'] in SELF_ITEMS:
        return '本人（SELF）'
    return {'console': '全部（ALL）', 'agent': '辖区（REGION）', 'provider': '自有（SELF）', 'user': '本人（SELF）'}[r['layer']]


# ═══════════════ 权限配置树形化：静态声明映射生成（方案 §5.1） ═══════════════

def parse_group_order():
    src = read(RESOURCES)
    block = src.split('export const GROUP_ORDER: MenuGroupKey[] = [', 1)[1].split('\n];', 1)[0]
    return re.findall(r"'([^']+)'", block)


def parse_perm_universe():
    """从 permGroups.ts 读权限原子全集及其所属域（点键 → 域 id）。"""
    src = read(PERM_GROUPS)
    body = src.split('export const PERM_DOMAINS: PermDomain[] = [', 1)[1].split('\n];', 1)[0]
    domain_of = {}
    for m in re.finditer(r"id:\s*'([^']+)',[\s\S]*?points:\s*\[([\s\S]*?)\]", body):
        dom, pts = m.group(1), m.group(2)
        for key in re.findall(r"key:\s*'([^']+)'", pts):
            domain_of[key] = dom
    return domain_of


def parse_staff_pools():
    """从 core staff-roles.ts 读三层【原始】权限池与红线项。
    🔴 原始池含红线项：声明映射保留红线节点供 UI 灰显；裁剪只发生在 staffPermPool()。"""
    src = read(STAFF_ROLES)

    def arr(pattern):
        m = re.search(pattern, src)
        if not m:
            raise SystemExit('✗ 解析 core staff-roles.ts 失败：' + pattern)
        return re.findall(r"'([^']+)'", m.group(1))

    raw = {
        'PROVIDER': arr(r'export const TEAM_PERM_KEYS = \[([\s\S]*?)\] as const'),
        'AGENT': arr(r'function agentLayerPerms\(\): string\[\] \{[\s\S]*?return \[([\s\S]*?)\]'),
        'CONSOLE': arr(r'function consoleLayerPerms\(\): string\[\] \{[\s\S]*?return \[([\s\S]*?)\]'),
    }
    fb_block = src.split('export const STAFF_FORBIDDEN_PERMS: Record<OrgType, string[]> = {', 1)[1].split('\n};', 1)[0]
    forbidden = {}
    for org in ('PROVIDER', 'AGENT', 'CONSOLE'):
        m = re.search(org + r':\s*\[([\s\S]*?)\]', fb_block)
        forbidden[org] = re.findall(r"'([^']+)'", m.group(1)) if m else []
    return raw, forbidden


PERM_KEY_RE = re.compile(r"\b[a-z][a-z0-9]*:[a-z][a-z0-9]*\b")


def menu_perms(note, universe):
    """从映射清单的「关键权限点/说明」提取合法权限原子键（去重、保序）。
    中文描述（如「看板只读」）不是权限键 → 该菜单为纯导航节点，不产出权限点。"""
    return [k for k in dict.fromkeys(PERM_KEY_RE.findall(note)) if k in universe]


def build_declarations(rows, universe, domain_of, raw):
    """生成三视角声明映射。挂载优先级：
    1) 映射清单显式标注的权限键（归属其菜单）；
    2) 未挂载的权限键按所属权限域回退挂载到同层菜单（优先 DOMAIN_GROUP，再同域首个）；
    3) 仍无归属 → 虚拟分组「系统能力 / 无界面权限」（D1）。
    产出按 key 去重由 UI 层 Set 保证；此处一个 key 只挂一处，避免树中重复勾选歧义。"""
    gorder = parse_group_order()
    group_rank = {g: i for i, g in enumerate(gorder)}
    decls = {}
    for layer in DECL_LAYERS:
        org = DECL_ORG[layer]
        raw_pool = raw[org]
        allowed = set(raw_pool)
        sub = [r for r in rows if r['layer'] == layer]
        attach = {r['name']: [] for r in sub}
        mounted = set()
        for r in sub:
            for k in menu_perms(MENU_MAP[r['name']][1], universe):
                # 规则 5：一个权限点可挂多个菜单（如 feedback:handle 覆盖评价/意见反馈），
                # 树中重复呈现，勾选产出由 UI 按 key Set 去重。
                if k in allowed:
                    attach[r['name']].append(k)
                    mounted.add(k)

        virtual = []
        for k in raw_pool:
            if k in mounted:
                continue
            dom = domain_of.get(k)
            cands = [r for r in sub if MENU_MAP[r['name']][0] == dom]
            pref = DOMAIN_GROUP.get(dom)
            if pref:
                cands.sort(key=lambda r: (0 if r['group'] == pref else 1,
                                          group_rank.get(r['group'], 999)))
            if cands:
                attach[cands[0]['name']].append(k)
                mounted.add(k)
            else:
                virtual.append(k)

        groups = []
        for g in gorder:
            menus = [{'resource': r['name'], 'perms': attach[r['name']]}
                     for r in sub if r['group'] == g and attach[r['name']]]
            if menus:
                groups.append({'groupKey': g, 'menus': menus})
        # 无 group 的枢纽位菜单（group=None）挂在虚拟分组前的「快捷入口」组
        loose = [{'resource': r['name'], 'perms': attach[r['name']]}
                 for r in sub if not r['group'] and attach[r['name']]]
        if loose:
            groups.insert(0, {'groupKey': '__hub__', 'menus': loose})
        decls[org] = {'groups': groups, 'virtualGroup': virtual, 'menuCount': len(sub)}
    return decls


def check_declarations(rows, universe, domain_of, raw, decls):
    """守门：菜单覆盖 / 键空间 / 池一致性 / D1 全量可选。"""
    errs = []
    for layer in DECL_LAYERS:
        org = DECL_ORG[layer]
        sub = [r for r in rows if r['layer'] == layer]
        d = decls[org]
        got = [m['resource'] for g in d['groups'] for m in g['menus']]
        # 仅当菜单的权限键落在本层 raw 池时才必须出现在树中；
        # 池外键（如 provider 层 template:review）按 fail-closed 不展示，菜单退化为纯导航。
        pool = set(raw[org])
        missing = [r['name'] for r in sub if r['name'] not in got and
                   any(k in pool for k in menu_perms(MENU_MAP[r['name']][1], universe))]
        if missing:
            errs.append('%s 有权限点但未进入声明的菜单：%s' % (org, missing))
        if len(got) != len(set(got)):
            errs.append('%s 菜单重复挂载' % org)
        all_perms = [k for g in d['groups'] for m in g['menus'] for k in m['perms']] + d['virtualGroup']
        unknown = [k for k in all_perms if k not in universe]
        if unknown:
            errs.append('%s 权限键不在 PERM_DOMAINS 全集：%s' % (org, unknown))
        if set(all_perms) != set(raw[org]):
            errs.append('%s 权限覆盖不全：缺失 %s / 越界 %s' % (
                org, sorted(set(raw[org]) - set(all_perms)), sorted(set(all_perms) - set(raw[org]))))
        # 规则 5 允许多对多重复呈现；产出去重由 MenuPermTree 的 Set 保证，此处不视为错误。
    return errs


def ts_quote(s):
    return "'" + str(s).replace('\\', '\\\\').replace("'", "\\'") + "'"


def render_declarations(decls, rows):
    # 展示名直取 resources.tsx 的 META 中文 label；i18n 形式（t('menu.*')）回退到资源名
    label_of = {r['name']: (r['label'] if r['label'] and r['label'] != '(i18n)' else r['name']) for r in rows}
    lines = [
        '/**',
        ' * 菜单声明映射（权限配置树形化的静态真源）— 由 scripts/_ia_menu_perm_map.py 生成，勿手改。',
        ' *',
        ' * 层级：菜单分组（MenuGroupKey）→ 菜单项（resource）→ 权限原子键（perm）。',
        ' * 🔴 叶子 value 即 funcPerms 键；本文件只回答「哪个模块下有哪些权限点」，',
        ' *    不参与授权裁决。红线项保留在树中由 UI 灰显，最终仍由 server authorization-policy 拒绝。',
        ' * 重新生成：python scripts/_ia_menu_perm_map.py（菜单或权限池变更后必跑）。',
        ' */',
        "import type { OrgType } from '@h5design/core';",
        '',
        'export interface MenuPermMenuDecl {',
        '  /** 菜单 name，如 sp/orders；i18n 键优先 menu.<name 以 / 转 .> */',
        '  resource: string;',
        '  /** resources.tsx 的展示名（i18n 缺失时回退，避免树里出现资源路径） */',
        '  label: string;',
        '  /** 该菜单挂载的权限原子键（value 与 funcPerms 同键空间） */',
        '  perms: string[];',
        '}',
        '',
        'export interface MenuPermGroupDecl {',
        '  /** MenuGroupKey；__hub__ 表示无分组的枢纽位菜单 */',
        '  groupKey: string;',
        '  menus: MenuPermMenuDecl[];',
        '}',
        '',
        'export interface MenuPermDeclaration {',
        '  orgType: OrgType;',
        '  groups: MenuPermGroupDecl[];',
        '  /** D1：无界面权限（池内但未挂任何菜单），如 withdrawal:operate / data:export */',
        '  virtualGroup: string[];',
        '}',
        '',
        'export const MENU_PERM_DECLARATIONS: MenuPermDeclaration[] = [',
    ]
    for org in ('CONSOLE', 'AGENT', 'PROVIDER'):
        d = decls[org]
        lines.append('  {')
        lines.append('    orgType: %s,' % ts_quote(org))
        lines.append('    groups: [')
        for g in d['groups']:
            lines.append('      { groupKey: %s, menus: [' % ts_quote(g['groupKey']))
            for m in g['menus']:
                perms = ', '.join(ts_quote(k) for k in m['perms'])
                lines.append('        { resource: %s, label: %s, perms: [%s] },' % (
                    ts_quote(m['resource']), ts_quote(label_of.get(m['resource'], m['resource'])), perms))
            lines.append('      ] },')
        lines.append('    ],')
        vperm = ', '.join(ts_quote(k) for k in d['virtualGroup'])
        lines.append('    virtualGroup: [%s],' % vperm)
        lines.append('  },')
    lines.extend([
        '];',
        '',
        'export const menuPermDeclarationOf = (orgType: OrgType): MenuPermDeclaration | undefined =>',
        '  MENU_PERM_DECLARATIONS.find((d) => d.orgType === orgType);',
        '',
        '/** 统计信息，供守门脚本与页面提示使用 */',
        'export const MENU_PERM_TREE_META = {',
        '  generatedBy: \'scripts/_ia_menu_perm_map.py\',',
        '  menuCount: %d,' % sum(d['menuCount'] for d in decls.values()),
        '  orgTypes: [\'CONSOLE\', \'AGENT\', \'PROVIDER\'] as OrgType[],',
        '};',
        '',
    ])
    return '\n'.join(lines)


def main():
    rows = parse_resources()
    glabel = parse_group_label()

    missing = [r['name'] for r in rows if r['name'] not in MENU_MAP]
    if missing:
        print('✗ 未映射的菜单项（须补 MENU_MAP）：')
        for m in missing:
            print('   -', m)
        sys.exit(1)

    extra = [k for k in MENU_MAP if k not in {r['name'] for r in rows}]
    if extra:
        print('△ MENU_MAP 中已不存在的项（可清理）：', extra)

    perm_universe = parse_perm_universe()
    raw, _ = parse_staff_pools()
    decls = build_declarations(rows, perm_universe, perm_universe, raw)

    errs = check_declarations(rows, perm_universe, perm_universe, raw, decls)
    if errs:
        print('✗ 树形声明映射守门失败：')
        for e in errs:
            print('   -', e)
        sys.exit(1)

    if '--check' in sys.argv:
        print('✓ 覆盖校验：%d/%d 可渲染菜单项均已映射权限域' % (len(rows), len(rows)))
        print('✓ 树形声明映射守门：3 视角 / 权限键 ⊆ PERM_DOMAINS / 池覆盖 100% / 多对多允许重复')
        for org in ('CONSOLE', 'AGENT', 'PROVIDER'):
            d = decls[org]
            n = sum(len(g['menus']) for g in d['groups'])
            print('   - %-8s 菜单 %d / 分组 %d / 虚拟权限 %d' % (
                org, n, len(d['groups']), len(d['virtualGroup'])))
        return

    order = {ly: i for i, ly in enumerate(LAYERS)}
    rows.sort(key=lambda r: (order[r['layer']],))

    lines = []
    lines.append('# 庆柬云 · 菜单 ↔ 权限域 ↔ 作用域 映射清单')
    lines.append('')
    lines.append('> 对应任务：IA-22（《庆柬云_多角色工作台菜单信息架构IA优化开发文档_v1.md》§2.4）。')
    lines.append('> 用途：菜单分组键（`MenuGroupKey`）与功能权限域（`PERM_DOMAINS`，11 域）是两套并行分类体系，')
    lines.append('> 改菜单/权限前先查本表，评估影响面。**本文件由 `scripts/_ia_menu_perm_map.py` 自动生成**，')
    lines.append('> 菜单或权限域变更后重跑脚本即可刷新，避免人维护失真（对应目标 G5）。')
    lines.append('> 同步产出权限树静态真源 `apps/admin/src/config/menuPermDeclarations.ts`（三视角声明映射，勿手改）。')
    lines.append('')
    lines.append('## 0. 作用域与权限域口径')
    lines.append('')
    lines.append('| 视角 | 默认数据作用域 | 权限域可见集（§5.4） |')
    lines.append('|---|---|---|')
    lines.append('| ADMIN 总台 `console` | 全部（ALL） | 全 11 域（含 agent 代理商治理） |')
    lines.append('| AGENT 代理商 `agent` | 辖区（REGION）；自有资产/账户为本人 | user/provider/order/finance/coupon/feedback/message/system/data |')
    lines.append('| SP 服务商 `provider` | 自有（SELF）；团队/角色为组织（ORG） | content/order/finance/feedback/message/data |')
    lines.append('| USER 用户 `user` | 本人（SELF） | 无（web 端不暴露权限域配置） |')
    lines.append('')
    lines.append('> 🔴 作用域由后端 `DataScopeInterceptor` 强制（ALL/REGION/SELF），**前端菜单显隐不可替代后端数据权限校验**。')
    lines.append('')

    # 按视角分节
    for ly in LAYERS:
        sub = [r for r in rows if r['layer'] == ly]
        lines.append('## %d. %s（%d 项）' % (LAYERS.index(ly) + 1, LAYER_NAME[ly], len(sub)))
        lines.append('')
        lines.append('| # | 菜单 name | 展示名 | 分组 | 作用域 | 权限域 | 关键权限点 / 说明 |')
        lines.append('|---|---|---|---|---|---|---|')
        for i, r in enumerate(sub, 1):
            dom, note = MENU_MAP[r['name']]
            gname = glabel.get(r['group'], '—') if r['group'] else '【枢纽位 / 顶层】'
            lines.append('| %d | `%s` | %s | %s | %s | %s（%s） | %s |' % (
                i, r['name'], r['label'], gname, scope_of(r), dom, DOMAIN_LABEL[dom], note))
        lines.append('')

    # 按权限域汇总
    lines.append('## %d. 按权限域汇总（评估权限影响面用）' % (len(LAYERS) + 1))
    lines.append('')
    lines.append('| 权限域 | 覆盖菜单数 | 覆盖菜单（按视角） |')
    lines.append('|---|---|---|')
    for dom in DOMAIN_ORDER:
        items = [r for r in rows if MENU_MAP[r['name']][0] == dom]
        names = '、'.join('%s:%s' % ({'console': '总台', 'agent': '代理', 'provider': 'SP', 'user': '用户'}[r['layer']], r['label']) for r in items)
        lines.append('| %s（%s） | %d | %s |' % (dom, DOMAIN_LABEL[dom], len(items), names or '—'))
    lines.append('')

    # 交叉校验：分组键 vs 权限域
    lines.append('## %d. 分组键 × 权限域 交叉分布' % (len(LAYERS) + 2))
    lines.append('')
    lines.append('> 同一分组内的菜单可能横跨多个权限域（例：`finance` 分组含 order 与 finance 两域），')
    lines.append('> 说明「分组」是**导航归类**、「权限域」是**授权归类**，二者不一一对应——这正是需要本映射清单的原因。')
    lines.append('')
    gx = {}
    for r in rows:
        if r['group']:
            gx.setdefault(r['group'], set()).add(MENU_MAP[r['name']][0])
    lines.append('| 分组键 | 分组展示名 | 覆盖权限域 |')
    lines.append('|---|---|---|')
    for g in sorted(gx, key=lambda k: (-len(gx[k]), k)):
        lines.append('| `%s` | %s | %s |' % (g, glabel.get(g, g), '、'.join(sorted(gx[g]))))
    lines.append('')
    lines.append('---')
    lines.append('')
    lines.append('**统计**：可渲染菜单 %d 项；权限域 %d 个；分组键 %d 个。' % (
        len(rows), len(DOMAIN_ORDER), len({r['group'] for r in rows if r['group']})))
    lines.append('')

    text = '\n'.join(lines)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)
    print('✓ 已生成 %s（%d 项菜单）' % (os.path.relpath(OUT, ROOT), len(rows)))

    ts = render_declarations(decls, rows)
    os.makedirs(os.path.dirname(DECL_OUT), exist_ok=True)
    with open(DECL_OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(ts)
    print('✓ 已生成 %s（3 视角声明映射）' % os.path.relpath(DECL_OUT, ROOT))


if __name__ == '__main__':
    main()
