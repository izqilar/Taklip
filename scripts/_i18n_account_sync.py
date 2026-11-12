#!/usr/bin/env python
"""
账户详情（附件 1—6）`userCenter.account.*` 文案同步（按行替换 / 插入，保留 CRLF）。

用法：
    python scripts/_i18n_account_sync.py --check   # 校验目标文件字段文案
    python scripts/_i18n_account_sync.py --write   # 按行修正（幂等）

设计要点：
 - 只有 zh-CN / en 的 web common.json 与 admin web-common.json 登记了 account 段；
   中亚四语本就没有该段，按项目约定回落英文（web fallbackLng=en），无需写入。
 - 严格限定在 `userCenter.account` 块内按行操作：同名键（如 gender / bio）在别的块出现时不受影响。
 - en/common.json 历史缩进塌陷 → 每行沿用该文件自身的缩进，不假设层级、不整文件重写。
 - 新增键插到块尾，并给原末行补逗号；写后立即回读断言 JSON 可解析 + 键集 + CRLF。
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
TARGETS = (
    [ROOT / f'apps/web/src/i18n/locales/{lang}/common.json' for lang in ('zh-CN', 'en')]
    + [ROOT / f'apps/admin/src/i18n/locales/{lang}/web-common.json' for lang in ('zh-CN', 'en')]
)

ZH = {
    'email': '电子邮箱',
    'basisHint': '账号与身份标识信息',
    'securityHint': '登录密码 / 第三方账号',
    'customerUser': '客户',
    'selfScope': '自身',
    'userLevel': '用户等级',
    'nation': '民族',
    'birthDate': '出生日期',
    'idAddress': '住址',
    'gender': '性别',
    'bio': '个人简介',
    # 2026-11-10 二次收口：原「所在城市」字段改为省 / 市 / 区域三级层级选择。
    # 用新键而不是改写 `region`，其余页面仍沿用「所在城市」原文案。
    'regionCascade': '所在省/市/区域',
}
EN = {
    'email': 'Email address',
    'basisHint': 'Account and identity information',
    'securityHint': 'Password / linked accounts',
    'customerUser': 'Customer',
    'selfScope': 'Self',
    'userLevel': 'User level',
    'nation': 'Ethnicity',
    'birthDate': 'Date of birth',
    'idAddress': 'Address',
    'gender': 'Gender',
    'bio': 'Bio',
    'regionCascade': 'Province / City / District',
}


def expected_for(path: pathlib.Path) -> dict:
    return ZH if '/zh-CN/' in path.as_posix() else EN


def locate_account(lines: list[str]):
    """返回 (start, end, inner_indent)；end 为块尾 `}` 所在行索引。

    ⚠️ web/zh-CN/common.json 有两个 `"account": {`：根级的账号状态文案块（第 132 行）
    与 `userCenter.account`（第 983 行）。必须先定位 userCenter 再在其后找 account，
    否则会误写根级块。
    """
    uc = next(
        (i for i, l in enumerate(lines)
         if re.match(r'^\s*"userCenter"\s*:\s*\{\s*$', l.rstrip('\r\n'))),
        None,
    )
    if uc is None:
        return None
    start = next(
        (i for i in range(uc + 1, len(lines))
         if re.match(r'^\s*"account"\s*:\s*\{\s*$', lines[i].rstrip('\r\n'))),
        None,
    )
    if start is None:
        return None
    outer = len(lines[start]) - len(lines[start].lstrip(' \t'))
    end = None
    for i in range(start + 1, len(lines)):
        raw = lines[i].rstrip('\r\n')
        if raw.strip().startswith('}') and (len(lines[i]) - len(lines[i].lstrip(' \t'))) == outer:
            end = i
            break
    if end is None:
        return None
    inner = ''
    for i in range(start + 1, end):
        raw = lines[i].rstrip('\r\n')
        if re.match(r'^\s*"[^"]+"\s*:', raw):
            inner = re.match(r'^[ \t]*', raw).group(0)
            break
    return start, end, inner or '    '


def check_doc(doc: dict, expected: dict, path: pathlib.Path) -> list[str]:
    acc = (doc.get('userCenter') or {}).get('account')
    if not isinstance(acc, dict):
        return [f'{path.relative_to(ROOT)}: userCenter.account 段缺失']
    bad = [k for k, v in expected.items() if acc.get(k) != v]
    return [f'{path.relative_to(ROOT)}: 文案不符 {bad}'] if bad else []


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--write', action='store_true')
    ap.add_argument('--check', action='store_true')
    args = ap.parse_args()
    if not args.write and not args.check:
        ap.print_help()
        return 2

    failures: list[str] = []
    written = 0
    for path in TARGETS:
        text = path.read_bytes().decode('utf-8')
        eol = '\r\n' if '\r\n' in text else '\n'
        expected = expected_for(path)
        doc = json.loads(text)

        if args.check:
            failures.extend(check_doc(doc, expected, path))
            if text.count('\r\n') != text.count('\n'):
                failures.append(f'{path.relative_to(ROOT)}: 换行符被改为 LF')
            continue

        if not check_doc(doc, expected, path) and text.count('\r\n') == text.count('\n'):
            print(f'  = {path.relative_to(ROOT)} 已一致，跳过')
            continue

        lines = text.splitlines(keepends=True)
        located = locate_account(lines)
        if located is None:
            failures.append(f'{path.relative_to(ROOT)}: 无法定位 userCenter.account 块边界，拒绝改写')
            continue
        start, end, inner = located

        # ① 已存在的键：原位替换，沿用原行缩进与末尾逗号
        for key, value in expected.items():
            pat = re.compile(r'^\s*"' + re.escape(key) + r'"\s*:')
            hit = next((i for i in range(start + 1, end) if pat.match(lines[i].rstrip('\r\n'))), None)
            if hit is None:
                continue
            raw = lines[hit].rstrip('\r\n')
            prefix = re.match(r'^[ \t]*', raw).group(0)
            comma = ',' if raw.rstrip().endswith(',') else ''
            lines[hit] = f'{prefix}"{key}": {json.dumps(value, ensure_ascii=False)}{comma}{eol}'

        # ② 新增键：统一插到块首（紧跟 `"account": {`），每行都带逗号。
        # 这样无需给原末键补逗号 —— 块内可能存在嵌套子对象，补末逗号会造成 trailing comma。
        to_add = {k: v for k, v in expected.items()
                  if not any(re.match(r'^\s*"' + re.escape(k) + r'"\s*:', lines[i].rstrip('\r\n'))
                             for i in range(start + 1, end))}
        if to_add:
            block = [
                f'{inner}"{k}": {json.dumps(v, ensure_ascii=False)},{eol}'
                for k, v in to_add.items()
            ]
            lines[start + 1:start + 1] = block

        path.write_bytes(''.join(lines).encode('utf-8'))
        check_text = path.read_bytes().decode('utf-8')
        check_json = json.loads(check_text)
        failures.extend(check_doc(check_json, expected, path))
        if check_text.count('\r\n') != check_text.count('\n'):
            failures.append(f'{path.relative_to(ROOT)}: 写入后换行符被破坏')
        written += 1
        print(f'  + {path.relative_to(ROOT)} 写入 {len(expected)} 个字段')

    print(f'\n{"CHECK" if args.check else "WRITE"}: {len(TARGETS)} 份文件，'
          f'写入 {written} 份，失败 {len(failures)} 项')
    for f in failures:
        print('  ✗', f)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
