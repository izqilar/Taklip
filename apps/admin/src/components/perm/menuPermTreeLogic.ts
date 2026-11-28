/**
 * 菜单权限树 · 纯逻辑层（无 React / i18n 依赖，便于单测与脚本守门）。
 *
 * 职责：
 *  1. 把生成的菜单声明映射（menuPermDeclarations.ts）展开为三级树节点规格：
 *     模块分组（MenuGroupKey）→ 菜单项 → 权限原子键；
 *  2. 红线项保留可见但标记 forbidden（UI 灰显，服务端仍为最终闸门）；
 *  3. 存量未知 funcPerms 归入「未映射权限」分组，保证旧数据不丢失、可清理；
 *  4. 勾选结果按 key Set 去重（方案规则 5：树中可多对多重复呈现）。
 *
 * 🔴 本文件不参与授权裁决；不引入新权限键空间；不改动 funcPerms 提交结构。
 */
import type { OrgType } from '@h5design/core';
import { STAFF_FORBIDDEN_PERMS, staffPermPool } from '../../config/staffRoles';
import { menuPermDeclarationOf } from '../../config/menuPermDeclarations';

export type PermNodeKind = 'group' | 'menu' | 'perm' | 'virtual' | 'legacy';

export interface PermTreeNodeSpec {
  /** antd Tree key；分组/菜单节点带前缀，叶子 key 即权限原子键 */
  key: string;
  kind: PermNodeKind;
  /** i18n key（group.* / menu.* / pages.team.perm.* 由组件按 kind 解析） */
  labelKey: string;
  /** i18n 缺失时的中文/原值回退 */
  fallback: string;
  permKey?: string;
  forbidden?: boolean;
  groupKey?: string;
  resource?: string;
  children?: PermTreeNodeSpec[];
}

export interface PermTreeModel {
  nodes: PermTreeNodeSpec[];
  /** 可勾选叶子（ staffPermPool 内且非红线） */
  selectable: string[];
  /** 红线叶子（可见、不可勾选） */
  forbidden: string[];
  /** 存量未知键（不在当前声明/池内，单独分组展示以便清理） */
  legacy: string[];
  leafCount: number;
  selectedCount: number;
}

const GROUP_PREFIX = 'g:';
const MENU_PREFIX = 'm:';

/** 按层取可见键集合：可分配池 + 红线项（红线保留可见以灰显） */
export function visiblePermKeys(org: OrgType): { pool: Set<string>; forbidden: Set<string>; visible: Set<string> } {
  const pool = new Set(staffPermPool(org));
  const forbidden = new Set(STAFF_FORBIDDEN_PERMS[org] ?? []);
  return { pool, forbidden, visible: new Set<string>([...pool, ...forbidden]) };
}

/** 由声明映射构建树模型；value 中的存量未知键追加「未映射权限」分组 */
export function buildPermTree(org: OrgType, value: string[] = []): PermTreeModel {
  const { pool, forbidden, visible } = visiblePermKeys(org);
  const decl = menuPermDeclarationOf(org);
  const selected = new Set(value);
  const nodes: PermTreeNodeSpec[] = [];
  const selectable = new Set<string>();
  const declared = new Set<string>();
  // 🔴 叶子 key 即权限键；antd Tree 传 height 时启用虚拟滚动（rc-virtual-list），
  //    key 必须全局唯一，否则滚动时按 key 复用节点会整屏错乱成同一行；同理，
  //    重复 key 也会让勾选只移除一个同名键、其余同名叶子仍在 checkedKeys 中而"点不掉"。
  //    声明映射允许多对多（同一权限挂多个菜单），这里按视角首次出现处挂载一次即可，
  //    权限语义与 funcPerms 提交结构完全不变（同一权限键本来只写一次）。
  const mounted = new Set<string>();

  const leaf = (key: string): PermTreeNodeSpec => ({
    key,
    kind: 'perm',
    labelKey: key,
    fallback: key,
    permKey: key,
    forbidden: forbidden.has(key),
  });

  if (decl) {
    for (const g of decl.groups) {
      const menus: PermTreeNodeSpec[] = [];
      for (const m of g.menus) {
        const perms: PermTreeNodeSpec[] = [];
        for (const key of m.perms) {
          if (!visible.has(key)) continue; // fail-closed：池外键不进树
          if (mounted.has(key)) continue; // 跨菜单多对多：只挂首次出现处，保证叶子 key 全局唯一
          mounted.add(key);
          perms.push(leaf(key));
          declared.add(key);
          if (!forbidden.has(key)) selectable.add(key);
        }
        if (!perms.length) continue;
        menus.push({
          key: `${MENU_PREFIX}${m.resource}`,
          kind: 'menu',
          labelKey: `menu.${m.resource.replace(/\//g, '.')}`,
          fallback: m.label,
          groupKey: g.groupKey,
          resource: m.resource,
          children: perms,
        });
      }
      if (!menus.length) continue;
      nodes.push({
        key: `${GROUP_PREFIX}${g.groupKey}`,
        kind: 'group',
        labelKey: `group.${g.groupKey}`,
        fallback: g.groupKey === '__hub__' ? '快捷入口' : g.groupKey,
        groupKey: g.groupKey,
        children: menus,
      });
    }
    // D1：无界面权限虚拟分组（池内但未挂任何菜单）；同样规避与已挂载键重复
    const virtualPerms = decl.virtualGroup.filter((k) => visible.has(k) && !mounted.has(k));
    if (virtualPerms.length) {
      for (const key of virtualPerms) {
        mounted.add(key);
        declared.add(key);
        if (!forbidden.has(key)) selectable.add(key);
      }
      nodes.push({
        key: `${GROUP_PREFIX}__virtual__`,
        kind: 'virtual',
        labelKey: 'pages.permTree.virtualGroup',
        fallback: '系统能力 / 无界面权限',
        children: virtualPerms.map(leaf),
      });
    }
  }

  // 向后兼容：存量 funcPerms 中不在树内的键单独展示（允许取消，不允许新增）
  const legacy = Array.from(new Set(value.filter((k) => !declared.has(k))));
  if (legacy.length) {
    nodes.push({
      key: `${GROUP_PREFIX}__legacy__`,
      kind: 'legacy',
      labelKey: 'pages.permTree.legacyGroup',
      fallback: '未映射权限（存量）',
      children: legacy.map((key) => ({
        ...leaf(key),
        forbidden: false, // 存量项可取消，便于清理脏数据
      })),
    });
  }

  return {
    nodes,
    selectable: Array.from(selectable),
    forbidden: Array.from(forbidden),
    legacy,
    leafCount: declared.size + legacy.length,
    selectedCount: Array.from(selected).filter((k) => visible.has(k) || legacy.includes(k)).length,
  };
}

/**
 * 规范化 antd Tree 的 onCheck 结果：
 *  - 丢弃分组/菜单的伪 key（父子联动由 Tree 在叶子层完成）；
 *  - 丢弃既不在池、也不在原存量中的未知新键（fail-closed）；
 *  - 按 key Set 去重；保留存量未知键以便用户主动清理。
 */
export function normalizeChecked(checked: readonly string[], org: OrgType, prevValue: string[] = []): string[] {
  const { pool, forbidden } = visiblePermKeys(org);
  const legacy = new Set(prevValue.filter((k) => !pool.has(k) && !forbidden.has(k)));
  const out = new Set<string>();
  for (const k of checked) {
    if (k.startsWith(GROUP_PREFIX) || k.startsWith(MENU_PREFIX)) continue;
    if (pool.has(k) || forbidden.has(k) || legacy.has(k)) out.add(k);
  }
  return Array.from(out);
}

/** 按关键字过滤树：父节点在其子节点命中时保留；空查询返回原树 */
export function filterPermTree(nodes: PermTreeNodeSpec[], query: string): PermTreeNodeSpec[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const walk = (list: PermTreeNodeSpec[]): PermTreeNodeSpec[] =>
    list.reduce<PermTreeNodeSpec[]>((acc, n) => {
      const children = n.children ? walk(n.children) : [];
      const hit = [n.labelKey, n.fallback, n.resource ?? '', n.permKey ?? '']
        .some((s) => String(s).toLowerCase().includes(q));
      if (hit || children.length) acc.push(children.length ? { ...n, children } : n);
      return acc;
    }, []);
  return walk(nodes);
}

/** 全选/清空：只影响可勾选叶子，保留红线与存量未知键 */
export function toggleAll(org: OrgType, value: string[], checked: boolean): string[] {
  const { selectable } = buildPermTree(org, value);
  const set = new Set(value);
  if (checked) selectable.forEach((k) => set.add(k));
  else selectable.forEach((k) => set.delete(k));
  return normalizeChecked(Array.from(set), org, value);
}
