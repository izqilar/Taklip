/**
 * 部门树 · 可折叠层次结构独立模块（一次设计，多处调用）
 *
 * 调用方：
 *  1) orgGovernance.tsx::OrgDeptsPage 部门树列表（扁平化 + 自绘 chevron 折叠）
 *  2) orgGovernance.tsx::OrgDeptsPage 上级部门下拉（TreeSelect treeData + switcherIcon）
 *
 * 🔴 结构与交互严格对齐参考图：chevron（展开 ∨ / 折叠 ＞）+ 缩进层级；
 *    叶子无箭头；虚拟根红色加粗、不显示「（平台根）」后缀。
 * 单一真源：树构建 / 展开扁平化 / chevron / 标题 / 日期格式一律走本模块，禁止在页面另起一套。
 * 🔴 不用 antd Table 原生树形：其 expandIcon 回传 record 恒为根节点、expandable 为空数组（truthy），
 *    受控 expandedRowKeys 折叠失效；改为自管控扁平化，稳定可断言。
 */
import React from 'react';
import { Switch } from 'antd';
import { T } from '../../config/theme';

export interface DeptTreeNode {
  key: string;
  id: string;
  name: string;
  title: string; // TreeSelect 标题
  label: string; // TreeSelect 显示文本（避免回退展示 value/key）
  value: string; // TreeSelect 值
  isRoot?: boolean;
  isLeaf?: boolean;
  children?: DeptTreeNode[];
  [k: string]: any; // 原始部门字段（负责人/电话/状态/创建时间等）
}

/** 细 chevron 箭头：展开朝下 ∨、折叠朝右 ＞；叶子留白占位（服务商视角可显示小方块，对齐附件截图）。 */
export function DeptTreeChevron({ expanded, leaf = false, leafSquare = false, style }: {
  expanded: boolean; leaf?: boolean; leafSquare?: boolean; style?: React.CSSProperties;
}) {
  if (leaf) return (
    <span aria-hidden style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 14, height: 14, ...style }}>
      {leafSquare ? <span style={{ width: 4, height: 4, background: T.ink3, display: 'inline-block' }} /> : null}
    </span>
  );
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0, ...style }}>
      <path
        d={expanded ? 'M2.5 5 L7 9.5 L11.5 5' : 'M5 2.5 L9.5 7 L5 11.5'}
        fill="none"
        stroke={T.ink3}
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 树节点名称：虚拟根红色加粗、无「（平台根）」后缀；普通节点常规色。 */
export function DeptTreeTitle({ node }: { node: DeptTreeNode }) {
  return <span style={node.isRoot ? { fontWeight: 700, color: T.accent } : undefined}>{node.name}</span>;
}

/**
 * 构建可折叠部门树（扁平 rows → 虚拟根 + children 树）。
 *  - 同级按 orderNum→name 排序；
 *  - excludeId（编辑上级部门时）：剔除自身及所有子孙，防成环；
 *  - 孤儿兜底：parentId 指向不存在部门的节点挂到虚拟根下，避免丢失。
 * 返回值同时兼容列表扁平化与 TreeSelect（title/value/children）。
 */
export function buildCollapsibleDeptTree(
  rows: any[],
  opts: { rootId: string; rootName: string; excludeId?: string | null },
): DeptTreeNode[] {
  const { rootId, rootName, excludeId } = opts;
  const visible = excludeId
    ? rows.filter((r) => r.id !== excludeId && !(r.ancestors || '').split(',').includes(excludeId))
    : rows;

  const byParent = new Map<string, any[]>();
  for (const r of visible) {
    const key = r.parentId ?? rootId;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push(r);
  }
  for (const sibs of byParent.values()) {
    sibs.sort((a, b) => (a.orderNum ?? 0) - (b.orderNum ?? 0) || String(a.name).localeCompare(String(b.name)));
  }

  const toNode = (r: any): DeptTreeNode => {
    const children = (byParent.get(r.id) ?? []).map(toNode);
    return {
      ...r,
      key: r.id,
      id: r.id,
      name: r.name,
      title: r.name,
      label: r.name, // TreeSelect 显示文本（避免回退展示 value/key）
      value: r.id,
      isRoot: false,
      isLeaf: children.length === 0, // 🔴 显式 leaf 标记，供 TreeSelect switcherIcon 区分 chevron / 占位
      children,
    };
  };

  const rootChildren = (byParent.get(rootId) ?? []).map(toNode);
  const seen = new Set<string>();
  const walk = (nodes: DeptTreeNode[]) => {
    for (const n of nodes) { seen.add(n.id); walk(n.children ?? []); }
  };
  walk(rootChildren);
  for (const r of visible) if (!seen.has(r.id)) rootChildren.push(toNode(r));

  return [{
    key: rootId, id: rootId, name: rootName, title: rootName, label: rootName, value: rootId,
    isRoot: true, isLeaf: rootChildren.length === 0,
    ancestors: '', orderNum: 0, status: 'ACTIVE', children: rootChildren,
  }];
}

/**
 * 按展开态把树扁平化为可视行（自管控折叠，替代 antd Table 原生树形）。
 * @param expandedKeys 展开的节点 key 集合；不在其中的节点，其 children 不进入可视行。
 */
export function flattenDeptTree(roots: DeptTreeNode[], expandedKeys: string[]): Array<DeptTreeNode & { _depth: number }> {
  const out: Array<DeptTreeNode & { _depth: number }> = [];
  const expanded = new Set(expandedKeys);
  const walk = (node: DeptTreeNode, depth: number) => {
    // 🔴 剥离 children：否则 antd Table 检测到行带 children 会渲染原生「+」展开图标（参考图只有 chevron）。
    //    leaf 判断改由节点显式 isLeaf 承担（DeptNameCell 使用）。
    const { children: _children, ...flat } = node;
    out.push({ ...flat, _depth: depth });
    if (expanded.has(node.key)) for (const c of node.children ?? []) walk(c, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}

/** 收集树中所有节点 key（含虚拟根），用于默认展开全部。 */
export function collectDeptKeys(node: DeptTreeNode): string[] {
  const out: string[] = [node.key];
  for (const c of node.children ?? []) out.push(...collectDeptKeys(c));
  return out;
}

/** 部门树列表第一列「部门名称」渲染：缩进 + chevron（可点折叠）+ 名称。 */
export function DeptNameCell({ node, expanded, onToggle, leafSquare = false }: {
  node: DeptTreeNode & { _depth: number }; expanded: boolean; onToggle: (key: string) => void; leafSquare?: boolean;
}) {
  const isLeaf = node.isLeaf === true; // 扁平化已剥离 children，改用树构建时标记的 isLeaf
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', paddingLeft: node._depth * 20 }}>
      <span
        onClick={(e) => { e.stopPropagation(); if (!isLeaf) onToggle(node.key); }}
        style={{ display: 'inline-flex', alignItems: 'center', marginRight: 4, cursor: isLeaf ? 'default' : 'pointer' }}
        className="dept-tree-chevron"
        aria-label={isLeaf ? undefined : (expanded ? '折叠部门' : '展开部门')}
      >
        <DeptTreeChevron expanded={expanded} leaf={isLeaf} leafSquare={leafSquare} />
      </span>
      <DeptTreeTitle node={node} />
    </span>
  );
}

/** antd TreeSelect/Tree 的 switcherIcon（chevron，对齐参考图）；叶子无箭头。
 *  🔴 antd TreeSelect 传入 props 的 isLeaf 来自节点显式 isLeaf（已在树节点标记）；
 *     不能只看 props.children（TreeSelect 下它是 React 节点，恒 truthy 会误判为非叶）。 */
export function deptSwitcherIcon(props: any) {
  const expanded = !!props?.expanded;
  const leaf = props?.isLeaf === true
    || (props?.isLeaf === undefined && !props?.children?.length);
  return <DeptTreeChevron expanded={expanded} leaf={leaf} />;
}

/** 创建时间格式化：YYYY-MM-DD HH:mm（本地时间，稳定可断言）。虚拟根/空值显示 '—'。 */
export function formatDeptDate(v: any): string {
  if (!v) return '—';
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

/**
 * v2.1 展开策略单一真源（组织内部门树 / 全平台部门树共用）：
 *  - expandAll=true  → 全量节点 key（所有层级展开）；
 *  - expandAll=false → 仅一级根节点 key（根保持展开，显示二级；二级以下全折叠）。
 * 🔴 手动点 chevron 只改 expandedKeys，不改 expandAll；再次拨动开关会重新套用本策略（状态可预测）。
 */
export function expandKeysForTree(roots: DeptTreeNode[], expandAll: boolean): string[] {
  if (!roots?.length) return [];
  if (expandAll) return roots.flatMap((r) => collectDeptKeys(r));
  return roots.map((r) => r.key);
}

/** 「部门名称」列头的展开/折叠滑块（样式与状态列 Switch 一致：左「折叠」右「展开」）。 */
export function DeptExpandSwitch({ expandAll, onChange }: { expandAll: boolean; onChange: (v: boolean) => void }) {
  return (
    <Switch size="small" checked={expandAll} onChange={onChange}
      checkedChildren="展开" unCheckedChildren="折叠" aria-label="部门树展开折叠" />
  );
}

/**
 * 「部门名称」列单一真源：列头内嵌展开/折叠滑块 + 单元格自定义 chevron。
 * 组织内部门树与全平台部门树必须共用本工厂，避免两处开关口径漂移。
 */
export function deptNameColumn(params: {
  expandedKeys: string[];
  expandAll: boolean;
  onExpandAllChange: (v: boolean) => void;
  onToggle: (key: string) => void;
  width?: number;
  /** 服务商视角叶子节点用小方块标记（默认不显示，保持其它视角旧视觉） */
  leafSquare?: boolean;
}) {
  const { expandedKeys, expandAll, onExpandAllChange, onToggle, width = 260, leafSquare = false } = params;
  return {
    title: (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
        部门名称
        <DeptExpandSwitch expandAll={expandAll} onChange={onExpandAllChange} />
      </span>
    ),
    dataIndex: 'name',
    width,
    render: (_: string, r: any) => (
      <DeptNameCell node={r} expanded={expandedKeys.includes(r.key)} onToggle={onToggle} leafSquare={leafSquare} />
    ),
  };
}
