# 一次性 i18n 补键脚本（按行插入，保留 CRLF，避免整文件重写导致 diff 暴涨）。
# 用法：python scripts/_i18n_insert_keys.py [admin|web|en]
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read_lines(path):
    with open(path, 'rb') as f:
        raw = f.read().decode('utf-8')
    eol = '\r\n' if '\r\n' in raw else '\n'
    return raw.split(eol), eol


def write_lines(path, lines, eol):
    with open(path, 'wb') as f:
        f.write(eol.join(lines).encode('utf-8'))


def indent_of(line):
    return len(line) - len(line.lstrip(' '))


def find_block(lines, key, from_idx=0, at_indent=None):
    """找到形如 `<indent>"key": {` 的行下标"""
    for i in range(from_idx, len(lines)):
        s = lines[i].strip()
        ind = indent_of(lines[i])
        if s == '"%s": {' % key and (at_indent is None or ind == at_indent):
            return i
    raise SystemExit('block not found: %s (from %s)' % (key, from_idx))


def end_of_block(lines, idx):
    """块的结束行下标：第一个缩进等于块起始缩进、且以 } 开头的行（缩进法，规避值里的 {{n}}）"""
    ind = indent_of(lines[idx])
    for i in range(idx + 1, len(lines)):
        line = lines[i]
        if not line.strip():
            continue
        if indent_of(line) == ind and line.strip().startswith('}'):
            return i
    raise SystemExit('end not found for block at %s' % idx)


def insert_key(lines, block_idx, key, value):
    end = end_of_block(lines, block_idx)
    # 幂等：键已存在则跳过（复跑不产生重复键）
    if any(l.strip().startswith('"%s":' % key) for l in lines[block_idx + 1:end]):
        return lines
    prev = lines[end - 1].rstrip()
    if not prev.endswith(','):
        lines[end - 1] = prev + ','
    ind = ' ' * (indent_of(lines[block_idx]) + 2)
    line = '%s"%s": %s' % (ind, key, json.dumps(value, ensure_ascii=False))
    lines.insert(end, line)
    return lines


def patch(path, ops):
    """ops: [(parent_path_tuple, key, value)] —— 仅支持「父块已存在」的插入。

    ⚠️ 已知限制：en/common.json 等文件存在历史遗留的缩进塌陷区，按缩进配对定位会落错块。
       需要在缺键文件里新建子块时，改用 scripts/_i18n_en_missing_keys.py（唯一锚点行 + 偏移）。
    """
    lines, eol = read_lines(path)
    for parent, key, value in ops:
        idx = None
        for p in parent:
            idx = find_block(lines, p) if idx is None else find_block(lines, p, from_idx=idx + 1)
        insert_key(lines, idx, key, value)
    write_lines(path, lines, eol)
    print('patched', os.path.relpath(path, ROOT), len(ops), 'keys')


ADMIN_FLOW = {
    'zh-CN': '流转中心',
    'en': 'Workflow Center',
    'kk-CN': 'Ағын орталығы',
    'ky-CN': 'Агым борбору',
    'ug': 'ئېقىم مەركىزى',
    'uz-CN': 'Oqim markazi',
}

WEB_WORKS_SUBTITLE = {
    'kk-CN': 'H5 жұмыстарыңыз бен үлгілеріңізді басқарыңыз',
    'ky-CN': 'H5 иштериңиз менен үлгүлөрүңүздү башкарыңыз',
    'ug': 'H5 ئەسەرلىرىڭىز ۋە قېلىپلىرىڭىزنى باشقۇرۇڭ',
    'uz-CN': "H5 ishlaringiz va shablonlaringizni boshqaring",
}

def main():
    only = sys.argv[1] if len(sys.argv) > 1 else None

    # ① 运营端「流转中心」用户视角菜单键（6 语）
    if only in (None, 'admin'):
        for lang, label in ADMIN_FLOW.items():
            p = os.path.join(ROOT, 'apps/admin/src/i18n/locales', lang, 'common.json')
            patch(p, [(('menu', 'user'), 'flow-tickets', label)])

    # ② web 端 userCenter.menu.worksSubtitle（kk/ky/ug/uz 四语缺键）
    if only in (None, 'web'):
        for lang, label in WEB_WORKS_SUBTITLE.items():
            p = os.path.join(ROOT, 'apps/web/src/i18n/locales', lang, 'common.json')
            patch(p, [(('userCenter', 'menu'), 'worksSubtitle', label)])


if __name__ == '__main__':
    main()
