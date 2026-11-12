# 把 web/en 的 `flow` 块补齐到与 zh 同键集（89 键）：缺失值一律取 admin/en 的既有英文译文
# （同一套 flow 术语在运营端英文版已全量落地，是权威英文源），避免重复造词。
#
# 为什么整块替换而不是逐行插：en/common.json 存在历史缩进塌陷，按缩进配对定位易落错块；
# 而 flow 块本身格式规整，整块替换的 diff 被限制在 flow 块内，可控且可验证。
#
# 用法：python scripts/_i18n_web_en_flow_block.py
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_EN = os.path.join(ROOT, 'apps/web/src/i18n/locales/en/common.json')
WEB_ZH = os.path.join(ROOT, 'apps/web/src/i18n/locales/zh-CN/common.json')
ADMIN_EN = os.path.join(ROOT, 'apps/admin/src/i18n/locales/en/common.json')


def flat(o, p=''):
    r = {}
    for k, v in o.items():
        key = '%s.%s' % (p, k) if p else k
        if isinstance(v, dict):
            r.update(flat(v, key))
        else:
            r[key] = v
    return r


def set_in(d, path, value):
    cur = d
    for k in path[:-1]:
        cur = cur.setdefault(k, {})
    cur[path[-1]] = value


def main():
    raw = open(WEB_EN, 'rb').read().decode('utf-8')
    eol = '\r\n' if '\r\n' in raw else '\n'
    lines = raw.split(eol)

    start = next(i for i, l in enumerate(lines) if l.strip() == '"flow": {')
    end = next(i for i in range(start + 1, len(lines)) if lines[i].rstrip() == '  }')
    flow_en = json.loads(eol.join(lines[start:end + 1]).split('{', 1)[1].rsplit('}', 1)[0].join(['{', '}']))

    zh = json.load(open(WEB_ZH, encoding='utf-8'))['flow']
    admin_en = json.load(open(ADMIN_EN, encoding='utf-8'))['flow']

    zh_flat = flat(zh)
    en_flat = flat(flow_en)
    admin_flat = flat(admin_en)

    added = []
    for k in zh_flat:
        if k in en_flat:
            continue
        v = admin_flat.get(k)
        if v is None:
            raise SystemExit('admin/en 也缺 %s，需人工翻译' % k)
        set_in(flow_en, k.split('.'), v)
        added.append(k)

    block = json.dumps(flow_en, ensure_ascii=False, indent=2).split('\n')
    block = ['  ' + b if i else b for i, b in enumerate(block)]  # 顶层再缩进 2（处于 common.json 根层）
    block[0] = '  "flow": {'
    block[-1] = '  }'
    lines[start:end + 1] = block

    with open(WEB_EN, 'wb') as f:
        f.write(eol.join(lines).encode('utf-8'))

    d = json.load(open(WEB_EN, encoding='utf-8'))['flow']
    after = flat(d)
    lack = [k for k in zh_flat if k not in after]
    print('补齐 %d 键 → web/en flow 现有 %d 键（zh %d 键）' % (len(added), len(after), len(zh_flat)))
    print('仍缺：', lack or '无')
    if lack:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
