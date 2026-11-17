import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { API_URL, authHeaders } from '../../utility';
import { useLayer } from '../../providers/layerContext';
import {
  C,
  FeedbackBar,
  Field,
  PageHeader,
  btnGhost,
  btnPrimary,
  errText,
  inputStyle,
  useWcT,
  CIRCLE_TYPES,
} from './socialCircleParts';
import { UserPersonPickerDialog, type PickedMember } from './UserPersonPickerDialog';
import CollectFieldDesigner from './CollectFieldDesigner';
import { buildCollectDefs, type CollectRegistryEntry } from '@h5design/core';
import { LongTextArea } from '../../components/ui/LongTextArea';

/**
 * 运营端（用户 / 服务商视角）· 创建社交圈（空白 / 既有圈重组 / 宾客名单导入）
 * 基准 = web 端 `apps/web/src/user/NewSocialCircle.tsx`。
 */
export default function UserNewSocialCircle() {
  const navigate = useNavigate();
  const tt = useWcT();
  const [params] = useSearchParams();
  const fromCircleId = params.get('from') ?? '';
  const { objectScope, isOwnView, readonly } = useLayer();
  const subject = isOwnView ? undefined : objectScope?.id;
  const canWrite = isOwnView || !readonly;
  const q = subject ? `?subject=${encodeURIComponent(subject)}` : '';

  const [name, setName] = useState('');
  const [type, setType] = useState('OTHER');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [visibility, setVisibility] = useState('PRIVATE');
  const [sourceCircleId, setSourceCircleId] = useState(fromCircleId);
  const [sourceListId, setSourceListId] = useState('');
  const [extraNames, setExtraNames] = useState('');
  const [pickedMembers, setPickedMembers] = useState<PickedMember[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  /** 「活动设计」：勾选要向宾客采集的信息字段（占位符 key） */
  const [collectKeys, setCollectKeys] = useState<string[]>([]);
  /** 记录性占位符条目（供 buildCollectDefs 生成提交快照） */
  const [collectEntries, setCollectEntries] = useState<CollectRegistryEntry[]>([]);
  const [circles, setCircles] = useState<Array<{ id: string; name: string; type: string; memberCount: number }>>([]);
  const [lists, setLists] = useState<Array<{ id: string; name: string; recordCount?: number }>>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${API_URL}/social-circles${q}`, { headers: authHeaders() });
        if (res.ok) {
          const d = await res.json();
          const joined: Array<{ id: string; name: string; type: string; memberCount: number }> = Array.isArray(d?.joined) ? d.joined : [];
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
        /* ignore */
      }
      try {
        const res = await fetch(`${API_URL}/guest-lists${q}`, { headers: authHeaders() });
        if (res.ok) {
          const d = await res.json();
          setLists(Array.isArray(d) ? d : []);
        }
      } catch {
        /* ignore */
      }
    })();
  }, [q, fromCircleId]);

  /**
   * 拉取「记录性」占位符（活动设计的字段来源）。
   * 同时写入 collectEntries 供提交时生成快照 —— 一份数据两用，不重复请求。
   * 端点对任意已登录角色开放，仅返回 visible 条目；运营端带 subject 走监督作用域。
   *
   * ⚠️ q 自带前导 `?`（如 `?subject=xxx`），与已有 query 串接时必须用 `&`，
   *    否则拼出 `?scope=record?subject=xxx` 双问号，服务端把整体当作 scope 值、
   *    返回空列表且 HTTP 200（静默失败，表现为误导性的「暂无可采集字段」空态）。
   */
  const loadCollectEntries = useCallback(async (): Promise<CollectRegistryEntry[]> => {
    const qs = `scope=record${subject ? `&subject=${encodeURIComponent(subject)}` : ''}`;
    const res = await fetch(`${API_URL}/console/placeholders?${qs}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = await res.json();
    const rows: CollectRegistryEntry[] = Array.isArray(d?.items) ? d.items : [];
    setCollectEntries(rows);
    // 必填项默认勾选——但只是默认，用户可取消（婚礼可分别署名）
    setCollectKeys((prev) => {
      const required = rows.filter((r) => r.requiredDef).map((r) => r.key);
      const next = Array.from(new Set([...prev, ...required]));
      return next.length === prev.length && next.every((k) => prev.includes(k)) ? prev : next;
    });
    return rows;
  }, [subject]);

  const submit = useCallback(async () => {
    const nm = name.trim();
    if (!nm) {
      setError(tt('circle.nameRequired', '请填写社交圈名称'));
      return;
    }
    setSaving(true);
    setError('');
    try {
      const textMembers = extraNames
        .split(/[\n,，;；]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((n) => ({ name: n }));
      const picked = pickedMembers.map((m) => ({
        userId: m.userId,
        name: m.name,
        memberTitle: m.memberTitle ?? null,
        gender: m.gender ?? null,
        unit: m.unit ?? null,
        phone: m.phone ?? null,
        wechat: m.wechat ?? null,
        qq: m.qq ?? null,
        address: m.address ?? null,
        relation: m.relation ?? null,
      }));
      const members = [...picked, ...textMembers];
      const res = await fetch(`${API_URL}/social-circles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          name: nm,
          type,
          description: description.trim() || null,
          tags: tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          visibility,
          sourceCircleId: sourceCircleId || null,
          sourceListId: sourceListId || null,
          members: members.length ? members : undefined,
          // 「活动设计」快照：key/label/kind/required 设计期固化，提交前由注册表条目生成
          collectFieldDefs: buildCollectDefs(collectEntries, collectKeys),
          ...(subject ? { subject } : {}),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { body: payload });
      navigate(`/user/social-circles/${payload.id}`);
    } catch (e) {
      setError(errText(e, tt('circle.createFailed', '创建社交圈失败')));
    } finally {
      setSaving(false);
    }
  }, [name, type, description, tags, visibility, sourceCircleId, sourceListId, extraNames, pickedMembers, collectEntries, collectKeys, subject, navigate, tt]);

  return (
    <div style={{ maxWidth: 768, margin: '0 auto' }}>
      <PageHeader
        title={tt('circle.action.createCircle', '创建社交圈')}
        subtitle={tt('circle.createSubtitle', '可空白创建，也可从既有社交圈人员重组，或从宾客名单一键导入')}
        actions={<button type="button" style={btnGhost} onClick={() => navigate('/user/social-circles')}>{tt('common.cancel', '取消')}</button>}
      />

      {error && <FeedbackBar tone="error">{error}</FeedbackBar>}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, border: `1px solid ${C.line}`, borderRadius: 6, background: '#fff', padding: 14 }}>
        <Field label={tt('circle.col.name', '名称')}>
          <input style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} placeholder={tt('circle.namePlaceholder', '如：王家婚礼亲友团')} />
        </Field>
        <Field label={tt('circle.col.type', '类型')}>
          <select style={inputStyle} value={type} onChange={(e) => setType(e.target.value)}>
            {CIRCLE_TYPES.map((c) => (
              <option key={c} value={c}>{tt(`circle.type.${c}`, c)}</option>
            ))}
          </select>
        </Field>
        <Field label={tt('circle.col.desc', '简介')}>
          <input style={inputStyle} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label={tt('circle.col.tags', '标签')} hint={tt('circle.tagsHint', '多个标签用逗号分隔')}>
          <input style={inputStyle} value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>
        <Field label={tt('circle.col.visibility', '可见范围')} hint={tt('circle.visibilityHint', '仅本人可见：不出现在他人的「可加入」列表')}>
          <select style={inputStyle} value={visibility} onChange={(e) => setVisibility(e.target.value)}>
            <option value="PRIVATE">{tt('circle.visibility.PRIVATE', '仅本人可见')}</option>
            <option value="SHARED">{tt('circle.visibility.SHARED', '共享给他人')}</option>
          </select>
        </Field>
      </div>

      {/* 「活动设计」：勾选要向宾客采集的信息字段 + 实时预览（位于基础信息与人员来源之间） */}
      <CollectFieldDesigner value={collectKeys} onChange={setCollectKeys} fetchEntries={loadCollectEntries} disabled={!canWrite} />

      <div style={{ marginTop: 16, border: `1px solid ${C.line}`, borderRadius: 6, background: '#fff', padding: 14 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 14, fontWeight: 600, color: C.ink1 }}>{tt('circle.sourceTitle', '人员来源')}</h3>
        <p style={{ margin: '0 0 12px', fontSize: 12, color: C.ink3 }}>{tt('circle.sourceHint', '三种来源可同时选择，系统会自动去重；联系资料会随重组 / 导入一并搬运。')}</p>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <Field label={tt('circle.sourceFromCircle', '从既有社交圈重组')} hint={tt('circle.sourceFromCircleHint', '把该圈的人员与联系资料复制到新圈')}>
            <select style={inputStyle} value={sourceCircleId} onChange={(e) => setSourceCircleId(e.target.value)}>
              <option value="">{tt('circle.sourceNone', '不使用')}</option>
              {circles.map((c) => (
                <option key={c.id} value={c.id}>{c.name}（{c.memberCount}）</option>
              ))}
            </select>
          </Field>
          <Field label={tt('circle.sourceFromList', '从宾客名单导入')} hint={tt('circle.sourceFromListHint', '把名单行的标准键映射为圈内联系资料')}>
            <select style={inputStyle} value={sourceListId} onChange={(e) => setSourceListId(e.target.value)}>
              <option value="">{tt('circle.sourceNone', '不使用')}</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>{l.name}{typeof l.recordCount === 'number' ? `（${l.recordCount}）` : ''}</option>
              ))}
            </select>
          </Field>
        </div>
        <div style={{ marginTop: 12 }}>
          <Field label={tt('circle.extraMembers', '额外人员')} hint={tt('circle.extraMembersHint', '一行一个姓名，或用逗号分隔')}>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <button type="button" style={btnGhost} onClick={() => setPickerOpen(true)} disabled={!canWrite}>
                {tt('circle.picker.open', '从社交圈 / 名单一键选取')}
              </button>
              {pickedMembers.length > 0 && (
                <span style={{ fontSize: 12, color: C.ink3 }}>{tt('circle.picker.openHint', '跨来源勾选人员，系统自动去重')}（{pickedMembers.length}）</span>
              )}
            </div>
            {pickedMembers.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                {pickedMembers.map((m, i) => (
                  <span key={`${m.userId ?? ''}-${m.name}-${i}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#f1f5f9', border: `1px solid ${C.line}`, borderRadius: 12, padding: '2px 8px', fontSize: 12, color: C.ink1 }}>
                    {m.name}
                    <button type="button" style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: C.ink3, fontSize: 12 }} onClick={() => setPickedMembers((prev) => prev.filter((_, idx) => idx !== i))}>×</button>
                  </span>
                ))}
              </div>
            )}
            <LongTextArea
              style={{ ...inputStyle, minHeight: 72 }}
              rows={3}
              maxLength={2000}
              value={extraNames}
              onChange={(e) => setExtraNames(e.target.value)}
              placeholder={tt('circle.extraMembersPlaceholder', '张三，李四')}
              aiScene="note"
            />
          </Field>
        </div>
      </div>

      <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" style={btnGhost} onClick={() => navigate('/user/social-circles')}>{tt('common.cancel', '取消')}</button>
        <button type="button" style={btnPrimary} disabled={saving || !name.trim() || !canWrite} onClick={() => void submit()}>
          {saving ? tt('common.saving', '保存中...') : tt('common.confirm', '确认')}
        </button>
      </div>

      <UserPersonPickerDialog
        open={pickerOpen}
        mode="multi"
        templateId=""
        onClose={() => setPickerOpen(false)}
        onConfirmMulti={(members) => {
          setPickedMembers((prev) => {
            const seen = new Set(prev.map((p) => `${p.userId ?? ''}|${p.name}`));
            const merged = [...prev];
            for (const m of members) {
              const key = `${m.userId ?? ''}|${m.name}`;
              if (!seen.has(key)) {
                seen.add(key);
                merged.push(m);
              }
            }
            return merged;
          });
          setPickerOpen(false);
        }}
      />
    </div>
  );
}
