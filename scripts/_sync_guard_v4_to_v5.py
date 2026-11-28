p = 'scripts/_guard_employee_post_v4.mjs'
s = open(p, encoding='utf-8').read()
pairs = [
    ("const refIdx = gov.indexOf('name=\"refCode\" label=\"岗位编码（标准岗位参考）\"');",
     "const refIdx = gov.indexOf('name=\"code\" label=\"岗位编码（标准岗位参考）\"');"),
    ("ok(/\\{ orgType: 'CONSOLE', tag: 'CONSOLE' \\}/.test(gov) && /\\{ orgType: 'AGENT', tag: 'AGENT' \\}/.test(gov) && /\\{ orgType: 'PROVIDER', tag: 'SP' \\}/.test(gov), '编码候选覆盖 CONSOLE/AGENT/SP 三层');",
     "ok(/layerTagOf = \\(o: string\\) => \\(o === 'PROVIDER' \\? 'SP' : o\\)/.test(gov) && /activeLayer = createLayer \\?\\?/.test(gov), 'v1.5 编码候选仅当前层（PROVIDER→SP）');"),
    ("ok(/label: `\\$\\{l\\.tag\\} · \\$\\{name\\}`/.test(gov), '编码 label=分层 · 岗位名称');",
     "ok(/label: `\\$\\{tag\\} · \\$\\{name\\}`/.test(gov), '编码 label=层代号 · 岗位名称');"),
    ("ok(/const \\{ refCode, perms: _perms, \\.\\.\\.postPayload \\} = v/.test(gov), 'submit 剥离 perms 字段');",
     "ok(/const \\{ refCode: _refCode, perms: _perms, serviceType: _svc, \\.\\.\\.postPayload \\} = v/.test(gov), 'submit 剥离 perms/serviceType 字段');"),
    ("ok(/code, perms: \\[\\]/.test(gov), '新建岗位 perms 恒为空数组');",
     "ok(/perms: \\[\\]/.test(read('apps/server/src/authorization/org-governance.service.ts')), 'v1.5 后端新建岗位 perms 落空数组');"),
]
for old, new in pairs:
    assert old in s, 'NOT FOUND: ' + old[:70]
    s = s.replace(old, new, 1)
open(p, 'w', encoding='utf-8').write(s)
print('ok')
