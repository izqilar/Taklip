/**
 * 用户画像标签字典种子（P0 口径冻结产出）
 * 数据来源：docs/用户画像-六维标签口径清单.md
 * 幂等：按 code upsert。全部写入 DRAFT（P0 只上线字典，不启用采集）。
 * 用法：node scripts/_seed_profile_tag_dict.mjs
 */
import { PrismaClient } from '../apps/server/prisma/prisma-client/index.js';

const prisma = new PrismaClient();
const L = (zh, en) => ({ 'zh-CN': zh, en, 'kk-CN': zh, 'ky-CN': zh, ug: zh, 'uz-CN': zh });

// 六维 L1
const DIMS = [
  ['personalStrength', '个人特长', 'Personal Strengths'],
  ['emotionalNeed', '情感需求', 'Emotional Needs'],
  ['serviceCapability', '服务能力', 'Service Capability'],
  ['servicePreference', '服务偏好', 'Service Preferences'],
  ['serviceFit', '服务适配', 'Service Fit'],
  ['qualificationTrust', '资格与信任线索', 'Qualification & Trust'],
];

// L2: [dimension, code key, zh, en, source, sensitivity, views, definition, positives, negatives]
const L2 = [
  // 个人特长
  ['personalStrength','copywriting','文案撰写','Copywriting','SELF','BUSINESS','USAM','适用于有对外内容产出意愿者｜能独立撰写请柬/致辞/祝词｜仅转发模板不改字不勾',['可写婚礼致辞','可写开业贺词'],['只会复制现成文案']],
  ['personalStrength','visualDesign','视觉设计','Visual Design','SELF','BUSINESS','USAM','适用于具备图片/版式处理能力者｜能独立完成封面或海报排版｜仅套用现成模板不勾',['会用设计工具做主视觉'],['只会选模板配色']],
  ['personalStrength','photography','摄影摄像','Photography','SELF','BUSINESS','USAM','适用于具备拍摄能力者｜可承担现场拍摄或短视频录制｜仅手机随手拍不勾',['可负责婚礼跟拍'],['偶尔拍生活照']],
  ['personalStrength','hosting','主持礼仪','Hosting & Etiquette','SELF','BUSINESS','USAM','适用于具备现场表达/主持经验者｜可承担仪式主持或引导｜仅作为宾客出席不勾',['主持过庆典仪式'],['参加过婚礼']],
  ['personalStrength','eventPlanning','活动统筹','Event Planning','SELF','BUSINESS','USAM','适用于具备组织协调能力者｜可统筹宾客、流程与场地｜仅参与单点执行不勾',['统筹过百人活动流程'],['负责单一置办环节']],
  ['personalStrength','multilingual','多语沟通','Multilingual','SELF','BUSINESS','USAM','适用于具备第二语言或方言服务能力者｜可在服务中实际使用｜仅课堂学习经历不勾',['可双语接待宾客'],['学过但未使用']],
  // 情感需求（敏感）
  ['emotionalNeed','festiveMood','喜庆热闹氛围','Festive Atmosphere','SELF','SENSITIVE','U','适用于有明确场景诉求者｜偏好隆重热闹呈现｜无偏好或随意不勾',['希望现场锣鼓喧天'],['无所谓风格']],
  ['emotionalNeed','solemnMood','简约庄重氛围','Simple & Solemn','SELF','SENSITIVE','U','适用于有明确场景诉求者｜偏好克制正式表达｜仅因省钱简化不勾',['希望仪式简洁肃穆'],['因预算删减环节']],
  ['emotionalNeed','relationExpression','家庭与宾客关系表达','Family & Guest Relations','SELF','SENSITIVE','U','适用于希望突出亲缘/宾客关系者｜需在内容中体现称谓与关系｜仅走流程不勾',['想逐一感谢长辈'],['只写欢迎光临']],
  ['emotionalNeed','cultureTaboo','文化习俗与禁忌','Culture & Taboos','SELF','SENSITIVE','U','适用于有民族/地域习俗诉求者｜需遵守特定习俗或规避禁忌｜无特定习俗不勾',['需回避某类食材或颜色'],['无相关讲究']],
  ['emotionalNeed','privacyComm','隐私沟通偏好','Privacy Communication','SELF','SENSITIVE','U','适用于对信息暴露敏感者｜希望限制公开范围或沟通方式｜无特别要求不勾',['不愿公开手机号'],['不在意公开']],
  // 服务能力
  ['serviceCapability','wedding','可承接婚礼','Weddings','REVIEW','BUSINESS','USAM','适用于有对外服务意愿者｜可承接婚礼类场景｜仅参加不承接不勾',['提供婚礼布置'],['亲友婚礼帮忙']],
  ['serviceCapability','otherEvents','可承接寿宴/升学/开业','Other Celebrations','REVIEW','BUSINESS','USAM','适用于有对外服务意愿者｜可承接至少一类非婚礼庆典｜仅单一场景不勾其它',['可承接升学宴'],['只做婚礼']],
  ['serviceCapability','coverage','服务区域覆盖','Area Coverage','REVIEW','BUSINESS','USAM','适用于有对外服务意愿者｜明确可到场的服务区域｜全国口头承诺不勾',['覆盖本市三区'],['声称全国都可']],
  ['serviceCapability','flexibleSchedule','档期弹性','Schedule Flexibility','SELF','BUSINESS','USAM','适用于有对外服务意愿者｜可承诺固定或弹性服务时段｜看情况不勾',['周末可全天服务'],['有空就接']],
  ['serviceCapability','scale','可服务规模','Service Scale','SELF','BUSINESS','USAM','适用于有对外服务意愿者｜可明确承接人数区间｜无上限承诺不勾',['可服务 50-200 人'],['来者不拒']],
  // 服务偏好
  ['servicePreference','visualStyle','视觉风格倾向','Visual Style','SELF','BUSINESS','USM','适用于所有注册用户｜偏好某类视觉风格｜都可以不勾',['偏好中国风/极简'],['没有偏好']],
  ['servicePreference','mainColor','主色倾向','Main Color','SELF','BUSINESS','USM','适用于所有注册用户｜对主色调有明确偏好｜随场景变不勾',['偏好红金'],['看模板定']],
  ['servicePreference','languageRtl','语言与 RTL 需求','Language & RTL','SELF','BUSINESS','USM','适用于有特定语言阅读需求者｜需要小语种或 RTL 版式｜单语默认不勾',['需要维语右排'],['只看中文']],
  ['servicePreference','delivery','交付形态偏好','Delivery Format','SELF','BUSINESS','USM','适用于所有注册用户｜偏好 H5/打印/视频之一｜全都要不勾',['只要 H5 链接'],['都要']],
  ['servicePreference','channel','沟通渠道偏好','Communication Channel','SELF','BUSINESS','USM','适用于所有注册用户｜偏好固定沟通方式｜无偏好不勾',['只用站内信'],['随便']],
  // 服务适配
  ['serviceFit','timeWindow','场景时间窗','Event Window','SELF','BUSINESS','USAM','适用于有明确场景者｜已确定或大致确定举办时段｜以后再说不勾',['2027 年五一'],['还没想']],
  ['serviceFit','budget','预算区间','Budget Range','SELF','SENSITIVE','USAM','适用于有明确场景者｜给出可承受费用区间｜看着办不勾',['3000-5000 元'],['越便宜越好']],
  ['serviceFit','region','所在区域层级','Region Tier','FACT','BUSINESS','USAM','适用于所有注册用户｜归属某省/市/区（已绑定区域信息）｜未填写区域不勾',['乌鲁木齐市天山区'],['未选择区域']],
  ['serviceFit','accessibility','适老/无障碍需求','Accessibility','SELF','SENSITIVE','USM','适用于有特殊使用需求者｜需要适老或无障碍适配｜无需则不勾',['长辈需大字版'],['不需要']],
  // 资格与信任（平台事实，不采集）
  ['qualificationTrust','memberState','会员状态','Member State','FACT','SENSITIVE','UM','适用于所有注册用户｜由会员状态机产生 PRE_ACTIVE/ACTIVE｜不采用户自述',['ACTIVE'],['用户自称 VIP']],
  ['qualificationTrust','identityVerified','身份材料校验状态','Identity Verified','FACT','SENSITIVE','UM','适用于所有注册用户｜由身份材料校验流程产生 VERIFIED/PENDING｜不看用户勾选',['VERIFIED'],['用户自称已认证']],
  ['qualificationTrust','performance','履约与评价','Performance & Reviews','FACT','SENSITIVE','USAM','适用于有服务记录者｜由已完成订单与评价汇总｜不采自述',['已完成 5 单'],['自称服务好']],
  ['qualificationTrust','upgradeIntent','升级意向','Upgrade Intent','FACT','SENSITIVE','UAM','适用于有提交记录者｜由资格申请/入驻申请记录产生｜不采自述',['已提交入驻申请'],['口头说想升级']],
];

// L3 候选值
const L3 = {
  'servicePreference.visualStyle': ['中国风','现代简约','复古怀旧','浪漫唯美','活泼明快','庄重典雅'],
  'servicePreference.mainColor': ['红色系','金色系','暖色系','冷色系','绿色系','自定义'],
  'servicePreference.delivery': ['H5 链接','打印物料','短视频','电子请柬'],
  'servicePreference.channel': ['站内消息','手机号','微信','邮件'],
  'serviceCapability.otherEvents': ['婚礼','寿宴','升学宴','开业庆典','满月酒','其他'],
  'servicePreference.languageRtl': ['中文','英文','哈萨克语','吉尔吉斯语','维吾尔语','乌兹别克语','需要 RTL 版式'],
};

const EN_L3 = {
  '中国风':'Chinese','现代简约':'Modern Minimal','复古怀旧':'Vintage','浪漫唯美':'Romantic','活泼明快':'Lively','庄重典雅':'Elegant',
  '红色系':'Red','金色系':'Gold','暖色系':'Warm','冷色系':'Cool','绿色系':'Green','自定义':'Custom',
  'H5 链接':'H5 Link','打印物料':'Print','短视频':'Video','电子请柬':'E-invite','站内消息':'In-app','手机号':'Phone','微信':'WeChat','邮件':'Email',
  '婚礼':'Wedding','寿宴':'Birthday Banquet','升学宴':'Graduation','开业庆典':'Opening','满月酒':'Full Moon','其他':'Other',
  '中文':'Chinese','英文':'English','哈萨克语':'Kazakh','吉尔吉斯语':'Kyrgyz','维吾尔语':'Uyghur','乌兹别克语':'Uzbek','需要 RTL 版式':'Needs RTL',
};

async function upsert(data) {
  const existing = await prisma.profileTag.findUnique({ where: { code: data.code } });
  if (existing) {
    await prisma.profileTag.update({ where: { code: data.code }, data: { ...data, version: existing.version } });
    return 'updated';
  }
  await prisma.profileTag.create({ data: { ...data, version: 1, status: 'DRAFT' } });
  // 首版快照（仅新建时）
  const row = await prisma.profileTag.findUnique({ where: { code: data.code } });
  await prisma.profileTagVersion.create({
    data: { tagId: row.id, version: 1, snapshot: row, reason: 'P0 口径冻结种子', operatorId: 'system' },
  });
  return 'created';
}

async function main() {
  let c = 0, u = 0;
  for (const [code, zh, en] of DIMS) {
    const r = await upsert({
      code, dimension: code, level: 'L1', parentCode: null,
      labels: L(zh, en), definition: null, positives: [], negatives: [],
      sourceType: 'FACT', sensitivity: 'NORMAL', viewScope: ['U','S','A','M'],
      status: 'DRAFT', sortOrder: DIMS.findIndex(d => d[0] === code), remark: 'P0 六维冻结',
    });
    r === 'created' ? c++ : u++;
  }
  for (const [dim, key, zh, en, source, sens, views, def, pos, neg] of L2) {
    const code = `${dim}.${key}`;
    const r = await upsert({
      code, dimension: dim, level: 'L2', parentCode: dim,
      labels: L(zh, en), definition: def, positives: pos, negatives: neg,
      sourceType: source, sensitivity: sens, viewScope: views.split(''),
      status: 'DRAFT', sortOrder: L2.filter(x => x[0] === dim).findIndex(x => x[1] === key), remark: 'P0 口径冻结',
    });
    r === 'created' ? c++ : u++;
  }
  for (const [parentCode, vals] of Object.entries(L3)) {
    const [dim] = parentCode.split('.');
    for (let i = 0; i < vals.length; i++) {
      const zh = vals[i];
      const r = await upsert({
        code: `${parentCode}.v${i + 1}`, dimension: dim, level: 'L3', parentCode,
        labels: L(zh, EN_L3[zh] || zh), definition: null, positives: [], negatives: [],
        sourceType: 'SELF', sensitivity: 'NORMAL', viewScope: ['U','S','A','M'],
        status: 'DRAFT', sortOrder: i, remark: 'P0 L3 候选值',
      });
      r === 'created' ? c++ : u++;
    }
  }
  const total = await prisma.profileTag.count();
  const byLevel = await prisma.profileTag.groupBy({ by: ['level'], _count: true });
  console.log(`seed done: created=${c} updated=${u} total=${total}`);
  console.log('by level:', byLevel.map(x => `${x.level}=${x._count}`).join(', '));
  await prisma.$disconnect();
}

main().catch(e => { console.error(e); process.exit(1); });
