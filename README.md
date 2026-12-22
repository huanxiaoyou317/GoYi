<p align="center">
  <img src="miniprogram/assets/img/IP.jpg" width="136" alt="Go邑醒狮形象">
</p>

<h1 align="center">Go邑 · 江门五邑旅行助手</h1>

<p align="center">
  跟着影视作品逛江门，听粤语讲老街，用 AI 安排行程。
</p>

<p align="center">
  <a href="#explore">体验导览</a> · <a href="#planner">旅行规划</a> · <a href="#validation">本地运行</a> · <a href="#architecture">开发文档</a>
</p>

<a id="explore"></a>

## 从《狂飙》里的长堤开始

在屏幕上认出一条骑楼街，到了江门，该从哪里逛起？

Go邑是一款原生微信小程序。你可以从一部影视作品找到取景地，读景点资料、听粤语讲解，再把想去的地方排进每天的行程。

| 取景地 | 探索作品与地点的关系 | 粤语讲解 |
| --- | --- | --- |
| [长堤历史文化街区](knowledge-vault/wiki/places/pengjiang/changdi.md) | [《狂飙》与长堤](knowledge-vault/wiki/relations/filmed-at/kuangbiao-changdi.md) | [长堤音频 · M4A](miniprogram/pages/spot/audio/changdi.m4a) |
| [梅家大院](knowledge-vault/wiki/places/taishan/meijiayuan.md) | [《让子弹飞》与梅家大院](knowledge-vault/wiki/relations/filmed-at/rangzidanfei-meijiayuan.md) | [梅家大院音频 · M4A](miniprogram/pages/spot/audio/meijiayuan.m4a) |
| [自力村](knowledge-vault/wiki/places/kaiping/zilicun.md) | [《让子弹飞》与自力村](knowledge-vault/wiki/relations/filmed-at/rangzidanfei-zilicun.md) | [自力村音频 · M4A](miniprogram/pages/spot/audio/zilicun.m4a) |

音频文件可从 GitHub 下载后播放。现场还可以使用**拍照识景**，让助手根据照片中的建筑、招牌等线索给出候选地点。

<a id="planner"></a>

## 用一句话开始规划

> 周末从广州自驾去江门，两天一夜。想看《狂飙》里的长堤，也想去开平看碉楼。带着爸妈，尽量少走路。

这是一个示例请求。你可以分几轮补充条件，生成草稿后再调整路线。

1. **确认需求**　助手整理天数、出行方式和偏好，等你核对摘要。
2. **查看草稿**　按天查看景点顺序、停留时间和路程估算，也可以追问哪一天安排得太满。
3. **局部调整**　例如提出“第二天下午只留一个景点”。修改已保存的行程时，先预览变化，再决定是否应用。
4. **保存与同行**　确认后保存行程，邀请同伴只读查看。旅途中可以记账、核对行李清单、查看驾车路线回放。

想当天再决定去哪儿？也可以试试[一日盲盒](miniprogram/pages/day-blindbox/)，从推荐路线开始。

<a id="validation"></a>

## 本地运行

### 先验证源码

准备 **Node.js 20.9+** 和 npm。以下命令在 PowerShell 中运行，本地测试使用模拟数据，无需配置真实服务密钥。

```powershell
git clone https://github.com/huanxiaoyou317/GoYi.git
Set-Location GoYi
npm ci --prefix cloudfunctions/api
node scripts/verify.js
$tests = Get-ChildItem -Path tests/backend/*.test.js, tests/client/*.test.js
node --test $tests.FullName
```

### 在微信开发者工具中运行

本仓库是脱敏的源码快照。连接云端功能需要自己的微信小程序和 CloudBase 环境。

| 配置 | 修改位置 |
| --- | --- |
| 将 `YOUR_WECHAT_APPID` 替换为同一个小程序 AppID | [项目配置](project.config.json) 和 [云函数入口](cloudfunctions/api/index.js) |
| 将 `YOUR_CLOUDBASE_ENV_ID` 替换为云环境 ID | [小程序入口](miniprogram/app.js) |

用微信开发者工具导入仓库根目录。按[后端准备说明](docs/后端准备.md)配置数据库、索引和访问权限，在自己的云环境部署 `api` 云函数。业务数据统一由云函数校验身份和权限。

> [!NOTE]
> [维护入口测试](tests/backend/maintenance.test.js)使用占位 AppID 模拟微信上下文。修改云函数 AppID 后，重跑该测试时需让模拟值与入口配置一致。建议先在未修改的副本上完成本地验证。

<details>
<summary>按需配置模型、语音与地图服务</summary>

仅在云函数服务端配置下列环境变量。请勿将密钥写入小程序、提交到仓库或贴到 Issue 中。

| 能力 | 相关环境变量 | 实现 |
| --- | --- | --- |
| 旅行对话 | `DEEPSEEK_API_KEY` | [模型适配](cloudfunctions/api/shared/ai-model.js) |
| 拍照识景 | `QWEN_VISION_ENABLED`、`QWEN_VISION_API_KEY` | [视觉识别](cloudfunctions/api/shared/qwen-vision.js) |
| 语音服务 | `QWEN_SPEECH_ENABLED`、`QWEN_SPEECH_API_KEY` | [语音适配](cloudfunctions/api/shared/bailian-speech.js) |
| 地图与路线 | `TENCENT_MAP_ENABLED`、`TENCENT_MAP_KEY`、`TENCENT_MAP_SECRET_KEY` | [地图服务](cloudfunctions/api/shared/tencent-maps.js) |

照片云存储和定时清理默认关闭。初次运行请保持 `PHOTO_STORAGE_READY` 和 `CLEANUP_ENABLED` 关闭，无需注册定时触发器。

</details>

<a id="architecture"></a>

## 开发文档

小程序用 **WXML、WXSS 和 JavaScript** 构建页面，通过[请求服务](miniprogram/services/request.js)调用 **Node.js** 云函数 `api`。[业务模块](cloudfunctions/api/modules/)负责行程、成员和账单等操作，数据存入 **CloudBase 文档数据库**。

| 想了解什么 | 从这里开始 |
| --- | --- |
| 页面入口与产品规则 | [页面地图](miniprogram/页面与功能模块说明.md) · [功能规格](docs/功能规格.md) |
| 助手怎样查资料、排路线、修改草稿 | [Agent 运行流程](docs/agent-规划.md) · [旅行助手源码](miniprogram/pages/ai/) |
| 接口、数据模型与权限 | [系统设计](docs/设计文档.md) · [后端准备](docs/后端准备.md) |
| 怎样补充景点与影视取景资料 | [知识库索引](knowledge-vault/index.md) · [编辑约定](knowledge-vault/SCHEMA.md) |

更新 `knowledge-vault/` 后，运行 `node scripts/build-knowledge-vault.js` 同步前端与云函数的知识快照，再运行 `node scripts/verify.js` 检查一致性。
