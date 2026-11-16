/**
 * 代理商「资质中心」（自身域 SELF）—— 与「辖区治理」（REGION，审别人）严格分离的四个页面。
 *
 * 来源：docs/代理商视角资质中心模块规划-开发文档.md（Q1=方案A / Q2=4项全做 / Q5=定稿name + v2 业务申请重定义）
 *   - agent/qualification-profile  主体资质：独立证照模块（agent/qualification-licenses，SELF），多类资质 CRUD + 状态管理。
 *   - agent/business-apply         业务申请：经营许可（agent/business-applications，独立管线），v2 重定义。
 *   - agent/role-apply             资格申请：复用 SpQualificationApply(variant=agent)，JOIN/SETTLE 双隧道。
 *   - agent/agency-contract        代理协议：agent/agency-contracts（providerId=本人, type=AGENCY），只读。
 *
 * 🔴 自身域铁律：数据恒取 req.user.id（ADMIN 视察走 ?subject=/?userId=），绝不按 regionPath 收敛。
 * 🔴 业务申请与资格申请完全独立：不同端点/表单/编号/管线/审批角色，零共用。
 * 🔴 readonly=true（运维管理员/视察只读）时所有写入口禁用且不发请求。
 */
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import { Pill, type PillTone } from '../components/ui/Pill';
import { GenericListPage, type ColumnDef, type ChipFilter, type DetailFieldDef } from '../components/GenericListPage';
import { SpQualificationApply } from './provider/SpQualificationApply';
import { useLayer } from '../providers/layerContext';
import { t } from '../i18n/t';
import { cleanCode } from '../config/labels';
import { BUSINESS_STATUS, businessTypeLabels } from '../config/businessCatalog';

const CHIP_AGENT = t('pages.chip.agentSelf', '代理商 · 自身作用域');
const dt = (v: any) => (v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—');
const maskCert = (no: string) => (!no ? '—' : no.length <= 8 ? no : no.slice(0, 4) + '****' + no.slice(-4));

/* ═══════════════════════════════════ 1. 主体资质（独立证照模块） ═══════════════════════════════════ */

const licTone = (s: string): PillTone => s === '有效' ? 'ok' : s === '待审核' ? 'ac' : s === '已过期' ? 'warn' : 'bad';

export const AgentQualificationProfile = () => {
  const navigate = useNavigate();
  const { readonly, objectScope } = useLayer();
  const [params] = useSearchParams();
  const uid = objectScope?.id || params.get('subject') || params.get('userId') || '';
  const qs = uid ? `&subject=${encodeURIComponent(uid)}` : '';

  const columns: ColumnDef[] = [
    { title: t('pages.col.licNo', '编号'), dataIndex: 'licNo', width: 110, render: (v: string) => cleanCode(v) },
    { title: t('pages.field.certName', '资质名称'), dataIndex: 'name', width: 140, ellipsis: true },
    { title: t('pages.field.certNo', '证件编号'), dataIndex: 'certNo', width: 150, render: (v: string) => maskCert(v) },
    { title: t('pages.field.certType', '资质类型'), dataIndex: 'type', width: 120 },
    { title: t('pages.field.issuer', '发证机关'), dataIndex: 'issuer', width: 130, ellipsis: true },
    { title: t('pages.field.validTo', '有效期'), dataIndex: 'validTo', width: 120, render: (v: string, r: any) => r.longTerm ? t('common.longTerm', '长期有效') : (v ? String(v).slice(0, 10) : '—') },
    { title: t('pages.field.auditStatus', '审核状态'), dataIndex: 'status', width: 110, render: (v: string) => <Pill tone={licTone(v)}>{v}</Pill> },
    { title: t('pages.col.createdAt', '创建时间'), dataIndex: 'createdAt', width: 170, render: (v: string) => dt(v) },
  ];
  const chipFilters: ChipFilter[] = [
    { label: t('pages.enum.all', '全部'), value: 'all' },
    { label: '有效', value: '有效', field: 'status' },
    { label: '待审核', value: '待审核', field: 'status' },
    { label: '已过期', value: '已过期', field: 'status' },
    { label: '已驳回', value: '已驳回', field: 'status' },
  ];
  const detailFields: DetailFieldDef[] = [
    { label: t('pages.col.licNo', '编号'), dataIndex: 'licNo' },
    { label: t('pages.field.certName', '资质名称'), dataIndex: 'name' },
    { label: t('pages.field.certType', '资质类型'), dataIndex: 'type' },
    { label: t('pages.field.certNo', '证件编号'), dataIndex: 'certNo' },
    { label: t('pages.field.issuer', '发证机关'), dataIndex: 'issuer' },
    { label: t('pages.field.validTo', '有效期'), dataIndex: 'validTo', format: 'date' },
    { label: t('pages.field.auditStatus', '审核状态'), dataIndex: 'status' },
    { label: t('pages.field.description', '资质说明'), dataIndex: 'description' },
  ];

  return (
    <GenericListPage
      title={t('pages.sec.agentQualificationProfile', '主体资质')}
      sub={t('pages.sec.agentQualProfileV2Sub', '多类具法律效力主体资质维护 · 脱敏展示 · 状态管理 · 自身作用域')}
      chip={CHIP_AGENT}
      resource="agent/qualification-licenses"
      staticFilters={uid ? [{ field: 'subject', operator: 'eq', value: uid }] : undefined}
      columns={columns}
      chipFilters={chipFilters}
      detailFields={detailFields}
      detailTag={t('pages.tag.cert', '资质')}
      pageSize={10}
      createLabel={t('pages.btn.newCert', '＋ 新增资质')}
      onCreate={readonly ? undefined : () => navigate(`/agent/qualification-profile/new${qs ? '?' + qs.slice(1) : ''}`)}
      rowActions={(r: any) => (
        <Button type="link" size="small" icon={<EditOutlined />} disabled={readonly} onClick={() => navigate(`/agent/qualification-profile/${r.id}${qs ? '?' + qs.slice(1) : ''}`)}>
          {t('common.view', '查看')} / {t('common.edit', '编辑')}
        </Button>
      )}
    />
  );
};

/* ═══════════════════════════════════ 2. 业务申请（v2 独立管线） ═══════════════════════════════════ */

export const AgentBusinessApply = () => {
  const navigate = useNavigate();
  const { readonly, objectScope } = useLayer();
  const [params] = useSearchParams();
  const uid = objectScope?.id || params.get('userId') || '';
  const qs = uid ? `&subject=${encodeURIComponent(uid)}` : '';

  const columns: ColumnDef[] = [
    { title: t('pages.col.code', '编号'), dataIndex: 'code', width: 150, render: (v: string) => cleanCode(v) },
    { title: t('pages.field.businessName', '业务名称'), dataIndex: 'businessName', width: 170, ellipsis: true },
    { title: t('pages.field.businessTypes', '业务类型'), dataIndex: 'businessTypes', render: (v: any) => (businessTypeLabels(v).slice(0, 2).join('、') || '—') },
    { title: t('pages.field.scope', '作用域'), dataIndex: 'scopeRegionPath', width: 120, render: (v: string) => v || '—' },
    { title: t('pages.field.validUntil', '有效期至'), dataIndex: 'validUntil', width: 130, render: (v: string) => (v ? String(v).slice(0, 10) : t('common.longTerm', '长期')) },
    { title: t('pages.col.status', '状态'), dataIndex: 'status', width: 130, render: (v: string) => <Pill tone={(BUSINESS_STATUS[v]?.tone ?? 'mut') as PillTone}>{BUSINESS_STATUS[v]?.label ?? v}</Pill> },
    { title: t('pages.col.createdAt', '申请时间'), dataIndex: 'createdAt', width: 170, render: (v: string) => dt(v) },
  ];
  const chipFilters: ChipFilter[] = [
    { label: t('pages.enum.all', '全部'), value: 'all' },
    { label: '待总台终审', value: 'PENDING', field: 'status' },
    { label: '已通过', value: 'APPROVED', field: 'status' },
    { label: '已驳回', value: 'REJECTED', field: 'status' },
    { label: '已到期', value: 'EXPIRED', field: 'status' },
  ];
  const detailFields: DetailFieldDef[] = [
    { label: t('pages.col.code', '编号'), dataIndex: 'code' },
    { label: t('pages.field.businessName', '业务名称'), dataIndex: 'businessName' },
    { label: t('pages.field.scope', '作用域'), dataIndex: 'scopeRegionPath' },
    { label: t('pages.field.validUntil', '有效期至'), dataIndex: 'validUntil', format: 'date' },
    { label: t('pages.col.status', '状态'), dataIndex: 'status' },
    { label: t('pages.col.createdAt', '申请时间'), dataIndex: 'createdAt', format: 'date' },
  ];

  return (
    <GenericListPage
      title={t('pages.sec.agentBusinessApply', '业务申请')}
      sub={t('pages.sec.agentBusinessApplyV2Sub', '申请开展服务业务的经营许可 · 八大服务域 · 总台终审 · 授权到期可续期')}
      chip={CHIP_AGENT}
      resource="agent/business-applications"
      staticFilters={uid ? [{ field: 'userId', operator: 'eq', value: uid }] : undefined}
      columns={columns}
      chipFilters={chipFilters}
      detailFields={detailFields}
      detailTag={t('pages.tag.apply', '申请')}
      pageSize={10}
      createLabel={t('pages.btn.newApply', '＋ 新建申请')}
      onCreate={readonly ? undefined : () => navigate(`/agent/business-apply/new${qs ? '?' + qs.slice(1) : ''}`)}
      rowActions={(r: any) => (
        <Button type="link" size="small" onClick={() => navigate(`/agent/business-apply/${r.id}${qs ? '?' + qs.slice(1) : ''}`)}>
          {t('common.view', '查看')}{!readonly && ['DRAFT', 'REJECTED', 'WITHDRAWN'].includes(r.status) ? ` / ${t('common.edit', '编辑')}` : ''}
        </Button>
      )}
    />
  );
};

/* ═══════════════════════════════════ 3. 资格申请 ═══════════════════════════════════ */

/** 复用服务商视角同构实现（身份卡 + JOIN/SETTLE 双隧道 + 撤回 / 详情 / 重提），仅切换视角文案与回跳。 */
export const AgentRoleApply = () => <SpQualificationApply variant="agent" />;

/* ═══════════════════════════════════ 4. 代理协议 ═══════════════════════════════════ */

const CONTRACT_STAGE_TEXT: Record<string, string> = {
  NEGOTIATING: '协商中', AWAIT_PROVIDER_SIGN: '待代理商签署', AWAIT_PLATFORM_SIGN: '待平台签署',
  EFFECTIVE: '已生效', EXPIRED: '已到期', TERMINATED: '已终止', VOIDED: '已作废', APPROVING: '审批中',
};
const stagePill = (s: string) => {
  const tone = s === 'EFFECTIVE' ? 'ok' : ['EXPIRED', 'TERMINATED', 'VOIDED'].includes(s) ? 'mut' : 'warn';
  return <Pill tone={tone as PillTone}>{CONTRACT_STAGE_TEXT[s] ?? s ?? '—'}</Pill>;
};

export const AgentAgencyContract = () => {
  const [params] = useSearchParams();
  const { objectScope } = useLayer();
  const uid = objectScope?.id || params.get('subject') || params.get('userId') || '';

  const columns: ColumnDef[] = [
    { title: t('pages.col.contractNo', '合同编号'), dataIndex: 'contractNo', width: 170, render: (v: string) => v || '—' },
    { title: t('pages.col.contractName', '协议名称'), dataIndex: 'name', render: (v: string) => v || '—' },
    { title: t('pages.col.partyA', '签订主体'), dataIndex: 'partyA', render: (v: string) => v || '—' },
    { title: t('pages.col.region', '签约区域'), dataIndex: 'region', render: (v: string) => v || '—' },
    { title: t('pages.col.platformRate', '平台抽成'), dataIndex: 'platformRate', width: 100, render: (v: number) => (v == null ? '—' : `${v}%`) },
    { title: t('pages.col.exclusive', '独家保护'), dataIndex: 'exclusive', width: 100, render: (v: boolean) => (v ? t('common.yes', '是') : t('common.no', '否')) },
    { title: t('pages.col.signStage', '签署阶段'), dataIndex: 'signStage', width: 140, render: (v: string) => stagePill(v) },
    { title: t('pages.col.createdAt', '创建时间'), dataIndex: 'createdAt', width: 170, render: (v: string) => dt(v) },
  ];
  const chipFilters: ChipFilter[] = [
    { label: t('pages.enum.all', '全部'), value: 'all' },
    { label: t('pages.enum.effective', '已生效'), value: 'EFFECTIVE', field: 'signStage' },
    { label: '签署中', value: 'SIGNING', test: (r) => ['NEGOTIATING', 'AWAIT_PROVIDER_SIGN', 'AWAIT_PLATFORM_SIGN', 'APPROVING'].includes(r.signStage) },
    { label: '已失效', value: 'INVALID', test: (r) => ['EXPIRED', 'TERMINATED', 'VOIDED'].includes(r.signStage) },
  ];
  const detailFields: DetailFieldDef[] = [
    { label: t('pages.col.contractNo', '合同编号'), dataIndex: 'contractNo' },
    { label: t('pages.col.contractName', '协议名称'), dataIndex: 'name' },
    { label: t('pages.col.partyA', '签订主体'), dataIndex: 'partyA' },
    { label: t('pages.col.region', '签约区域'), dataIndex: 'region' },
    { label: t('pages.col.businessMode', '经营模式'), dataIndex: 'businessMode' },
    { label: t('pages.col.platformRate', '平台抽成'), dataIndex: 'platformRate' },
    { label: t('pages.col.exclusive', '独家保护'), dataIndex: 'exclusive' },
    { label: t('pages.col.signStage', '签署阶段'), dataIndex: 'signStage' },
    { label: t('pages.col.signDate', '签订日期'), dataIndex: 'signDate', format: 'date' },
    { label: t('pages.col.expireDate', '到期日期'), dataIndex: 'expireDate', format: 'date' },
    { label: t('pages.col.createdAt', '创建时间'), dataIndex: 'createdAt', format: 'date' },
  ];

  return (
    <GenericListPage
      title={t('pages.sec.agentAgencyContract', '代理协议')}
      sub={t('pages.sec.agentAgencyContractSub', '与平台签署的区域代理协议 · 协商 / 签署 / 生效全流程 · 自身作用域')}
      chip={CHIP_AGENT}
      resource="agent/agency-contracts"
      staticFilters={uid ? [{ field: 'subject', operator: 'eq', value: uid }] : undefined}
      columns={columns}
      chipFilters={chipFilters}
      detailFields={detailFields}
      detailTag={t('pages.tag.contract', '协议')}
      pageSize={10}
    />
  );
};
