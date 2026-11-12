#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
web 端 userCenter.apply.col.* 补键（六语种）——「我的申请」字段化表格表头。

背景：运营端早已有 apply.col.*，web 端此前表头写死中文（六语种下仍是中文），
本次两端统一为同一套键（含「主体名称」术语修正：主题名称 → 主体名称）。

用法：python scripts/_i18n_apply_col.py [--check]

铁律：locale 为 CRLF，禁止整文件 json 重写（会 diff 暴涨）→ 只在该块首行后按行插入。
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LANGS = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']

COLS = {
    'zh-CN': ['申请人', '申请类型', '主体名称', '业务状态', '申请时间', '操作'],
    'en': ['Applicant', 'Type', 'Subject', 'Status', 'Submitted at', 'Actions'],
    'kk-CN': ['Өтінуші', 'Өтінім түрі', 'Субъект атауы', 'Мәртебесі', 'Өтінім уақыты', 'Әрекет'],
    'ky-CN': ['Арыз ээси', 'Арыз түрү', 'Субъект аталышы', 'Статусу', 'Арыз убактысы', 'Аракет'],
    'ug': ['ئىلتىماس قىلغۇچى', 'ئىلتىماس تۈرى', 'سۇبيېكت نامى', 'ھالەت', 'ئىلتىماس ۋاقتى', 'مەشغۇلات'],
    'uz-CN': ['Ariza beruvchi', 'Tur', 'Subyekt nomi', 'Holat', 'Ariza vaqti', 'Amal'],
}
KEYS = ['applicant', 'type', 'subject', 'status', 'createdAt', 'action']


def path_of(lang):
    return os.path.join(ROOT, 'apps/web/src/i18n/locales', lang, 'common.json')


def check():
    bad = 0
    for lang in LANGS:
        d = json.load(open(path_of(lang), encoding='utf-8'))
        col = (d.get('userCenter', {}).get('apply', {}) or {}).get('col') or {}
        miss = [k for k in KEYS if not (col.get(k) or '').strip()]
        print(('  OK  ' if not miss else '  ✗   ') + lang + ('' if not miss else f' 缺 {miss}'))
        bad += len(miss)
    return 1 if bad else 0


def write():
    for lang in LANGS:
        p = path_of(lang)
        raw = open(p, 'rb').read().decode('utf-8')
        eol = '\r\n' if '\r\n' in raw else '\n'
        lines = raw.split(eol)
        idx = next(i for i, l in enumerate(lines) if l.strip() == '"apply": {')
        ind = ' ' * (len(lines[idx]) - len(lines[idx].lstrip(' ')) + 2)
        block = [f'{ind}"col": {{']
        for i, (k, v) in enumerate(zip(KEYS, COLS[lang])):
            comma = ',' if i < len(KEYS) - 1 else ''
            block.append(f'{ind}  "{k}": {json.dumps(v, ensure_ascii=False)}{comma}')
        block.append(f'{ind}}},')
        # 幂等：已有 col 块则跳过
        if lines[idx + 1].strip().startswith('"col":'):
            print(f'  skip {lang}（已存在 col 块）')
            continue
        lines[idx + 1:idx + 1] = block
        open(p, 'wb').write(eol.join(lines).encode('utf-8'))
        print(f'  patched {lang}')


if __name__ == '__main__':
    if '--check' in sys.argv:
        raise SystemExit(check())
    write()
    raise SystemExit(check())
