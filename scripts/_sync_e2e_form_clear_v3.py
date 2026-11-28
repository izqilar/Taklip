# -*- coding: utf-8 -*-
"""把旧「表单清除」E2E 同步到 v3：功能权限/视图滑块/权限作用域已移除。"""
import io

p = 'scripts/_e2e_staff_form_clear.mjs'
s = io.open(p, encoding='utf-8').read()

pairs = [
("const createBtn = page.getByRole('button', { name: /新建成员/ }).first();",
 "const createBtn = page.getByRole('button', { name: /新建员工/ }).first();"),
("ok(hasCreate > 0, '员工管理页可见「新建成员」按钮');",
 "ok(hasCreate > 0, '员工管理页可见「新建员工」按钮');"),
("ok(/新建成员|成员权限/.test(drawerText), '新建抽屉打开');",
 "ok(/新建员工/.test(drawerText), '新建抽屉打开');"),
("const labels = ['归属部门', '账号状态', '聘用岗位', '承担角色', '权限作用域', '员工性别'];",
 "const labels = ['归属部门', '账号状态', '聘用岗位', '承担角色', '员工性别'];"),
("for (const lbl of ['账号状态', '聘用岗位', '权限作用域']) {",
 "for (const lbl of ['账号状态', '聘用岗位']) {"),
]

old_align = """    const align = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      if (!d) return null;
      // 找「取消授权」与「菜单视图」文字所在 switch 组
      const findSwitchX = (txt) => {
        const leaf = [...d.querySelectorAll('span, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === txt);
        const container = leaf?.parentElement;
        const sw = container?.querySelector('.ant-switch');
        if (!sw) return null;
        const r = sw.getBoundingClientRect();
        return { x: Math.round(r.left), y: Math.round(r.top), cx: Math.round(r.left + r.width / 2), row: Math.round(r.top) };
      };
      const grant = findSwitchX('取消授权');
      const tree = findSwitchX('菜单视图');
      return { grant, tree };
    });
    ok(!!align?.grant && !!align?.tree, '两个滑块均渲染', align ? JSON.stringify(align) : '');
    if (align?.grant && align?.tree) {
      ok(Math.abs(align.grant.cx - align.tree.cx) <= 2, '授权滑块与菜单视图滑块 x 中心对齐（≤2px）',
        `grant.cx=${align.grant.cx} tree.cx=${align.tree.cx} diff=${Math.abs(align.grant.cx - align.tree.cx)}`);
    }"""

new_align = """    const align = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      if (!d) return null;
      const leaf = [...d.querySelectorAll('span, div')].find((e) => e.children.length === 0 && e.textContent?.trim() === '取消授权');
      const sw = leaf?.parentElement?.querySelector('.ant-switch');
      const r = sw?.getBoundingClientRect();
      return { grant: r ? { cx: Math.round(r.left + r.width / 2) } : null, switches: d.querySelectorAll('.ant-switch').length, text: d.innerText };
    });
    ok(!!align?.grant, '授权滑块渲染', align ? JSON.stringify(align.grant) : '');
    ok(align?.switches === 1, 'v3 抽屉仅 1 个滑块（平铺/菜单视图已移除）', `switches=${align?.switches}`);
    ok(!/平铺视图|菜单视图|权限作用域|功能权限/.test(align?.text || ''), 'v3 无功能权限/视图滑块/权限作用域文案');"""
pairs.append((old_align, new_align))

old_before = """    console.log('\\n── 4) 授权滑块联动权限树 ──');
    const beforeDisabled = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.ant-drawer')].pop();
      return d.querySelectorAll('.ant-checkbox-disabled, [disabled]').length;
    });"""
new_before = """    console.log('\\n── 4) v3 承担角色多选 + 授权滑块可切换 ──');
    const multiSel = drawer.locator('.ant-select-multiple');
    ok(await multiSel.count() > 0, '承担角色为多选下拉');"""
pairs.append((old_before, new_before))

old_after = """    if (grantSwitch.asElement()) {
      await grantSwitch.asElement().click();
      await sleep(400);
      const afterDisabled = await page.evaluate(() => {
        const d = [...document.querySelectorAll('.ant-drawer')].pop();
        return d.querySelectorAll('.ant-checkbox-disabled, [disabled]').length;
      });
      ok(afterDisabled >= beforeDisabled, '关闭授权后权限树禁用项未减少', `before=${beforeDisabled} after=${afterDisabled}`);
    }"""
new_after = """    if (grantSwitch.asElement()) {
      await grantSwitch.asElement().click();
      await sleep(400);
      const off = await grantSwitch.asElement().getAttribute('aria-checked');
      ok(off === 'false', '授权滑块可关闭（撤销语义）', `aria-checked=${off}`);
    }"""
pairs.append((old_after, new_after))

for old, new in pairs:
    if old not in s:
        raise SystemExit('MISS: ' + old[:100])
    s = s.replace(old, new, 1)

s = s.replace("console.log('\\n── 3) 授权滑块与菜单视图滑块同行右对齐 ──');",
              "console.log('\\n── 3) v3：仅授权滑块（平铺/菜单视图已移除） ──');", 1)
io.open(p, 'w', encoding='utf-8', newline='\n').write(s)
print('OK', p)
