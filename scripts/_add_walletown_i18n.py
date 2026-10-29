import json
import os

BASE = r"D:/MyWorkBuddy/2026-08-10-22-39-56/apps/admin/src/i18n/locales"

# 代理商「我的钱包」菜单项文案（6 语言，验收要求：齐全、无中文回退）
TRANSLATIONS = {
    "zh-CN": "我的钱包",
    "en": "My Wallet",
    "kk-CN": "Менің қалтам",
    "ky-CN": "Менин калтам",
    "ug": "مېنىڭ خىزانەم",
    "uz-CN": "Mening hamyonim",
}

for lang, tr in TRANSLATIONS.items():
    p = os.path.join(BASE, lang, "common.json")
    with open(p, "rb") as f:
        raw = f.read()
    text = raw.decode("utf-8")
    data = json.loads(text)
    agent = data.get("menu", {}).get("agent", {})
    if "walletOwn" in agent:
        print(f"skip {p} (walletOwn exists)")
        continue
    agent["walletOwn"] = tr
    out = json.dumps(data, indent=2, ensure_ascii=False)
    # 强制 CRLF，保持与既有 i18n 文件一致（铁律：不得整文件 LF 化）
    out = out.replace("\r\n", "\n").replace("\n", "\r\n")
    if not out.endswith("\r\n"):
        out += "\r\n"
    with open(p, "wb") as f:
        f.write(out.encode("utf-8"))
    print(f"updated {p} -> menu.agent.walletOwn = {tr!r}")
