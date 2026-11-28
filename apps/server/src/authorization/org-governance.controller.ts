/**
 * 组织与权限治理 · 管理端点（阶段二~四）
 * 关联文档：docs/组织与权限治理改造方案.md
 *
 * 权限模型（v1.4 分层下沉 / v1.6 岗位链路改造）：
 *  - 岗位字典：读=任意登录；seed/update/delete=ADMIN；新建(create)按层放行——
 *    ADMIN 任意层，代理/服务商拥有者或持 team:manage 的有效成员仅可建本层岗位
 *    （service.assertPostLayerManager 按 JWT 身份强制，不信任 body.orgType）。
 *    v1.5：岗位不再承载 perms/serviceType（权限单一真源=角色管理）。
 *    v1.6：岗位编码由后端隐式生成（{层代号}::{名称}）；排序字段/重排端点已移除；
 *    来源(builtin)按创建者身份判定——超级管理员→内置，其他身份→自定义（与 orgType 无关）。
 *  - 角色模板 / 部门树（组织级）：读=按 orgId 收窄（下层仅本组织，ADMIN 可跨组织）；
 *    写=ADMIN 或本组织拥有者或持 team:manage 的 ACTIVE∩GRANTED 成员。
 *  - 组织级操作日志：只读，按本组织实体（模板/部门/员工）targetId 归属收窄。
 *  - seed：ADMIN 触发（幂等，代码真源 → DB）；UI 不再暴露入口，仅供初始化/脚本调用。
 *
 * 🔴 写操作在服务层过双闸门：① core 红线校验（checkFuncPerms / validDataScope / isStandardStaffRole）；
 *    ② 组织归属门禁 assertOrgManager（orgType/orgId 不信任前端入参，库中记录为准）。
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Delete,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import type { JwtUser } from '../common/types/jwt-user';
import { OrgGovernanceService } from './org-governance.service';

type GReq = { user: JwtUser };

@Controller('api/org-governance')
@UseGuards(AuthGuard('jwt'))
export class OrgGovernanceController {
  constructor(private readonly gov: OrgGovernanceService) {}

  /* ── 阶段二：岗位字典 ── */

  @Get('posts')
  listPosts(@Query('orgType') orgType?: string, @Query('status') status?: string) {
    return this.gov.listPosts(orgType, undefined, status);
  }

  @Post('posts/seed')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  seedPosts() {
    return this.gov.seedPosts();
  }

  /** 新建岗位（v1.4 分层下沉）：ADMIN 任意层；代理/服务商拥有者或授权成员仅本层。
   *  🔴 越层校验在 service.createPost 内按 JWT 身份强制（不信任 body.orgType）；
   *     此处不能再挂 @Roles('ADMIN')，否则下层新建被提前 403 挡掉。seed 仍 ADMIN-only。 */
  @Post('posts')
  createPost(@Req() req: GReq, @Body() body: any) {
    return this.gov.createPost(req.user, body);
  }

  @Patch('posts/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  updatePost(@Req() req: GReq, @Param('id') id: string, @Body() body: any) {
    return this.gov.updatePost(req.user, id, body);
  }

  @Delete('posts/:id')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  deletePost(@Req() req: GReq, @Param('id') id: string) {
    return this.gov.deletePost(req.user, id);
  }

  /* ── 阶段三：角色模板 ── */

  @Get('templates')
  listTemplates(@Req() req: GReq, @Query('orgType') orgType?: string, @Query('orgId') orgId?: string, @Query('status') status?: string) {
    return this.gov.listTemplates(req.user, orgType, orgId, status);
  }

  @Post('templates')
  createTemplate(@Req() req: GReq, @Body() body: any) {
    return this.gov.createTemplate(req.user, body);
  }

  @Patch('templates/:id')
  updateTemplate(@Req() req: GReq, @Param('id') id: string, @Body() body: any) {
    return this.gov.updateTemplate(req.user, id, body);
  }

  @Delete('templates/:id')
  deleteTemplate(@Req() req: GReq, @Param('id') id: string) {
    return this.gov.deleteTemplate(req.user, id);
  }

  @Post('templates/batch-grant')
  batchGrant(@Req() req: GReq, @Body() body: { orgType: any; orgId: string; staffIds: string[]; templateId: string }) {
    return this.gov.batchGrant(req.user, body.orgType, body.orgId, body.staffIds ?? [], body.templateId);
  }

  /* ── 阶段四：组织部门树 ── */

  /**
   * 全平台部门树一次性取数（只读，ADMIN-only）：部门管理「全平台」视角专用。
   * 🔴 避免在前端按代理商逐个请求 depts（N+1），也不走 /admin/agents 的逐条指标计算。
   */
  @Get('platform-tree')
  @Roles('ADMIN')
  @UseGuards(RolesGuard)
  platformTree() {
    return this.gov.platformTreeData();
  }

  @Get('depts')
  listDepts(@Req() req: GReq, @Query('orgType') orgType: string, @Query('orgId') orgId: string) {
    return this.gov.listDepts(req.user, orgType, orgId);
  }

  /** 员工候选（部门管理负责人下拉 + 邮箱联动）：姓名 + userId + 邮箱，按视角收窄可见范围 */
  @Get('depts/staff-candidates')
  staffCandidates(@Req() req: GReq, @Query('orgType') orgType?: string, @Query('orgId') orgId?: string) {
    return this.gov.staffCandidates(req.user, orgType, orgId);
  }

  /** 服务商视角组织上下文（所属代理商名称）：部门树上级下拉以代理商为顶层，按 JWT 收窄 */
  @Get('depts/org-context')
  deptOrgContext(@Req() req: GReq, @Query('orgType') orgType?: string, @Query('orgId') orgId?: string) {
    return this.gov.deptOrgContext(req.user, orgType, orgId);
  }

  /** 组织级操作日志（只读）：治理类审计按本组织实体归属收窄 */
  @Get('audit-logs')
  listOrgAuditLogs(
    @Req() req: GReq,
    @Query('orgType') orgType: string,
    @Query('orgId') orgId: string,
    @Query('take') take?: string,
  ) {
    return this.gov.listOrgAuditLogs(req.user, orgType, orgId, take ? Number(take) : 100);
  }

  @Post('depts')
  createDept(@Req() req: GReq, @Body() body: any) {
    return this.gov.createDept(req.user, body);
  }

  /** 部门同级拖拽排序：批量更新 orderNum（跨级调整走编辑表单，后端强制校验同级+同组织） */
  @Post('depts/reorder')
  reorderDepts(@Req() req: GReq, @Body() body: { orgType: string; orgId: string; items: { id: string; orderNum: number }[] }) {
    return this.gov.reorderDepts(req.user, body);
  }

  @Patch('depts/:id')
  updateDept(@Req() req: GReq, @Param('id') id: string, @Body() body: any) {
    return this.gov.updateDept(req.user, id, body);
  }

  @Delete('depts/:id')
  deleteDept(@Req() req: GReq, @Param('id') id: string) {
    return this.gov.deleteDept(req.user, id);
  }
}
