/**
 * 全平台部门树 · 平台级抽象组件（v2.2）
 *
 * 层级契约（v2.5 固定层级，仅全平台视角）：
 *   一级：平台名「庆柬云」（虚拟根，不落库）
 *   二级：省全名（如「新疆维吾尔自治区」）；未绑定省份 / 未认领记录归入「其他」
 *   三级：自治州名 / 地区名（如「喀什地区」「昌吉回族自治州」）；地级市则直接为「城市名·代理商名」（如「乌鲁木齐市·代理商名」）
 *   四级：州/地区下的「城市名·代理商名」（地区级代理商取其下首个城市，如「喀什市·代理商名」）
 *   五级：「辖区名·服务商名」（如「天山区·服务商名」「喀什·服务商名」）+ 代理商自身部门
 *  🔴 节点字段（leader/phone/status/createdAt/searchText/kind）与交互（chevron / 列头开关 / 关键词过滤）全部沿用。
 *
 * 🔴 性能：只打 1 个批量端点 `org-governance/platform-tree`（后端 4 条并行 SQL），
 *    替代原 1+N 个 HTTP 请求；in-flight Promise 去重，StrictMode 双挂载不会重复取数。
 * 🔴 展开策略复用 CollapsibleDeptTree：expandAll=true 全展开；false 仅一级根展开、显示二级；
 *    手点 chevron 记入 manualKeys，拨开关/切视角/搜索即回到策略态（可预测）。
 * 🔴 只读总览：不提供新建/编辑/删除入口；关键词检索只过滤展示，不改动任何数据。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { message } from 'antd';
import { dataProvider } from '../../providers/dataProvider';
import { T } from '../../config/theme';
import { DataTable } from '../ui/DataTable';
import {
  buildCollapsibleDeptTree, deptNameColumn, expandKeysForTree, flattenDeptTree, formatDeptDate,
  type DeptTreeNode,
} from './CollapsibleDeptTree';

export const PLATFORM_ROOT_ID = '__platform_root__';
export const PLATFORM_ROOT_NAME = '庆柬云';
export const PLATFORM_TREE_PATH = 'org-governance/platform-tree';

const KIND_LABEL: Record<string, string> = {
  platform: '平台', province: '省份', prefecture: '州 / 地区', agent: '代理商', provider: '辖区服务商', dept: '部门', other: '其他',
};

export interface PlatformTreePayload {
  agents: any[];
  providers: any[];
  depts: any[];
  regions: any[];
}

/** in-flight 去重：React StrictMode 双 effect 只触发一次真实请求。 */
let platformTreeInflight: Promise<PlatformTreePayload> | null = null;
/** 🔴 v2.3：丢弃缓存，下一次 fetchPlatformTree 必定发真实请求（搜索框清空即时刷新用） */
export function invalidatePlatformTree(): void { platformTreeInflight = null; }
export function fetchPlatformTree(): Promise<PlatformTreePayload> {
  if (!platformTreeInflight) {
    platformTreeInflight = dataProvider.custom!({ url: PLATFORM_TREE_PATH, method: 'get' })
      .then((r: any) => {
        const d = r?.data ?? {};
        return {
          agents: Array.isArray(d.agents) ? d.agents : [],
          providers: Array.isArray(d.providers) ? d.providers : [],
          depts: Array.isArray(d.depts) ? d.depts : [],
          regions: Array.isArray(d.regions) ? d.regions : [],
        };
      })
      .catch((e: any) => { platformTreeInflight = null; throw e; });
  }
  return platformTreeInflight;
}

/** 辖区名简化：喀什市 → 喀什（末级辖区名去「市」后缀；天山区/疏附县等原样保留） */
export function simplifyCityName(name: string): string {
  return String(name ?? '').replace(/市$/, '');
}

/** 🔴 v2.5：「其他」分组名——未绑定省份 / 未认领记录统一归入（二级，与省平级） */
export const OTHER_GROUP_NAME = '其他';
export const OTHER_GROUP_ID = '__platform_other__';

export interface RegionIndex {
  byCode: Map<string, any>;
  childrenByParentCode: Map<string, any[]>;
}
export function buildRegionIndex(regions: any[]): RegionIndex {
  const byCode = new Map<string, any>();
  const childrenByParentCode = new Map<string, any[]>();
  for (const r of regions ?? []) {
    if (!r?.code) continue;
    byCode.set(r.code, r);
    const parts = String(r.regionPath ?? r.code).split('/').filter(Boolean);
    const parentCode = parts.length > 1 ? parts[parts.length - 2] : null;
    if (parentCode) {
      const bucket = childrenByParentCode.get(parentCode) ?? [];
      bucket.push(r);
      childrenByParentCode.set(parentCode, bucket);
    }
  }
  return { byCode, childrenByParentCode };
}

export interface LocationParts {
  /** 二级：省全名（新疆维吾尔自治区，不去后缀） */
  province: string;
  provinceCode: string;
  /** 三级：自治州 / 地区 / 地级市全名 */
  prefecture: string;
  prefectureCode: string;
  /** 地级市（名称以「市」结尾）：三级直接挂「城市名·代理商名」 */
  isCityPrefecture: boolean;
  /** 四级代理商名的城市段：绑定市/县直接取；地区级取辖下首个城市（code 升序） */
  city: string;
}

/**
 * 🔴 v2.5：区域链解析（regionPath = 省/州地区/市县[/辖区]）。
 *  省名按全名展示；自治州/地区保留原名作为三级组节点；地级市本身作为三级代理节点；
 *  地区级代理商取其下首个城市（如 喀什地区 → 喀什市）拼「城市名·代理商名」。未绑定返回空串 → 归入「其他」。
 */
export function resolveLocation(regionPath: string | null | undefined, idx: RegionIndex): LocationParts {
  const codes = String(regionPath ?? '').split('/').filter(Boolean);
  const provinceCode = codes[0] ?? '';
  const prefectureCode = codes[1] ?? '';
  const province = String(idx.byCode.get(provinceCode)?.name ?? '');
  const prefecture = String(idx.byCode.get(prefectureCode)?.name ?? '');
  const isCityPrefecture = /市$/.test(prefecture);
  let city = '';
  if (codes[2]) {
    city = String(idx.byCode.get(codes[2])?.name ?? '');
  } else if (isCityPrefecture) {
    city = prefecture;
  } else if (prefectureCode) {
    const cities = (idx.childrenByParentCode.get(prefectureCode) ?? [])
      .filter((r) => /市$/.test(String(r.name ?? '')))
      .sort((a, b) => String(a.code).localeCompare(String(b.code)));
    city = String(cities[0]?.name ?? prefecture);
  }
  return { province, provinceCode, prefecture, prefectureCode, isCityPrefecture, city };
}

/**
 * 🔴 v2.5：末级辖区名解析（服务商 regionPath 末段）。
 *  天山区 / 沙依巴克区 / 疏附县 原样；喀什市 → 喀什、奎屯市 → 奎屯。仅省级（如 65）或空绑定返回空串。
 */
export function resolveDistrictName(regionPath: string | null | undefined, idx: RegionIndex): string {
  const codes = String(regionPath ?? '').split('/').filter(Boolean);
  if (codes.length < 3) return '';
  return simplifyCityName(String(idx.byCode.get(codes[codes.length - 1])?.name ?? ''));
}

/**
 * 🔴 v2.5 纯函数：一次性端点数据 → 固定层级平台树（仅「全平台」视角使用；组织树不经过本函数）。
 *  庆柬云 → 省全名 → 州/地区名（地级市则直接为「城市名·代理商名」）→ 城市名·代理商名 → 辖区名·服务商名。
 *  未绑定省份 / 未认领记录统一归入二级「其他」。🔴 非全平台视角完全不走本函数。
 */
export function buildPlatformDeptTree(payload: PlatformTreePayload): DeptTreeNode[] {
  const agents = Array.isArray(payload?.agents) ? payload.agents : [];
  const providers = Array.isArray(payload?.providers) ? payload.providers : [];
  const depts = Array.isArray(payload?.depts) ? payload.depts : [];
  const idx = buildRegionIndex(payload?.regions ?? []);

  // 🔴 一个服务商只能归属一个代理商：优先 agentId；否则取匹配辖区中路径最长（最具体）的代理商，
  //    同路径多个代理商时取列表首位；认领失败则落入「其他」。避免重复 rowKey 让 Table 残留旧行。
  const agentIds = new Set(agents.map((a: any) => a.id));
  const providerOwner = new Map<string, string>();
  const claimed = new Set<string>();
  for (const p of providers) {
    if (!p?.id || claimed.has(p.id)) continue;
    let owner = agentIds.has(p.agentId) ? p.agentId : undefined;
    if (!owner) {
      const candidates = agents
        .filter((a: any) => !!a.regionPath && String(p.regionPath ?? '').startsWith(String(a.regionPath)))
        .sort((x: any, y: any) => String(y.regionPath).length - String(x.regionPath).length);
      owner = candidates[0]?.id;
    }
    if (owner) { providerOwner.set(p.id, owner); claimed.add(p.id); }
  }

  const deptsByAgent = new Map<string, any[]>();
  for (const d of depts) {
    const bucket = deptsByAgent.get(d.orgId) ?? [];
    bucket.push(d);
    deptsByAgent.set(d.orgId, bucket);
  }

  /** 分组节点工厂（省 / 州地区 / 其他）：保留 DeptTreeNode 全字段，避免交互层读到 undefined */
  const groupNode = (id: string, name: string, kind: string, children: DeptTreeNode[]): DeptTreeNode => ({
    key: id, id, name, title: name, label: name, value: id,
    kind, isRoot: false, isLeaf: children.length === 0, children,
    leader: null, phone: null, status: null, createdAt: null,
    searchText: [name, ...children.map((c) => c.searchText ?? c.name)].filter(Boolean).join(' '),
  });

  /** 末级服务商节点：「辖区名·服务商名」；无辖区时退化为服务商名（落入「其他」的多为此类） */
  const toProviderNode = (p: any): DeptTreeNode => {
    const pName = p.nickname || p.realName || p.phone || p.id;
    const district = resolveDistrictName(p.regionPath, idx);
    const label = district ? `${district}·${pName}` : pName;
    return {
      key: `provider:${p.id}`, id: p.id, name: label, title: label, label, value: `provider:${p.id}`,
      kind: 'provider', isRoot: false, isLeaf: true, children: [],
      leader: null, phone: p.phone ?? null, status: p.status, createdAt: p.createdAt,
      searchText: [label, p.nickname, p.realName, p.phone, district].filter(Boolean).join(' '),
    };
  };

  /** 代理商节点：「城市名·代理商名」；无城市绑定时仅代理商名（归入「其他」） */
  const toAgentNode = (a: any): DeptTreeNode => {
    const { city } = resolveLocation(a.regionPath, idx);
    const who = a.nickname || a.realName || a.phone || a.id;
    const label = city ? `${city}·${who}` : who;

    // 代理商自身部门保留为末级节点（与服务商同级），沿用原字段与搜索文本，不丢数据
    const deptRoots = buildCollapsibleDeptTree(deptsByAgent.get(a.id) ?? [], {
      rootId: `__agent_root_${a.id}__`, rootName: label,
    });
    const deptChildren: DeptTreeNode[] = (deptRoots[0]?.children ?? []).map((n: any) => ({
      ...n,
      searchText: [n.name, n.leader, n.phone].filter(Boolean).join(' '),
    }));
    const providerChildren: DeptTreeNode[] = providers
      .filter((p) => !!p?.id && providerOwner.get(p.id) === a.id)
      .map(toProviderNode);

    const children = [...providerChildren, ...deptChildren];
    return {
      key: a.id, id: a.id, name: label, title: label, label, value: a.id,
      kind: 'agent', isRoot: false, isLeaf: children.length === 0, children,
      leader: null, phone: a.phone ?? null, status: a.status, createdAt: a.createdAt,
      searchText: [label, a.nickname, a.realName, a.phone, city].filter(Boolean).join(' '),
    };
  };

  /** 🔴 二级按省全名聚合；省内按州/地区（三级组）→ 城市·代理商（四级）分组；地级市代理直接占三级 */
  interface PrefectureBucket { name: string; isCity: boolean; agents: DeptTreeNode[] }
  const byProvince = new Map<string, { code: string; prefectures: Map<string, PrefectureBucket> }>();
  const otherChildren: DeptTreeNode[] = [];
  for (const a of agents) {
    const loc = resolveLocation(a.regionPath, idx);
    const node = toAgentNode(a);
    if (!loc.province || !loc.prefectureCode) { otherChildren.push(node); continue; }
    let provinceBucket = byProvince.get(loc.province);
    if (!provinceBucket) {
      provinceBucket = { code: loc.provinceCode, prefectures: new Map<string, PrefectureBucket>() };
      byProvince.set(loc.province, provinceBucket);
    }
    let pref = provinceBucket.prefectures.get(loc.prefectureCode);
    if (!pref) {
      pref = { name: loc.prefecture, isCity: loc.isCityPrefecture, agents: [] };
      provinceBucket.prefectures.set(loc.prefectureCode, pref);
    }
    pref.agents.push(node);
  }
  // 未认领服务商（agentId 无效且辖区无法匹配到代理商）统一进「其他」
  for (const p of providers) {
    if (p?.id && !providerOwner.get(p.id)) otherChildren.push(toProviderNode(p));
  }

  const level2: DeptTreeNode[] = [];
  for (const [provinceName, provinceBucket] of Array.from(byProvince.entries()).sort((x, y) => x[0].localeCompare(y[0]))) {
    const prefectureNodes: DeptTreeNode[] = [];
    for (const [prefCode, pref] of Array.from(provinceBucket.prefectures.entries()).sort((x, y) => x[0].localeCompare(y[0]))) {
      if (pref.isCity) {
        // 地级市：三级即「城市名·代理商名」，其服务商为四级
        prefectureNodes.push(...pref.agents);
      } else {
        // 自治州 / 地区：三级组节点，四级为「城市名·代理商名」
        prefectureNodes.push(groupNode(`prefecture:${provinceBucket.code}:${prefCode}`, pref.name, 'prefecture', pref.agents));
      }
    }
    level2.push(groupNode(`province:${provinceBucket.code}`, provinceName, 'province', prefectureNodes));
  }
  if (otherChildren.length) level2.push(groupNode(OTHER_GROUP_ID, OTHER_GROUP_NAME, 'other', otherChildren));

  return [{
    key: PLATFORM_ROOT_ID, id: PLATFORM_ROOT_ID,
    name: PLATFORM_ROOT_NAME, title: PLATFORM_ROOT_NAME, label: PLATFORM_ROOT_NAME, value: PLATFORM_ROOT_ID,
    kind: 'platform', isRoot: true, isLeaf: level2.length === 0,
    children: level2, createdAt: null, searchText: PLATFORM_ROOT_NAME,
  }];
}

/**
 * 关键词过滤：代理商名 / 服务商名 / 手机号（含部门负责人与部门电话）。
 * 🔴 命中节点保留其祖先链，父节点自身命中则保留整棵子树，便于查看该代理商/服务商的完整部门信息。
 */
export function filterPlatformTree(roots: DeptTreeNode[], keyword: string): { roots: DeptTreeNode[]; count: number } {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return { roots, count: 0 };
  let count = 0;
  const walk = (n: DeptTreeNode): DeptTreeNode | null => {
    const kids = (n.children ?? []).map(walk).filter(Boolean) as DeptTreeNode[];
    const self = String(n.searchText ?? n.name ?? '').toLowerCase().includes(kw);
    if (self) count++;
    if (self && !kids.length) return { ...n, children: [], isLeaf: true };
    if (!self && !kids.length) return null;
    return { ...n, children: kids, isLeaf: kids.length === 0 };
  };
  const out = roots.map(walk).filter(Boolean) as DeptTreeNode[];
  return { roots: out, count };
}

export interface PlatformDeptTreeProps {
  expandAll: boolean;
  /** null = 完全跟随展开策略；非 null = 用户手动点过箭头后的覆盖态 */
  manualKeys: string[] | null;
  onToggle: (key: string, currentKeys: string[]) => void;
  onExpandAllChange: (v: boolean) => void;
  /** 已应用的检索词（由页面搜索按钮/回车提交） */
  keyword?: string;
  /** 🔴 v2.3：递增即丢弃 in-flight 缓存并重新拉数（搜索框清空触发） */
  reloadToken?: number;
}

export function PlatformDeptTree({ expandAll, manualKeys, onToggle, onExpandAllChange, keyword = '', reloadToken = 0 }: PlatformDeptTreeProps) {
  const [payload, setPayload] = useState<PlatformTreePayload>({ agents: [], providers: [], depts: [], regions: [] });
  const [loading, setLoading] = useState(false);
  const handledToken = useRef(reloadToken);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    // 🔴 ref 防 StrictMode 双挂载重复失效缓存（否则同一次 token 变更会发两次请求）
    if (reloadToken !== handledToken.current) {
      handledToken.current = reloadToken;
      invalidatePlatformTree();
    }
    fetchPlatformTree()
      .then((data) => { if (alive) setPayload(data); })
      .catch((e: any) => { if (alive) message.error(e?.message || '全平台部门树加载失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [reloadToken]);

  const allTreeRows = useMemo(() => buildPlatformDeptTree(payload), [payload]);
  const { roots: treeRows, count } = useMemo(() => filterPlatformTree(allTreeRows, keyword), [allTreeRows, keyword]);
  const expandedKeys = useMemo(
    () => manualKeys ?? expandKeysForTree(treeRows, expandAll),
    [treeRows, expandAll, manualKeys],
  );
  const visibleRows = useMemo(() => flattenDeptTree(treeRows, expandedKeys), [treeRows, expandedKeys]);

  const columns: any[] = [
    deptNameColumn({ expandedKeys, expandAll, onExpandAllChange, onToggle: (key) => onToggle(key, expandedKeys) }),
    { title: '负责人', dataIndex: 'leader', width: 120, render: (v: string) => v || '—' },
    { title: '联系电话', dataIndex: 'phone', width: 140, render: (v: string) => v || '—' },
    { title: '类型', dataIndex: 'kind', width: 110, render: (v: string) => KIND_LABEL[v] ?? '部门' },
    { title: '创建时间', dataIndex: 'createdAt', width: 150, render: (v: any, r: any) => r.isRoot ? '—' : formatDeptDate(v) },
  ];

  return (
    <>
      {keyword.trim() && (
        <div style={{ color: T.ink3, fontSize: 12, marginBottom: 8 }}>
          检索「{keyword.trim()}」：命中 {count} 个节点（已展开匹配分支）
          {count === 0 ? ' · 试试代理商名 / 服务商名 / 手机号' : ''}
        </div>
      )}
      <DataTable<any> rowKey="key" dataSource={visibleRows} loading={loading} scroll={{ x: 900 }} columns={columns} />
    </>
  );
}

export default PlatformDeptTree;
