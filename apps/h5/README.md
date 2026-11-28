# 庆柬云 TeklipH5 / 微信小程序（uni-app Vue3）

## 环境现状（2026-11-29）

- Node v22.23.4 / pnpm 10.28.2，npm 镜像 `registry.npmmirror.com`
- uni-app Vue3 构建号统一 `3.0.0-alpha-5030820261124002`，vite 固定 5.2.8
- 微信开发者工具：`D:\Program Files (x86)\Tencent\微信web开发者工具\微信开发者工具.exe`（v2.01.2510290），含 `cli.bat`
- 本地后端 `http://localhost:3000`（数据库在 Docker，healthy）

## 常用命令（项目根目录执行）

```bash
pnpm dev:h5         # H5 开发，http://localhost:5175 （/api 自动代理到 3000）
pnpm dev:mp         # 编译到 dist/build/mp-weixin，用微信开发者工具导入
pnpm build:h5       # H5 生产构建
pnpm build:mp       # 小程序生产构建
pnpm --filter @h5design/h5 typecheck
```

## 页面结构

| 页面 | 路径 | 说明 |
|---|---|---|
| 首页 | `pages/index` | 入口 + 自检（原环境自检页升级） |
| 登录 | `pages/login` | H5 手机号密码；小程序 `wx.login` 一键登录 |
| 模板列表 | `pages/templates` | 仅展示含 `binding` 占位符的模板（当前 17 款） |
| 模板详情 | `pages/template-detail` | 版式预览 + 立即制作 |
| 编辑 | `pages/edit` | 动态字段表单 + 实时预览 + 生成（支持 `?id=` 模板 / `?projectId=` 续编） |
| 结果 | `pages/result` | 二维码 + 分享链接 |
| 预览 | `pages/preview` | 已发布请柬（复用 `SchemaCanvas`） |
| 我的作品 | `pages/works` | 作品列表 |

## 后端契约（本期新增）

- `POST /api/auth/mp/login` `{ code }` → 平台 JWT（`accessToken`/`refreshToken`）。
  小程序用户等同平台用户：openid 经 `findOrCreateByOpenid('wxOpenid')` 静默注册后签发平台令牌，与 `/api/mp/login`（宾客邀请码会话）是两套体系。
- `source` 改动在 `apps/server/src/auth/{auth.service,auth.controller}.ts`，改后须停 watchdog + node → `npx tsc -p apps/server/tsconfig.json` → 重启 watchdog。

## 关键约束

1. **AppID 配置**：`src/manifest.json` 的 `mp-weixin.appid` = `wx02504c8b78bc99da`（已校验）。
   🔴 顶层 `appid` 必须留空（DCloud 应用标识，填微信 AppID 会误开启 uni 统计 2.0）。
2. **占位符唯一真源**：模板元素的 `el.binding.key`（迁移脚本 `scripts/migrate_template_binding.mjs` 已从旧 `el.bind` 转换 17 个模板 / 60 处）。字段清单由模板决定，前端不写死。
3. **发布门禁**：`POST /api/publish/:id` 受平台高风险策略保护，账号须完成实名认证（`identity_material_verified=true`）才能发布，否则返回 `IDENTITY_MATERIAL_REQUIRED`。H5 直连该端点，需引导用户先完成身份认证。
4. **图片占位符**：走 `applyElementBindings()` 同源语义，上传到 `/api/assets/upload`（JWT）后写入元素 `src`。

## 上线配置骨架（用户完成采购后填写）

1. **同域 `/h5` 部署**：一个公网域名按路径分发——`/` 桌面端、`/h5` H5 静态产物、`/api` 后端。分享链接基址统一为该域名。
2. **API 基址**：`src/utils/api.ts` 的 `API_BASE_PROD`（当前占位 `https://your-domain.example.com`）改为真实域名，并把 `MP_API_BASE` 切换过去。H5 端走相对 `/api`（同域 nginx 反代），无需改代码。
3. **小程序合法域名**：request/uploadFile 合法域名 + web-view 业务域名（如用 web-view 方案），在 mp 后台配置。
4. **小程序 code2session 凭证**：在 `apps/server/.env` 增加 `WX_MP_APPID` / `WX_MP_SECRET`（小程序 AppID + AppSecret，与公众号 JS-SDK 凭证 `WECHAT_MP_APPID` / `WECHAT_MP_APPSECRET` 是两套）。未配置时 code2session 走开发 mock。
5. **JS-SDK 分享**：`WECHAT_MP_APPID` / `WECHAT_MP_APPSECRET` 已在 `apps/server/.env` 配置（公众号凭证，仅服务端）。微信浏览器内分享还需公众号完成微信认证 + JS 接口安全域名配置。
6. **开发期**：`manifest.json` 的 `urlCheck: false`，开发者工具勾选「不校验合法域名」。

## 验证记录（2026-11-29）

- typecheck 0 错；H5 / 小程序双端生产构建通过；小程序产物 appid 正确。
- 浏览器实测主流程全绿：首页 → 模板列表（17 款）→ 登录 → 编辑（4 字段动态表单 + 实时预览）→ 保存 → 发布 → 结果页（二维码可扫）→ 作品列表 → 预览页。
- impeccable 设计检测：0 anti-patterns（11 条 rpx 圆角单位 advisory，非真实问题）。
- 小程序登录端点 `POST /api/auth/mp/login` 实测可换平台 JWT，`/api/projects` 访问 200。

> 按多会话约定，本轮改动未提交 git。
