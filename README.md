<p align="center">
  <img src="miniprogram/assets/img/IP.jpg" width="116" alt="Go邑醒狮">
</p>

<h1 align="center">Go邑 · 跟着镜头游五邑</h1>
<p align="center"><strong>从一部喜欢的电影出发，走进江门的骑楼、碉楼与侨乡生活。</strong></p>
<p align="center">第九届传智杯 · AI 微信小程序赛道参赛作品</p>

<p align="center">
  <a href="#tour">实景导览</a> · <a href="#trip">行程体验</a> · <a href="#agent">AI 设计</a> · <a href="#architecture">系统架构</a> · <a href="#validation">快速开始</a>
</p>

**《让子弹飞》里的梅家大院在哪儿？从街口走进去，哪些细节值得看？**

Go邑是一款面向江门五邑的微信小程序。游客可以从作品查到具体取景地，把分散在不同区市的景点排成路线。到了现场，听粤语讲解、拍下眼前的建筑追问，或用普通话和粤语互译向街坊问路。

<a id="tour"></a>

## 从银幕走到街头

| 选一部作品 | 听一段粤语 | 拍下眼前的建筑 |
| :---: | :---: | :---: |
| ![影视专题与取景地点列表](docs/showcase/guide.png) | ![长堤历史文化街区的粤语讲解](docs/showcase/changdi.png) | ![拍照听讲的照片预览](docs/showcase/camera.png) |

在梅家大院，试着抬头看看骑楼商铺的立柱和中式装饰。讲解从电影取景说起，再讲华侨返乡建屋的故事，以及这里曾经的圩市生活。

**试听项目里的粤语讲解**　[梅家大院](miniprogram/pages/spot/audio/meijiayuan.m4a) · [长堤历史文化街区](miniprogram/pages/spot/audio/changdi.m4a) · [自力村](miniprogram/pages/spot/audio/zilicun.m4a)（M4A，可下载播放）

<a id="trip"></a>

## 把想去的地方排成一天或几天

> 想带爸妈去江门看《让子弹飞》的取景地，两天自驾，少走路。第二天下午留空。

旅行助手会收集出行条件，列出摘要让你核对。确认后生成分日草稿，你可以继续调整某一天，或先看看各站之间的路程。**生成草稿和保存行程分两步完成**，日期还没定也能先规划。

| 对话补充需求 | 核对出行条件 | 查看分日草稿 |
| :---: | :---: | :---: |
| ![亲子游需求与助手追问](docs/showcase/chat.png) | ![日期、交通方式与出发点选择](docs/showcase/conditions.png) | ![按天展开的景点与停留时长](docs/showcase/draft.png) |

| 一天行程盲盒 | 驾车路线预演 | 普通话与粤语互译 |
| :---: | :---: | :---: |
| ![按区域和偏好抽取同区两站](docs/showcase/day.png) | ![地图预演前往景点的驾车路线](docs/showcase/map.png) | ![面对面方言对话界面](docs/showcase/dialect.png) |

以上为参赛版本的不同场景截图，点击可放大。示例请求用于说明交互方式。

- **还没想好去哪儿**　用偏好问卷整理需求，或让一天行程盲盒从同一区域选出两站。
- **已经有自己的路线**　手动创建行程，管理日期、预算、账单和行李清单。修改已保存的路线前可预览变化，也能查看历史版本。
- **和亲友一起出发**　创建者可发出限时的一次性邀请，同行者确认后只读查看。创建者可以撤销邀请或移除成员。

<a id="agent"></a>

## AI 怎样回答、规划和讲解

### 同一部电影，两种旅行要求

| 游客的要求 | 助手如何处理 |
| --- | --- |
| “只去《让子弹飞》拍过的地方。” | 按作品与地点之间有资料支持的取景关系筛选。可查看[梅家大院的取景依据](knowledge-vault/wiki/relations/filmed-at/rangzidanfei-meijiayuan.md)。 |
| “看完梅家大院，还想逛逛周边。” | 扩展到沿途景点，结合出行方式与停留时长排程，区分电影取景地和周边推荐。 |

**知识从哪里来**　项目整理政府及文旅部门公开资料，借鉴 OpenViking 的分层组织方法，从目录摘要、条目概览逐层查到详细资料。作品、地点和取景关系分别维护，便于追溯来源。开放时间等信息缺少依据时，助手会提示核实。

**谁来决定是否写入**　[智能体执行流程](docs/agent-规划.md)将资料问答和路线规划分给 [Research](cloudfunctions/api/shared/skills/research-skill.js) 与 [Planning](cloudfunctions/api/shared/skills/planning-skill.js) 两个 Skill。模型只能调用允许的只读查询工具，通过 `submit_view` 提交结构化结果。用户确认后，业务接口再校验身份、权限和版本并写入。

**怎样处理照片和语音**　拍照听讲结合千问视觉理解和本地地点资料，根据招牌、建筑等线索给出候选，线索不足时保留不确定性。景点粤语讲解使用预生成音频，面对面方言对话则支持普通话与粤语互译和播报。

<a id="architecture"></a>

## 系统架构

```mermaid
flowchart TD
    UI["微信小程序 · WXML / WXSS / JavaScript"] --> API["CloudBase 云函数 api · Node.js"]
    API --> A["旅行智能体"]
    API --> B["行程、账单与成员权限"]
    API --> C["拍照听讲与方言对话"]
    A --> L["DeepSeek"]
    A --> R["Research · 资料查询"]
    A --> P["Planning · 行程规划"]
    R --> K["五邑文旅知识快照"]
    P --> K
    P --> M["腾讯位置服务"]
    B --> D[("CloudBase 文档数据库")]
    C --> Q["千问视觉与语音服务"]
```

前端通过[请求服务](miniprogram/services/request.js)调用统一的[云函数入口](cloudfunctions/api/index.js)。服务端使用微信上下文识别用户，通过事务、请求去重和版本检查处理重复提交与并发修改。图片处理使用 Sharp。

<a id="validation"></a>

## 快速开始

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

公开源码首版在本地通过了 **576 项自动化测试**，覆盖客户端、云函数业务逻辑、权限与异常处理。真实模型、地图服务和微信真机体验需要在自己的环境中另行验证。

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

## 继续探索

| 想了解什么 | 从这里开始 |
| --- | --- |
| 页面入口与产品规则 | [页面地图](miniprogram/页面与功能模块说明.md) · [功能规格](docs/功能规格.md) |
| 助手怎样查资料、排路线、修改草稿 | [Agent 运行流程](docs/agent-规划.md) · [旅行助手源码](miniprogram/pages/ai/) |
| 接口、数据模型与权限 | [系统设计](docs/设计文档.md) · [后端准备](docs/后端准备.md) |
| 怎样补充景点与影视取景资料 | [知识库索引](knowledge-vault/index.md) · [编辑约定](knowledge-vault/SCHEMA.md) |

更新 `knowledge-vault/` 后，运行 `node scripts/build-knowledge-vault.js` 同步前端与云函数的知识快照，再运行 `node scripts/verify.js` 检查一致性。

### 后续方向

优先验证双账号共享和现场扫码导览，再探索更细的同行编辑权限、更多五邑方言场景和更大规模的知识检索。当前同行成员仅有只读权限。
