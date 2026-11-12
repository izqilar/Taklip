/* 最小化阿里云 OCR 可用性验证脚本
 * 运行：node scripts/verify_aliyun_ocr.js   （在 apps/server 目录下）
 * 前置：环境变量 ALIBABA_CLOUD_ACCESS_KEY_ID / SECRET / REGION_ID 已设置
 * 说明：使用阿里云官方文档示例图 URL，仅做连通性 + 识别验证，不落盘任何隐私数据
 */
const OcrApiMod = require('@alicloud/ocr-api20210707');
const OpenApiMod = require('@alicloud/openapi-client');

// darabonba 包：OCR Client 类为 default 导出；OpenApi Config 为具名导出
const OcrClient = OcrApiMod.default;
const Config = OpenApiMod.Config;
const { RecognizeIdcardRequest, RecognizeBusinessLicenseRequest } = OcrApiMod;

// 阿里云官方文档示例图（公网可访问，无需自备隐私图）
const ID_CARD_SAMPLE = 'https://img.alicdn.com/tfs/TB1q5IeXAvoK1RjSZFNXXcxMVXa-483-307.jpg';
const LICENSE_SAMPLE = 'https://img.alicdn.com/tfs/TB1nnHJNSrqK1RjSZK9XXXyypXa-564-829.png';

function buildClient() {
  const accessKeyId = (process.env.ALIBABA_CLOUD_ACCESS_KEY_ID || '').replace(/[<>\s]/g, '');
  const accessKeySecret = (process.env.ALIBABA_CLOUD_ACCESS_KEY_SECRET || '').replace(/[<>\s]/g, '');
  const rawRegion = process.env.ALIBABA_CLOUD_REGION_ID || 'cn-hangzhou';
  const regionId = (rawRegion || '').replace(/[<>\s]/g, '') || 'cn-hangzhou';
  if (!accessKeyId || !accessKeySecret) {
    throw new Error('缺少 ALIBABA_CLOUD_ACCESS_KEY_ID / ALIBABA_CLOUD_ACCESS_KEY_SECRET 环境变量');
  }
  const config = new Config({ accessKeyId, accessKeySecret, regionId });
  config.endpoint = `ocr-api.${regionId}.aliyuncs.com`;
  return new OcrClient(config);
}

function printResult(label, resp) {
  const body = resp && resp.body ? resp.body : {};
  console.log(`\n=== ${label} ===`);
  console.log('code:', body.code, '| message:', body.message, '| requestId:', body.requestId);
  if (body.data) {
    try {
      console.log('data:', JSON.stringify(JSON.parse(body.data), null, 2));
    } catch (e) {
      console.log('data(raw):', body.data);
    }
  }
}

async function main() {
  const client = buildClient();

  try {
    printResult('身份证识别 (正/反面自动判定)', await client.recognizeIdcard(new RecognizeIdcardRequest({ url: ID_CARD_SAMPLE })));
  } catch (e) {
    console.error('\n[身份证识别] 调用异常:', e.code || '', e.message || e);
    if (e.data) console.error('error.data:', e.data);
  }

  try {
    printResult('营业执照识别', await client.recognizeBusinessLicense(new RecognizeBusinessLicenseRequest({ url: LICENSE_SAMPLE })));
  } catch (e) {
    console.error('\n[营业执照识别] 调用异常:', e.code || '', e.message || e);
    if (e.data) console.error('error.data:', e.data);
  }
}

main().catch((e) => { console.error('FATAL:', e); process.exit(1); });
