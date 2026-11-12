# 一次性 i18n 补键脚本：头像裁切弹窗 4 键（6 语，member 块内）
# 按行插入，保留 CRLF，避免整文件重写导致 diff 暴涨；幂等（复跑不产生重复键）。
# 用法：python scripts/_i18n_avatar_crop.py
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

KEYS = [
    ('avatarCropTitle', {
        'zh-CN': '裁剪头像',
        'en': 'Crop avatar',
        'kk-CN': 'Аватарды кесу',
        'ky-CN': 'Аватарды кесүү',
        'ug': 'باش سۈرەتنى كېسىش',
        'uz-CN': 'Avatarni kesish',
    }),
    ('avatarCropZoom', {
        'zh-CN': '缩放',
        'en': 'Zoom',
        'kk-CN': 'Масштаб',
        'ky-CN': 'Масштаб',
        'ug': 'چوڭ-كىچىك قىلىش',
        'uz-CN': 'Masshtab',
    }),
    ('avatarCropHint', {
        'zh-CN': '拖拽图片定位，滚轮可缩放',
        'en': 'Drag to position, scroll to zoom',
        'kk-CN': 'Орналастыру үшін сүйреңіз, масштабтау үшін айналдырыңыз',
        'ky-CN': 'Жайгаштыруу үчүн сүйрөңүз, масштабдоо үчүн айландырыңыз',
        'ug': 'ئورۇنلاشتۇرۇش ئۈچۈن سۆرەڭ، چوڭ-كىچىك قىلىش ئۈچۈن چاقنى ئايلاندۇرۇڭ',
        'uz-CN': 'Joylash uchun torting, masshtab uchun aylantiring',
    }),
    ('avatarCropConfirm', {
        'zh-CN': '确认裁剪',
        'en': 'Crop',
        'kk-CN': 'Кесу',
        'ky-CN': 'Кесүү',
        'ug': 'كېسىش',
        'uz-CN': 'Kesish',
    }),
    # 2026-11-11：弹窗加载态占位（图片尚未 onLoad 时不再出现「空白视窗」）
    ('avatarCropLoading', {
        'zh-CN': '图片加载中…',
        'en': 'Loading image…',
        'kk-CN': 'Сурет жүктелуде…',
        'ky-CN': 'Сүрөт жүктөлүүдө…',
        'ug': 'سۈرەت يۈكلىنىۋاتىدۇ…',
        'uz-CN': 'Rasm yuklanmoqda…',
    }),
    ('avatarCropFailed', {
        'zh-CN': '图片加载失败，请重新选择',
        'en': 'Failed to load image, please pick another',
        'kk-CN': 'Сурет жүктелмеді, қайта таңдаңыз',
        'ky-CN': 'Сүрөт жүктөлбөдү, кайра тандаңыз',
        'ug': 'سۈرەت يۈكلەنمىدى، قايتا تاللاڭ',
        'uz-CN': 'Rasm yuklanmadi, qaytadan tanlang',
    }),
]

LANGS = ['zh-CN', 'en', 'kk-CN', 'ky-CN', 'ug', 'uz-CN']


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


def find_block(lines, key):
    for i, line in enumerate(lines):
        if line.strip() == '"%s": {' % key:
            return i
    raise SystemExit('block not found: %s' % key)


def end_of_block(lines, idx):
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
    if any(l.strip().startswith('"%s":' % key) for l in lines[block_idx + 1:end]):
        return False
    prev = lines[end - 1].rstrip()
    if not prev.endswith(','):
        lines[end - 1] = prev + ','
    ind = ' ' * (indent_of(lines[block_idx]) + 2)
    lines.insert(end, '%s"%s": %s' % (ind, key, json.dumps(value, ensure_ascii=False)))
    return True


def main():
    for lang in LANGS:
        path = os.path.join(ROOT, 'apps/web/src/i18n/locales', lang, 'common.json')
        lines, eol = read_lines(path)
        idx = find_block(lines, 'member')
        added = 0
        for key, table in KEYS:
            if insert_key(lines, idx, key, table[lang]):
                added += 1
        write_lines(path, lines, eol)
        # 结构自检：必须仍是合法 JSON
        with open(path, 'rb') as f:
            json.loads(f.read().decode('utf-8'))
        print('patched %-6s +%d keys (json ok)' % (lang, added))


if __name__ == '__main__':
    main()
