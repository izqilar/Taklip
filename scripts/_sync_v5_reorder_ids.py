# 同步守门脚本 G4：reorder 改为完整 ids 列表
p = 'scripts/_guard_employee_post_v5.mjs'
s = open(p, encoding='utf-8').read()
pairs = [
    ("ok(/async reorderPosts\\(actor: JwtUser, dto: \\{ id: string; targetSort: number \\}\\)/.test(svc), '后端定义 reorderPosts');",
     "ok(/async reorderPosts\\(actor: JwtUser, dto: \\{ ids: string\\[\\] \\}\\)/.test(svc), '后端定义 reorderPosts（完整 ids 列表）');"),
    ("ok(/const \\[moved\\] = ordered\\.splice\\(from, 1\\)[\\s\\S]{0,80}ordered\\.splice\\(to, 0, moved\\)/.test(svc), 'reorder 用 splice 移动并整体重排');",
     "ok(/ids\\.map\\(\\(id, i\\) => this\\.prisma\\.orgPost\\.update\\(\\{ where: \\{ id \\}, data: \\{ sort: i \\+ 1 \\} \\}\\)/.test(svc), 'reorder 按 ids 顺序重写 sort=1..N');"),
    ("ok(/createPost 同层 sort>=目标 整体 \\+1/.test(svc)", "ok(/createPost 同层 sort>=目标 整体 \\+1/.test(svc)"),  # noop placeholder
]
for old, new in pairs[:-1]:
    assert old in s, 'NOT FOUND guard: ' + old[:80]
    s = s.replace(old, new, 1)
# createPost 后移断言：从同层改为全表
s = s.replace("ok(/where: \\{ orgType: dto\\.orgType, sort: \\{ gte: sort \\} \\}/.test(svc), 'sort 后移限定同层（orgType）');",
              "ok(/where: \\{ sort: \\{ gte: sort \\} \\}/.test(svc), 'sort 后移按全表（跨层视图一致）');")
open(p, 'w', encoding='utf-8').write(s)

# 同步接口验证脚本 reorder 调用
p2 = 'scripts/_verify_employee_post_v5.mjs'
v = open(p2, encoding='utf-8').read()
old = """    const rr = await gov(admin.H, '/posts/reorder', 'post', { id: last.id, targetSort: 1 });
    ok([200, 201].includes(rr.status), 'ADMIN reorder 成功', `status=${rr.status}`);
    const after = arr((await gov(admin.H, '/posts?orgType=CONSOLE&status=ACTIVE')).body).sort((a, b) => a.sort - b.sort);
    ok(after[0]?.id === last.id, '尾记录移到第 1 位', `first=${after[0]?.id}`);
    const idxFirst = after.findIndex((p) => p.id === first.id);
    ok(idxFirst === 1, '原第 1 位顺延到第 2 位', `idx=${idxFirst}`);"""
new = """    // 构造完整有序 ids：把尾记录移到首位
    const reorderedIds = sorted.map((p) => p.id);
    reorderedIds.splice(reorderedIds.indexOf(last.id), 1);
    reorderedIds.unshift(last.id);
    const rr = await gov(admin.H, '/posts/reorder', 'post', { ids: reorderedIds });
    ok([200, 201].includes(rr.status), 'ADMIN reorder 成功', `status=${rr.status}`);
    const after = arr((await gov(admin.H, '/posts?orgType=CONSOLE&status=ACTIVE')).body).sort((a, b) => a.sort - b.sort);
    ok(after[0]?.id === last.id, '尾记录移到第 1 位', `first=${after[0]?.id}`);
    const idxFirst = after.findIndex((p) => p.id === first.id);
    ok(idxFirst === 1, '原第 1 位顺延到第 2 位', `idx=${idxFirst}`);"""
assert old in v, 'NOT FOUND verify reorder block'
v = v.replace(old, new, 1)
v = v.replace("const deny = await gov(agent.H, '/posts/reorder', 'post', { id: created[0], targetSort: 1 });",
              "const deny = await gov(agent.H, '/posts/reorder', 'post', { ids: sorted.map((p) => p.id) });")
open(p2, 'w', encoding='utf-8').write(v)
print('ok')
