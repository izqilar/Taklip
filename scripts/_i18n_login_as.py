#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
web 登录页「普通用户 / 管理员」身份单选 i18n 文案注入（六语）。
- 目标：apps/web/src/i18n/locales/<locale>/errors.json
- 新增：login.identityLabel / login.roleUser / login.roleAdmin / error.adminNoMembership
- 保持 2 空格缩进 + LF，末尾换行；非 zh-CN 沿用英文占位（与现有 errors.json 策略一致）。
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOCALES = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']

TEXT = {
    'zh-CN': {
        'identityLabel': '登录身份',
        'roleUser': '普通用户',
        'roleAdmin': '管理员',
        'adminNoMembership': '您的账号不是任何团队的成员，不能以管理员身份登录运营端。请选择「普通用户」登录，或联系管理员将您加入团队。',
    },
    '_fallback': {
        'identityLabel': 'Login as',
        'roleUser': 'Regular user',
        'roleAdmin': 'Administrator',
        'adminNoMembership': 'Your account is not a member of any team, so you cannot sign in to the console as an administrator. Please sign in as a regular user, or contact an administrator to join a team.',
    },
}

for loc in LOCALES:
    path = ROOT / 'apps/web/src/i18n/locales' / loc / 'errors.json'
    raw = path.read_text(encoding='utf-8')
    obj = json.loads(raw)
    t = TEXT.get(loc, TEXT['_fallback'])
    login = obj.setdefault('login', {})
    login['identityLabel'] = t['identityLabel']
    login['roleUser'] = t['roleUser']
    login['roleAdmin'] = t['roleAdmin']
    err = obj.setdefault('error', {})
    err['adminNoMembership'] = t['adminNoMembership']
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\n')
    print(f'[ok] {loc}: login.identityLabel/roleUser/roleAdmin + error.adminNoMembership')
