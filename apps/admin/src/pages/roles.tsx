import { useEffect, useMemo, useState, useCallback, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useCan } from '@refinedev/core';
import { Button, Drawer, Form, Input, Select, AutoComplete, Modal, Switch, message } from 'antd';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { DataTable } from '../components/ui/DataTable';
import { LongTextArea } from '../components/ui/LongTextArea';
import { T } from '../config/theme';
import { t } from '../i18n/t';
import { permLabel } from '../i18n/permLabel';
import { dataProvider } from '../providers/dataProvider';
import { getStoredUser } from '../utility';
import { SVC_OPTIONS, TEAM_STATUS } from '../config/providerConstants';
import {
  teamRolesOf,
  teamDutiesOf,
  teamTraitOf,
  type OrgType,
} from '../config/staffRoles';
import { type LayerKey } from '../config/permGroups';
import { PermGraph } from '../components/perm/PermGraph';
import {
  statusPill,
  roleOptionsOf,
  dutyOptionsOf,
} from './staffTeamPages';

/* ══════════════════ 授权态徽章（M-23 / E-26） ══════════════════ */

/** 逻辑授权态 → 展示态：非 ACTIVE 以账号状态优先，ACTIVE 才看 grantState。 */
function grantStateOf(r: any): 'GRANTED' | 'UNSET' | 'REVOKED' | 'PENDING' | 'DISABLED' | 'EXITED' {
  const st = r?.accountStatus;
  if (st === 'PENDING') return 'PENDING';
  if (st === 'DISABLED') return 'DISABLED';
  if (st === 'EXITED') return 'EXITED';
  const g = r?.grantState;
  return g === 'GRANTED' || g === 'REVOKED' ? g : 'UNSET';
}

const GRANT_TONE: Record<string, { key: string; color: string }> = {
  GRANTED: { key: 'member.grant.granted', color: '#1a7f37' },
  UNSET: { key: 'member.grant.unset', color: '#b77a16' },
  REVOKED: { key: 'member.grant.revoked', color: '#c0392b' },
  PENDING: { key: 'member.grant.pending', color: '#8c8c8c' },
  DISABLED: { key: 'member.grant.disabled', color: '#8c8c8c' },
  EXITED: { key: 'member.grant.exited', color: '#8c8c8c' },
};

function grantStatePill(r: any): ReactNode {
  const m = GRANT_TONE[grantStateOf(r)];
  return <span style={{ color: m.color, fontWeight: 600, fontSize: 12.5 }}>{t(m.key)}</span>;
}

/**
 * 后端原始校验错误 → 自然语言文案（不暴露字段名 / 枚举键）。
 *
 * 典型两类原文：
 *  - class-validator：`accountStatus must be one of the following values: ACTIVE, PENDING, DISABLED`
 *  - 授权策略：`accountStatus: 仅 ACTIVE 成员可授权，当前 EXITED`
 * 中文业务错误（含字段名前缀的除外）本身即自然语言，原样透传；
 * 其它纯 ASCII 技术错误统一兜底，避免把 DTO 字段名抛给终端用户。
 */
function friendlyError(e: any, fallbackKey: string, fallbackText: string): string {
  const raw = String(e?.message ?? e?.response?.data?.message ?? '').trim();
  if (!raw) return t(fallbackKey, fallbackText);
  // 账号状态枚举错误（提交值与 DTO 三态白名单不符）
  if (/accountStatus/i.test(raw) && /must be one of|invalid|not allowed|unsupported/i.test(raw)) {
    return t('pages.msg.accountStatusInvalid', '账号状态无效，请选择正常、待激活或停用');
  }
  // 授权状态门禁（授权仅允许正常态成员）
  if (/可授权|eligible status|not eligible/i.test(raw) && /active|正常|EXITED|状态/i.test(raw)) {
    return t('pages.msg.grantStatusInvalid', '仅正常状态的成员可以授权，请先启用该成员');
  }
  // 残留 accountStatus 前缀（如「账号状态不合法」）也收口到统一文案
  if (/^accountStatus[:：]/i.test(raw)) {
    return t('pages.msg.accountStatusInvalid', '账号状态无效，请选择正常、待激活或停用');
  }
  // 其它纯 ASCII 技术错误：不暴露字段名 / 枚举键
  if (/^[\x20-\x7E]+$/.test(raw) && /must be|required|invalid|one of|should be|failed|exception/i.test(raw)) {
    return t(fallbackKey, fallbackText);
  }
  return raw;
}

/* ══════════════════ 视角识别 ══════════════════ */

const CHIP: Record<LayerKey, string> = {
  console: '总台 · 系统',
  agent: '代理商 · 系统',
  provider: '服务商 · 系统',
  user: '用户 · 系统',
};

/** 由路由路径判定当前视角（/admin → 总台，/agent → 代理商，/sp → 服务商） */
function useLayerContext(): { org: OrgType; layer: LayerKey; resource: string } {
  const { pathname } = useLocation();
  if (pathname.startsWith('/admin')) return { org: 'CONSOLE', layer: 'console', resource: 'admin/team' };
  if (pathname.startsWith('/agent')) return { org: 'AGENT', layer: 'agent', resource: 'agent/team' };
  return { org: 'PROVIDER', layer: 'provider', resource: 'provider/team' };
}

/**
 * 当前视角下员工所属的组织 id —— 必须与后端 team 端点的 orgId 推导同源，
 * 否则「归属部门」下拉会串到别的组织（典型症状：CONSOLE 层出现两个「招商部」）。
 *  - 总台 admin/team：后端固定 CONSOLE_ORG_ID='console'；
 *  - 代理/服务商：成员取 activeContext.orgId（OrgStaff 绑定），拥有者取自身 id
 *    （与 agentTeamOrg / providerTeamOrg 的 fallback 一致）。
 */
function staffViewOrgId(org: OrgType): string {
  if (org === 'CONSOLE') return 'console';
  const u = getStoredUser<any>() ?? {};
  const ctx = u.activeContext;
  const ctxMatch = ctx?.orgType === org ? ctx.orgId : undefined;
  return ctxMatch ?? u.id ?? '';
}

/* ══════════════════ 员工列表数据 ══════════════════ */

function useStaffList(resource: string) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    if (!resource) return;
    setLoading(true);
    try {
      const r: any = await dataProvider.custom!({ url: `${resource}?pageSize=200`, method: 'get' });
      const items: any[] = r?.data?.items ?? r?.data ?? [];
      setRows(Array.isArray(items) ? items : []);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [resource]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { rows, loading, reload };
}

/* ══════════════════ 新建 / 编辑抽屉（角色权限建立页面，按层严格限定范围） ══════════════════ */

const FIELD_LABEL = { fontSize: 12.5, color: T.ink2, fontWeight: 600, marginBottom: 6 } as const;

/** 授权滑块独立成行；文案等宽 + 贴容器右缘。 */
const SWITCH_ROW_STYLE = { display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap', fontSize: 11 } as const;
const SWITCH_TAIL_STYLE = { minWidth: 48 } as const;

/** 多角色并存时的「权限范围」并集口径：同一层内取最宽档（数值越大越宽），跨层仅作兜底排序。 */
const SCOPE_RANK: Record<string, number> = {
  self: 0, service: 1, region: 1, dept: 2, agent: 2, provider: 3, deptAndBelow: 3, all: 4,
};
function deriveFromTemplates(ids: string[], details: Map<string, any>): { funcPerms: string[]; dataScope: string } {
  const perms = new Set<string>();
  let scope = 'self';
  for (const id of ids) {
    const tpl = details.get(id);
    if (!tpl) continue;
    for (const p of (Array.isArray(tpl.funcPerms) ? tpl.funcPerms : [])) perms.add(String(p));
    const s = String(tpl.dataScope ?? 'self');
    if ((SCOPE_RANK[s] ?? 0) > (SCOPE_RANK[scope] ?? 0)) scope = s;
  }
  return { funcPerms: [...perms], dataScope: scope };
}

function StaffFormDrawer({
  open,
  mode,
  org,
  resource,
  record,
  withServiceType,
  prefillPerms,
  onClose,
  onSaved,
}: {
  open: boolean;
  /** view=只读（标题「查看员工权限设置」）/ create=新建 / edit=编辑（标题「编辑员工」）。
   *  🔴 权限来源收敛：功能权限 / 平铺视图 / 权限作用域已从本表单移除，
   *     只由「承担角色」（多选）决定；授权滑块负责激活/撤销。 */
  mode: 'view' | 'create' | 'edit';
  org: OrgType;
  resource: string;
  record?: any;
  /** 服务商层展示「服务类型」并联动岗位池 / 职责 / 特长 */
  withServiceType?: boolean;
  /** 从权限图谱点击权限点带入的预填功能权限（仅新建模式生效） */
  prefillPerms?: string[] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [vals, setVals] = useState<any>({});
  // 授权滑块（v1）：true=授权 / false=取消授权；默认开启。撤销授权时记录原因。
  const [authorized, setAuthorized] = useState<boolean>(true);
  const [revokeReason, setRevokeReason] = useState<string>('');
  // 进入抽屉时的原始授权态（用于保存时判断是否发生授权变更，避免无谓 grant/revoke）
  const origAuthorizedRef = useRef<boolean | null>(null);
  // RBAC 重构：归属部门（部门树扁平选项）/ 承担角色（角色模板选项）候选
  // 🔴 归属部门：AutoComplete 的 value 用「部门显示名」（选中后输入框回填名称），
  //    真实 id 存 deptId 隐藏字段并提交；deptId 在 option 上透传供 onSelect 取用。
  const [deptOptions, setDeptOptions] = useState<Array<{ value: string; label: string; deptId: string }>>([]);
  const [deptText, setDeptText] = useState<string>('');
  const [roleTemplateOptions, setRoleTemplateOptions] = useState<Array<{ value: string; label: string }>>([]);
  // 🔴 承担角色多选：保留模板完整快照（funcPerms/dataScope），保存时据此派生授权字段。
  //    权限单一真源=角色管理；本表单不再暴露功能权限树 / 权限作用域下拉。
  const tplDetailRef = useRef<Map<string, any>>(new Map());
  const beforeTplIdsRef = useRef<string[]>([]);

  /** 加载部门树 + 角色模板候选（按组织层收窄；失败静默降级为空，保留手输兼容） */
  useEffect(() => {
    if (!open) return;
    let alive = true;
    // 🔴 归属部门必须与员工所属组织同源收窄（见 staffViewOrgId 注释）：
    //    总台固定 console，绝不能只传 orgType 让后端把 CONSOLE 层所有组织的部门都返回，
    //    否则会出现两个「招商部」（console / dev_provider_001 各一）且选错 organization 的部门提交 400。
    const orgId = staffViewOrgId(org);
    const load = async () => {
      try {
        const qs = new URLSearchParams({ orgType: org });
        if (orgId) qs.set('orgId', orgId);
        // 🔴 承担角色必须与「角色管理」同源同参：按 orgType 查询，**不传 orgId**。
        //    角色管理页（RoleTemplatesPage）总台视角用 orgType=ALL 且不带 orgId，能看到平台级角色
        //    （orgId=null）。此前这里带上了 activeContext.orgId（如 console），服务端精确匹配
        //    where.orgId='console' 把 orgId=null 的平台级角色全部过滤 → 下拉 0 项、与角色管理不同步。
        //    去掉 orgId 后：ADMIN 可见该层全部角色（含平台级）；下层由服务端 scopeReadOrg 按 JWT 收窄，
        //    不越权。每次抽屉打开重新加载 → 角色管理改名/增删后同步反映。
        const tplQs = new URLSearchParams({ orgType: org });
        const [depts, tpls] = await Promise.all([
          dataProvider.custom!({ url: `org-governance/depts?${qs.toString()}`, method: 'get' }).catch(() => null),
          dataProvider.custom!({ url: `org-governance/templates?${tplQs.toString()}`, method: 'get' }).catch(() => null),
        ]);
        if (!alive) return;
        const dList: any[] = Array.isArray(depts?.data) ? depts.data : Array.isArray(depts) ? depts : [];
        // 🔴 与部门树一一对应：同组织内按部门 id 去重（防御后端偶发重复记录），
        //    每个 id 只生成一条选项，杜绝同名部门被重复渲染。
        const seen = new Set<string>();
        setDeptOptions(dList.filter((d) => {
          const id = String(d?.id ?? '');
          if (!id || seen.has(id)) return false;
          seen.add(id);
          return true;
        }).map((d) => {
          const depth = d.ancestors ? String(d.ancestors).split(',').filter(Boolean).length : 0;
          // value=显示名（回填进输入框）；label 带层级缩进仅用于下拉展示；deptId=真实提交值
          const display = `${depth ? '　'.repeat(depth) + '└ ' : ''}${d.name}`;
          return { value: display, label: display, deptId: d.id };
        }));
        const tList: any[] = Array.isArray(tpls?.data) ? tpls.data : Array.isArray(tpls) ? tpls : [];
        setRoleTemplateOptions(tList.map((r) => ({ value: r.id, label: r.name })));
        tplDetailRef.current = new Map(tList.map((r) => [r.id, r]));
      } catch { /* 静默降级 */ }
    };
    load();
    return () => { alive = false; };
  }, [open, org]);

  const serviceType = vals.serviceType ?? (withServiceType ? SVC_OPTIONS[0]?.value : undefined);
  const localRoleOpts = useMemo(() => roleOptionsOf(org, serviceType), [org, serviceType]);
  const roleOpts: string[] = localRoleOpts;

  useEffect(() => {
    if (!open) return;
    const initSvc = withServiceType ? SVC_OPTIONS[0]?.value : undefined;
    if ((mode === 'edit' || mode === 'view') && record) {
      const initTplIds: string[] = Array.isArray(record.templateIds)
        ? record.templateIds.filter(Boolean)
        : (record.templateId ? [record.templateId] : []);
      const init: any = {
        name: record.name,
        phone: record.phone,
        // 🔴 退出态（EXITED）是软删除留痕，表单只暴露「正常/待激活/停用」三态；
        //    深链/缓存命中历史记录时降级为停用展示，避免提交被 DTO 三态白名单拒绝。
        accountStatus: record.accountStatus === 'EXITED' ? 'DISABLED' : (record.accountStatus || 'ACTIVE'),
        staffRole: record.staffRole ?? record.teamRole,
        duties: record.duties ?? [],
        personality: record.personality || '',
        // RBAC 重构：归属部门 / 承担角色（多选，复用 templateIds 列；templateId 保留首项兼容旧数据）
        deptId: record.deptId ?? undefined,
        templateIds: initTplIds,
        templateId: initTplIds[0] ?? undefined,
      };
      if (withServiceType) init.serviceType = record.serviceType ?? initSvc;
      form.setFieldsValue(init);
      setVals(init);
      beforeTplIdsRef.current = initTplIds;
      // 授权滑块回显：当前已授权→开；否则关（默认新建为开，见下方 else 分支）
      const st = record?.accountStatus;
      const active = st && st !== 'ACTIVE' ? false : (record?.grantState === 'GRANTED');
      setAuthorized(active);
      origAuthorizedRef.current = active;
      setRevokeReason('');
    } else {
      // 🔴 下拉默认值设为空：归属部门/账号状态/聘用岗位/承担角色全部不预填，由用户显式选择。
      //    功能权限 / 权限作用域已移出本表单，权限唯一来源=承担角色（角色管理配置）。
      const init: any = {
        duties: [],
        templateIds: [],
      };
      if (withServiceType) {
        init.serviceType = initSvc;
        init.personality = teamTraitOf(initSvc);
      }
      form.setFieldsValue(init);
      setVals(init);
      beforeTplIdsRef.current = [];
      // 新建默认授权态：开启
      setAuthorized(true);
      origAuthorizedRef.current = null;
      setRevokeReason('');
    }
    // 归属部门显示名：初始化即尝试映射（选项异步加载时由下方 effect 兜底回显）
    const initDeptId = (mode === 'edit' || mode === 'view') ? record?.deptId : undefined;
    setDeptText(initDeptId ? (deptOptions.find((o) => o.deptId === initDeptId)?.value ?? '') : '');
    // 依赖中刻意不含 roleOpts/serviceType：否则切换服务类型会触发重算 → 整个表单被重置
  }, [open, mode, record, org, withServiceType, form, prefillPerms]);

  // 🔴 归属部门回显兜底：deptOptions 异步加载完成后，若编辑态有 deptId 但显示名为空，按 id 回填显示名
  useEffect(() => {
    const curDeptId = form.getFieldValue('deptId');
    if (curDeptId && !deptText && deptOptions.length) {
      const hit = deptOptions.find((o) => o.deptId === curDeptId);
      if (hit) setDeptText(hit.value);
    }
  }, [deptOptions, form, deptText]);

  const onValuesChange = (changed: any, all: any) => {
    // 服务类型变更：重置岗位 / 职责，预填特长（岗位池随服务类型联动）
    if (changed.serviceType) {
      const svc = changed.serviceType;
      const nextRoles = teamRolesOf(svc);
      const nextRole = nextRoles.includes(all.staffRole) ? all.staffRole : nextRoles[0];
      const patch = {
        staffRole: nextRole,
        duties: teamDutiesOf(svc),
        personality: teamTraitOf(svc),
      };
      form.setFieldsValue(patch);
      setVals({ ...all, ...patch, serviceType: svc });
      return;
    }
    if (changed.staffRole) {
      const patch: any = { duties: dutyOptionsOf(org, all.serviceType, changed.staffRole) };
      form.setFieldsValue(patch);
      setVals({ ...all, ...patch });
      return;
    }
    setVals(all);
  };

  const save = async () => {
    let v: any;
    try {
      v = await form.validateFields();
    } catch {
      message.warning(t('pages.msg.fixForm', '请先修正表单中的校验项'));
      return;
    }
    if (mode === 'view') return; // 只读态不保存
    // 关闭授权（撤销）须填原因
    if (mode === 'edit' && origAuthorizedRef.current === true && !authorized && !revokeReason.trim()) {
      message.warning(t('member.grant.reasonRequired', '请填写撤销原因'));
      return;
    }
    setSaving(true);
    // 🔴 权限单一真源=角色管理：功能权限 / 数据范围完全由「承担角色」（多选）派生，
    //    本表单不再提供功能权限树与权限作用域控件。模板详情异步加载失败时沿用原记录兜底，
    //    避免存量数据被误清空。
    const tplIds: string[] = Array.isArray(v.templateIds) ? v.templateIds.filter(Boolean) : [];
    const derived = deriveFromTemplates(tplIds, tplDetailRef.current);
    const funcPerms = derived.funcPerms.length
      ? derived.funcPerms
      : (Array.isArray(record?.funcPerms) && record.funcPerms.length ? record.funcPerms : (prefillPerms ?? []));
    const dataScope = derived.funcPerms.length ? derived.dataScope : (record?.dataScope ?? 'self');
    const payload = {
      name: (v.name ?? '').trim(),
      phone: (v.phone ?? '').trim(),
      accountStatus: v.accountStatus || 'ACTIVE',
      serviceType: withServiceType ? (v.serviceType || '') : undefined,
      staffRole: (v.staffRole ?? '').trim(),
      duties: v.duties ?? [],
      personality: v.personality || '',
      // RBAC 重构：归属部门 / 承担角色（多选，后端按组织归属逐一校验）；空数组=清空
      deptId: v.deptId || undefined,
      templateIds: tplIds,
      templateId: tplIds[0] ?? undefined,
    };
    try {
      if (mode === 'edit' && record) {
        // 1) 先更新成员基本字段（不回写授权字段，避免纯回显触发 R-A16 门禁 —— MT-1007）
        await dataProvider.custom!({ url: `${resource}/${record.id}`, method: 'patch', payload });
        // 2) 授权滑块 / 承担角色变更 → 走专用 grant / revoke 端点（单一授权写入口 + 审计）
        const before = origAuthorizedRef.current;
        const oldIds = beforeTplIdsRef.current;
        const tplChanged = oldIds.length !== tplIds.length || oldIds.some((x, i) => x !== tplIds[i]);
        if (before === true && !authorized) {
          await dataProvider.custom!({
            url: `${resource}/${record.id}/grant/revoke`, method: 'post',
            payload: { reason: revokeReason.trim() },
          });
          message.success(t('member.grant.revokeSuccess', '授权已撤销'));
        } else if (authorized && (before === false || before === null || (tplChanged && tplIds.length > 0))) {
          if (!funcPerms.length) {
            message.warning(t('pages.team.needRole', '请至少选择一个承担角色'));
            setSaving(false);
            return;
          }
          await dataProvider.custom!({
            url: `${resource}/${record.id}/grant`, method: 'post',
            payload: {
              staffRole: payload.staffRole, funcPerms, dataScope,
              ...(payload.serviceType ? { serviceType: payload.serviceType } : {}),
            },
          });
          message.success(t('member.grant.assignSuccess', '授权已分配'));
          beforeTplIdsRef.current = tplIds;
        } else {
          message.success(t('pages.team.saved', '成员已更新'));
        }
      } else {
        // 新建：创建成员（授权态由后端初始决定；滑块默认开启仅作展示，创建后可在编辑中调整）
        await dataProvider.custom!({ url: resource, method: 'post', payload });
        message.success(t('pages.team.created', '成员已添加'));
      }
      onSaved();
      onClose();
    } catch (e: any) {
      message.error(friendlyError(e, 'pages.msg.saveFailed', '保存失败'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title={
        mode === 'view'
          ? t('pages.team.viewPermTitle', '查看员工权限设置')
          : mode === 'edit'
          ? t('pages.team.editPermTitle', '编辑员工')
          : t('pages.team.createMember', '新建员工')
      }
      open={open}
      onClose={onClose}
      width={540}
      destroyOnClose
      footer={
        mode === 'view' ? (
          <Button onClick={onClose}>{t('pages.action.back', '返回')}</Button>
        ) : (
          <>
            <Button onClick={onClose}>{t('pages.action.cancel', '取消')}</Button>
            <Button type="primary" loading={saving} onClick={save}>
              {t('pages.team.save', '保存')}
            </Button>
          </>
        )
      }
    >
      <Form form={form} layout="vertical" disabled={mode === 'view'} onValuesChange={onValuesChange} style={{ marginTop: 8 }}>
        {/* RBAC 重构：按若依「用户管理」字段结构重排（字段职责见 docs/运营端RBAC模块职责重构方案.md） */}
        <div className="grid grid-cols-1 lg:grid-cols-2" style={{ gap: 14 }}>
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.name', '员工姓名')}</div>
            <Form.Item name="name" noStyle rules={[{ required: true, message: t('pages.msg.requiredName', '请填写员工姓名') }]}>
              <Input allowClear placeholder={t('pages.team.namePlaceholder', '如：古丽娜尔')} />
            </Form.Item>
          </div>
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.dept', '归属部门')}</div>
            {/* 🔴 输入框显示部门名称（deptText），真实 id 写入隐藏的 deptId 字段提交 */}
            <AutoComplete
              allowClear
              value={deptText}
              options={deptOptions}
              filterOption={(input, option) => String(option?.label ?? '').includes(input)}
              placeholder={t('pages.team.deptPlaceholder', '输入或选择部门')}
              style={{ width: '100%' }}
              onSelect={(_value, option: any) => {
                setDeptText(option?.value ?? _value);
                form.setFieldValue('deptId', option?.deptId ?? undefined);
                setVals(form.getFieldsValue());
              }}
              onChange={(value) => {
                setDeptText(value);
                // 手输（未命中候选）时清空 id，避免把名称当 id 提交
                const hit = deptOptions.find((o) => o.value === value);
                if (!hit) form.setFieldValue('deptId', undefined);
              }}
            />
            <Form.Item name="deptId" noStyle><input type="hidden" /></Form.Item>
          </div>
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.phone', '手机号码')}</div>
            <Form.Item
              name="phone"
              noStyle
              rules={[
                { required: true, message: t('pages.msg.requiredPhone', '请填写手机号') },
                { pattern: /^\d{11}$/, message: t('pages.msg.phoneFormat', '须为 11 位数字') },
              ]}
            >
              <Input allowClear placeholder="11 位手机号" maxLength={11} />
            </Form.Item>
          </div>
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.email', '电子邮箱')}</div>
            <Form.Item name="email" noStyle>
              <Input allowClear placeholder={t('pages.team.emailPlaceholder', 'name@example.com')} />
            </Form.Item>
          </div>
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.gender', '员工性别')}</div>
            <Form.Item name="gender" noStyle>
              <Select
                allowClear
                options={[{ value: 'MALE', label: t('pages.team.genderMale', '男') }, { value: 'FEMALE', label: t('pages.team.genderFemale', '女') }]}
                style={{ width: '100%' }}
              />
            </Form.Item>
          </div>
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.accountStatus', '账号状态')}</div>
            <Form.Item name="accountStatus" noStyle>
              <Select allowClear options={Object.entries(TEAM_STATUS).map(([v, m]) => ({ value: v, label: t(m.key) }))} style={{ width: '100%' }} />
            </Form.Item>
          </div>
          {withServiceType && (
            <div>
              <div style={FIELD_LABEL}>{t('pages.team.serviceType', '服务类型')}</div>
              <Form.Item name="serviceType" noStyle>
                <Select allowClear options={SVC_OPTIONS} showSearch optionFilterProp="label" style={{ width: '100%' }} />
              </Form.Item>
            </div>
          )}
          <div>
            <div style={FIELD_LABEL}>{t('pages.team.hiredPost', '聘用岗位')}</div>
            <Form.Item name="staffRole" noStyle rules={[{ required: true, message: t('pages.msg.requiredRole', '请选择岗位') }]}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                options={Array.from(new Set([...roleOpts, ...(vals.staffRole ? [vals.staffRole] : [])])).map((r) => ({ value: r, label: r }))}
                placeholder={t('pages.team.rolePlaceholder', '选择岗位')}
                style={{ width: '100%' }}
              />
            </Form.Item>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <div style={FIELD_LABEL}>{t('pages.team.assignedRole', '承担角色')}</div>
            {/* 🔴 一个员工可扮演多种角色：多选下拉复选框；权限范围完全由所选角色（角色管理）决定。
                旧单选 templateId 字段保留隐藏兼容，保存时回填首项。 */}
            <Form.Item name="templateIds" noStyle>
              <Select
                mode="multiple"
                allowClear
                showSearch
                optionFilterProp="label"
                options={roleTemplateOptions}
                placeholder={t('pages.team.roleTemplatePlaceholder', '选择角色（可多选）')}
                style={{ width: '100%' }}
                maxTagCount="responsive"
                disabled={mode === 'view'}
              />
            </Form.Item>
          </div>
          {/* 🔴 授权滑块独立成行：只负责激活 / 撤销所选角色权限，不再与权限控件混排。 */}
          <div style={{ gridColumn: '1 / -1' }}>
            <div style={FIELD_LABEL}>{t('member.grant.column', '授权状态')}</div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 12 }}>
              <span style={SWITCH_ROW_STYLE}>
                <span style={{ color: authorized ? T.ink3 : '#c0392b' }}>{t('member.grant.switchOff', '取消授权')}</span>
                <Switch
                  size="small"
                  checked={authorized}
                  disabled={mode === 'view'}
                  onChange={(v) => { setAuthorized(v); if (v) setRevokeReason(''); }}
                />
                <span style={{ ...SWITCH_TAIL_STYLE, color: authorized ? '#1a7f37' : T.ink3, fontWeight: authorized ? 600 : 400 }}>{t('member.grant.switchOn', '授权')}</span>
              </span>
            </div>
            {/* 撤销授权原因：滑块关闭且发生变更时显示 */}
            {mode !== 'view' && origAuthorizedRef.current === true && !authorized && (
              <Input.TextArea
                allowClear
                rows={2}
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
                placeholder={t('member.grant.reasonPlaceholder', '请填写撤销原因（必填）')}
                style={{ marginTop: 8 }}
              />
            )}
          </div>
        </div>

        {/* 🔴 功能权限 / 平铺视图 / 菜单视图 / 权限作用域已移除：权限配置统一在「角色管理」完成。 */}

        <div style={{ marginTop: 14 }}>
          <div style={FIELD_LABEL}>{t('pages.team.remark', '备注')}</div>
          <Form.Item name="personality" noStyle>
            <LongTextArea allowClear rows={3} maxLength={200} aiScene="note" placeholder={t('pages.team.remarkPlaceholder', '填写备注信息，可使用 AI 润色')} />
          </Form.Item>
        </div>
      </Form>
    </Drawer>
  );
}

/* ══════════════════ 主页面 ══════════════════ */

export const RolesPage = () => {
  const { org, layer, resource } = useLayerContext();

  // 三层统一：员工管理全部收口到本页（服务商层额外带「服务类型」工种概念）
  const withServiceType = org === 'PROVIDER';
  const { rows, loading, reload } = useStaffList(resource);

  // 写操作门控：复用 accessControlProvider 对 `*/team` 的判定
  // （该层拥有者天然可写；员工须持 team:manage，否则只给「查看」，避免点了才 403）
  const { data: canWrite } = useCan({ resource, action: 'create' });
  const writable = !!canWrite?.can;

  const [createOpen, setCreateOpen] = useState(false);
  const [createPrefill, setCreatePrefill] = useState<string[] | null>(null);
  const [editRec, setEditRec] = useState<any>(null);
  const [viewRec, setViewRec] = useState<any>(null);

  // 🔴 授权/撤销授权已并入「权限设置表单」内的授权滑块，操作列仅保留 查看/编辑/删除。
  // 查看与编辑共用 StaffFormDrawer：查看=view 只读态，编辑=edit 可写态。

  const empColumns: any[] = [
    { title: t('pages.team.colMemberNo', '员工编号'), dataIndex: 'memberNo', width: 120 },
    { title: t('pages.team.colName', '姓名'), dataIndex: 'name', width: 110 },
    { title: t('pages.team.colPhone', '手机'), dataIndex: 'phone', width: 140 },
    ...(withServiceType
      ? [{ title: t('pages.team.serviceType', '服务类型'), dataIndex: 'serviceType', ellipsis: true }]
      : []),
    {
      title: t('pages.team.role', '聘用岗位'),
      dataIndex: 'teamRole',
      width: 130,
      ellipsis: true,
      render: (v: any, r: any) => v ?? r.staffRole ?? '—',
    },
    {
      // 🔴 需求：「数据权限」列显示「角色管理」里设置的「权限范围」。
      //    员工 funcPerms 即授权时从所选角色模板派生的权限范围，故按 permLabel 展示为自然语言。
      title: t('pages.team.dataScope', '数据权限'),
      dataIndex: 'funcPerms',
      width: 240,
      ellipsis: true,
      render: (v: any) => (Array.isArray(v) && v.length ? v.map((p: string) => permLabel(p)).join('、') : '—'),
    },
    {
      title: t('pages.team.funcPerms', '功能权限'),
      dataIndex: 'funcPerms',
      width: 110,
      render: (v: any) => (Array.isArray(v) && v.length ? `${v.length} 项` : '—'),
    },
    { title: t('pages.team.colStaffStatus', '员工状态'), dataIndex: 'accountStatus', width: 100, render: (v: any) => statusPill(v) },
    {
      title: t('member.grant.column', '授权状态'),
      dataIndex: 'grantState',
      width: 100,
      render: (_: any, r: any) => grantStatePill(r),
    },
    {
      title: t('pages.col.action', '操作'),
      key: 'op',
      width: 150,
      render: (_: any, r: any) => (
        <div style={{ display: 'flex', gap: 12 }}>
          {/* 查看与编辑共用同一个表单抽屉（view 只读 / edit 可写）；授权通过表单内滑块办理 */}
          <span onClick={() => setViewRec(r)} style={{ color: T.ink2, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}>
            {t('pages.action.view', '查看')}
          </span>
          {writable && (
            <>
              <span onClick={() => setEditRec(r)} style={{ color: T.accent, cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}>
                {t('pages.action.edit', '编辑')}
              </span>
              <span
                onClick={() =>
                  Modal.confirm({
                    title: t('pages.team.confirmRemove', { name: r.name, defaultValue: '确认移除该员工{{name}}吗？' }),
                    content: `${r.memberNo ?? ''}`,
                    okText: t('pages.action.delete', '删除'),
                    okType: 'danger',
                    cancelText: t('pages.action.cancel', '取消'),
                    onOk: async () => {
                      try {
                        await dataProvider.custom!({ url: `${resource}/${r.id}`, method: 'delete' });
                        // 🔴 先刷新列表再提示成功：后端为软失效（EXITED），列表默认排除该态，
                        //    await reload() 确保「确认删除 → 记录从列表消失」同步可见。
                        await reload();
                        message.success(t('pages.team.removed', '成员已移除'));
                      } catch (e: any) {
                        message.error(friendlyError(e, 'pages.msg.removeFailed', '移除失败，请稍后重试'));
                      }
                    },
                  })
                }
                style={{ color: '#c0392b', cursor: 'pointer', fontSize: 13, whiteSpace: 'nowrap' }}
              >
                {t('pages.action.delete', '删除')}
              </span>
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <>
      // 2026-09-23 拆分：本页定位为组织内「员工角色」；「团队管理」（加入申请队列）
      // 已独立为 /sp/team、/agent/team。总台层仍沿用既有「角色与权限」标题。
      <PageHead title={t(`menu.${layer === 'provider' ? 'sp' : layer}.roles`, '员工管理')} sub="组织成员账号与授权治理 · 权限位阶由权限组配置（系统权威来源）驱动" chip={CHIP[layer]} />

      {/* 只读说明条（原型 .notice，青底） */}
      <div
        style={{
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
          padding: '11px 14px',
          borderRadius: T.rMd,
          background: T.accent2Soft,
          color: T.accent2,
          fontSize: 13,
        }}
      >
        <span>{t('pages.sec.builtinRoleReadonly')}：{t('pages.note.roleFromRBAC')}</span>
      </div>

      {/* 员工列表（三层统一收口到本页；按当前分层隔离，仅显示本层记录）—— v1 调整：置于权限图谱之上 */}
      <Panel
        title={t('pages.team.employeeList', '员工列表')}
        hint={
          <>
            {t('pages.note.layerScoped', '仅显示当前分层')} · {t('pages.note.memberCount', '共')}{' '}
            <b style={{ color: T.accent }}>{rows.length}</b> {t('pages.note.memberUnit', '名')}
            {!writable && (
              <span style={{ color: T.ink3 }}> · {t('pages.team.readonlyHint', '只读（需团队管理权限）')}</span>
            )}
          </>
        }
      >
        {writable && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
            <Button type="primary" onClick={() => setCreateOpen(true)}>
              {t('pages.team.create', '＋ 新建员工')}
            </Button>
          </div>
        )}
        <DataTable<any>
          rowKey="id"
          dataSource={rows}
          loading={loading}
          scroll={{ x: 960 }}
          columns={empColumns}
        />
      </Panel>

      <Panel
        title={t('pages.permGraph.title', '权限图谱')}
        hint={
          <>
            {t('pages.note.layerScoped', '仅显示当前分层')} · {t('pages.note.roleIsolated', '数据隔离由后端强制')} ·{' '}
            {t('pages.permGraph.hint', '点击权限点可预填到新建成员')}
          </>
        }
      >
        <PermGraph
          layer={layer}
          org={org}
          onCreateWithPerms={(perms) => {
            setCreatePrefill(perms);
            setCreateOpen(true);
          }}
        />
      </Panel>

      <>
        <StaffFormDrawer
          open={createOpen}
          mode="create"
          org={org}
          resource={resource}
          withServiceType={withServiceType}
          prefillPerms={createPrefill}
          onClose={() => {
            setCreateOpen(false);
            setCreatePrefill(null);
          }}
          onSaved={reload}
        />
        <StaffFormDrawer
          open={!!editRec}
          mode="edit"
          org={org}
          resource={resource}
          record={editRec}
          withServiceType={withServiceType}
          onClose={() => setEditRec(null)}
          onSaved={reload}
        />
        {/* 查看态：与编辑共用同一表单抽屉，仅 mode=view 只读（标题「查看员工权限设置」） */}
        <StaffFormDrawer
          open={!!viewRec}
          mode="view"
          org={org}
          resource={resource}
          record={viewRec}
          withServiceType={withServiceType}
          onClose={() => setViewRec(null)}
          onSaved={reload}
        />
      </>
    </>
  );
};

export default RolesPage;
