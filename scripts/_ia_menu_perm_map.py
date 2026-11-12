# 生成 docs/菜单-权限映射清单.md（IA-22）。
#
# 目的：菜单分组键（MenuGroupKey，~21 个）与功能权限域（PERM_DOMAINS，10 个）是两套并行分类体系，
#       改菜单时无法评估权限影响面。本脚本把 resources.tsx 的每个可渲染菜单项映射到
#       「权限域 + 关键权限点 + 数据作用域」，产出可复查清单，并可随代码重跑以保持不失效（G5）。
#
# 用法：python scripts/_ia_menu_perm_map.py [--check]
#   --check  仅校验映射覆盖（97 项全部有归属），不写文件
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RESOURCES = os.path.join(ROOT, 'apps/admin/src/config/resources.tsx')
OUT = os.path.join(ROOT, 'docs/菜单-权限映射清单.md')

LAYERS = ['console', 'agent', 'provider', 'user']
LAYER_NAME = {'console': 'ADMIN 总台', 'agent': 'AGENT 代理商', 'provider': 'SP 服务商', 'user': 'USER 用户（运营端 = web 用户中心）'}

# 每个菜单项 → (权限域, 关键权限点/说明)。权限域取自 config/permGroups.ts 的 10 域。
MENU_MAP = {
    # ── ADMIN 总台（ALL）──
    'admin/dashboard': ('data', '看板只读'),
    'admin/agents': ('provider', '代理商主体管理'),
    'admin/provider-review': ('provider', 'provider:review'),
    'admin/users': ('user', 'user:view / user:edit'),
    'admin/zombie-users': ('user', 'user:delete（回收站恢复/彻底删除）'),
    'admin/templates': ('content', 'template:review'),
    'admin/orders': ('order', 'order:view / order:handle'),
    'admin/wallets': ('finance', 'finance:view'),
    'admin/withdrawals': ('finance', 'withdrawal:review / withdrawal:operate'),
    'admin/messages': ('message', 'announce:review / message:send'),
    'admin/feedback': ('feedback', 'feedback:handle / appeal:arbitrate'),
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
    'user': '用户与账号', 'provider': '入驻与服务商', 'content': '服务与内容', 'order': '订单与履约',
    'finance': '财务', 'coupon': '优惠券与权益', 'feedback': '评价与申诉', 'message': '消息与公告',
    'system': '组织与系统', 'data': '数据导出',
}
DOMAIN_ORDER = ['user', 'provider', 'content', 'order', 'finance', 'coupon', 'feedback', 'message', 'system', 'data']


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

    if '--check' in sys.argv:
        print('✓ 覆盖校验：%d/%d 可渲染菜单项均已映射权限域' % (len(rows), len(rows)))
        return

    order = {ly: i for i, ly in enumerate(LAYERS)}
    rows.sort(key=lambda r: (order[r['layer']],))

    lines = []
    lines.append('# 庆柬云 · 菜单 ↔ 权限域 ↔ 作用域 映射清单')
    lines.append('')
    lines.append('> 对应任务：IA-22（《庆柬云_多角色工作台菜单信息架构IA优化开发文档_v1.md》§2.4）。')
    lines.append('> 用途：菜单分组键（`MenuGroupKey`）与功能权限域（`PERM_DOMAINS`，10 域）是两套并行分类体系，')
    lines.append('> 改菜单/权限前先查本表，评估影响面。**本文件由 `scripts/_ia_menu_perm_map.py` 自动生成**，')
    lines.append('> 菜单或权限域变更后重跑脚本即可刷新，避免人维护失真（对应目标 G5）。')
    lines.append('')
    lines.append('## 0. 作用域与权限域口径')
    lines.append('')
    lines.append('| 视角 | 默认数据作用域 | 权限域可见集（§5.4） |')
    lines.append('|---|---|---|')
    lines.append('| ADMIN 总台 `console` | 全部（ALL） | ①~⑩ 全 10 域 |')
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


if __name__ == '__main__':
    main()
