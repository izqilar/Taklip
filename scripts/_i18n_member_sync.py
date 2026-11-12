#!/usr/bin/env python
"""
注册管线 `common:member.*` 文案同步（按行插入 / 替换，保留 CRLF）。

用法：
    python scripts/_i18n_member_sync.py --check   # 校验 12 份 locale 的根级 member 键集
    python scripts/_i18n_member_sync.py --write   # 缺失或变化时按行替换（幂等）

设计要点：
 - 中文基线 = zh-CN/common.json 已登记的 member 块；本轮增量集中在 OVERRIDES_ZH / REMOVED_KEYS
   显式声明（2026-11-10：独立「完善个人资料」页下线，真源不再指向已删除的组件文件）。
 - 只新增 / 替换**根级** `member`，绝不触碰 `userCenter.circle.member`（社交圈成员状态）。
 - 锚点固定为文件首行 `{`（唯一且不受 en/common.json 历史缩进塌陷影响），插在首行之后；
   块自带结尾逗号，无需改动任何既有行 ⇒ 整份文件零重写、diff 最小、CRLF 不变。
 - 中亚四语按现有约定回落英文，这里直接写入英文以保证确定性（web fallbackLng=en / admin=zh-CN）。
"""
from __future__ import annotations

import argparse
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
BASELINE = ROOT / 'apps/web/src/i18n/locales/zh-CN/common.json'
LANGS = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']
TARGETS = (
    [ROOT / f'apps/web/src/i18n/locales/{lang}/common.json' for lang in LANGS]
    + [ROOT / f'apps/admin/src/i18n/locales/{lang}/web-common.json' for lang in LANGS]
)

# 本轮（账户详情统一承载完善资料）新增 / 改写的中文键。
# 独立页已删除：goComplete 按钮文案下线、标题与票据桥提示改指「账户详情」。
OVERRIDES_ZH = {
    'title': '完善资料',
    'adminBridgeHint': '资料完善在用户端「账户详情」完成，将在新标签页打开；完成后请回到本页重试。',
    'goAccount': '前往账户详情',
    'avatarUpload': '点击头像上传或更换个人头像',
    'avatarUpdated': '头像已更新',
    'avatarUploadFailed': '头像上传失败，请重试',
    'recognize': '识别并填充',
    'recognizing': '识别中…',
    'recognizeSuccess': '识别成功，已填充到表单，请确认后点击「保存」',
    'recognizeHint': '上传身份证正反面后可自动识别填充，或手动填写后与证件内容比对校验',
    # 2026-11-10 二次收口：账户详情页内提示卡单段原文 + 省 / 市 / 区域三级级联控件
    'accountNotice': '你当前处于预备会员状态，无权使用部分功能和服务，请尽快完善个人资料，成为正式会员。转正还需补齐：电子邮箱、身份认证资料、归属与作用域（所在城市、经营 / 通讯地址）等内容',
    'regionCascadeTitle': '选择所在省 / 市 / 区域',
    'regionCascadeHint': '点击省级展开市级，点击市级展开区域，点击区域名称完成选择',
    'regionBack': '返回上级',
    'regionAll': '全部省级行政区',
}
REMOVED_KEYS = {'goComplete'}

# 完善资料页之外，共用字段控件 / 拒绝弹窗用到的键（基线已登记，这里显式保留真源）
EXTRA_ZH = {
    # 共用字段控件（profileFields.tsx）：可搜索下拉 + 证件影像合并区域
    'regionSearch': '输入省 / 市 / 区名称筛选',
    'regionPlaceholder': '请选择所在地',
    'regionNoMatch': '未找到匹配的行政区',
    'regionClear': '清除选择',
    'genderPlaceholder': '请选择性别',
    'choosePhoto': '选择照片',
    'photoPickHint': '单击此区域选择并上传照片',
    'photoBusy': '上传中…',
    'photoPreview': '预览',
    'photoReplace': '替换',
    'photoRemove': '删除',
    'photoPreviewTitle': '证件影像预览',
    'policy': {
        'PRE_ACTIVE_RESTRICTED': '预备会员 · 功能暂不可用',
        'IDENTITY_MATERIAL_REQUIRED': '高风险功能 · 需要证件材料校验',
        'FEATURE_ROLE_FORBIDDEN': '当前角色暂无此权限',
        'feature': '功能标识',
    },
}

# 英文译文（键与中文一一对应；缺键会在 --write 时直接报错，防止静默产出半套文案）
EN = {
    'imageOnly': 'Please select an image file',
    'qualityHint': 'The photo may have quality issues; retake or choose another photo. You can still submit and retry: ',
    'uploaded': 'Photo uploaded. You can submit it for material validation or keep it as a draft via Save.',
    'uploadFailed': 'Upload failed, please try again',
    'needBothSides': 'Please upload both the portrait side and the national-emblem side of your ID card',
    'verifyFailed': 'Material validation request failed, please try again',
    'saveFailed': 'Save failed, please try again later',
    'title': 'Complete your profile details',
    'subtitle': 'Fill in all required fields to become a full member. ID materials are collected on demand for high-risk features only.',
    'preActive': 'Pre-member',
    'active': 'Full member',
    'bannerTitle': 'You are currently a pre-member',
    'bannerBody': 'You are currently a pre-member and cannot use this service. Please complete your profile, become a full member and apply for the relevant permissions before trying again.',
    'missingTitle': 'Still required to activate:',
    'activatedTitle': 'You are now a full member — platform features are unlocked',
    'backToFeature': 'Back to the blocked feature',
    'goWorks': 'Go to my works',
    'basicTitle': 'Basic data',
    'basicHint': 'Nickname and other basics; ID materials are not required here',
    'nickname': 'Nickname',
    'realName': 'Real name',
    'realNamePh': 'Required for service providers / agents',
    'gender': 'Gender',
    'bio': 'Bio',
    'materialTitle': 'ID materials (not required for activation)',
    'materialHint': 'Used to validate document legitimacy for high-risk features; this is not identity verification and includes no liveness or face matching',
    'materialScope': 'This checks whether both sides are legitimate, relevant and readable ID-card material, whether key fields can be recognized, and whether the information matches the name / ID number you entered. Recognized fields may be used to fill those inputs. Browsing, profile completion and normal activation are never blocked by this.',
    'front': 'ID card · portrait side',
    'back': 'ID card · national-emblem side',
    'idCard': 'ID number (optional; can be filled from recognition)',
    'materialStatus': 'Material validation status',
    'materialVerified': 'ID material legitimacy validation passed',
    'materialUnverified': 'Material validation not passed yet (does not affect normal activation)',
    'devSample': 'Development OCR simulation: ',
    'recognizedPh': 'Simulated recognized name (for auto-fill)',
    'devNote': 'Production uses the real OCR adapter; all simulation parameters are ignored.',
    'verifying': 'Validating…',
    'verifyMaterial': 'Submit ID materials for validation',
    'bindTitle': 'Account bindings (WeChat / QQ)',
    'bindHint': 'Third-party account bindings; not part of the activation requirements',
    'wechat': 'WeChat',
    'qq': 'QQ',
    'bound': 'Bound',
    'unbound': 'Not bound',
    'comingSoon': 'This feature is coming soon',
    'bind': 'Bind',
    'securityTitle': 'Account security',
    'securityHint': 'Phone and password were set at registration; a security email is required for activation',
    'phone': 'Phone (set at registration)',
    'email': 'Security email',
    'regionTitle': 'Region & data scope',
    'regionHint': 'Region determines affiliation; the data scope is derived from your role',
    'regionId': 'Region',
    'regionSearch': 'Filter by province / city / district',
    'regionPlaceholder': 'Please select your region',
    'contactAddress': 'Business / mailing address',
    'role': 'Role',
    'scope': 'Data scope',
    'regRole': 'Registration role',
    'savedDraft': 'Your input has been saved as a draft; the account remains a pre-member.',
    'saving': 'Saving…',
    'save': 'Save',
    'saveHint': 'Save keeps everything you filled in; once all required fields are valid the account becomes a full member automatically.',
    'backAccount': 'Back to account details',
    # 共用字段控件 + 照片移除反馈
    'regionSearch': 'Search by province / city / district',
    'regionPlaceholder': 'Please select your region',
    'regionNoMatch': 'No matching region found',
    'regionClear': 'Clear selection',
    'genderPlaceholder': 'Please select your gender',
    'choosePhoto': 'Choose photo',
    'photoPickHint': 'Click this area to choose and upload a photo',
    'photoBusy': 'Uploading…',
    'photoPreview': 'Preview',
    'photoReplace': 'Replace',
    'photoRemove': 'Remove',
    'photoPreviewTitle': 'ID photo preview',
    'photoRemoved': 'Photo removed; click Save to apply',
    'goAccount': 'Go to account details',
    'avatarUpload': 'Click your avatar to upload or change it',
    'avatarUpdated': 'Avatar updated',
    'avatarUploadFailed': 'Avatar upload failed, please try again',
    'recognize': 'Recognize and fill',
    'recognizing': 'Recognizing…',
    'recognizeSuccess': 'Recognition succeeded. Fields are filled in; review them and click Save.',
    'recognizeHint': 'Upload both ID sides to auto-fill, or enter values manually and compare them with the document.',
    'accountNotice': 'You are currently a pre-member and cannot use some features and services. Please complete your profile as soon as possible to become a full member. Still required to activate: email, ID materials, and affiliation & scope (city, business / mailing address), etc.',
    'regionCascadeTitle': 'Select province / city / district',
    'regionCascadeHint': 'Click a province to show cities, a city to show districts, then pick a district',
    'regionBack': 'Back',
    'regionAll': 'All provinces',
    'adminBridgeHint': 'Profile completion happens in Account details on the user site and will open in a new tab. Come back here and retry once it is done.',
    'policy': {
        'PRE_ACTIVE_RESTRICTED': 'Pre-member · feature unavailable',
        'IDENTITY_MATERIAL_REQUIRED': 'High-risk feature · ID materials required',
        'FEATURE_ROLE_FORBIDDEN': 'Your role cannot use this feature',
        'feature': 'Feature',
    },
}


def extract_zh() -> dict:
    """中文真源 = zh-CN 已登记块 - 下线键 + 本轮显式增量；不再依赖已删除的页面组件。"""
    doc = json.loads(BASELINE.read_text(encoding='utf-8'))
    base = doc.get('member')
    if not isinstance(base, dict) or len(base) < 70:
        raise SystemExit(f'zh-CN 基线 member 块异常: keys={len(base or {})}')
    zh = {k: v for k, v in base.items() if k not in REMOVED_KEYS}
    zh.update(EXTRA_ZH)
    zh.update(OVERRIDES_ZH)
    return zh


def assert_key_sets(zh: dict) -> None:
    missing = sorted(set(zh) - set(EN))
    extra = sorted(set(EN) - set(zh))
    if missing or extra:
        raise SystemExit(f'EN 译文键集与中文真源不一致: missing={missing} extra={extra}')
    for key, value in zh.items():
        if isinstance(value, dict):
            if not isinstance(EN[key], dict) or set(value) != set(EN[key]):
                raise SystemExit(f'子块键集不一致: {key}')


def build_block(d: dict, eol: str) -> str:
    inner = json.dumps(d, indent=2, ensure_ascii=False).splitlines()
    lines = ['  "member": {'] + ['  ' + line for line in inner[1:-1]] + ['  },']
    return eol.join(lines) + eol


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--write', action='store_true', help='缺失时插入 member 块')
    ap.add_argument('--check', action='store_true', help='只校验')
    args = ap.parse_args()
    if not args.write and not args.check:
        ap.print_help()
        return 2

    zh = extract_zh()
    assert_key_sets(zh)
    expected = set(zh)
    payload = {'zh-CN': zh}
    for lang in LANGS[1:]:
        payload[lang] = EN

    failures = []
    written = 0
    for path in TARGETS:
        raw = path.read_bytes()
        text = raw.decode('utf-8')
        eol = '\r\n' if '\r\n' in text else '\n'
        lang = path.parent.name
        doc = json.loads(text)
        before_circle = json.dumps(doc.get('userCenter', {}).get('circle', {}).get('member'), sort_keys=True, ensure_ascii=False)
        member = doc.get('member')

        if args.check:
            if not isinstance(member, dict) or member != payload[lang]:
                failures.append(f'{path.relative_to(ROOT)}: 根 member 键集/文案不符 (got {len(member or {})}, want {len(expected)})')
            elif text.count('\r\n') != text.count('\n'):
                failures.append(f'{path.relative_to(ROOT)}: 换行符被改为 LF')
            elif member.get('policy', {}).get('PRE_ACTIVE_RESTRICTED') != payload[lang]['policy']['PRE_ACTIVE_RESTRICTED']:
                failures.append(f'{path.relative_to(ROOT)}: 语言文案未按预期写入')
            elif json.dumps(doc.get('userCenter', {}).get('circle', {}).get('member'), sort_keys=True, ensure_ascii=False) != before_circle:
                failures.append(f'{path.relative_to(ROOT)}: userCenter.circle.member 被改写')
            continue

        lines = text.splitlines(keepends=True)
        if lines[0].strip() != '{':
            failures.append(f'{path.relative_to(ROOT)}: 首行不是根 {{，拒绝插入')
            continue

        if isinstance(member, dict):
            if member == payload[lang]:
                print(f'  = {path.relative_to(ROOT)} 已存在且一致，跳过')
                continue
            # 键集/文案变化：按行定位脚本自己生成的 member 块并整体替换。
            # 块首固定 `  "member": {`，块尾固定 `  },`，不依赖 en/common.json 其它区域的缩进。
            start = next((i for i, l in enumerate(lines) if l.rstrip('\r\n') == '  "member": {'), None)
            end = None
            if start is not None:
                end = next((i for i in range(start + 1, len(lines)) if lines[i].rstrip('\r\n') == '  },'), None)
            if start is None or end is None:
                failures.append(f'{path.relative_to(ROOT)}: 无法定位既有 member 块边界，拒绝改写')
                continue
            lines[start:end + 1] = [build_block(payload[lang], eol)]
            action = '替换'
        else:
            lines.insert(1, build_block(payload[lang], eol))
            action = '写入'

        path.write_bytes(''.join(lines).encode('utf-8'))
        # 立即回读断言：JSON 可解析 + 块内容完全一致 + 社交圈子块未变 + CRLF 保持
        check_text = path.read_bytes().decode('utf-8')
        check_doc = json.loads(check_text)
        if check_doc.get('member', {}) != payload[lang]:
            failures.append(f'{path.relative_to(ROOT)}: {action}后 member 键集/文案断言失败')
        if json.dumps(check_doc.get('userCenter', {}).get('circle', {}).get('member'), sort_keys=True, ensure_ascii=False) != before_circle:
            failures.append(f'{path.relative_to(ROOT)}: {action}后 userCenter.circle.member 被改写')
        if check_text.count('\r\n') != check_text.count('\n'):
            failures.append(f'{path.relative_to(ROOT)}: {action}后换行符被破坏')
        written += 1
        print(f'  + {path.relative_to(ROOT)} {action} {len(expected)} 个键')

    print(f'\n{"CHECK" if args.check else "WRITE"}: {len(TARGETS)} 份文件，'
          f'写入 {written} 份，失败 {len(failures)} 项，键数 {len(expected)}')
    for f in failures:
        print('  ✗', f)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
