import {
  Controller,
  Get,
  Post,
  Patch,
  Body,
  Param,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { OrgAccess } from '../common/decorators/org-access.decorator';
import { OrgAccessGuard } from '../common/guards/org-access.guard';
import { AgentService } from './agent.service';
import { CreateAgentDto, UpdateAgentDto, UpdateAgentRegionDto } from './dto/agent.dto';

/**
 * 总台·代理商管理端点。
 *
 * 🔴 权限模型增强（方案 §12）：由 `@Roles('ADMIN')` 升级为 `@OrgAccess('CONSOLE', ...)`，
 *   使「只管代理商、不管服务商」的总台细分岗位成为可能：
 *   - ADMIN（含视察窗口 originalRole=ADMIN）：OrgAccessGuard 第 0 条恒放行，行为不变；
 *   - CONSOLE 员工（USER 身份 + ACTIVE 成员）：须持有对应 agent:* 原子且 grantState=GRANTED、
 *     dataScope=all 才放行（读=agent:review，写按动作细分）。
 *   - AGENT / PROVIDER / 其它角色：不在 CONSOLE legacy 白名单、无 CONSOLE 成员关系 → 403。
 *
 * 权限键与 provider:* 一一对称：review=入驻初审 / qualification=资质管理 / upgrade=业务审批。
 */
@Controller('api/admin')
@UseGuards(AuthGuard('jwt'))
export class AgentController {
  constructor(private readonly agentService: AgentService) {}

  /** 代理商列表（读：agent:review） */
  @Get('agents')
  @OrgAccess('CONSOLE', { requirePerm: 'agent:review', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  listAgents() {
    return this.agentService.listAgents();
  }

  /** 单个代理商详情（读：agent:review，供前台改辖区页回填） */
  @Get('agents/:id')
  @OrgAccess('CONSOLE', { requirePerm: 'agent:review', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  getAgent(@Param('id') id: string) {
    return this.agentService.getAgent(id);
  }

  /** 新建代理商并绑定辖区（写：agent:review 入驻初审） */
  @Post('agents')
  @OrgAccess('CONSOLE', { requirePerm: 'agent:review', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  createAgent(@Body() dto: CreateAgentDto) {
    return this.agentService.createAgent(dto);
  }

  /** 修改代理商辖区（写：agent:qualification 资质/归属管理） */
  @Patch('agents/:id/region')
  @OrgAccess('CONSOLE', { requirePerm: 'agent:qualification', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  updateRegion(@Param('id') id: string, @Body() dto: UpdateAgentRegionDto) {
    return this.agentService.updateAgentRegion(id, dto);
  }

  /** 管理员全量编辑代理商（写：agent:upgrade 业务审批，对齐 UI 原型「编辑」弹窗） */
  @Patch('agents/:id')
  @OrgAccess('CONSOLE', { requirePerm: 'agent:upgrade', requireScope: 'all' })
  @UseGuards(OrgAccessGuard)
  updateAgent(@Param('id') id: string, @Body() dto: UpdateAgentDto) {
    return this.agentService.updateAgent(id, dto);
  }
}
