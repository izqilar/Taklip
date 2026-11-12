import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MemberStateService } from './member-state.service';
import { IDENTITY_SECTION_PATH } from './member-state.constants';
import {
  OCR_PROVIDER,
  normalizeGender,
  type OcrProvider,
  type OcrResult,
} from './ocr/ocr-provider';
import type { VerifyIdentityMaterialDto } from './dto/profile.dto';

/**
 * 身份认证材料服务 —— 只做「证件材料合法性与相关性校验」，不是实名认证。
 *
 * 通过（VERIFIED）：仅标记 identity_material_verified = true，代表身份证正反面材料合法、
 * 关键字段可识别且六字段信息一致；同时用识别结果回填用户未填写的
 * 姓名 / 性别 / 民族 / 出生日期 / 身份证号 / 住址，并把识别结果返回给前端用于自动填充表单。
 * 该标记**不改变会员状态**，只影响配置化清单中 highRisk 功能的准入。
 */
@Injectable()
export class IdentityMaterialService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberState: MemberStateService,
    @Inject(OCR_PROVIDER) private readonly ocr: OcrProvider,
  ) {}

  async verify(userId: string, dto: VerifyIdentityMaterialDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true, realName: true, idCard: true,
        idCardFront: true, idCardBack: true,
        gender: true, nation: true, idCardBirthDate: true, idCardAddress: true,
      },
    });
    if (!user) throw new NotFoundException('用户不存在');

    // 模拟场景参数只交给模拟适配器，与 NODE_ENV 解耦：
    // 真实 provider（即使运行在未设 NODE_ENV 的预发实例）一律忽略客户端可伪造的 sample / recognized。
    const simulated = this.ocr.simulated;
    const result: OcrResult = await this.ocr.verify({
      frontKey: dto.frontKey,
      backKey: dto.backKey,
      declaredRealName: dto.realName ?? user.realName ?? undefined,
      declaredIdCard: dto.idCard ?? user.idCard ?? undefined,
      declaredGender: dto.gender ?? user.gender ?? undefined,
      declaredNation: dto.nation ?? user.nation ?? undefined,
      declaredBirthDate: dto.birthDate ?? user.idCardBirthDate ?? undefined,
      declaredAddress: dto.address ?? user.idCardAddress ?? undefined,
      quality: dto.quality,
      sample: simulated ? dto.sample : undefined,
      recognized: simulated ? dto.recognized : undefined,
    });

    // 换过证件影像 ⇒ 旧的「材料已校验」结论不再成立。
    // 同一对影像重拍重试（QUALITY_RETRY）保留既有结论，避免一次抖动把高风险权限无谓回收。
    const materialChanged =
      dto.frontKey !== (user.idCardFront ?? '') || dto.backKey !== (user.idCardBack ?? '');
    const revokeVerified = materialChanged && result.status !== 'VERIFIED'
      ? { identityMaterialVerified: false, identityMaterialVerifiedAt: null }
      : {};

    // 每次校验落审计（含质量重试 / 阻断），便于追溯与重试
    await this.prisma.identityMaterialCheck.create({
      data: {
        userId,
        frontKey: dto.frontKey,
        backKey: dto.backKey,
        result: result.status,
        confidence: result.confidence,
        simulated: result.simulated,
        message: result.message,
        ...(result.front ? { frontFields: result.front as any } : {}),
        ...(result.back ? { backFields: result.back as any } : {}),
      },
    });

    if (result.status === 'VERIFIED') {
      const data: Record<string, unknown> = {
        identityMaterialVerified: true,
        identityMaterialVerifiedAt: new Date(),
        identityMaterialCheckStatus: 'VERIFIED',
        identityMaterialCheckMessage: result.message,
        idCardFront: dto.frontKey,
        idCardBack: dto.backKey,
      };
      // 识别结果回填：不覆盖用户已填写内容，避免误识别改写实名资料。
      // 前端同时拿到 recognized 六字段填入表单，由「保存」把用户确认后的值正式落库。
      const front = result.front;
      if (!user.realName && front?.name) data.realName = front.name;
      if (!user.idCard && front?.idNumber) data.idCard = front.idNumber;
      if (!user.gender && front?.gender) data.gender = normalizeGender(front.gender) || 'U';
      if (!user.nation && front?.nation) data.nation = front.nation;
      if (!user.idCardBirthDate && front?.birthDate) data.idCardBirthDate = front.birthDate;
      if (!user.idCardAddress && front?.address) data.idCardAddress = front.address;
      await this.prisma.user.update({ where: { id: userId }, data });
    } else if (result.status === 'BLOCKED') {
      // 明确无关 / 伪造嫌疑 / 信息不一致：撤销已通过标记，阻止本次材料提交生效
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          identityMaterialVerified: false,
          identityMaterialVerifiedAt: null,
          identityMaterialCheckStatus: 'BLOCKED',
          identityMaterialCheckMessage: result.message,
          // 图片仍暂存供预览与重新上传，但不视为通过校验
          idCardFront: dto.frontKey,
          idCardBack: dto.backKey,
        },
      });
    } else {
      // 图像质量导致的低置信度：允许重拍重试；同一对影像保留既有通过标记，
      // 但换了影像就撤销旧结论（否则可用「换图 + 制造质量问题」保住高风险权限）。
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          ...revokeVerified,
          identityMaterialCheckStatus: 'QUALITY_RETRY',
          identityMaterialCheckMessage: result.message,
          idCardFront: dto.frontKey,
          idCardBack: dto.backKey,
        },
      });
    }

    return {
      status: result.status,
      verified: result.status === 'VERIFIED',
      message: result.message,
      confidence: result.confidence,
      issues: result.issues,
      simulated: result.simulated,
      provider: result.provider,
      recognized: result.front ?? null,
      // 明确语义边界：材料合法性校验，不含活体检测 / 人脸比对 / 公安库实名核验
      scope: 'ID_CARD_MATERIAL_LEGITIMACY_ONLY',
      guide: IDENTITY_SECTION_PATH,
      membership: await this.memberState.membership(userId),
    };
  }
}
