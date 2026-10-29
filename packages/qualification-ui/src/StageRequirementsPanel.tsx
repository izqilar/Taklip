import type { CSSProperties } from 'react';
import type { PipelineStage, QualificationKind, StageCheckRecord } from '@h5design/qualification';
import { STAGE_LABEL, STAGE_ORDER, requirementsOf, type RequirementItem } from '@h5design/qualification';
import { BRAND, LEVEL_COLOR } from './theme';

export interface StageRequirementsPanelProps {
  /** 申请单全部阶段校验结果（服务端下发；按 stage + itemCode 匹配） */
  stageChecks: StageCheckRecord[];
  /** 单阶段模式：只渲染该阶段 */
  stage?: PipelineStage;
  /** 多阶段模式：按给定顺序分节渲染（缺省按 STAGE_ORDER 全量） */
  stages?: PipelineStage[];
  /** 申请层次（provider / agent），用于过滤仅对某一层次生效的要求项 */
  kind?: QualificationKind;
  /** 是否显示「校验方式」提示行（默认 true） */
  showVerify?: boolean;
  style?: CSSProperties;
}

/**
 * 阶段要求面板 —— 把「静态要求定义（STAGE_REQUIREMENTS）」与「运行时实测结果（stageChecks）」合并展示。
 *
 * 静态定义是审核依据的真源（双端共用，杜绝各自硬编码文案）；
 * 运行时结果来自服务端 `QualificationStageCheck`（MATERIAL / FINAL_REVIEW 环节实际写入）。
 * 未写入实测的阶段（SUBMIT / FIRST_REVIEW / SETTLE）仅展示要求清单，标注「待审核」。
 */
export function StageRequirementsPanel({
  stageChecks,
  stage,
  stages,
  kind,
  showVerify = true,
  style,
}: StageRequirementsPanelProps) {
  const sections: PipelineStage[] = stage ? [stage] : stages ?? STAGE_ORDER;
  const checksByStage = new Map<PipelineStage, StageCheckRecord[]>();
  for (const c of stageChecks ?? []) {
    const arr = checksByStage.get(c.stage) ?? [];
    arr.push(c);
    checksByStage.set(c.stage, arr);
  }

  return (
    <div style={{ padding: '4px 2px', ...style }}>
      {sections.map((st) => {
        const items = requirementsOf(st, kind);
        const checks = checksByStage.get(st) ?? [];
        const matched = (code: string) => checks.find((c) => c.itemCode === code);
        return (
          <div key={st} style={{ marginBottom: sections.length > 1 ? 14 : 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: BRAND.ink1, margin: '2px 0 8px' }}>
              {STAGE_LABEL[st] ?? st}
            </div>
            {items.length === 0 && (
              <div style={{ fontSize: 12, color: BRAND.ink3 }}>（无明确资质要求）</div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {items.map((it) => (
                <RequirementRow key={it.itemCode} item={it} check={matched(it.itemCode)} showVerify={showVerify} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RequirementRow({
  item,
  check,
  showVerify,
}: {
  item: RequirementItem;
  check?: StageCheckRecord;
  showVerify: boolean;
}) {
  const hasResult = !!check;
  const passed = check?.passed ?? false;
  const lvlColor = LEVEL_COLOR[item.level] ?? BRAND.ink3;

  return (
    <div
      style={{
        display: 'flex',
        gap: 9,
        alignItems: 'flex-start',
        borderRadius: 8,
        border: `1px solid ${BRAND.borderSoft}`,
        background: BRAND.bgSoft,
        padding: '8px 10px',
      }}
    >
      {/* 结果图标 */}
      <div style={{ flexShrink: 0, marginTop: 1 }}>
        {!hasResult ? (
          <span
            style={{
              display: 'inline-flex',
              width: 16,
              height: 16,
              borderRadius: '50%',
              border: `2px solid ${BRAND.ink3}`,
              boxSizing: 'border-box',
            }}
          />
        ) : passed ? (
          <span
            style={{
              display: 'inline-flex',
              width: 16,
              height: 16,
              borderRadius: '50%',
              background: BRAND.ok,
              color: '#fff',
              fontSize: 11,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            ✓
          </span>
        ) : (
          <span
            style={{
              display: 'inline-flex',
              width: 16,
              height: 16,
              borderRadius: '50%',
              background: BRAND.bad,
              color: '#fff',
              fontSize: 11,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            ✕
          </span>
        )}
      </div>

      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 600, color: BRAND.ink1 }}>{item.title}</span>
          {item.required ? (
            <span style={{ fontSize: 10.5, color: BRAND.bad, border: `1px solid ${BRAND.bad}`, borderRadius: 4, padding: '0 4px' }}>
              必填
            </span>
          ) : (
            <span style={{ fontSize: 10.5, color: BRAND.ink3, border: `1px solid ${BRAND.border}`, borderRadius: 4, padding: '0 4px' }}>
              提醒项
            </span>
          )}
          <span style={{ fontSize: 10.5, color: lvlColor }}>影响：{item.level}</span>
        </div>
        {showVerify && <div style={{ fontSize: 11, color: BRAND.ink3, marginTop: 2 }}>校验：{item.verify}</div>}
        {/* 实测结果 */}
        <div style={{ fontSize: 11.5, marginTop: 3 }}>
          {!hasResult ? (
            <span style={{ color: BRAND.ink3 }}>待审核 / 暂无实测</span>
          ) : passed ? (
            <span style={{ color: BRAND.ok }}>{check?.detail || '符合'}</span>
          ) : (
            <span style={{ color: BRAND.bad }}>{check?.detail || '不符合'}</span>
          )}
        </div>
      </div>
    </div>
  );
}
