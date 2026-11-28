p = 'scripts/_e2e_employee_post_v4.mjs'
s = open(p, encoding='utf-8').read()

# 1) cases 增加 layerTag/otherTags
s = s.replace(
    "{ label: '总台', sess: adminSess, view: 'console', url: '/admin/org-posts', layerText: '管理总台', hasSeed: true },",
    "{ label: '总台', sess: adminSess, view: 'console', url: '/admin/org-posts', layerText: '管理总台', layerTag: 'CONSOLE', otherTags: ['AGENT', 'SP'], hasSeed: true },",
)
s = s.replace(
    "{ label: '代理商', sess: await login('13900003004', 'Test123456'), view: 'agent', url: '/agent/org-posts', layerText: '代理商', hasSeed: false },",
    "{ label: '代理商', sess: await login('13900003004', 'Test123456'), view: 'agent', url: '/agent/org-posts', layerText: '代理商', layerTag: 'AGENT', otherTags: ['CONSOLE', 'SP'], hasSeed: false },",
)
s = s.replace(
    "{ label: '服务商', sess: await login('13800000001', 'dev123456'), view: 'provider', url: '/sp/org-posts', layerText: '服务商', hasSeed: false },",
    "{ label: '服务商', sess: await login('13800000001', 'dev123456'), view: 'provider', url: '/sp/org-posts', layerText: '服务商', layerTag: 'SP', otherTags: ['CONSOLE', 'AGENT'], hasSeed: false },",
)

old = """        ok(`${c.label} 编码候选含 CONSOLE 分层`, opts.some((o) => (o ?? '').startsWith('CONSOLE · ')), `可见${opts.length}项: ${opts.slice(0, 3).join(' | ')}`);
        ok(`${c.label} 编码候选含 AGENT 分层`, opts.some((o) => (o ?? '').startsWith('AGENT · ')));
        // antd 虚拟滚动：SP 排最后可能不在可视区，输入 "SP" 过滤后再断言
        await codeInput.fill('SP');
        await sleep(350);
        const spOpts = await page.evaluate(() => {
          const dds = [...document.querySelectorAll('.ant-select-dropdown')].filter((e) => e.offsetParent !== null);
          const texts = [];
          for (const dd of dds) dd.querySelectorAll('.ant-select-item-option').forEach((o) => texts.push((o.textContent ?? '').trim()));
          return texts;
        });
        ok(`${c.label} 编码候选含 SP 分层（过滤后）`, spOpts.some((o) => (o ?? '').startsWith('SP · ')), spOpts.slice(0, 3).join(' | '));
        // 联动：趁 SP 过滤仍生效，用 Playwright 原生点击一个 SP 分层编码选项，岗位名称应回填
        const spOptionEl = page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: /^SP · / }).first();
        if (await spOptionEl.count() > 0) {
          const spOptText = (await spOptionEl.innerText()).trim();
          await spOptionEl.click();
          await sleep(400);
          const nameVal = await drawer.locator('input#name').inputValue().catch(() => '');
          const expectName = spOptText.split(' · ').slice(1).join(' · ');
          ok(`${c.label} 选编码联动回填岗位名称`, nameVal === expectName, `got=${nameVal} expect=${expectName}`);
        } else {
          ok(`${c.label} 选编码联动回填岗位名称`, false, '未找到 SP 选项');
        }
        await codeInput.fill('').catch(() => {});
        await sleep(200);"""

new = """        // v1.5：编码候选仅当前层——含本层、禁止混入其他视角层
        ok(`${c.label} 编码候选含本层 ${c.layerTag}`, opts.some((o) => (o ?? '').startsWith(`${c.layerTag} · `)), `可见${opts.length}项: ${opts.slice(0, 3).join(' | ')}`);
        const polluted = c.otherTags.filter((tg) => opts.some((o) => (o ?? '').startsWith(`${tg} · `)));
        ok(`${c.label} 编码候选不含其他层（${c.otherTags.join('/')}）`, polluted.length === 0, `混入=${polluted.join(',')}`);
        // 联动：点本层第一个候选，岗位名称应回填
        const ownOption = page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: new RegExp(`^${c.layerTag} · `) }).first();
        if (await ownOption.count() > 0) {
          const ownText = (await ownOption.innerText()).trim();
          await ownOption.click();
          await sleep(400);
          const nameVal = await drawer.locator('input#name').inputValue().catch(() => '');
          const expectName = ownText.split(' · ').slice(1).join(' · ');
          ok(`${c.label} 选本层编码联动回填岗位名称`, nameVal === expectName, `got=${nameVal} expect=${expectName}`);
        } else {
          ok(`${c.label} 选本层编码联动回填岗位名称`, false, `未找到 ${c.layerTag} 选项`);
        }
        await sleep(150);"""

assert old in s, 'E2E block not found'
s = s.replace(old, new, 1)
open(p, 'w', encoding='utf-8').write(s)
print('ok')
