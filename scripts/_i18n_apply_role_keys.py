"""补 `apply.identityAdmin`（管理员角色文案）到两端 i18n。

背景：角色标签改由共享内核 roleLabelMeta 提供「键 + 中文兜底」，
USER/SERVICE_PROVIDER/AGENT 复用既有 identityUser / layer.provider / layer.agent，
只有 ADMIN 缺少键，故这里仅补一个键。

⚠️ locale 文件为 CRLF 且体积大：必须**按行插入**保留行尾，禁止 json.dumps 整文件重写（diff 会暴涨）。
幂等：已存在 `identityAdmin` 的文件直接跳过。

    python scripts/_i18n_apply_role_keys.py [--check]
"""
import io
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 各语种的「管理员」文案（与既有 roleText / 运营端 labels 口径一致）
ADMIN_LABEL = {
    'zh-CN': '管理员',
    'en': 'Administrator',
    'kk-CN': 'Әкімші',
    'ky-CN': 'Администратор',
    'ug': 'باشقۇرغۇچى',
    'uz-CN': 'Administrator',
}

# web 端 6 语种 + 运营端（仅 zh-CN / en，其余为部分翻译、缺键回落 en）
WEB = [f'apps/web/src/i18n/locales/{k}/common.json' for k in ADMIN_LABEL]
ADMIN = [
    'apps/admin/src/i18n/locales/zh-CN/web-common.json',
    'apps/admin/src/i18n/locales/en/web-common.json',
]


def patch(rel_path: str, check: bool) -> str:
    """在 `"identityUser": ...` 行后插入 `"identityAdmin"`，保持缩进与 CRLF。"""
    path = os.path.join(ROOT, rel_path)
    lang = rel_path.split('/')[-2]
    with io.open(path, 'rb') as f:
        raw = f.read()
    text = raw.decode('utf-8')
    if '"identityAdmin"' in text:
        return 'SKIP(已有)'
    lines = text.split('\n')
    for i, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith('"identityUser"'):
            indent = line[: len(line) - len(line.lstrip())]
            # 保留原行的行尾（CRLF 时行尾是 \r）
            tail = '\r' if line.endswith('\r') else ''
            new_line = f'{indent}"identityAdmin": "{ADMIN_LABEL[lang]}",{tail}'
            if check:
                return f'NEED @ line {i + 1}'
            lines.insert(i + 1, new_line)
            out = '\n'.join(lines)
            with io.open(path, 'wb') as f:
                f.write(out.encode('utf-8'))
            return f'OK @ line {i + 2}'
    return 'MISS(未找到 identityUser 锚点)'


def main() -> int:
    check = '--check' in sys.argv
    bad = 0
    for rel in WEB + ADMIN:
        result = patch(rel, check)
        print(f'  {"…" if check else "·"} {rel}: {result}')
        if result.startswith(('MISS', 'NEED')) and check:
            bad += 1
    print('检查完成' if check else '写入完成')
    return 1 if bad else 0


if __name__ == '__main__':
    raise SystemExit(main())
