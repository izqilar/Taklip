/**
 * CreateListFromCircleDialog — 「从社交圈创建名单」弹窗（2026-10-22）
 *
 * 产品口径（需求三件套）：
 *  ① 社交圈选择下拉：只列「已加入」的社交圈（入口按钮在无已加入圈子时禁用）；
 *  ② 字段复选下拉：选定圈子后列出该圈**已使用**的用户信息字段（成员字段有真实值 /
 *     extra 键非空；敏字段仅圈主可见，与圈内名单下发口径一致），勾选决定新名单列；
 *  ③ 用户记录区：按勾选字段实时渲染圈内成员，切换字段/圈子即刷新；
 *  「创建名单」按 已选字段 + 勾选成员 建名单（名单名 = 社交圈名称），
 *  手机号明文映射在服务端完成（圈内视图恒脱敏，前端永不经手明文）。
 *
 * 默认勾选口径（对齐设计稿「已选 5 / 13 项」）：
 *  恒选 工作单位 / 手机号 / 社交关系；身份字段二择一 —— 夫妻姓名成对时选夫妻姓名，
 *  否则选姓名；称谓 / 性别 / 微信号 / QQ / 家庭住址 / 桌号 / 备注不默认勾选。
 *
 * UI 布局严格对齐设计稿（截图_20261022200848.png）：
 *  深色标题栏 → [社交圈下拉][字段复选下拉 + 已选计数][创建名单(绿)] →
 *  字段标签行 → 「圈内名单」小节 + 提示 → 表格(复选框 / 序号 / 动态列 / 移除)。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authFetch } from '@/api/client';
import type { CircleView, MemberView } from './socialCircleParts';

/** 弹窗内的字段选项（成员字段或 extra 键，与后端 usedCircleFieldKeys 同一套 id） */
interface FieldOption {
  id: string;
  label: string;
}

/** 成员字段中文标签（对齐设计稿用词：关系 → 「社交关系」） */
const MEMBER_FIELD_LABELS: Record<string, string> = {
  memberName: '姓名',
  memberTitle: '称谓',
  gender: '性别',
  relation: '社交关系',
  phone: '手机号',
  unit: '工作单位',
  wechat: '微信号',
  qq: 'QQ 号',
  address: '家庭住址',
  remark: '备注',
};

/** extra 键中文标签兜底（「活动设计」快照优先） */
const EXTRA_LABEL_FALLBACK: Record<string, string> = {
  husband_name: '丈夫姓名',
  wife_name: '夫人姓名',
  table_no: '桌号',
};

/** 字段规范展示序（设计稿列序：丈夫/夫人姓名在前，社交关系在手机号之后） */
const FIELD_DISPLAY_ORDER = [
  'husband_name',
  'wife_name',
  'memberName',
  'memberTitle',
  'gender',
  'unit',
  'phone',
  'relation',
  'wechat',
  'qq',
  'address',
  'table_no',
  'remark',
];

/** 恒默认勾选字段 */
const DEFAULT_ALWAYS = ['unit', 'phone', 'relation'];

export interface FromCircleCreated {
  id: string;
  name: string;
  created: number;
}

export default function CreateListFromCircleDialog({
  circles,
  onClose,
  onCreated,
}: {
  circles: CircleView[];
  onClose: () => void;
  onCreated: (list: FromCircleCreated) => void;
}) {
  const { t } = useTranslation(['common']);

  const [circleId, setCircleId] = useState('');
  const [detail, setDetail] = useState<{ circle: CircleView; members: MemberView[] } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [selectedFieldIds, setSelectedFieldIds] = useState<Set<string>>(new Set());
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(new Set());
  /** 「移除」按钮：仅从弹窗预览中移除（不动社交圈数据），建名单时一并排除 */
  const [removedMemberIds, setRemovedMemberIds] = useState<Set<string>>(new Set());
  const [fieldMenuOpen, setFieldMenuOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** 字段标签：成员字段用固定词表；extra 键优先「活动设计」设计期 label */
  const labelOf = useCallback(
    (id: string): string => {
      if (MEMBER_FIELD_LABELS[id]) return MEMBER_FIELD_LABELS[id];
      const def = detail?.circle.collectFieldDefs?.find((d) => d.key === id);
      return def?.label || EXTRA_LABEL_FALLBACK[id] || id;
    },
    [detail],
  );

  /** 该圈已使用的字段（规范序 + 自定义 extra 键按首现序追加）——字段下拉的数据源 */
  const fieldOptions = useMemo<FieldOption[]>(() => {
    if (!detail) return [];
    const used = new Set<string>();
    const extras: string[] = [];
    for (const m of detail.members) {
      if ((m.memberName ?? '').trim()) used.add('memberName');
      if ((m.memberTitle ?? '').trim()) used.add('memberTitle');
      if (m.gender) used.add('gender');
      if (m.relation) used.add('relation');
      if (m.phoneMasked) used.add('phone');
      if ((m.unit ?? '').trim()) used.add('unit');
      if ((m.wechat ?? '').trim()) used.add('wechat');
      if ((m.qq ?? '').trim()) used.add('qq');
      if ((m.address ?? '').trim()) used.add('address');
      if ((m.remark ?? '').trim()) used.add('remark');
      for (const [k, v] of Object.entries(m.extra ?? {})) {
        if ((v ?? '').trim()) {
          used.add(k);
          if (!FIELD_DISPLAY_ORDER.includes(k) && !extras.includes(k)) extras.push(k);
        }
      }
    }
    const ordered = [...FIELD_DISPLAY_ORDER.filter((k) => used.has(k)), ...extras.filter((k) => used.has(k))];
    return ordered.map((id) => ({ id, label: labelOf(id) }));
  }, [detail, labelOf]);

  /** 默认勾选：恒选三项 + 身份字段（夫妻成对选夫妻，否则选姓名） */
  const applyDefaultSelection = useCallback((usedIds: string[]): Set<string> => {
    const used = new Set(usedIds);
    const next = new Set<string>();
    for (const k of DEFAULT_ALWAYS) if (used.has(k)) next.add(k);
    if (used.has('husband_name') && used.has('wife_name')) {
      next.add('husband_name');
      next.add('wife_name');
    } else if (used.has('memberName')) {
      next.add('memberName');
    }
    return next;
  }, []);

  /** 每个圈子只做一次默认勾选初始化（之后完全由用户勾选决定） */
  const fieldInitRef = useRef('');
  useEffect(() => {
    if (!detail || !circleId) return;
    if (fieldInitRef.current === circleId) return;
    fieldInitRef.current = circleId;
    setSelectedFieldIds(applyDefaultSelection(fieldOptions.map((f) => f.id)));
  }, [detail, circleId, fieldOptions, applyDefaultSelection]);

  /** 切换社交圈：重拉详情、清空勾选与移除 */
  const selectCircle = useCallback(async (id: string) => {
    setCircleId(id);
    setDetail(null);
    setSelectedMemberIds(new Set());
    setRemovedMemberIds(new Set());
    setSelectedFieldIds(new Set());
    setFieldMenuOpen(false);
    setError('');
    if (!id) return;
    setLoadingDetail(true);
    try {
      const res = await authFetch(`/api/social-circles/${id}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setDetail(await res.json());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  /** 已选字段（规范序）→ 驱动标签行与表格列 */
  const visibleFields = useMemo(
    () => fieldOptions.filter((f) => selectedFieldIds.has(f.id)),
    [fieldOptions, selectedFieldIds],
  );

  /** 预览行 = 圈内成员 − 已移除 */
  const rows = useMemo(
    () => (detail?.members ?? []).filter((m) => !removedMemberIds.has(m.id)),
    [detail, removedMemberIds],
  );

  const allRowsChecked = rows.length > 0 && rows.every((m) => selectedMemberIds.has(m.id));
  const toggleAllRows = () =>
    setSelectedMemberIds(allRowsChecked ? new Set() : new Set(rows.map((m) => m.id)));
  const toggleMember = (id: string) =>
    setSelectedMemberIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleField = (id: string) =>
    setSelectedFieldIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** 单元格取值（手机号用服务端脱敏值；关系/性别走 i18n 中文） */
  const cellValue = (m: MemberView, id: string): string => {
    switch (id) {
      case 'memberName':
        return (m.memberName ?? '').trim() || '—';
      case 'memberTitle':
        return (m.memberTitle ?? '').trim() || '—';
      case 'gender':
        return m.gender ? t(`common:userCenter.circle.gender.${m.gender}`) : '—';
      case 'relation':
        return m.relation ? t(`common:userCenter.circle.relation.${m.relation}`) : '—';
      case 'phone':
        return m.phoneMasked || '—';
      case 'unit':
        return (m.unit ?? '').trim() || '—';
      case 'wechat':
        return (m.wechat ?? '').trim() || '—';
      case 'qq':
        return (m.qq ?? '').trim() || '—';
      case 'address':
        return (m.address ?? '').trim() || '—';
      case 'remark':
        return (m.remark ?? '').trim() || '—';
      default:
        return (m.extra?.[id] ?? '').trim() || '—';
    }
  };

  const submit = async () => {
    if (!circleId || selectedFieldIds.size === 0 || selectedMemberIds.size === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await authFetch(`/api/social-circles/${circleId}/create-guest-list`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // ★ 按规范序发送（visibleFields 已按 FIELD_DISPLAY_ORDER 过滤），
          //   不能用 Set 展开序——用户来回勾选会改变迭代序，导致列序漂移。
          fieldKeys: visibleFields.map((f) => f.id),
          memberIds: [...selectedMemberIds],
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload?.message || `HTTP ${res.status}`);
      onCreated({
        id: payload?.id ?? '',
        name: payload?.name ?? '',
        created: payload?.created ?? 0,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** 取消：清空本次已选（字段 / 成员 / 移除）后关闭弹窗，不创建名单、不保留已选内容 */
  const cancel = useCallback(() => {
    setSelectedFieldIds(new Set());
    setSelectedMemberIds(new Set());
    setRemovedMemberIds(new Set());
    setFieldMenuOpen(false);
    setError('');
    onClose();
  }, [onClose]);

  const canCreate = !!circleId && selectedFieldIds.size > 0 && selectedMemberIds.size > 0 && !busy;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        className="max-h-[86vh] w-full max-w-3xl overflow-y-auto rounded-lg bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
        data-testid="from-circle-dialog"
      >
        {/* 深色标题栏 */}
        <div className="bg-[#3f3f46] px-5 py-3 text-base font-semibold text-white">
          {t('common:guest.fromCircle.title', { defaultValue: '从社交圈创建名单' })}
        </div>

        <div className="p-5">
          {/* 选择行：社交圈下拉 | 字段复选下拉（含已选计数） | 创建名单（绿） */}
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={circleId}
              onChange={(e) => void selectCircle(e.target.value)}
              data-testid="from-circle-select"
              className="w-56 shrink-0 rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 outline-none focus:border-[#0089e6]"
            >
              <option value="">{t('common:guest.fromCircle.pickCircle', { defaultValue: '请选择社交圈名称' })}</option>
              {circles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            {/* 字段复选下拉 */}
            <div className="relative shrink-0">
              <button
                type="button"
                data-testid="from-circle-fields-btn"
                disabled={!circleId}
                onClick={() => setFieldMenuOpen((v) => !v)}
                className="flex w-56 items-center gap-2 rounded border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="truncate">{t('common:guest.fromCircle.pickFields', { defaultValue: '请选择所需字段' })}</span>
                <span className="ml-auto shrink-0 text-xs text-gray-400">
                  {t('common:guest.fromCircle.pickedCount', {
                    picked: selectedFieldIds.size,
                    total: fieldOptions.length,
                    defaultValue: '已选 {{picked}} / {{total}} 项',
                  })}
                </span>
                <span className="shrink-0 text-[10px] leading-none text-gray-400">▾</span>
              </button>
              {fieldMenuOpen && circleId && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setFieldMenuOpen(false)} />
                  <div className="absolute left-0 top-full z-20 mt-1 max-h-72 w-56 overflow-y-auto rounded border border-gray-200 bg-white py-1 shadow-lg">
                    {fieldOptions.length === 0 ? (
                      <div className="px-3 py-4 text-center text-xs text-gray-400">
                        {t('common:guest.fromCircle.noFields', { defaultValue: '该社交圈暂无可用字段' })}
                      </div>
                    ) : (
                      fieldOptions.map((f) => (
                        <label
                          key={f.id}
                          className="flex cursor-pointer select-none items-center gap-2 px-3 py-1.5 text-xs text-gray-700 hover:bg-gray-50"
                        >
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 cursor-pointer accent-[#0089e6]"
                            checked={selectedFieldIds.has(f.id)}
                            onChange={() => toggleField(f.id)}
                          />
                          {f.label}
                        </label>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>

            {/* 主/次按钮组：创建名单（绿） + 取消（次级），整体右对齐 */}
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!canCreate}
                data-testid="from-circle-create"
                className="shrink-0 rounded bg-[#16a34a] px-5 py-2 text-sm font-medium text-white transition hover:bg-[#15803d] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy
                  ? t('common:status.saving', { defaultValue: '保存中...' })
                  : t('common:guest.fromCircle.create', { defaultValue: '创建名单' })}
              </button>
              <button
                type="button"
                onClick={cancel}
                disabled={busy}
                data-testid="from-circle-cancel"
                className="shrink-0 rounded border border-gray-300 bg-white px-5 py-2 text-sm text-gray-700 transition hover:bg-gray-50 hover:text-gray-900 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0089e6] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('common:guest.fromCircle.cancel', { defaultValue: '取消' })}
              </button>
            </div>
          </div>

          {/* 字段标签行：已选字段的视觉回声（设计稿第二行） */}
          {visibleFields.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2" data-testid="from-circle-field-tags">
              {visibleFields.map((f) => (
                <span
                  key={f.id}
                  className="inline-flex items-center gap-1 rounded border border-gray-300 bg-white py-1 pl-3 pr-1 text-xs text-gray-600"
                >
                  {f.label}
                  <button
                    type="button"
                    onClick={() => toggleField(f.id)}
                    data-testid={`from-circle-tag-remove-${f.id}`}
                    aria-label={t('common:guest.fromCircle.removeField', {
                      field: f.label,
                      defaultValue: '移除字段 {{field}}',
                    })}
                    title={t('common:guest.fromCircle.removeField', {
                      field: f.label,
                      defaultValue: '移除字段 {{field}}',
                    })}
                    className="flex h-4 w-4 items-center justify-center rounded-full text-[11px] leading-none text-gray-400 transition hover:bg-red-50 hover:text-red-600 focus:outline-none focus-visible:ring-1 focus-visible:ring-[#0089e6]"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}

          {error && (
            <div className="mt-3 rounded bg-red-50 px-3 py-2 text-xs text-red-600">{error}</div>
          )}

          {/* 圈内名单 */}
          <div className="mt-5">
            <h4 className="text-sm font-semibold text-gray-800">
              {t('common:guest.fromCircle.membersTitle', { defaultValue: '圈内名单' })}
            </h4>
            <p className="mt-0.5 text-xs text-gray-500">
              {t('common:guest.fromCircle.membersDesc', { defaultValue: '你可以在本页添加和移除成员操作。' })}
            </p>

            <div className="mt-3 overflow-x-auto rounded border border-gray-200">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="bg-gray-50 text-left text-gray-600">
                    <th className="w-10 px-3 py-2">
                      <input
                        type="checkbox"
                        className="h-4 w-4 cursor-pointer accent-[#0089e6]"
                        checked={allRowsChecked}
                        onChange={toggleAllRows}
                        disabled={rows.length === 0}
                        aria-label={t('common:userCenter.circle.selectAll', { defaultValue: '全选' })}
                      />
                    </th>
                    <th className="w-14 px-3 py-2 font-medium">
                      {t('common:userCenter.circle.col.seqNo', { defaultValue: '序号' })}
                    </th>
                    {visibleFields.map((f) => (
                      <th key={f.id} className="whitespace-nowrap px-3 py-2 font-medium">
                        {f.label}
                      </th>
                    ))}
                    <th className="w-20 px-3 py-2 font-medium">
                      {t('common:userCenter.circle.col.actions', { defaultValue: '操作' })}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {!circleId ? (
                    <tr>
                      <td colSpan={visibleFields.length + 3} className="px-3 py-10 text-center text-sm text-gray-400">
                        {t('common:guest.fromCircle.pickCircleFirst', { defaultValue: '请先选择社交圈' })}
                      </td>
                    </tr>
                  ) : loadingDetail ? (
                    <tr>
                      <td colSpan={visibleFields.length + 3} className="px-3 py-10 text-center text-sm text-gray-400">
                        {t('common:status.loading', { defaultValue: '加载中...' })}
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr>
                      <td colSpan={visibleFields.length + 3} className="px-3 py-10 text-center text-sm text-gray-400">
                        {t('common:guest.fromCircle.noMembers', { defaultValue: '该社交圈暂无成员' })}
                      </td>
                    </tr>
                  ) : (
                    rows.map((m, i) => (
                      <tr key={m.id} className="border-b border-gray-100 hover:bg-gray-50">
                        <td className="px-3 py-2">
                          <input
                            type="checkbox"
                            className="h-4 w-4 cursor-pointer accent-[#0089e6]"
                            checked={selectedMemberIds.has(m.id)}
                            onChange={() => toggleMember(m.id)}
                            aria-label={m.memberName}
                          />
                        </td>
                        <td className="px-3 py-2 text-gray-400">{i + 1}</td>
                        {visibleFields.map((f) => (
                          <td key={f.id} className="whitespace-nowrap px-3 py-2 text-gray-700">
                            {cellValue(m, f.id)}
                          </td>
                        ))}
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setRemovedMemberIds((prev) => {
                                const next = new Set(prev);
                                next.add(m.id);
                                return next;
                              })
                            }
                            className="rounded border border-red-200 bg-white px-2.5 py-1 text-xs text-red-600 transition hover:bg-red-50"
                          >
                            {t('common:userCenter.circle.action.removeMember', { defaultValue: '移除' })}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
