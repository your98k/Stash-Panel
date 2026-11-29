# SNTP 订阅面板 · SNTP Panel

<div align="center">

**基于 Scripting 的 SNTP 订阅信息桌面与锁屏小组件**

一键展示套餐名称 · 剩余 / 已用流量 · 到期时间与剩余天数 · 套餐状态，支持桌面小 / 中 / 大号与锁屏组件。

[![Version](https://img.shields.io/badge/Version-v1.0.0-0A84FF?style=flat-square)](../../tree/main/panels/sntp-panel)
[![Platform](https://img.shields.io/badge/iOS-Scripting-34C759?style=flat-square)](https://scripting.fun)
[![Stash](https://img.shields.io/badge/Stash-Surge_Panel_Adapter-5856D6?style=flat-square)](https://stash.wiki)

</div>

---

## 核心特性

- **兼容多种订阅与面板链接**：支持 SNTP 后台 `surge_panel`（含 `surge:///install-module?url=...` 一键导入链接、`surge_panel_script`、`surge_panel_info`），同时兼容返回 `Subscription-Userinfo` 响应头的通用机场订阅链接，无需抓包或手拆签名接口。
- **二级签名缓存 + 自动续签**：首次解析并缓存只读信息接口至 **iOS Keychain**，日常刷新仅发起 1 次 JSON 请求；若遇签名过期自动回源换取新接口，遇到 `429` 限流自动退避且保留已有数据。
- **全尺寸适配**：
  - **桌面小号（Small）**：居中用量圆环（支持切换剩余/已用比例）+ 剩余流量 + 套餐名与剩余天数，右上角支持直接点击刷新。
  - **桌面中号（Medium）**：左侧剩余流量大数字与胶囊进度条，右侧到期时间、剩余天数、上传/下载与后台更新时间。
  - **桌面大号（Large）**：顶部进度总览卡片 + 完整字段明细列表（支持跟随后台下发的 `display_fields` 动态展示，支持「已入账流量」标注）。
  - **锁屏组件（Circular / Rectangular / Inline）**：原生 `Gauge` 进度环、长条额度条与单行摘要。
- **深浅色自适应**：素净系统卡片风格，跟随系统浅色 / 深色模式切换；支持自定义标题、SF Symbol 图标、主题色 `#RRGGBB` 与刷新间隔。

---

## 快速安装与使用

### 1. 导入脚本

1. 确保设备上已安装 **[Scripting](https://scripting.fun)**。
2. 下载安装包：[SNTP_Panel.scripting](../../raw/main/panels/sntp-panel/dist/SNTP_Panel.scripting)（或 [jsDelivr CDN](https://cdn.jsdelivr.net/gh/your98k/Stash-Panel@main/panels/sntp-panel/dist/SNTP_Panel.scripting)）。
3. 选择「用 **Scripting** 打开」完成导入。

### 2. 配置面板链接

1. 从对应官网复制你的 Surge 面板链接（通常包含 `flag=surge_panel`，也支持 `surge:///install-module?url=...`）或通用订阅链接。
2. 在 **Scripting** 中打开「SNTP 订阅面板」：
   - 点击「从剪贴板导入链接」或「输入面板链接」粘贴链接；
   - 保存后自动解析并同步首次数据；
   - 可在顶部随时切换尺寸或打开「示例预览」查看效果，也可按需自定义标题、图标与主题色。

### 3. 添加桌面 / 锁屏小组件

1. 长按 iOS 主屏幕（或进入锁屏自定界面）→ 点击「＋」→ 找到 **Scripting** → 选择小/中/大或锁屏尺寸。
2. 编辑小组件并选择「**SNTP 订阅面板**」。
3. 点击桌面小组件右上角的刷新按钮，即可在后台直接更新最新用量，无需打开 App。

---

## 隐私与安全说明

- **零内置凭据**：仓库源码、测试夹具及 `.scripting` 安装包内不包含任何个人账号信息、订阅域名、套餐数据或 `token` / `sign` / `nonce`。
- **仅存钥匙串**：用户输入的面板入口链接与解析后的签名 JSON 接口地址**仅保存在本机 iOS Keychain**，绝不写入普通 `Storage`，界面也不回显明文链接或令牌。
- **异常脱敏**：所有网络错误提示均经过过滤，不暴露请求 URL 与签名参数。

---

## 目录结构

```text
panels/sntp-panel/
├── dist/
│   └── SNTP_Panel.scripting      # 可直接导入 Scripting 的安装包
├── src/
│   ├── script.json               # Scripting 脚本清单
│   ├── tsconfig.json
│   ├── types.ts                  # 接口数据与设置类型定义
│   ├── store.ts                  # Keychain 凭据存储与本地配置/快照缓存
│   ├── api.ts                    # 三级签名链接解析、缓存快路径与数据校验
│   ├── app_intents.tsx           # 小组件后台刷新 AppIntent
│   ├── ui.tsx                    # 桌面小/中/大及锁屏三态小组件视图
│   ├── widget.tsx                # WidgetKit 入口（带超时预算与缓存回退）
│   └── index.tsx                 # App 主界面与预览/配置页
├── tests/
│   └── sntp-panel-check.cjs      # 语法、打包、Mock 逻辑与隐私脱敏离线检查
└── README.md
```
