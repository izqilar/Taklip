#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
web 端 flow 块补「分页 + 检索」键（六语种）。

背景：流转中心详情页工单列表新增客户端分页（每页 5 条）、页码跳转输入框、
      以及按单号/用户名/手机号/ID/昵称的检索框；文案与运营端 apps/admin 同名键对齐。

用法：
  python scripts/_i18n_web_flow_pagination.py            # 写入
  python scripts/_i18n_web_flow_pagination.py --check    # 只校验（缺键/空值/键名残留）

设计要点：
  - 🔴 locale 文件是 CRLF 且 en/common.json 存在历史缩进塌陷 → 禁止整文件 json 重写，
    复用 scripts/_i18n_insert_keys.py 的「按行插入」helper（块内插入，其余字节不动）；
  - 插入锚点：flow 块内 `viewWatch` 之后，与运营端插入顺序保持一致；
  - 幂等：键已存在则跳过，复跑不产生重复键。
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from _i18n_insert_keys import ROOT, patch  # noqa: E402  复用按行插入 helper

LANGS = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']

KEYS = {
    'zh-CN': {
        'prevPage': '上一页',
        'nextPage': '下一页',
        'totalCount': '共 {{n}} 条',
        'searchPlaceholder': '检索单号 / 用户名 / 手机号 / ID / 昵称',
        'searchBtn': '检索',
        'pageJumpTitle': '输入页码后回车跳转',
    },
    'en': {
        'prevPage': 'Previous',
        'nextPage': 'Next',
        'totalCount': '{{n}} total',
        'searchPlaceholder': 'Search by code / username / phone / ID / nickname',
        'searchBtn': 'Search',
        'pageJumpTitle': 'Type page number and press Enter',
    },
    'kk-CN': {
        'prevPage': 'Алдыңғы бет',
        'nextPage': 'Келесі бет',
        'totalCount': 'Барлығы {{n}}',
        'searchPlaceholder': 'Іздеу: нөмір / пайдаланушы аты / телефон / ID / лақап ат',
        'searchBtn': 'Іздеу',
        'pageJumpTitle': 'Бет нөмірін енгізіп Enter басыңыз',
    },
    'ky-CN': {
        'prevPage': 'Мурунку бет',
        'nextPage': 'Кийинки бет',
        'totalCount': 'Бардыгы {{n}}',
        'searchPlaceholder': 'Издөө: номер / колдонуучу аты / телефон / ID / ник',
        'searchBtn': 'Издөө',
        'pageJumpTitle': 'Бет номерин киргизип Enter басыңыз',
    },
    'ug': {
        'prevPage': 'ئالدىنقى بەت',
        'nextPage': 'كېيىنكى بەت',
        'totalCount': 'جەمئىي {{n}} دانە',
        'searchPlaceholder': 'ئىزدەش: نومۇر / ئىشلەتكۈچى نامى / تېلېفون / ID / لەقەم',
        'searchBtn': 'ئىزدە',
        'pageJumpTitle': 'بەت نومۇرىنى كىرگۈزۈپ Enter نى بېسىڭ',
    },
    'uz-CN': {
        'prevPage': 'Oldingi sahifa',
        'nextPage': 'Keyingi sahifa',
        'totalCount': 'Jami {{n}} ta',
        'searchPlaceholder': 'Qidirish: raqam / foydalanuvchi nomi / telefon / ID / taxallus',
        'searchBtn': 'Qidirish',
        'pageJumpTitle': 'Sahifa raqamini kiritib Enter bosring',
    },
}


def path_of(lang):
    return os.path.join(ROOT, 'apps/web/src/i18n/locales', lang, 'common.json')


def check():
    bad = 0
    for lang in LANGS:
        p = path_of(lang)
        d = json.load(open(p, encoding='utf-8'))
        fl = d.get('flow') or {}
        for k in KEYS[lang]:
            v = fl.get(k)
            if not isinstance(v, str) or not v.strip() or v == k:
                print(f'  ✗ {lang} flow.{k} = {v!r}')
                bad += 1
    if bad:
        print(f'CHECK FAILED: {bad} 处缺键/空值/键名残留')
        return 1
    print(f'CHECK OK: {len(LANGS)} 语种 × {len(KEYS["zh-CN"])} 键全部就位')
    return 0


def write():
    for lang in LANGS:
        p = path_of(lang)
        ops = [(('flow',), k, v) for k, v in KEYS[lang].items()]
        patch(p, ops)
    # 写后强校验（按 JSON 路径断言，防止插入落错块）
    return check()


if __name__ == '__main__':
    if '--check' in sys.argv:
        raise SystemExit(check())
    raise SystemExit(write())
