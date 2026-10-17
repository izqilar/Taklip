import { apiGet, apiPost, apiPut, apiDelete } from './user/invitationShared';

export type MemberType = 'CLIENT' | 'GUEST_LIST' | 'BATCH_PROJECT';

export interface MarketingGroup {
  id: string;
  name: string;
  description?: string;
  scene?: string;
  sortOrder: number;
  memberCount: number;
  updatedAt: string;
}

export interface GroupMember {
  id: string;
  memberType: MemberType;
  memberId: string;
  label?: string;
  sortOrder: number;
}

export interface Candidate {
  id: string;
  label: string;
}

/** 把监督态 subject 拼到 query（与 invitationShared 的 useSubjectScope.q 同口径） */
function withSubj(path: string, subject?: string) {
  return subject ? `${path}${path.includes('?') ? '&' : '?'}subject=${encodeURIComponent(subject)}` : path;
}

export const listGroups = (subject?: string) =>
  apiGet<MarketingGroup[]>(withSubj('/marketing-groups', subject));

export const getGroup = (id: string, subject?: string) =>
  apiGet<{
    id: string;
    name: string;
    description?: string;
    scene?: string;
    sortOrder: number;
    memberCount: number;
    updatedAt: string;
    members: GroupMember[];
  }>(withSubj(`/marketing-groups/${id}`, subject));

export const createGroup = (body: Partial<MarketingGroup>, subject?: string) =>
  apiPost<MarketingGroup>('/marketing-groups', { ...body, ...(subject ? { subject } : {}) });

export const updateGroup = (id: string, body: Partial<MarketingGroup>, subject?: string) =>
  apiPut<MarketingGroup>(`/marketing-groups/${id}`, { ...body, ...(subject ? { subject } : {}) });

export const deleteGroup = (id: string, subject?: string) =>
  apiDelete<{ ok: boolean }>(`/marketing-groups/${id}`, subject ? { subject } : {});

export const addMembers = (
  id: string,
  members: { memberType: MemberType; memberId: string }[],
  subject?: string,
) =>
  apiPost<{ count: number }>(`/marketing-groups/${id}/members`, {
    members,
    ...(subject ? { subject } : {}),
  });

export const removeMembers = (id: string, memberIds: string[], subject?: string) =>
  apiDelete<{ count: number }>(`/marketing-groups/${id}/members`, {
    memberIds,
    ...(subject ? { subject } : {}),
  });

export const listCandidates = (memberType: MemberType, subject?: string) =>
  apiGet<Candidate[]>(withSubj(`/marketing-groups/candidates?memberType=${memberType}`, subject));

export interface GenerateGroupBody {
  templateId: string;
  ownerType: 'ORG' | 'CLIENT';
  clientId?: string;
}

export interface GenerateGroupResult {
  projectId: string;
  /** 终态复调（无新渲染）时为 null */
  jobId: string | null;
  rendered: number;
  skippedLists: { id: string; name: string; reason: string }[];
  newCycle?: boolean;
}

/** 按分组一键生成（策划文档 §3.2）。subject 走 body（控制器读 body.subject，不走 query） */
export const generateFromGroup = (id: string, body: GenerateGroupBody, subject?: string) =>
  apiPost<GenerateGroupResult>(`/marketing-groups/${id}/generate`, {
    ...body,
    ...(subject ? { subject } : {}),
  });

export interface PrecheckFieldHit {
  key: string;
  label: string;
  rows?: number;
}

export interface PrecheckListRow {
  listId: string;
  listName: string;
  total: number;
  missing: { key: string; label: string }[];
  emptyHits: { key: string; label: string; rows: number }[];
}

export interface PrecheckGroupResult {
  source: 'template' | 'registry';
  lists: PrecheckListRow[];
  skippedLists: { id: string; name: string; reason: string }[];
}

/** 分组字段预检（策划文档 §3.6，只警告不阻断）。subject 走 body */
export const precheckGroupFields = (id: string, body: GenerateGroupBody, subject?: string) =>
  apiPost<PrecheckGroupResult>(`/marketing-groups/${id}/precheck`, {
    ...body,
    ...(subject ? { subject } : {}),
  });
