import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Modal, message } from 'antd';
import { PageHead } from '../components/ui/PageHead';
import { Panel } from '../components/ui/Panel';
import { PreviewCard } from '../components/provider/SettingPage';
import { authHeaders, API_URL, downloadWithAuth } from '../utility';
import { T } from '../config/theme';
import { useSpScope, apiGet, apiPost, apiDelete } from './user/invitationShared';
import { useLayer } from '../providers/layerContext';
import type { SharedCircleView } from './user/socialCircleParts';
import { memberStatusLabel, relationLabel } from './user/socialCircleParts';

/**
 * 服务商端 · 批量请柬（§16.4 触发 B：侧栏「请柬营销」分组）
 *
 * 归属：默认 `ORG`（服务商自营样板）；切到某客户时走 `CLIENT` 并带 `clientId`（决策 D1）。
 * 主路径仍是「客户管理 → 客户详情 → 请柬名单」（触发 A，代客上下文最自然），
 * 本页为辅路径，覆盖自营样板与跨客户总览。
 *
 * 权限边界（§16.6）：仅 SERVICE_PROVIDER 及其员工可见；名单属组织域数据，
 * 与终端用户 SELF 域物理隔离，越权一律 404。
 */

type OwnerType = 'ORG' | 'CLIENT';

interface ListRow {
  id: string;
  name: string;
  ownerType: string;
  clientId: string | null;
  recordCount: number;
  updatedAt: string;
}

interface JobRow {
  id: string;
  projectId: string;
  status: string;
  mode: string;
  progress: number;
  total: number;
  createdAt: string;
}

const STATUS_TEXT: Record<string, string> = {
  PENDING: '排队中',
  RUNNING: '生成中',
  SUCCESS: '已完成',
  FAILED: '失败',
};

const cell: React.CSSProperties = { padding: '8px 12px', borderBottom: `1px solid ${T.border}` };

/**
 * 模板下载（方案①）：服务端返回文件流，需带 Bearer 鉴权头。
 * 原 `window.open` 顶层导航无法携带 Authorization 头 → 401（见诊断）。
 * 改为 fetch + blob 触发下载；鉴权头由 authHeaders 提供。
 * ownerType/clientId 透传作用域，使下载的模板反映对应 org/client 的字段设计。
 */
async function downloadTemplate(format: 'csv' | 'xlsx', ownerType?: string, clientId?: string) {
  let url = `${API_URL}/guest-lists/template?format=${format}`;
  if (ownerType) url += `&ownerType=${encodeURIComponent(ownerType)}`;
  if (clientId) url += `&clientId=${encodeURIComponent(clientId)}`;
  try {
    const res = await fetch(url, { headers: authHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = format === 'xlsx' ? 'guest-template.xlsx' : 'guest-template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  } catch (e) {
    message.error(`模板下载失败：${e instanceof Error ? e.message : '未知错误'}`);
  }
}

/**
 * 批量导入名单控件（复用于「请柬名单」列表页与「客户详情 → 请柬名单」子页）。
 *
 * 入口：文件选择 + 目标名单（导入为新名单 / 追加到既有名单）+ 模式（追加/覆盖）。
 * 校验：服务端返回 `{ created, failed }`；`failed` 为非空数组时提示被跳过的行与原因。
 * 注意：必须用绝对 `API_URL`（admin 的 Vite 不代理 `/api`，相对路径会打到 SPA 回退页）。
 */
function ImportControl({
  rows,
  ownerType,
  clientId,
  onDone,
}: {
  rows: ListRow[];
  ownerType: string;
  clientId?: string;
  onDone: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<'append' | 'overwrite'>('append');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const run = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setMsg('请先选择名单文件（CSV / XLSX / XLS / JSON）');
      return;
    }
    const fd = new FormData();
    fd.append('file', file);
    fd.append('mode', mode);
    fd.append('ownerType', ownerType);
    if (clientId) fd.append('clientId', clientId);
    if (target) {
      fd.append('listId', target);
    } else {
      // 未选目标名单 → 以文件名（去扩展名）作新名单名
      fd.append('name', file.name.replace(/\.[^.]+$/, '') || '导入名单');
    }
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch(`${API_URL}/guest-lists/import`, {
        method: 'POST',
        headers: authHeaders(),
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const skipped = Array.isArray(data?.failed) ? data.failed.length : 0;
      setMsg(
        skipped
          ? `导入成功 ${data.created ?? 0} 条，跳过 ${skipped} 条（${data.failed?.[0]?.reason ?? ''}）`
          : `导入成功 ${data.created ?? 0} 条`,
      );
      onDone();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : '导入失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
      <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls,.json" style={{ fontSize: 12 }} />
      <select
        value={target}
        onChange={(e) => setTarget(e.target.value)}
        style={{ padding: '6px 8px', borderRadius: 6, border: `1px solid ${T.border}` }}
      >
        <option value="">导入为新名单</option>
        {rows.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      <select
        value={mode}
        onChange={(e) => setMode(e.target.value as 'append' | 'overwrite')}
        style={{ padding: '6px 8px', borderRadius: 6, border: `1px solid ${T.border}` }}
      >
        <option value="append">追加</option>
        <option value="overwrite">覆盖</option>
      </select>
      <button
        onClick={run}
        disabled={busy}
        style={{
          padding: '6px 12px',
          borderRadius: 6,
          background: T.accent,
          color: '#fff',
          border: 'none',
          cursor: busy ? 'default' : 'pointer',
        }}
      >
        {busy ? '导入中…' : '导入名单'}
      </button>
      {msg && (
        <span style={{ fontSize: 12, color: msg.includes('成功') ? '#16a34a' : '#c81e42' }}>{msg}</span>
      )}
    </div>
  );
}

/** 共享来的社交圈成员行（「查看」只读弹窗内展示） */
const scTh: React.CSSProperties = {
  textAlign: 'left',
  padding: '6px 10px',
  fontSize: 12,
  fontWeight: 500,
  color: T.ink3,
  background: T.panel2,
  borderBottom: `1px solid ${T.border}`,
};
const scTd: React.CSSProperties = { padding: '6px 10px', fontSize: 12, borderBottom: `1px solid ${T.border}` };

/** 合并表格行：服务商自建/代客名单（list）或用户共享的社交圈名单（shared，只读） */
type MergedRow =
  | { kind: 'list'; key: string; listId: string; name: string; recordCount: number; updatedAt: string }
  | { kind: 'shared'; key: string; sc: SharedCircleView; name: string; recordCount: number; updatedAt: string };

/** 服务商 · 请柬名单（模板下载 / 导入 / 在线编辑入口） */
export function SPInvitationLists() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { subject, scopeQuery, scopeBody } = useSpScope();
  const { view } = useLayer();

  /**
   * 归属单选（2026-10-23 由下拉框改造，对齐设计稿）：
   *  - 自营名单（ORG）：服务商自建样板名单；
   *  - 代客名单（CLIENT）：以客户名义创建的名单（org 级总览）+ 用户共享的社交圈名单，
   *    二者合并进同一张表格（共享名单不再单独分区），名称右侧带红底白字「共享」徽章。
   * 初值从查询串读（编辑器「保存并返回」时带回归属，保持选中态）。
   */
  const [ownerType, setOwnerType] = useState<OwnerType>(() => (searchParams.get('ownerType') === 'CLIENT' ? 'CLIENT' : 'ORG'));

  /**
   * Feature A：用户共享给本服务商的社交圈名单（shareKind=PROVIDER），只读。
   * 数据源：GET /social-circles/shared-with-me?kind=PROVIDER
   * （ADMIN 监督某 SP 时经 subject 改写为被视察 SP 身份）。
   * 两端同步铁律：门控用 view==='provider'（真实 SP 与 ADMIN+subject 监督窗口共用本页），
   * 旧实现用 role==='SERVICE_PROVIDER' 会把 ADMIN+subject 视角漏掉导致两端数据不同步。
   */
  const [sharedCircles, setSharedCircles] = useState<SharedCircleView[]>([]);
  /** 「查看」只读成员弹窗的目标共享圈（共享名单对服务商只读，禁编辑/克隆/删除） */
  const [viewSc, setViewSc] = useState<SharedCircleView | null>(null);

  /* 对齐 web：模板选择 / 文件格式 / 名单名称（行内） */
  const [templates, setTemplates] = useState<{ id: string; name: string }[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [dlFormat, setDlFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [newName, setNewName] = useState('');
  const [importTarget, setImportTarget] = useState('');
  const [importMode, setImportMode] = useState<'append' | 'overwrite'>('append');
  const fileRef = useRef<HTMLInputElement>(null);

  const [rows, setRows] = useState<ListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const switchOwner = (next: OwnerType) => {
    setOwnerType(next);
    // URL 同步（replace，不堆历史）：深链 / 编辑器返回后可还原归属选中态
    setSearchParams(next === 'CLIENT' ? { ownerType: 'CLIENT' } : {}, { replace: true });
  };

  /* 模板列表：按 subject/effUser 维度，不挂 ownerType */
  const loadTemplates = useCallback(async () => {
    try {
      const data = await apiGet<{ templates: { id: string; name: string }[] }>(
        scopeQuery('/guest-lists/templates'),
      );
      const tpls = Array.isArray(data?.templates) ? data.templates : [];
      setTemplates(tpls);
      setTemplateId((prev) => prev || (tpls[0]?.id ?? ''));
    } catch {
      /* ignore */
    }
  }, [scopeQuery]);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  /* 共享社交圈名单（代客）：真实 SP 与 ADMIN+subject 监督窗口同一管线 */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`${API_URL}${scopeQuery('/social-circles/shared-with-me?kind=PROVIDER')}`, {
          headers: authHeaders(),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const d = await res.json();
        if (alive) setSharedCircles(Array.isArray(d) ? d : []);
      } catch {
        /* 拉取失败不阻断主名单页，合并表退化为纯名单行 */
        if (alive) setSharedCircles([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [scopeQuery]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiGet<ListRow[]>(scopeQuery('/guest-lists', ownerType));
      setRows(Array.isArray(data) ? data : []);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [scopeQuery, ownerType]);

  useEffect(() => {
    void load();
  }, [load]);

  /* 合并行：代客模式 = CLIENT 名单 + 共享社交圈名单（按更新时间倒序）；自营模式 = 仅 ORG 名单 */
  const merged = useMemo<MergedRow[]>(() => {
    const listRows: MergedRow[] = rows.map((r) => ({
      kind: 'list',
      key: `l-${r.id}`,
      listId: r.id,
      name: r.name,
      recordCount: r.recordCount,
      updatedAt: r.updatedAt,
    }));
    if (ownerType !== 'CLIENT') return listRows;
    const sharedRows: MergedRow[] = sharedCircles.map((sc) => ({
      kind: 'shared',
      key: `s-${sc.shareId}`,
      sc,
      name: sc.circle.name,
      recordCount: sc.members.length,
      updatedAt: sc.sharedAt,
    }));
    return [...listRows, ...sharedRows].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }, [rows, sharedCircles, ownerType]);

  /* 模板下载：scopeQuery 携带 ownerType + subject；templateId 单独追加 */
  const downloadTemplate = useCallback(
    async (format: 'csv' | 'xlsx') => {
      try {
        const base = scopeQuery('/guest-lists/template', ownerType);
        const sep = base.includes('?') ? '&' : '?';
        const tail = [templateId ? `templateId=${encodeURIComponent(templateId)}` : ''].filter(Boolean).join('');
        const qs = `${sep}format=${format}${tail ? `&${tail}` : ''}`;
        const res = await fetch(`${API_URL}${base}${qs}`, { headers: authHeaders() });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objectUrl;
        a.download = format === 'xlsx' ? 'guest-template.xlsx' : 'guest-template.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(objectUrl);
      } catch (e) {
        message.error(`模板下载失败：${e instanceof Error ? e.message : '未知错误'}`);
      }
    },
    [scopeQuery, ownerType, templateId],
  );

  const create = useCallback(async () => {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const created = await apiPost<{ id: string }>(scopeQuery('/guest-lists', ownerType), {
        name,
        templateId: templateId || undefined,
        ...scopeBody,
      });
      setNewName('');
      // 带 ownerType 跳编辑页：编辑器按归属作用域查询（修复 SP 视角编辑 404）
      navigate(`/sp/invitations/lists/${created.id}?ownerType=${ownerType}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCreating(false);
    }
  }, [scopeQuery, scopeBody, ownerType, templateId, newName, navigate]);

  const upload = useCallback(async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError('请先选择名单文件（CSV / XLSX / XLS / JSON）');
      return;
    }
    const fd = new FormData();
    fd.append('file', file);
    fd.append('mode', importMode);
    fd.append('ownerType', ownerType);
    if (importTarget) fd.append('listId', importTarget);
    else if (templateId) fd.append('templateId', templateId);
    if (subject) fd.append('subject', subject);
    try {
      const res = await fetch(`${API_URL}${scopeQuery('/guest-lists/import', ownerType)}`, {
        method: 'POST',
        headers: authHeaders(),
        body: fd,
      });
      const data = await res.json().catch(() => ({} as any));
      if (!res.ok) throw new Error(data?.message || `HTTP ${res.status}`);
      const skipped = Array.isArray(data?.failed) ? data.failed.length : 0;
      setError(
        skipped
          ? `导入成功 ${data.created ?? 0} 条，跳过 ${skipped} 条（${data.failed?.[0]?.reason ?? ''}）`
          : `导入成功 ${data.created ?? 0} 条`,
      );
      if (fileRef.current) fileRef.current.value = '';
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败');
    }
  }, [scopeQuery, ownerType, importMode, importTarget, templateId, subject, load]);

  const remove = useCallback(
    async (id: string) => {
      if (!window.confirm('确定删除该名单？名单及其记录将一并删除，且不可恢复。')) return;
      try {
        await apiDelete(scopeQuery(`/guest-lists/${id}`, ownerType), scopeBody);
        void load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [scopeQuery, scopeBody, ownerType, load],
  );

  const inputStyle: React.CSSProperties = {
    borderRadius: T.rSm,
    border: `1px solid ${T.border}`,
    padding: '6px 10px',
    fontSize: 14,
    outline: 'none',
    background: T.bg,
    color: T.ink1,
  };
  const btnGhost: React.CSSProperties = {
    borderRadius: T.rSm,
    border: `1px solid ${T.border}`,
    background: T.bg,
    padding: '6px 14px',
    fontSize: 14,
    cursor: 'pointer',
    color: T.ink1,
  };
  const btnPrimary: React.CSSProperties = {
    borderRadius: T.rSm,
    border: 'none',
    background: T.accent,
    color: T.onAccent,
    padding: '6px 16px',
    fontSize: 14,
    cursor: 'pointer',
  };
  const greenBtn: React.CSSProperties = {
    borderRadius: T.rSm,
    border: 'none',
    background: T.up,
    color: '#fff',
    padding: '6px 14px',
    fontSize: 14,
    cursor: 'pointer',
  };
  const linkBtn: React.CSSProperties = { border: 'none', background: 'none', padding: 0, fontSize: 14, cursor: 'pointer' };

  return (
    <>
      <PageHead title="宾客名单制作" />

      <Panel>
        {/* 归属单选（2026-10-23：原「自营样板(ORG)/代客(CLIENT)」下拉框改为单选按钮） */}
        <div
          data-testid="owner-switch"
          style={{
            display: 'flex',
            gap: 16,
            alignItems: 'center',
            padding: 12,
            flexWrap: 'wrap',
            borderBottom: `1px solid ${T.border}`,
          }}
        >
          <span style={{ fontSize: 13, color: T.ink3 }}>归属</span>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, color: T.ink1, cursor: 'pointer' }}>
            <input
              type="radio"
              name="sp-owner-type"
              data-testid="owner-org"
              checked={ownerType === 'ORG'}
              onChange={() => switchOwner('ORG')}
              style={{ accentColor: T.accent }}
            />
            自营名单
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, color: T.ink1, cursor: 'pointer' }}>
            <input
              type="radio"
              name="sp-owner-type"
              data-testid="owner-client"
              checked={ownerType === 'CLIENT'}
              onChange={() => switchOwner('CLIENT')}
              style={{ accentColor: T.accent }}
            />
            代客名单
          </label>
        </div>

        {/*
          新建区：模板选择 → 文件格式 → 下载模板 → 名单名称 → 新建名单
          同一行横向排列、垂直居中、等距（gap 8）；窄屏 flex-wrap 自然换行。
        */}
        <div
          data-testid="new-list-form"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            padding: 12,
            borderBottom: `1px solid ${T.border}`,
          }}
        >
          <select
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
            data-testid="new-list-template"
            style={{ ...inputStyle, flexShrink: 0 }}
          >
            <option value="">模板列表</option>
            {templates.map((tp) => (
              <option key={tp.id} value={tp.id}>
                {tp.name}
              </option>
            ))}
          </select>
          <select
            value={dlFormat}
            onChange={(e) => setDlFormat(e.target.value as 'xlsx' | 'csv')}
            style={{ ...inputStyle, flexShrink: 0 }}
          >
            <option value="xlsx">xlsx</option>
            <option value="csv">csv</option>
          </select>
          <button style={{ ...btnGhost, flexShrink: 0 }} onClick={() => void downloadTemplate(dlFormat)}>
            下载模板
          </button>
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="名单名称，如：婚礼主桌"
            style={{ ...inputStyle, flex: '1 1 200px', minWidth: 160 }}
          />
          <button
            onClick={create}
            disabled={creating || !newName.trim()}
            style={{ ...btnPrimary, flexShrink: 0, opacity: creating || !newName.trim() ? 0.5 : 1 }}
          >
            新建名单
          </button>
        </div>

        {/* 导入 */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            padding: 12,
            borderBottom: `1px solid ${T.border}`,
          }}
        >
          <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls,.json" style={{ fontSize: 14 }} />
          <select value={importTarget} onChange={(e) => setImportTarget(e.target.value)} style={inputStyle}>
            <option value="">导入为新名单</option>
            {rows.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <select
            value={importMode}
            onChange={(e) => setImportMode(e.target.value as 'append' | 'overwrite')}
            style={inputStyle}
          >
            <option value="append">追加</option>
            <option value="overwrite">覆盖</option>
          </select>
          <button style={{ ...greenBtn }} onClick={upload}>
            导入名单
          </button>
        </div>

        {error && (
          <div style={{ padding: '8px 12px', fontSize: 12, color: T.downInk, background: T.downBg }}>{error}</div>
        )}

        {loading ? (
          <div style={{ padding: '40px 0', textAlign: 'center', fontSize: 14, color: T.ink3 }}>…</div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: T.panel2, textAlign: 'left', color: T.ink3 }}>
                <th style={cell}>名单名称</th>
                <th style={{ ...cell, width: 96 }}>人数</th>
                <th style={{ ...cell, width: 160 }}>更新时间</th>
                <th style={{ ...cell, width: 160 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {merged.map((m) => (
                <tr key={m.key}>
                  <td style={{ ...cell, color: T.ink1 }}>
                    <span style={{ fontWeight: 500 }}>{m.name}</span>
                    {m.kind === 'shared' && (
                      <span
                        data-testid={`shared-badge-${m.sc.shareId}`}
                        style={{ marginLeft: 8, background: '#fc2217', color: '#fff', borderRadius: 4, padding: '1px 6px', fontSize: 10, fontWeight: 500 }}
                      >
                        共享
                      </span>
                    )}
                  </td>
                  <td style={{ ...cell, color: T.ink3 }}>{m.recordCount}</td>
                  <td style={{ ...cell, color: T.ink3 }}>{new Date(m.updatedAt).toLocaleString()}</td>
                  <td style={cell}>
                    {m.kind === 'shared' ? (
                      /* 共享名单只读：仅「查看」，禁编辑 / 克隆 / 删除 */
                      <button
                        data-testid={`shared-view-${m.sc.shareId}`}
                        onClick={() => setViewSc(m.sc)}
                        style={{ ...linkBtn, color: T.accent }}
                      >
                        查看
                      </button>
                    ) : (
                      <>
                        <button
                          onClick={() => navigate(`/sp/invitations/lists/${m.listId}?ownerType=${ownerType}`)}
                          style={{ marginRight: 12, ...linkBtn, color: T.accent }}
                        >
                          编辑
                        </button>
                        <button onClick={() => void remove(m.listId)} style={{ ...linkBtn, color: T.ink3 }}>
                          删除
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!merged.length && (
                <tr>
                  <td colSpan={4} style={{ ...cell, textAlign: 'center', color: T.ink3, padding: 40 }}>
                    {ownerType === 'CLIENT' ? '暂无代客名单，可新建以客户名义创建的名单' : '暂无名单，可下载模板填写后导入，或直接新建'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </Panel>

      {/* 共享名单「查看」只读弹窗（成员信息：姓名 / 关系 / 单位 / 联系电话 / 状态） */}
      <Modal
        title={viewSc ? `共享名单 · ${viewSc.circle.name}` : '共享名单'}
        open={!!viewSc}
        onCancel={() => setViewSc(null)}
        footer={null}
        width={640}
      >
        {viewSc && (
          <div>
            <div style={{ marginBottom: 10, fontSize: 12, color: T.ink3 }}>
              归属：
              {viewSc.owner?.realName || viewSc.owner?.nickname || (viewSc.owner ? viewSc.owner.id : '—')} · {viewSc.members.length} 位成员 ·
              <span style={{ marginLeft: 4, color: T.warnInk }}>只读（不可编辑 / 克隆 / 删除）</span>
            </div>
            {viewSc.members.length === 0 ? (
              <div style={{ padding: '24px 0', textAlign: 'center', fontSize: 12, color: T.ink3 }}>—</div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr>
                    <th style={scTh}>姓名</th>
                    <th style={scTh}>关系</th>
                    <th style={scTh}>单位</th>
                    <th style={scTh}>联系电话</th>
                    <th style={scTh}>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {viewSc.members.map((mm) => (
                    <tr key={mm.id}>
                      <td style={{ ...scTd, color: T.ink1 }}>{mm.memberName || mm.id || '—'}</td>
                      <td style={{ ...scTd, color: T.ink2 }}>{relationLabel(mm.relation)}</td>
                      <td style={{ ...scTd, color: T.ink2 }}>{mm.unit || '—'}</td>
                      <td style={{ ...scTd, color: T.ink2 }}>{mm.phoneMasked || '—'}</td>
                      <td style={{ ...scTd, color: T.ink2 }}>{memberStatusLabel(mm.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}

/**
 * 客户详情内嵌「请柬名单」子页（§16.4 触发 A，主路径）
 *
 * 归属恒为 `CLIENT`（`orgId` 由 DataScopeInterceptor 补齐，前端只带 `clientId`），
 * 名单随客户走，符合 D1「代客上下文最自然」。
 */
export function ClientGuestLists({ clientId }: { clientId?: string }) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<ListRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);

  const scope = `ownerType=CLIENT${clientId ? `&clientId=${encodeURIComponent(clientId)}` : ''}`;

  const load = useCallback(async () => {
    if (!clientId) return;
    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/guest-lists?${scope}`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setRows(Array.isArray(d) ? d : []);
    } catch {
      message.error('请柬名单加载失败');
    } finally {
      setLoading(false);
    }
  }, [clientId, scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = useCallback(async () => {
    const name = window.prompt('名单名称（将挂在当前客户名下）');
    if (!name?.trim() || !clientId) return;
    setCreating(true);
    try {
      const res = await fetch(`${API_URL}/guest-lists?${scope}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ name: name.trim(), ownerType: 'CLIENT', clientId }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d?.message || `HTTP ${res.status}`);
      }
      message.success('名单已创建');
      void load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreating(false);
    }
  }, [clientId, load, scope]);

  return (
    <PreviewCard
      title="请柬名单"
      hint={clientId ? '归属：CLIENT · 代客上下文' : '客户未加载'}
      soft
    >
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <Button size="small" type="primary" loading={creating} disabled={!clientId} onClick={create}>
          新建名单
        </Button>
        <Button size="small" disabled={!clientId} onClick={() => void downloadTemplate('xlsx', 'CLIENT', clientId)}>
          下载 Excel 模板
        </Button>
        <Button size="small" disabled={!clientId} onClick={() => void downloadTemplate('csv', 'CLIENT', clientId)}>
          下载 CSV 模板
        </Button>
        <ImportControl rows={rows} ownerType="CLIENT" clientId={clientId} onDone={load} />
      </div>

      {loading ? (
        <div style={{ padding: 24, textAlign: 'center', color: T.ink3, fontSize: 12 }}>加载中…</div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: T.bg, textAlign: 'left', color: T.ink3 }}>
              <th style={cell}>名单名称</th>
              <th style={cell}>人数</th>
              <th style={cell}>更新时间</th>
              <th style={cell}>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={cell}>{r.name}</td>
                <td style={cell}>{r.recordCount}</td>
                <td style={cell}>{new Date(r.updatedAt).toLocaleString()}</td>
                <td style={cell}>
                  {/* 名单就绪后进作品编辑器，用编辑器内「批量生成」面板勾选人员（决策 D4） */}
                  <button
                    onClick={() => navigate('/sp/works')}
                    style={{ color: T.accent, background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                  >
                    去生成
                  </button>
                </td>
              </tr>
            ))}
            {!rows.length && (
              <tr>
                <td colSpan={4} style={{ ...cell, textAlign: 'center', color: T.ink3, padding: 24 }}>
                  该客户暂无请柬名单
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </PreviewCard>
  );
}

/** 服务商 · 批量生成任务（进度 / 打包下载） */
export function SPInvitationJobs() {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/invitations/jobs`, { headers: authHeaders() });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      setJobs(Array.isArray(d) ? d : []);
    } catch {
      /* 静默：任务页无数据不影响其它流程 */
    } finally {
      setLoading(false);
    }
  }, []);

  /** 轮询开关用 ref 持有，避免 jobs 变化导致 interval 反复重建（定时器抖动） */
  const activeRef = useRef(false);
  activeRef.current = jobs.some((j) => j.status === 'PENDING' || j.status === 'RUNNING');

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (activeRef.current) void load();
    }, 3000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <>
      <PageHead title="生成任务" chip="批量请柬" />
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 12px 0' }}>
        <Button type="primary" size="small" onClick={() => navigate('/sp/invitations/generate')}>
          新建批量生成
        </Button>
      </div>
      <Panel>
        {loading ? (
          <div style={{ padding: 32, textAlign: 'center', color: T.ink3 }}>…</div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: T.panel2, textAlign: 'left', color: T.ink2 }}>
                <th style={cell}>任务</th>
                <th style={cell}>状态</th>
                <th style={cell}>进度</th>
                <th style={cell}>操作</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td style={cell}>
                    {j.mode} · {new Date(j.createdAt).toLocaleString()}
                  </td>
                  <td style={cell}>{STATUS_TEXT[j.status] ?? j.status}</td>
                  <td style={cell}>
                    {j.progress}/{j.total}
                  </td>
                  <td style={cell}>
                    {j.status === 'SUCCESS' ? (
                      <Button
                        type="link"
                        style={{ padding: 0, color: T.accent }}
                        onClick={() => {
                          void downloadWithAuth(
                            `/api/invitations/jobs/${j.id}/download`,
                            `invitations-${j.id}.zip`,
                          ).catch((e) => message.error(`下载失败：${e instanceof Error ? e.message : '未知错误'}`));
                        }}
                      >
                        下载全部(Zip)
                      </Button>
                    ) : (
                      <span style={{ color: T.ink3 }}>—</span>
                    )}
                  </td>
                </tr>
              ))}
              {!jobs.length && (
                <tr>
                  <td colSpan={4} style={{ ...cell, textAlign: 'center', color: T.ink3, padding: 32 }}>
                    暂无生成任务
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
