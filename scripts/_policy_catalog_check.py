#!/usr/bin/env python
"""
注册管线 · 配置化功能清单静态对账（无需启动服务）。

用法：python scripts/_policy_catalog_check.py

检查：
 1. 每条 FEATURE_CATALOG 规则至少命中 1 条真实 controller 写路由（防止写错正则 / 留下死规则）；
 2. 并列有偿入口与高风险动作按「数组顺序首个命中」解析到预期规则，且 paid / highRisk 正确；
 3. 资料自救、上传、登录鉴权等端点零命中（预备会员必须能完成转正）；
 4. `FEATURE_CATALOG` 中不存在重复 key。

清单新增功能后必须复跑；新增 controller 写路由后须人工确认是否属于有偿 / 高风险功能。
"""
from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
CATALOG_FILE = ROOT / 'apps/server/src/policy/member-state.constants.ts'
CONTROLLER_DIR = ROOT / 'apps/server/src'

RESCUE_PATHS = [
    ('POST', '/api/auth/register'),
    ('POST', '/api/auth/login'),
    ('POST', '/api/auth/refresh'),
    ('POST', '/api/auth/me'),
    ('PATCH', '/api/auth/me'),
    ('GET', '/api/user/member-state'),
    ('POST', '/api/user/profile/complete'),
    ('POST', '/api/user/identity-material/verify'),
    ('POST', '/api/assets/upload'),
]

REQUIRED = [
    # method, 具体路径, 期望规则 key, 必须 highRisk
    ('POST', '/api/projects', 'SAVE_DESIGN', False),
    ('POST', '/api/wallet/withdraw', 'WITHDRAW', True),
    ('POST', '/api/provider/withdrawals', 'WITHDRAW', True),
    ('POST', '/api/agent/wallet-own/withdraw', 'WITHDRAW', True),
    ('POST', '/api/publish/any-project-id', 'PUBLISH', True),
    ('POST', '/api/provider/works/any-id/publish', 'PUBLISH', True),
    ('POST', '/api/provider/services/any-id/publish', 'PUBLISH', True),
    ('POST', '/api/invitations/projects/any-id/unlock-record', 'BATCH_UNLOCK_RECORD', True),
    ('POST', '/api/invitations/batch-generate', 'BATCH_RENDER', True),
    ('POST', '/api/templates/any-id/use', 'USE_TEMPLATE', False),
    ('POST', '/api/templates', 'PROVIDER_LISTING', True),
    ('POST', '/api/assets/any-id/share', 'PAID_ASSET', False),
]


def parse_catalog():
    text = CATALOG_FILE.read_text(encoding='utf-8')
    body = text.split('export const FEATURE_CATALOG: FeatureRule[] = [', 1)[1].split('\n];', 1)[0]
    rules = []
    for block in re.finditer(r'\{(.*?)\n\s*\}', body, re.S):
        chunk = block.group(1)
        key = re.search(r"key:\s*'([^']+)'", chunk)
        # JS 正则字面量里 `[^/]+` 含未转义的 `/`，不能用 `/…/` 朴素截断；
        # 逐行取最后一个 `/`（其后仅剩可选逗号）作为字面量终止符。
        pattern_line = next((l for l in chunk.splitlines() if 'pattern:' in l), '')
        pattern = re.search(r'/(.+)/,?\s*$', pattern_line.strip())
        methods = re.search(r'methods:\s*\[([^\]]*)\]', chunk)
        if not (key and pattern and methods):
            continue
        paid = bool(re.search(r'paid:\s*true', chunk))
        high = bool(re.search(r'highRisk:\s*true', chunk))
        js = pattern.group(1).replace('\\/', '/')
        ms = re.findall(r"'([A-Z]+)'", methods.group(1))
        rules.append({
            'key': key.group(1), 'paid': paid, 'highRisk': high,
            'methods': ms, 'regex': re.compile(js),
        })
    return rules


def controller_routes():
    rows = []
    for f in CONTROLLER_DIR.rglob('*.controller.ts'):
        txt = f.read_text(encoding='utf-8')
        ctrl = re.findall(r"@Controller\(\s*['\"]([^'\"]*)['\"]", txt)
        base = '/' + ctrl[0].strip('/') if ctrl else ''
        for m in re.finditer(r"@(Post|Put|Patch)\(\s*['\"]([^'\"]*)['\"]?\s*\)|@(Post|Put|Patch)\(\)", txt):
            method = (m.group(1) or m.group(3)).upper()
            sub = m.group(2) or ''
            rows.append((method, (base + '/' + sub.strip('/')).rstrip('/')))
    return sorted(set(rows))


def resolve(rules, method, path):
    for rule in rules:
        if method in rule['methods'] and rule['regex'].match(path):
            return rule
    return None


def concrete(path):
    """把 :param 替换成具体片段，便于用真实路径验证正则。"""
    return re.sub(r':[^/]+', 'any-id', path)


def main():
    rules = parse_catalog()
    routes = controller_routes()
    failures = []
    passes = 0

    def check(name, ok, detail=''):
        nonlocal passes
        if ok:
            passes += 1
            print(f'  PASS {name}{" — " + detail if detail else ""}')
        else:
            failures.append(f'{name}{" — " + detail if detail else ""}')
            print(f'  FAIL {name}{" — " + detail if detail else ""}')

    print('=== 配置化功能清单静态对账 ===\n')
    check('清单可解析', len(rules) >= 10, f'{len(rules)} 条规则 / {len(routes)} 条真实写路由')
    keys = [r['key'] for r in rules]
    check('规则 key 唯一', len(keys) == len(set(keys)))

    for rule in rules:
        hits = [p for m, p in routes if m in rule['methods'] and rule['regex'].match(concrete(p))]
        check(f"[{rule['key']}] 至少命中 1 条真实路由", len(hits) > 0, f'{len(hits)} 条')

    print('\n--- 并列入口 / 高风险动作（首个命中语义）---')
    for method, path, expected_key, want_high in REQUIRED:
        rule = resolve(rules, method, path)
        ok = bool(rule and rule['key'] == expected_key and rule['paid'] and
                  (rule['highRisk'] == want_high))
        check(f'{method} {path} → {expected_key}',
              ok, f"实际={rule['key'] if rule else '未命中'} highRisk={rule['highRisk'] if rule else '-'}")

    print('\n--- 资料自救 / 上传 / 鉴权端点不得被拦 ---')
    for method, path in RESCUE_PATHS:
        rule = resolve(rules, method, path)
        check(f'{method} {path} 零命中', rule is None, f"实际={rule['key'] if rule else '未命中'}")

    print(f'\n结果：PASS {passes} / FAIL {len(failures)}')
    for f in failures:
        print('  ✗', f)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
