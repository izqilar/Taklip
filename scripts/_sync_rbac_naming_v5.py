p = 'scripts/_guard_rbac_naming.mjs'
s = open(p, encoding='utf-8').read()
pairs = [
    ("check(GOV.includes('name=\"refCode\"'), '岗位编码标准参考字段 refCode');",
     "check(GOV.includes('name=\"code\" label=\"岗位编码（标准岗位参考）\"'), '岗位编码字段改为真实 code（v1.5）');"),
    ("check(GOV.includes(\"tag: 'CONSOLE'\") && GOV.includes(\"tag: 'AGENT'\") && GOV.includes(\"tag: 'SP'\"), '标准编码取 CONSOLE/AGENT/SP 三层岗位（v1.4）');",
     "check(GOV.includes(\"o === 'PROVIDER' ? 'SP' : o\") && GOV.includes('activeLayer = createLayer'), 'v1.5 编码候选仅当前层（PROVIDER→SP）');"),
    ("check(/const \\{ refCode, perms: _perms, \\.\\.\\.postPayload \\} = v/.test(GOV), 'refCode/perms 不落库（从 payload 剔除，v1.4）');",
     "check(/const \\{ refCode: _refCode, perms: _perms, serviceType: _svc, \\.\\.\\.postPayload \\} = v/.test(GOV), 'v1.5 submit 剥离 perms/serviceType 字段');"),
    ("check(GOV.includes('::CUSTOM_'), '实际 code 仍自动生成');",
     "check(/\\$\\{tag\\}::\\$\\{name\\}/.test(GOV), 'v1.5 code 按 层代号::名称 回填生成');"),
]
for old, new in pairs:
    assert old in s, 'NOT FOUND: ' + old[:70]
    s = s.replace(old, new, 1)
open(p, 'w', encoding='utf-8').write(s)
print('ok')
