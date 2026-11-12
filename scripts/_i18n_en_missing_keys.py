# 补 web 端 en 回落语缺失的 17 键（en 缺键 ⇒ 六语全部渲染裸键名，因为 fallbackLng='en'）。
# ⚠️ en/common.json 存在历史遗留的缩进错乱（部分块缩进塌陷），按「缩进配对」定位会落错块，
#    故本脚本改用「唯一锚点行 + 偏移量」精确插入，插入后再按 JSON 路径断言校验。
# 用法：python scripts/_i18n_en_missing_keys.py
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, 'apps/web/src/i18n/locales/en/common.json')


def read_lines(path):
    with open(path, 'rb') as f:
        raw = f.read().decode('utf-8')
    eol = '\r\n' if '\r\n' in raw else '\n'
    return raw.split(eol), eol


def write_lines(path, lines, eol):
    with open(path, 'wb') as f:
        f.write(eol.join(lines).encode('utf-8'))


def insert_after(lines, anchor, new_lines, offset=0, add_comma=True):
    # 幂等：本批待插入的键若已存在则整批跳过（复跑不产生重复键）
    keys = [m.group(1) for m in (re.match(r'\s*"([A-Za-z0-9_]+)":', l) for l in new_lines) if m]
    if keys and all(any('"%s":' % k in l for l in lines) for k in keys):
        return
    idxs = [i for i, l in enumerate(lines) if anchor in l]
    if len(idxs) != 1:
        raise SystemExit('anchor not unique(%d): %s' % (len(idxs), anchor))
    i = idxs[0] + offset
    if add_comma:
        prev = lines[i].rstrip()
        if not prev.endswith(','):
            lines[i] = prev + ','
    lines[i + 1:i + 1] = new_lines


def J(v, comma=True):
    """序列化为 JSON 值；comma=True 时补尾逗号（块内非末项）"""
    return json.dumps(v, ensure_ascii=False) + (',' if comma else '')


OPS = [
    # ① guest.batch.nothingToRender —— 锚点：batch 块内唯一行 "noTasks"
    #    ⚠️ 不能用 deleteToRecycleConfirm 作锚点：它虽排在 batch 之后、但层级属于 guest（缩进塌陷区），
    #       插在那里会落成 guest.nothingToRender，与 zh 路径 guest.batch.* 不一致。
    dict(
        anchor='"noTasks": "No tasks yet"',
        offset=0,
        lines=['      "nothingToRender": %s' % J(
            'No pending members in the currently locked list — nothing to regenerate')],
    ),
    # ② userCenter.upload.*（块不存在，新建）—— 锚点：notices 块最后一个键，偏移 1 = notices 的闭合行
    #    闭合行本身已有逗号，故 add_comma=False；新块末项不补逗号（其后即 `},`）
    dict(
        anchor='"empty": "No announcements"',
        offset=1,
        add_comma=False,
        lines=[
            '    "upload": {',
            '      "maxCount": %s' % J('Upload at most {{n}} attachments'),
            '      "tooLarge": %s' % J('{{name}} exceeds {{mb}}MB and was skipped'),
            '      "failed": %s' % J('Upload failed, please retry'),
            '      "uploading": %s' % J('Uploading…'),
            '      "pick": %s' % J('Click or drag ID / certificate photos here to upload'),
            '      "tip": %s' % J(
                'JPG / PNG / PDF supported · ≤ {{mb}}MB per file · up to {{n}} files', comma=False),
            '    },',
        ],
    ),
    # ③ userCenter.notices.* —— 锚点：notices 块最后一个键
    dict(
        anchor='"empty": "No announcements"',
        offset=0,
        lines=[
            '      "detailTitle": %s' % J('Notice details'),
            '      "back": %s' % J('Back to announcements'),
            '      "fillHint": %s' % J(
                'First review passed. Please complete your materials before the admin console final review.'),
            '      "fillTitle": %s' % J('Fill in materials'),
            '      "fillStage": %s' % J('First review passed · materials required'),
            '      "fillDoneTitle": %s' % J('Materials submitted'),
            '      "fillDone": %s' % J(
                'Your complete materials have been submitted and entered the admin console final review. '
                'Please wait for the result.', comma=False),
        ],
    ),
    # ④ userCenter.apply.prefill* —— 锚点：apply.status 最后一个键，偏移 1 = status 闭合行（需补逗号）
    dict(
        anchor='"finalPending": "Pending final review"',
        offset=1,
        lines=[
            '      "prefillTip": %s' % J(
                'Materials submitted via "Register & Settle In" have been prefilled. '
                'Track progress under "My applications" below.'),
            '      "prefillCode": %s' % J('Application submitted'),
            '      "prefillClear": %s' % J('Clear prefill', comma=False),
        ],
    ),
]

EXPECT = [
    ('guest', 'batch', 'nothingToRender'),
    ('userCenter', 'upload', 'maxCount'),
    ('userCenter', 'upload', 'tooLarge'),
    ('userCenter', 'upload', 'failed'),
    ('userCenter', 'upload', 'uploading'),
    ('userCenter', 'upload', 'pick'),
    ('userCenter', 'upload', 'tip'),
    ('userCenter', 'notices', 'detailTitle'),
    ('userCenter', 'notices', 'back'),
    ('userCenter', 'notices', 'fillHint'),
    ('userCenter', 'notices', 'fillTitle'),
    ('userCenter', 'notices', 'fillStage'),
    ('userCenter', 'notices', 'fillDoneTitle'),
    ('userCenter', 'notices', 'fillDone'),
    ('userCenter', 'apply', 'prefillTip'),
    ('userCenter', 'apply', 'prefillCode'),
    ('userCenter', 'apply', 'prefillClear'),
]


# 附加：web/en 的 flow.* 块存在两处历史遗留（与 zh 及其余 5 语不一致）
#   ① 改名残留：adminTitle / userTitle 仍是旧英文名（其余语已是「流转中心」的对应译文）
#   ② 缺 6 键：goCenter / viewInitiated / viewHandled / viewWatch / emptyList / filterKind
FLOW_REPLACE = [
    ('"adminTitle": "Flow Tickets"', '    "adminTitle": "Workflow Center",'),
    ('"userTitle": "My Tickets"', '    "userTitle": "Workflow Center",'),
]

FLOW_OPS = [
    dict(
        anchor='"empty": "No tickets yet"',
        offset=0,
        lines=[
            '    "goCenter": %s' % J('Go to Workflow Center'),
            '    "viewInitiated": %s' % J('Initiated by me'),
            '    "viewHandled": %s' % J('Assigned to me'),
            '    "viewWatch": %s' % J('I participate'),
            '    "emptyList": %s' % J('No tickets yet'),
            '    "filterKind": %s' % J('Filter by type'),
            '    "filterClear": %s' % J('Clear filter'),
        ],
    ),
    # flow.detail.*：详情字段标签（zh 有、en 全缺）
    dict(
        anchor='"REOPEN": "Reopen"',
        offset=1,
        lines=[
            '    "detail": {',
            '      "code": %s' % J('Ticket No.'),
            '      "kind": %s' % J('Type'),
            '      "initiator": %s' % J('Initiated by'),
            '      "handler": %s' % J('Handler'),
            '      "timeline": %s' % J('Timeline'),
            '      "todoPrefix": %s' % J('To-do: ', comma=False),
            '    }',
        ],
    ),
]


def replace_line(lines, anchor, new_line):
    idxs = [i for i, l in enumerate(lines) if anchor in l]
    # 幂等：0 命中 = 已替换过（或从未存在该旧值），直接跳过
    if len(idxs) == 0:
        return
    if len(idxs) != 1:
        raise SystemExit('anchor not unique(%d): %s' % (len(idxs), anchor))
    lines[idxs[0]] = new_line


def main():
    lines, eol = read_lines(P)
    for op in OPS:
        insert_after(lines, op['anchor'], op['lines'], op.get('offset', 0), op.get('add_comma', True))
    for anchor, new_line in FLOW_REPLACE:
        replace_line(lines, anchor, new_line)
    for op in FLOW_OPS:
        insert_after(lines, op['anchor'], op['lines'], op.get('offset', 0), op.get('add_comma', True))
    write_lines(P, lines, eol)

    d = json.load(open(P, encoding='utf-8'))
    bad = [p for p in EXPECT if p[2] not in d[p[0]][p[1]]]
    flow = d['flow']
    for k in ['goCenter', 'viewInitiated', 'viewHandled', 'viewWatch', 'emptyList', 'filterKind']:
        if not flow.get(k):
            bad.append(('flow', k, ''))
    if flow.get('adminTitle') != 'Workflow Center' or flow.get('userTitle') != 'Workflow Center':
        bad.append(('flow', 'adminTitle/userTitle', flow.get('adminTitle')))
    for k in ['filterClear']:
        if not flow.get(k):
            bad.append(('flow', k, ''))
    for k in ['code', 'kind', 'initiator', 'handler', 'timeline']:
        if not flow.get('detail', {}).get(k):
            bad.append(('flow.detail', k, ''))
    if bad:
        raise SystemExit('插入后路径校验失败: %s' % bad)
    print('en/common.json 补键完成：17 键落位 + flow 6 键 + 旧英文名 2 处，全部校验通过')


if __name__ == '__main__':
    main()
