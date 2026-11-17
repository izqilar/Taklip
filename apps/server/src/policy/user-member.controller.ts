import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import * as bcrypt from 'bcrypt';
import { Prisma } from '../../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { MemberStateService } from './member-state.service';
import { IdentityMaterialService } from './identity-material.service';
import { MEMBER_STATE } from './member-state.constants';
import { isDerivedCertValidityWrite } from './cert-validity-guard';
import { CompleteProfileDto, VerifyIdentityMaterialDto } from './dto/profile.dto';

interface AuthedRequest {
  user: { id: string };
}

/**
 * 注册管线相关端点（会员状态 / 完善资料转正 / 身份材料校验）。
 * 这些端点本身**不属于有偿功能**，全局 FeaturePolicyGuard 不会拦截，
 * 以保证预备会员始终能进入「账户详情」点击「编辑」完成自救。
 */
@Controller('api/user')
@UseGuards(AuthGuard('jwt'))
export class UserMemberController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberState: MemberStateService,
    private readonly identityMaterial: IdentityMaterialService,
  ) {}

  /** 会员状态摘要 + 转正缺失项 + 展示层能力矩阵（转正成功后前端据此刷新权限） */
  @Get('member-state')
  @HttpCode(200)
  getMemberState(@Req() req: AuthedRequest) {
    return this.memberState.membership(req.user.id);
  }

  /**
   * 保存「完善个人资料」：
   *  - 无论校验是否通过，先暂存所有合法字段（含身份认证资料图片，不做 OCR）；
   *  - 转正必填项完整且无错误 → 走统一状态入口（乐观锁）转为 ACTIVE；
   *  - 否则保持 PRE_ACTIVE，返回明确的缺失项与错误项。
   */
  @Post('profile/complete')
  @HttpCode(200)
  async complete(@Req() req: AuthedRequest, @Body() dto: CompleteProfileDto) {
    const userId = req.user.id;
    const errors: { field: string; message: string }[] = [];
    const data: Prisma.UserUpdateInput = {};
    // 旧证件影像 / 号码快照：只有「实际写库且值变化」才撤销材料校验结论
    const before = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        idCard: true, idCardFront: true, idCardBack: true,
        idCardExpire: true, idCardLongTerm: true,
      },
    });

    // —— 基础数据 ——
    if (dto.nickname !== undefined) {
      const v = dto.nickname.trim();
      if (!v) errors.push({ field: 'nickname', message: '昵称不能为空' });
      else {
        const dup = await this.prisma.user.findUnique({ where: { nickname: v } });
        if (dup && dup.id !== userId) errors.push({ field: 'nickname', message: '该昵称已被占用' });
        else data.nickname = v;
      }
    }
    if (dto.realName !== undefined) data.realName = dto.realName.trim();
    if (dto.bio !== undefined) data.bio = dto.bio;
    if (dto.avatar !== undefined) data.avatar = dto.avatar;
    if (dto.gender !== undefined) data.gender = dto.gender;

    // —— 账号安全 ——
    if (dto.email !== undefined) {
      const v = dto.email.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
        errors.push({ field: 'email', message: '邮箱格式不正确' });
      } else {
        const dup = await this.prisma.user.findUnique({ where: { email: v } });
        if (dup && dup.id !== userId) errors.push({ field: 'email', message: '该邮箱已被注册' });
        else data.email = v;
      }
    }
    if (dto.newPassword !== undefined) {
      data.password = await bcrypt.hash(dto.newPassword, 10);
    }

    // —— 归属（所在地）与作用域：regionPath 由服务端按 Region 派生，不接受前端自断言 ——
    if (dto.contactAddress !== undefined) data.contactAddress = dto.contactAddress.trim();
    if (dto.regionId !== undefined && dto.regionId.trim() !== '') {
      const region = await this.prisma.region.findUnique({
        where: { id: dto.regionId.trim() },
        select: { id: true, regionPath: true, code: true },
      });
      if (!region) {
        errors.push({ field: 'regionId', message: '所选所在地不存在，请重新选择' });
      } else {
        // regionId 是关系标量，需通过关系 connect 写入（UserUpdateInput 不暴露 regionId）
        data.region = { connect: { id: region.id } };
        data.regionPath = region.regionPath ?? region.code;
      }
    }

    // —— 身份认证资料：仅暂存，不触发 OCR、不作为转正前置条件 ——
    if (dto.idCard !== undefined) {
      const v = dto.idCard.trim();
      if (v && !/^\d{17}[\dXx]$/.test(v)) {
        errors.push({ field: 'idCard', message: '身份证号格式不正确（应为 18 位，末位可为 X）' });
      } else {
        data.idCard = v;
      }
    }
    if (dto.idCardFront !== undefined) data.idCardFront = dto.idCardFront;
    if (dto.idCardBack !== undefined) data.idCardBack = dto.idCardBack;
    // 人像面识别 / 手填的结构化字段（民族 / 出生日期 / 住址），与 PATCH /api/auth/me 同口径
    if (dto.nation !== undefined) data.nation = dto.nation.trim();
    if (dto.idCardBirthDate !== undefined) data.idCardBirthDate = dto.idCardBirthDate.trim();
    if (dto.idCardAddress !== undefined) data.idCardAddress = dto.idCardAddress.trim();
    // 「有效期至 / 长期有效」：与业务申请表单「主体资质材料」共用同一份 User 表资料
    if (dto.idCardExpire !== undefined) data.idCardExpire = dto.idCardExpire.trim();
    if (dto.idCardLongTerm !== undefined) data.idCardLongTerm = dto.idCardLongTerm;

    // 证件材料一旦换了，之前那次 VERIFIED 不能再作为高风险功能的准入依据。
    // 与资料写入同一 update 内完成，避免中间态被并发请求利用；不改变会员状态、不阻断普通转正。
    // 🔴 有效期 / 长期有效：按证件号推导出的值属系统回填（policy/cert-validity-guard），
    //    不算材料变更；手工改成别的日期仍撤销，防止用「先校验通过再改日期」绕过准入。
    const expireChanged =
      (typeof data.idCardExpire === 'string' && data.idCardExpire !== (before?.idCardExpire ?? '')) ||
      (typeof data.idCardLongTerm === 'boolean' && data.idCardLongTerm !== (before?.idCardLongTerm ?? false));
    const expireDerived = expireChanged && isDerivedCertValidityWrite(
      typeof data.idCard === 'string' ? data.idCard : before?.idCard,
      typeof data.idCardExpire === 'string' ? data.idCardExpire : dto.idCardExpire,
      typeof data.idCardLongTerm === 'boolean' ? data.idCardLongTerm : dto.idCardLongTerm,
    );
    const materialChanged =
      (typeof data.idCard === 'string' && data.idCard !== (before?.idCard ?? '')) ||
      (typeof data.idCardFront === 'string' && data.idCardFront !== (before?.idCardFront ?? '')) ||
      (typeof data.idCardBack === 'string' && data.idCardBack !== (before?.idCardBack ?? '')) ||
      (expireChanged && !expireDerived);
    if (materialChanged) {
      data.identityMaterialVerified = false;
      data.identityMaterialVerifiedAt = null;
      data.identityMaterialCheckStatus = 'NONE';
      data.identityMaterialCheckMessage = null;
    }

    // 暂存已填内容：此处绝不写 memberState，状态流转只走 MemberStateService
    if (Object.keys(data).length > 0) {
      await this.prisma.user.update({ where: { id: userId }, data });
    }

    const updated = await this.memberState.snapshot(userId);
    const missing = this.memberState.computeMissing(updated);

    if (errors.length > 0 || missing.length > 0 || updated.memberState !== MEMBER_STATE.PRE_ACTIVE) {
      return {
        activated: false,
        saved: true,
        memberState: updated.memberState,
        missing,
        errors,
        message:
          errors.length > 0 || missing.length > 0
            ? '已暂存填写内容，账号仍为预备会员；请补齐缺失项或修正错误项后再保存。'
            : '账号已是正式会员，资料已保存。',
        membership: await this.memberState.membership(userId),
      };
    }

    // 转正：统一入口 + 乐观锁 CAS（并发请求零命中会抛 409 MEMBER_STATE_CONFLICT）
    const activated = await this.memberState.activate(userId, updated.stateVersion);
    return {
      activated: true,
      saved: true,
      memberState: activated.memberState,
      missing: [],
      errors: [],
      message: '资料校验通过，已转为正式会员，平台功能已开放。',
      membership: await this.memberState.membership(userId),
    };
  }

  /**
   * 身份证正反面材料合法性校验（功能触发式收集，非转正前置）。
   * 通过 → identity_material_verified = true；质量不足 → 可重试；无关/不一致 → 阻断。
   */
  @Post('identity-material/verify')
  @HttpCode(200)
  verifyMaterial(@Req() req: AuthedRequest, @Body() dto: VerifyIdentityMaterialDto) {
    return this.identityMaterial.verify(req.user.id, dto);
  }
}
