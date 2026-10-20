import json, io, re, glob, os

def load(p):
    return json.load(io.open(p, encoding='utf-8'))

def dig(d, path):
    cur = d
    for seg in path.split('.'):
        if not isinstance(cur, dict) or seg not in cur:
            return None
        cur = cur[seg]
    return cur

admin_loc = load('apps/admin/src/i18n/locales/zh-CN/web-common.json')
admin_en = load('apps/admin/src/i18n/locales/en/web-common.json')
web_loc = load('apps/web/src/i18n/locales/zh-CN/common.json')
web_en = load('apps/web/src/i18n/locales/en/common.json')

ADMIN_SEG = os.sep + 'admin' + os.sep
files = sorted(glob.glob('apps/admin/src/pages/user/*.tsx') + glob.glob('apps/web/src/user/*.tsx'))
misses = []
checked = 0
for f in files:
    src = io.open(f, encoding='utf-8').read()
    is_admin = ADMIN_SEG in f
    loc = admin_loc if is_admin else web_loc
    en = admin_en if is_admin else web_en
    for m in re.finditer(r"(?:\btt\(|\bt\()\s*'([^']+)'", src):
        key = m.group(1)
        if is_admin:
            full = 'common:userCenter.' + key
        else:
            full = key
        if not full.startswith('common:'):
            continue
        rel = full[len('common:'):]
        v_zh = dig(loc, rel)
        v_en = dig(en, rel)
        checked += 1
        if v_zh is None:
            misses.append((os.path.basename(f), full, 'zh-CN missing'))
        elif not isinstance(v_zh, str):
            misses.append((os.path.basename(f), full, 'zh-CN not-string'))
        if v_en is None:
            misses.append((os.path.basename(f), full, 'en missing'))
        elif not isinstance(v_en, str):
            misses.append((os.path.basename(f), full, 'en not-string'))

print('files=%d checked=%d' % (len(files), checked))
if misses:
    print('MISSES %d:' % len(misses))
    seen = set()
    for fn, key, why in misses:
        k = (key, why)
        if k in seen:
            continue
        seen.add(k)
        print('  [%s] %s -- %s' % (fn, key, why))
else:
    print('ALL KEYS RESOLVED')
