# -*- coding: utf-8 -*-
"""六语 common.json 的 team 段插入 fillSupplementReceipt（审批驳回「补充资料回执」快捷按钮）。幂等。"""
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
LOCALES = ROOT / 'apps/admin/src/i18n/locales'

TEXT = {
    'zh-CN': '填入补充资料回执',
    'en': 'Insert supplement-request receipt',
    'kk-CN': 'Қосымша ақпарат сұрауын енгізу',
    'ky-CN': 'Кошумча маалымат суроосун киргизүү',
    'ug': 'قوشۇمچە ئۇچۇر تەلەپنامىسىنى قىستۇرۇش',
    'uz-CN': 'Qo\'shimcha ma\'lumot so\'rovi qo\'yish',
}

KEY = 'fillSupplementReceipt'

for lang, val in TEXT.items():
    p = LOCALES / lang / 'common.json'
    raw = p.read_text(encoding='utf-8')
    obj = json.loads(raw)
    if obj.get('team', {}).get(KEY):
        print(f'{lang}: skip (exists)')
        continue
    lines = raw.split('\n')
    out = []
    inserted = False
    for line in lines:
        out.append(line)
        # memberRole 行之后插入（保持 team 段内顺序与缩进）
        if not inserted and '"memberRole"' in line:
            indent = line[:len(line) - len(line.lstrip())]
            comma = ',' if line.rstrip().endswith(',') else ','
            # 统一把 memberRole 行补成带逗号，再插新行
            if not out[-1].rstrip().endswith(','):
                out[-1] = out[-1].rstrip() + ','
            out.append(f'{indent}"{KEY}": {json.dumps(val, ensure_ascii=False)}')
            inserted = True
    if not inserted:
        raise SystemExit(f'{lang}: memberRole line not found')
    new = '\n'.join(out)
    json.loads(new)  # 自检
    p.write_text(new, encoding='utf-8', newline='')
    print(f'{lang}: inserted -> {val}')
