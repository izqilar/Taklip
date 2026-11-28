/**
 * 菜单权限树（权限配置树形化 · P1）。
 *
 * 外观：模块分组 → 菜单项 → 权限原子键（三级）；父子联动、全选/清空、搜索、折叠。
 * 语义：叶子 value 即 funcPerms 键；红线项灰显不可勾选；存量未知权限单列可清理。
 * 边界：本组件只产出 funcPerms 字符串数组，不参与授权裁决（server authorization-policy 仍是唯一闸门）。
 *
 * D4：permGroups 的「域」只作为叶子旁的文字标识，不是勾选层级，避免与 funcPerms 一对多。
 * D5：仅 admin 三视角使用，web 用户端不暴露。
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Tree, Input, Button, Space, Tag, Empty, Tooltip } from 'antd';
import type { TreeDataNode } from 'antd';
import type { OrgType } from '@h5design/core';
import { GROUP_LABEL, type MenuGroupKey } from '../../config/resources';
import { T } from '../../config/theme';
import { t } from '../../i18n/t';
import { permLabel } from '../../i18n/permLabel';
import { PERM_DOMAINS } from '../../config/permGroups';
import {
  buildPermTree,
  filterPermTree,
  normalizeChecked,
  toggleAll,
  type PermTreeNodeSpec,
} from './menuPermTreeLogic';

const DOMAIN_OF: Record<string, string> = Object.fromEntries(
  PERM_DOMAINS.flatMap((d) => d.points.map((p) => [p.key, d.label] as const)),
);

export interface MenuPermTreeProps {
  org: OrgType;
  /** 受控值：funcPerms 权限键数组 */
  value?: string[];
  onChange?: (keys: string[]) => void;
  /** 只读详情态 */
  disabled?: boolean;
  height?: number;
  showToolbar?: boolean;
}

export function MenuPermTree({
  org,
  value = [],
  onChange,
  disabled,
  height = 360,
  showToolbar = true,
}: MenuPermTreeProps) {
  const [query, setQuery] = useState('');
  const model = useMemo(() => buildPermTree(org, value), [org, value]);
  const nodes = useMemo(() => filterPermTree(model.nodes, query), [model.nodes, query]);
  const selected = useMemo(() => new Set(value), [value]);
  const allChecked = model.selectable.length > 0 && model.selectable.every((k) => selected.has(k));
  const selectedReal = model.selectable.filter((k) => selected.has(k)).length;

  const titleOf = (n: PermTreeNodeSpec): ReactNode => {
    if (n.kind === 'group') {
      const fallback = n.groupKey === '__hub__' ? '快捷入口' : GROUP_LABEL[n.groupKey as MenuGroupKey] ?? n.fallback;
      return <span style={{ fontWeight: 600 }}>{t(n.labelKey, fallback)}</span>;
    }
    if (n.kind === 'virtual' || n.kind === 'legacy') {
      return <span style={{ fontWeight: 600, color: T.accent2 }}>{t(n.labelKey, n.fallback)}</span>;
    }
    if (n.kind === 'menu') {
      // 菜单 name 多为 kebab-case（agent/wallet-own），部分旧 i18n 键用 camelCase（walletOwn）：
      // 先查点分 kebab 键，未命中再查 camel 键，最后回退生成声明中的中文展示名。
      const camelKey = n.labelKey.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      return <span>{t(n.labelKey, t(camelKey, n.fallback))}</span>;
    }
    const key = n.permKey ?? '';
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span>{permLabel(key)}</span>
        {n.forbidden ? (
          <Tooltip title={t('pages.permTree.redlineHint', '红线权限仅岗位所有者持有，不可转授')}>
            <Tag bordered={false} color="error" style={{ margin: 0, fontSize: 10, lineHeight: '16px' }}>
              {t('pages.permTree.redline', '红线')}
            </Tag>
          </Tooltip>
        ) : DOMAIN_OF[key] ? (
          <span style={{ color: T.ink3, fontSize: 11 }}>{DOMAIN_OF[key]}</span>
        ) : null}
      </span>
    );
  };

  const toTreeData = (list: PermTreeNodeSpec[]): TreeDataNode[] =>
    list.map((n) => ({
      key: n.key,
      title: titleOf(n),
      disabled: disabled || !!n.forbidden,
      selectable: false,
      isLeaf: n.kind === 'perm',
      children: n.children?.length ? toTreeData(n.children) : undefined,
    }));

  const handleCheck = (checked: unknown) => {
    if (disabled) return;
    const raw = Array.isArray(checked)
      ? checked
      : (checked as { checked?: unknown[] } | null)?.checked ?? [];
    onChange?.(normalizeChecked(raw.map(String), org, value));
  };

  return (
    <div style={{ border: `1px solid ${T.border}`, borderRadius: 8, padding: 10 }}>
      {showToolbar && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <Input.Search
            allowClear
            size="small"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('pages.permTree.search', '搜索模块 / 菜单 / 权限')}
            style={{ width: 220 }}
          />
          <Button size="small" disabled={disabled || allChecked} onClick={() => onChange?.(toggleAll(org, value, true))}>
            {t('pages.permTree.selectAll', '全选')}
          </Button>
          <Button size="small" disabled={disabled || selectedReal === 0} onClick={() => onChange?.(toggleAll(org, value, false))}>
            {t('pages.permTree.clearAll', '全不选')}
          </Button>
          <span style={{ marginLeft: 'auto', color: T.ink3, fontSize: 12 }}>
            {t('pages.permTree.selected', '已选')} <b style={{ color: T.accent }}>{selectedReal}</b> / {model.selectable.length}
          </span>
        </div>
      )}
      {nodes.length ? (
        <Tree
          checkable
          blockNode
          selectable={false}
          defaultExpandAll
          disabled={disabled}
          checkedKeys={value}
          onCheck={handleCheck}
          treeData={toTreeData(nodes)}
          height={height}
        />
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={t('pages.permTree.noMatch', '无匹配模块或权限')}
          style={{ padding: '28px 0' }}
        />
      )}
      <div style={{ fontSize: 11, color: T.ink3, marginTop: 6 }}>
        {t('pages.permTree.hint', '权限按菜单模块分组；红线项灰显不可勾选，最终以服务端授权闸门为准。')}
      </div>
    </div>
  );
}

export default MenuPermTree;
