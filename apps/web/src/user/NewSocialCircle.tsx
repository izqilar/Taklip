/**
 * NewSocialCircle — 创建社交圈（规范 §7.4）
 *
 * 三种人员来源（与后端 POST /api/social-circles 的三种入参一一对应）：
 *  ① 空白创建：只建圈，后续在名单页逐个添加；
 *  ② 从既有圈人员重组（`sourceCircleId`）：把已加入/我创建的圈里的人员与联系资料一并搬过来；
 *  ③ 从宾客名单一键导入（`sourceListId`）：把名单行的标准键（姓名/称谓/性别/单位/电话/微信/QQ/地址）映射为圈内联系资料。
 * 也可显式给定人员（`members[]`），与来源可叠加。
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { authFetch, ApiError } from '@/api/client';
import {
  FeedbackBar,
  PageHeader,
  PrimaryButton,
  GhostButton,
  errText,
  CIRCLE_TYPES,
} from './socialCircleParts';
import { PersonPickerDialog, type PickedMember } from './PersonPickerDialog';
import CollectFieldDesigner from './CollectFieldDesigner';
import { buildCollectDefs, type CollectRegistryEntry } from '@h5design/core';
import { LongTextInput } from '@h5design/long-text';

/** 本地 Field（避免与共享零件重名） */
function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-gray-500">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-gray-400">{hint}</span>}
    </label>
  );
}

const INPUT = 'w-full rounded border border-gray-300 px-2.5 py-1.5 text-sm focus:border-[#0089e6] focus:outline-none';

interface SimpleCircle {
  id: string;
  name: string;
  type: string;
  memberCount: number;
}
interface SimpleList {
  id: string;
  name: string;
  recordCount?: number;
}

export default function NewSocialCircle() {
  const { t } = useTranslation(['common']);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const fromCircleId = params.get('from') ?? '';

  const [name, setName] = useState('');
  const [type, setType] = useState<string>('OTHER');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [visibility, setVisibility] = useState('PRIVATE');
  const [sourceCircleId, setSourceCircleId] = useState(fromCircleId);
  const [sourceListId, setSourceListId] = useState('');
  const [extraNames, setExtraNames] = useState('');
  /** 多源选取的人员（社交圈 + 名单，跨源去重），与姓名文本可叠加 */
  const [pickedMembers, setPickedMembers] = useState<PickedMember[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** 「活动设计」：勾选要向宾客采集的信息字段（占位符 key） */
  const [collectKeys, setCollectKeys] = useState<string[]>([]);
  /** 记录性占位符条目（供 buildCollectDefs 生成提交快照） */
  const [collectEntries, setCollectEntries] = useState<CollectRegistryEntry[]>([]);

  const [circles, setCircles] = useState<SimpleCircle[]>([]);
  const [lists, setLists] = useState<SimpleList[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await authFetch('/api/social-circles');
        if (res.ok) {
          const d = await res.json();
          const joined: SimpleCircle[] = Array.isArray(d?.joined) ? d.joined : [];
          setCircles(joined);
          if (fromCircleId) {
            const src = joined.find((c) => c.id === fromCircleId);
            if (src) {
              setType(src.type);
              setName(`${src.name}（重组）`);
            }
          }
        }
      } catch {
        /* 来源列表失败不阻塞表单 */
      }
      try {
        const res = await authFetch('/api/guest-lists');
        if (res.ok) {
          const d = await res.json();
          const rows: SimpleList[] = Array.isArray(d) ? d : [];
          setLists(rows.map((r) => ({ id: r.id, name: r.name, recordCount: r.recordCount })));
        }
      } catch {
        /* 同上 */
      }
    })();
  }, [fromCircleId]);

  /**
   * 拉取「记录性」占位符（活动设计的字段来源）。
   * 同时写入 collectEntries 供提交时生成快照 —— 一份数据两用，不重复请求。
   * 端点对任意已登录角色开放，仅返回 visible 条目。
   */
  const loadCollectEntries = useCallback(async (): Promise<CollectRegistryEntry[]> => {
    const res = await authFetch('/api/console/placeholders?scope=record');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    const rows: CollectRegistryEntry[] = Array.isArray(d?.items) ? d.items : [];
    setCollectEntries(rows);
    // 必填项（如 guest_name）默认勾选——但只是默认，用户可取消（婚礼常需夫妇分别署名）
    setCollectKeys((prev) => {
      const required = rows.filter((r) => r.requiredDef).map((r) => r.key);
      const next = Array.from(new Set([...prev, ...required]));
      return next.length === prev.length && next.every((k) => prev.includes(k)) ? prev : next;
    });
    return rows;
  }, []);

  const submit = useCallback(async () => {
    const nm = name.trim();
    if (!nm) {
      setError(t('common:userCenter.circle.nameRequired', { defaultValue: '请填写社交圈名称' }));
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const textMembers = extraNames
        .split(/[\n,，;；]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((n) => ({ name: n }));
      const pickedToMembers = pickedMembers.map((m) => ({
        userId: m.userId,
        name: m.name,
        phone: m.phone ?? undefined,
        relation: m.relation ?? undefined,
      }));
      const members = [...textMembers, ...pickedToMembers];
      const res = await authFetch('/api/social-circles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nm,
          type,
          description: description.trim() || null,
          tags: tags
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean),
          visibility,
          sourceCircleId: sourceCircleId || null,
          sourceListId: sourceListId || null,
          members: members.length ? members : undefined,
          // 「活动设计」快照：key/label/kind/required 设计期固化，提交前由注册表条目生成
          collectFieldDefs: buildCollectDefs(collectEntries, collectKeys),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`, undefined, payload);
      navigate(`/user/social-circles/${payload.id}`);
    } catch (e) {
      setError(errText(e, t('common:userCenter.circle.createFailed', { defaultValue: '创建社交圈失败' })));
    } finally {
      setSaving(false);
    }
  }, [name, type, description, tags, visibility, sourceCircleId, sourceListId, extraNames, pickedMembers, collectEntries, collectKeys, navigate, t]);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title={t('common:userCenter.circle.action.createCircle', { defaultValue: '创建社交圈' })}
        subtitle={t('common:userCenter.circle.createSubtitle', { defaultValue: '可空白创建，也可从既有社交圈人员重组，或从宾客名单一键导入。' })}
        actions={<GhostButton onClick={() => navigate('/user/social-circles')}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>}
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}
      {notice && <FeedbackBar tone="ok">{notice}</FeedbackBar>}

      <div className="grid grid-cols-1 gap-3 rounded border border-gray-200 bg-white p-4 sm:grid-cols-2">
        <Field label={t('common:userCenter.circle.col.name', { defaultValue: '名称' })}>
          <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('common:userCenter.circle.namePlaceholder', { defaultValue: '如：王家婚礼亲友团' })} />
        </Field>
        <Field label={t('common:userCenter.circle.col.type', { defaultValue: '类型' })}>
          <select className={INPUT} value={type} onChange={(e) => setType(e.target.value)}>
            {CIRCLE_TYPES.map((c) => (
              <option key={c} value={c}>
                {t(`common:userCenter.circle.type.${c}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('common:userCenter.circle.col.desc', { defaultValue: '简介' })} >
          <input className={INPUT} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.circle.col.tags', { defaultValue: '标签' })} hint={t('common:userCenter.circle.tagsHint', { defaultValue: '多个标签用逗号分隔，如：北京, 婚礼, 2027' })}>
          <input className={INPUT} value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <Field label={t('common:userCenter.circle.col.visibility', { defaultValue: '可见范围' })} hint={t('common:userCenter.circle.visibilityHint', { defaultValue: '仅本人可见：不出现在他人的「可加入」列表；共享后他人可申请加入。' })}>
          <select className={INPUT} value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="PRIVATE">{t('common:userCenter.circle.visibility.PRIVATE', { defaultValue: '仅本人可见' })}</option>
            <option value="SHARED">{t('common:userCenter.circle.visibility.SHARED', { defaultValue: '共享给他人' })}</option>
          </select>
        </Field>
      </div>

      {/* 「活动设计」：勾选要向宾客采集的信息字段 + 实时预览（位于基础信息与人员来源之间） */}
      <CollectFieldDesigner value={collectKeys} onChange={setCollectKeys} fetchEntries={loadCollectEntries} />

      <div className="mt-4 rounded border border-gray-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold text-gray-800">{t('common:userCenter.circle.sourceTitle', { defaultValue: '人员来源' })}</h3>
        <p className="mb-3 text-xs text-gray-500">{t('common:userCenter.circle.sourceHint', { defaultValue: '三种来源可同时选择，系统会自动去重；联系资料会随重组 / 导入一并搬运。' })}</p>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('common:userCenter.circle.sourceFromCircle', { defaultValue: '从既有社交圈重组' })} hint={t('common:userCenter.circle.sourceFromCircleHint', { defaultValue: '把该圈的人员与联系资料复制到新圈。' })}>
            <select className={INPUT} value={sourceCircleId} onChange={(e) => setSourceCircleId(e.target.value)}>
              <option value="">{t('common:userCenter.circle.sourceNone', { defaultValue: '不使用' })}</option>
              {circles.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}（{c.memberCount}）
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('common:userCenter.circle.sourceFromList', { defaultValue: '从宾客名单导入' })} hint={t('common:userCenter.circle.sourceFromListHint', { defaultValue: '把名单行的姓名、称谓、性别、单位、联系方式映射为圈内资料。' })}>
            <select className={INPUT} value={sourceListId} onChange={(e) => setSourceListId(e.target.value)}>
              <option value="">{t('common:userCenter.circle.sourceNone', { defaultValue: '不使用' })}</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                  {typeof l.recordCount === 'number' ? `（${l.recordCount}）` : ''}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="mt-3">
          <Field label={t('common:userCenter.circle.extraMembers', { defaultValue: '额外人员' })} hint={t('common:userCenter.circle.extraMembersHint', { defaultValue: '一行一个姓名，或用逗号分隔。' })}>
            <LongTextInput
              value={extraNames}
              onChange={(v) => setExtraNames(v)}
              rows={3}
              placeholder={t('common:userCenter.circle.extraMembersPlaceholder', { defaultValue: '张三，李四' })}
              maxLength={2000}
              aiScene="note"
            />
          </Field>
          <div className="mt-3">
            <GhostButton onClick={() => setPickerOpen(true)}>
              {t('common:userCenter.circle.picker.open', { defaultValue: '从社交圈 / 名单一键选取' })}
            </GhostButton>
            <span className="ml-2 text-xs text-gray-400">
              {t('common:userCenter.circle.picker.openHint', { defaultValue: '跨来源勾选人员，系统自动去重' })}
            </span>
          </div>
          {pickedMembers.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {pickedMembers.map((m, i) => (
                <span
                  key={`${m.userId ?? m.name}-${i}`}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 text-xs text-blue-700"
                >
                  {m.name}
                  {m.unit ? `（${m.unit}）` : ''}
                  <button
                    type="button"
                    onClick={() => setPickedMembers((prev) => prev.filter((_, idx) => idx !== i))}
                    className="text-blue-400 hover:text-blue-700"
                    aria-label={t('common:button.cancel', { defaultValue: '取消' })}
                  >
                    ✕
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex justify-end gap-2">
        <GhostButton onClick={() => navigate('/user/social-circles')}>{t('common:button.cancel', { defaultValue: '取消' })}</GhostButton>
        <PrimaryButton onClick={() => void submit()} disabled={saving || !name.trim()}>
          {saving ? t('common:status.saving', { defaultValue: '保存中...' }) : t('common:button.confirm', { defaultValue: '确认' })}
        </PrimaryButton>
      </div>

      <PersonPickerDialog
        open={pickerOpen}
        mode="multi"
        onClose={() => setPickerOpen(false)}
        onConfirmMulti={(members) => {
          // 与已选去重（按 userId，无则按姓名）
          setPickedMembers((prev) => {
            const seen = new Set(prev.map((p) => (p.userId ? `u:${p.userId}` : `n:${p.name}`)));
            const next = [...prev];
            for (const m of members) {
              const dk = m.userId ? `u:${m.userId}` : `n:${m.name}`;
              if (!seen.has(dk)) {
                seen.add(dk);
                next.push(m);
              }
            }
            return next;
          });
          setPickerOpen(false);
        }}
      />
    </div>
  );
}
