# Go邑 · 江门五邑旅行助手

> **公开副本**
> 本仓库仅包含 Go邑主分支的一次脱敏快照。运行前，请在 `project.config.json` 和 `cloudfunctions/api/index.js` 中将 `YOUR_WECHAT_APPID` 替换为自己的小程序 AppID，在 `miniprogram/app.js` 中将 `YOUR_CLOUDBASE_ENV_ID` 替换为自己的云环境 ID。测试使用占位标识。模型和地图服务密钥仅通过服务端环境变量配置，请勿提交到 Git。下文中的联调记录来自原项目。

原生微信小程序，提供影视取景地粤语导览、江门行程规划、账单、清单和只读共享。用微信开发者工具导入仓库根目录，前端位于 `miniprogram/`，请求通过云函数 `api` 访问 CloudBase。

<a id="scope"></a>

| 要查的内容 | 入口 |
| --- | --- |
| 页面、导航和分包 | [页面与功能模块](miniprogram/页面与功能模块说明.md) |
| 产品规则与验收 | [功能规格](docs/功能规格.md) · [系统设计](docs/设计文档.md) |
| 助手如何查资料、排多日行程和评估草稿 | [Agent 运行流程](docs/agent-规划.md) |
| 知识发布、地图与业务接口 | [后端说明](docs/后端准备.md) · [餐厅酒店与美食接口](docs/餐厅酒店与当地美食接口.md) |

<a id="running"></a>

## 2. 运行与工程结构

### 2.1 当前配置

| 项目 | 配置 |
|---|---|
| 小程序 AppID | `YOUR_WECHAT_APPID` |
| 云环境 | `YOUR_CLOUDBASE_ENV_ID` |
| 前端 | 原生 JavaScript / WXML / WXSS，无前端 npm 框架依赖 |
| 后端 | Node.js 普通事件云函数；依赖锁定 `wx-server-sdk@4.0.2`、`@cloudbase/node-sdk@3.17.2`、`sharp@0.35.5` |
| 运行时 | 本地依赖要求 Node.js 20.9+。2026-12-07 回读 原项目云环境 为 Node.js 20.19，发布使用 Linux 依赖 |
| 工程配置 | `miniprogramRoot=miniprogram/`，`cloudfunctionRoot=cloudfunctions/`，开启 ES6 与增强编译 |

1. 用微信开发者工具导入仓库根目录，而不是只导入 `miniprogram/`。
2. 使用配置中的 AppID 和云环境，确保账号具有相应开发/体验权限。
3. 编译后在“我的”查看身份状态，在创建页创建行程，再从“我的行程”回读。
4. 云端未准备好时按第 8 节部署；身份失败时应展示错误，不把旧本地演示当成云端成功。

当前云端功能不能靠 `touristappid` 或完全离线首次启动验证。启动代码已初始化云环境，不再自动 seed 重庆、上海演示行程。

### 2.2 目录职责

| 路径 | 职责 |
|---|---|
| `README.md` / `docs/功能规格.md` | 运行与接口说明 / 产品规则和验收条件 |
| `project.config.json` | 小程序与云函数根目录、AppID、编译选项 |
| `miniprogram/app.*`、`custom-tab-bar/` | 启动、页面注册、全局样式、四 Tab 与创建入口 |
| `miniprogram/pages/` | 页面展示与交互；当前云端详情为 `cloud-trip` |
| `miniprogram/services/` | 身份、路线、账单/清单、成员、照片、会话、备忘与旧数据导入，隔离页面与云调用 |
| `miniprogram/data/`、`assets/` | 景点、POI 和公共图片；讲解及音轨映射在 pages/spot/ 分包 |
| `miniprogram/utils/` | 遗留演示数据和 store、偏好工具；不是正式云端数据层 |
| `cloudfunctions/api/index.js`、`core.js` | SDK 与可信上下文入口、校验、动作分发、统一响应 |
| `cloudfunctions/api/modules/`、`shared/`、`database.js` | 身份及各业务模块、权限/输入校验/媒体处理、数据库适配 |
| `cloudfunctions/api/knowledge.json` | 自动生成的只读知识快照 |
| `scripts/`、`tests/` | 快照生成、检查、云端冒烟及后端/客户端测试 |

助手、账单/清单、照片、成员与清理复用现有 `api`；定时入口为 `api/maintenance.js`。没有另建 `agent` 或 `cleanup` 云函数。


<a id="frontend"></a>

## 3. 前端入口

主包有 22 个页面，景点讲解和地图回放各占一个分包。聊天页可确认生成、修改或评估草稿；已保存行程从详情页进入。注册路径以 [app.json](miniprogram/app.json) 为准。

<a id="content"></a>

## 4. 知识、景点码与讲解

点位、规划字段、取景关系与来源统一在 [Viking 源文件](knowledge-vault/SCHEMA.md) 维护。运行 `node scripts/build-knowledge-vault.js` 同步前端数据、云端点位快照及只读目录。云端正式知识版本仍由管理员单独发布。

### 4.2 景点入口与分享

详情支持 `?id=changdi` 或 `?scene=CD`。scene 先剥离 `&`（含最多两次编码形式）之后的附加参数，再最多解码两次、去空白、大写匹配；非法序列不抛错，无效值展示“未找到景点”。六个短码和公共分享路径已有本地回归，真实微信码生成、体验版现场扫码仍待验收。

景点分享路径带固定 id，助手和导览可分享公共页面。行程 ID 仅标识资源，不授予权限；真实行程邀请必须使用服务端授权流程，不能沿用本地成员演示的分享行为。

开发者码生成复用 `api` 云函数，新增 `spotCode.generate({spotId,envVersion?})`。仅服务端环境变量 `SPOT_CODE_ADMIN_USER_IDS` 中列出的内部用户 ID 可调用（多个用逗号分隔）；内部 ID 取已登录开发者自己的 `user.me` 响应，不是明文 openid，也不接受请求自报管理员。默认名单为空，即全部拒绝。普通用户界面没有生成入口，不能通过传 page、scene、路径或身份字段扩大能力。

依赖已锁定的 `wx-server-sdk` 4.0.2；`api/config.json` 声明 `wxacode.getUnlimited` 云调用权限。参数依据腾讯云[官方示例](https://docs.cloudbase.net/recipes/add-share-with-params-miniprogram)：固定 `pages/spot/spot`，scene 从知识快照六短码取，宽 430；`trial` 默认 `checkPath:false`，`release` 使用 `checkPath:true`，不支持任意环境字符串。体验版码仅供该小程序的开发成员和体验成员扫码，不能作为公众正式版二维码发放。

部署时需新建 `spot_codes` 集合并禁止客户端直接读写；按文档 ID 读取，不需要新联合索引。云存储 `spot-codes/v1/<trial或release>/<短码>.<png或jpg>` 只由云函数写入，导出通过有权限的云控制台下载，不需要把私有照片所在存储改成公开。记录按短码和版本缓存成功的 fileID，120 秒生成租约覆盖一次常规函数执行；并发返回 `CODE_BUSY`。失败不写 ready，进程中断后可在租约过期时重试；上传成功但数据库确认失败时可能重新生成并覆盖同路径，不能承诺外部 API 恰好调用一次。

在具备开发者权限、完成上述配置和部署之后，开发者工具 Console 可逐个调用。可用以下命令验证：

```js
const me = (await wx.cloud.callFunction({name:'api',data:{action:'user.me',requestId:'codes_identity',data:{}}})).result
if (!me.ok) throw new Error(me.error.code)
for (const spotId of ['changdi','renminhuitang','yamen','chencun','zilicun','meijiayuan']) {
  const result = (await wx.cloud.callFunction({name:'api',data:{
    action:'spotCode.generate',epoch:me.data.epoch || 0,
    requestId:'codes_trial_'+spotId,data:{spotId,envVersion:'trial'}
  }})).result
  if (!result.ok) throw new Error(result.error.code)
  console.log(result.data.scene,result.data.fileID,result.data.reused)
}
```

用输出的 fileID 在云存储控制台下载到当前机器的任务导出目录（Windows：`%USERPROFILE%/Desktop/交付文件/<任务名>/导出/`；macOS：`~/GoYi/tasks/<任务名>/导出/`；目录选择与检查见 AGENTS.md），核对六个真实码各自进入对应景点、返回导览及音频可播，再用于物料。生成接口的权限、缓存/并发/故障恢复本地验证不等于微信生成或真机扫码通过。

### 4.3 固定粤语音频

六段 `miniprogram/pages/spot/audio/<spotId>.m4a` 已随包登记。`narration-assets.js` 保存路径、实测时长、音频及讲解词 SHA-256；修改讲解词后测试会要求重新合成。VoiceStudio 0.5.7 / OmniVoice 默认声音，粤语 yue、seed 42；AAC 单声道 24 kHz / 32 kbps，每段约 44–48 秒。六处取景说明均已补足可打开的政务来源，删改原稿未证实细节；开放时间仍以现场为准。

播放器只播放真实音轨；缺音频时明确不可播放。每页只建一个 `wx.createInnerAudioContext`，处理播放、暂停、继续、拖动、重播、加载失败和重试；onHide 暂停，onUnload 销毁，重新进入从头开始。核对地名发音、无效景点、音频缺失、后台暂停和真机出声。原本地音轨 2 秒内启动仅为验收目标。

导览本地回归覆盖六处景点的专题定位、详情入口、来源复制和问助手预填；返回列表不主动重置滚动位置。详情按作品说明、播放器、开放信息、现场提示、讲解词和来源排列，重复来源合并显示。同区点位优先包含景点和美食，最多三个；没有同区点位时明确显示交通和联游提示。播放结束后拖动可以从所选位置继续，拖动期间切后台或播放出错不会阻断后续进度更新。上述页面事件与模板编译验证不能替代真机出声、视口布局和真实地图/扫码验收。

<a id="backend"></a>
## 5. 后端架构、数据与权限

### 5.1 调用链

```text
页面 → services → request → api/index.js → core.js 动作表
                                      → 身份/输入/权限校验
                                      → modules/users、trips → database → 云数据库

助手对话：services/chat → agent.run → 知识、地图、本人数据及模型
         草稿确认保存 → 复用 api 行程接口（已记录真实 DeepSeek 保存回读样例）
本地已实现，默认关闭：平台定时事件 → api/index.js → maintenance.js → 复用分批清理
```

只使用动作白名单，不接受客户端指定文件或函数。core 动作表无原型，constructor/toString 等返回 UNKNOWN_ACTION。共享校验与权限集中，数据库和模型适配保持小而明确；不引入没有实际需要的微服务、通用仓储框架或多 Agent 框架。

可信身份取自微信 getWXContext 的 APPID/OPENID，映射内部 userId。允许平台附加 userInfo/tcbContext 不代表信任其中身份。不能以客户端 ownerId、openid、role 授权；前端不直接查询数据库。当前方案不使用 Spring Boot、MyBatis Plus、MySQL 或自建 JWT。

### 5.2 数据模型

ID、时间由服务端生成，时间戳使用 UTC，业务日期 YYYY-MM-DD，页面按 Asia/Shanghai 展示；金额为整数分，版本从 1 递增。

| 集合 | 核心字段/用途 | 状态 |
|---|---|---|
| users | 内部 ID、displayName、epoch、清理状态、私有 inviteKey、备忘名额 | 显示名可编辑；openid/私有密钥不向前端返回，问卷原文不存这里 |
| trips | ownerId、name、city、startDate、days、sharing、version、note、budgetCents、时间、deletedAt、幂等信息与模块汇总 | 路线/预算/私注可编辑；成员权限按共享开关裁剪 |
| trip_versions | tripId、ownerId、version、route、summary、归档时间 | 最近五份路线快照，仅所有者可预览和恢复，删除行程或清除账号时一并清理 |
| memberships | 派生 ID、tripId、userId、active、version、joinedAt | 成员一律只读 |
| trip_invites | tokenHash、tripId、createdBy、expiresAt、consumedBy/At、revokedAt | 24 小时单人一次性邀请 |
| bills | tripId、category、amountCents、note、date、version、时间 | 最多 200 条、整数分汇总 |
| packing_items | tripId、group、name、checked、version、时间 | 最多 200 条、独立保存勾选状态 |
| reminders | userId、tripId、note、scheduledAt、enabled、version、expiresAt | 可不关联行程，不发送通知 |
| cleanup_jobs | userId、epoch、阶段/游标、请求映射 | 账号清除持久续传，完成后保留最小防重记录 |
| spot_codes | spotId、scene、envVersion、status、attempt、leaseUntil、fileID | 开发者生成/缓存协议已本地验证；无真实可扫码图片 |
| photos | tripId、userId、状态、分块指纹、fileID、大小/尺寸、租约/时间 | 仅 ready 可列出 |
| photo_parts | photoId、tripId、userId、index、base64、expiresAt | 私有临时分块，每块最多 256 KiB |
| photo_cleanup_jobs | tripId、userId、cursor、version、updatedAt | 照片及已删除行程关联内容的持久清理任务；沿用原集合名称 |
| maintenance_state | token、leaseUntil、accountCursor、tripCursor、finishedAt | 定时清理的租约和轮转游标；禁止客户端读写，未部署 |
| chat_sessions | 本人文档、version、最近 50 条消息、规划条件与摘要、短期生成租约 | 客户端禁止直接读写 |
| knowledge_releases、knowledge_items、knowledge_rules | 已发布的知识条目、规则、版本及发布指针 | 发布需管理员权限 |
| chat_resets | 重置请求映射、userId、createdAt；不含会话正文 | 防旧重试清除新会话 |

### 5.3 权限矩阵

| 操作 | 创建者 | 有效查看成员 | 其他人 |
|---|---|---|---|
| 读路线 | 允许 | 允许 | 拒绝 |
| 改路线、删除、应用 AI 草稿 | 允许 | 拒绝 | 拒绝 |
| 读账单/预算、清单、照片 | 允许 | 对应共享开关开启才允许 | 拒绝 |
| 改子模块、管理邀请/成员/共享 | 允许 | 拒绝 | 拒绝 |
| 退出受邀行程 | 不适用 | 仅本人 | 拒绝 |

sharing 默认 `{bills:false,packing:false,photos:false}`。首版按整个模块共享，不做单条、单张或指定成员授权。私人行程 note 仅创建者可见；budgetCents 仅创建者或开启账单共享的成员可见。openid、邀请 token 不向成员返回。子记录按数据库中的真实 tripId 检查父行程，不能信请求另传的有权限 tripId。

成员移除、关闭共享或软删除后拒绝新请求。页面重新进入或回前台刷新权限，清除不再可读的内存内容；不持久缓存受邀内容。无法回收已经看见的内容、截图或尚未到期访问地址，不能声称实时撤回。


<a id="api"></a>

## 6. 接口、缓存与并发

`core.js` 的动作表定义页面可以访问的接口。`agent.run` 在其中处理规划和问答；模型只能调用[只读白名单](docs/agent-规划.md#agent-tools)。涉及餐厅、酒店及当地美食的行程字段、推荐插入位置、错误码和示例见[接口说明](docs/餐厅酒店与当地美食接口.md)。

### 6.1 请求与主要动作

`wx.cloud.callFunction` 向 `api` 提交 `{action,requestId,data,epoch}`。成功返回 `{ok:true,requestId,data}`，失败返回安全错误。身份确认后沿用账号的 epoch。

| action | data | 行为 |
|---|---|---|
| user.me | `{}` | 返回内部 id、当前显示名、epoch 与 clearing 状态 |
| user.update | `{displayName}` | 更新本人显示名，返回当前 epoch |
| user.clear | `{}` | 确认后创建/续传本人清理任务，同请求不重复删除后来数据 |
| knowledge.search | `{query?,district?,cat?,tags?,limit?}` | 查询请求绑定的知识版本，返回摘要 items 与 knowledgeVersion；默认及最多 20 条 |
| knowledge.get | `{ids}` | 批量读取最多 12 个 ID，返回完整 items、未找到的 ID 列表 missing 与 knowledgeVersion |
| knowledge.regions | `{}` | 返回七个区县的资料条目数 regions、非地理分类 otherRegions 与 knowledgeVersion |
| rule.list | `{}` | 返回当前共用规划策略 items（id、type、enabled、description、conditions、params）与 knowledgeVersion |
| knowledge.publish | `{knowledge:{spots,pois,rules},expectedVersion}` | 管理员发布整版资料与规则；首次 expectedVersion 为 null，之后为当前完整版本哈希 |
| knowledge.rollback | `{version,expectedVersion}` | 管理员将指针切回最近五版中的目标；保留 requestId 重试与并发检查 |
| knowledge.status | `{}` | 管理员读取当前版本、最近五版及待清理版本 |
| knowledge.cleanup | `{version?}` | 管理员执行一批可恢复清理；可指定不在保留列表中的废弃暂存版本 |
| place.search | `{keyword,district?,category?,limit?}` | 腾讯地点候选搜索，默认江门市，可选“全国”，含来源与查询时间 |
| geo.resolve | `{address}` 或 `{location}` | 地址/坐标互查；返回候选结果，不自动确认入口 |
| route.plan | `{mode?,origin,stops,end,precedence?}` | 只读双模式规划。返回景点顺序、各段道路、距离与预计车程 |
| route.drive | `{from,to,waypoints?,preference?}` | 服务端驾车查询，米/分钟/整数分；异常返回 unverified |
| cost.estimate | `{route,passengers,poiIds?}` | route 为驾车查询入参，服务端重新查询；结合知识库门票与服务端油耗油价估算 |
| trip.create | `{name,city,startDate,days:[{items:[{name,spotId?,note?,period?,durationMinutes?}]}],budgetCents?,note?,draftId?}` | 创建；服务端计算每天日期，draftId 绑定本次创建草稿 |
| trip.created | `{draftId}` | 只读查询本人本次创建的行程；不存在/已删返回 NOT_FOUND |
| bill.created / packing.created | `{tripId,draftId}` | 仅创建者查询对应草稿产生的记录，不写入内容 |
| trip.get | `{id}` | 按身份裁剪返回；不存在/已删/不可读统一 NOT_FOUND |
| trip.list | `{scope:'owned'或'shared',cursor?,limit?}` | 返回 items、nextCursor；默认 20、最多 50 |
| trip.update | `{id,expectedVersion,route}` | route 同创建结构，只更新路线 |
| trip.updateSharing | `{id,expectedVersion,sharing:{bills,packing,photos}}` | 仅创建者；成员页已接通，修改与路线共用版本 |
| trip.delete | `{id,expectedVersion}` | 立即撤销访问并推进关联清理；返回 cleanupPending/cleanupCursor |
| agent.run | 自然语言消息、结构化条件或摘要确认，带会话版本 | 处理查资料、规划、草稿调整与只读评估 |
| chat.history | `{}` | 仅本人最近 50 条消息、会话 version、modelAvailable |
| trip.history / trip.historyPreview | `{id}` / `{id,version}` | 仅所有者列出路线历史或对比指定版本 |
| trip.restore | `{id,version,expectedVersion}` | 确认后恢复选定路线，生成新版本并保留被替换路线 |
| chat.reset | `{}` | 清空当前会话；相同 requestId 重试不清除后来消息 |
| chat.send | `{message,version,preferences?,intent?,conditions?,tripId?,draftMessageId?,editScope?}` | 服务端读取本人历史、所选草稿与本人行程，生成回答/草稿，不写行程 |
| chat.plan | `{version,summaryId}` | 按已确认条件生成，摘要过期须重新确认 |
| chat.blindbox | `{version,summaryId,reuse?}` | 按规则抽取同区两站；组合耗尽时由用户决定是否沿用 |
| chat.save | `{messageId,startDate?}` | 仅保存本人服务端草稿；新行程需日期，修改草稿检查原行程版本 |

地图搜索的输入范围和矩阵调用见[后端地图说明](docs/后端准备.md)。下列接口细节适用于页面地图预览与费用查询。

- route.drive 的 waypoints 最多5个，保留输入顺序；preference 为 least-time/least-fee/avoid-highway。距离是 distanceMeters，时间是 durationMinutes，费用为 tollCents/taxiFareCents；缺费用是 null，只有供应方明确返回0才算0。未实现 route.estimate 别名。当前仅传坐标，POI引导点/景区入口仍需后续核实。
- 地图成功结果含 source、queriedAt、expiresAt（本项目使用5分钟展示有效期，不代表供应方保证有效五分钟）；搜索/地址为 candidate，驾车为 estimated。服务缺失、异常、超时及限流返回 status=unverified 与安全 reason，不返回供应方错误正文。请求5秒超时，响应上限256 KiB；无自动重试，不保存或缓存地图响应、位置、关键词和请求 URL。真实保存行程是否能持久化估算值仍需条款核对。
- 地图调用共用每账号每分钟10次、北京时间每日100次上限；供应方失败也计数，禁用状态不计数。users.mapQuota 只保留分钟/日计数，清除账号后与 AI 限流计数一样保留，不能借此绕过额度。身份与 epoch 校验沿用统一入口；外部查询也不会授予访问他人行程的权限。
- cost.estimate 不接受前端路线距离或费用作为可信结果，接收 route 查询条件后调用一次服务端驾车查询；passengers 为1–20，poiIds 最多12且均须在当前知识中。按一辆车估算，油耗油价来自 `map-cost.config.js`，默认 fuel=null，不假设油价。合法配置为 `{litresPer100Km,priceCentsPerLitre,source:{label,url,verifiedOn}}`；油费按公里×油耗/100×每升整数分，四舍五入为分。配置不是所有车型/地区的通用事实，仍标估算。
- 门票只使用有字段来源的整数分，按人数乘以资料单价，优惠与票种另核；不接受前端指定票价。返回 fuelSource/ticketSources 与 knowledgeVersion，缺失票务列入 missingTicketIds。knownSubtotalCents 是已知部分之和，perPersonKnownCents 是其人数均摊的向上取整参考，不是自动分账。停车和其他消费仍待核，totalCents 始终为 null，不能把已知部分小计当作全程预算。

费用查询的路线失败或完全没有可计价依据时，顶层也返回 unverified 和安全 reason；完全没有已知费用时，knownSubtotalCents/perPersonKnownCents 均为 null，不显示为零元预算。真实返回的零过路费是已知值，与缺失费用不同。

官方适配依据：[地点搜索](https://lbs.qq.com/service/webService/webServiceGuide/search/webServiceSearch)、[地址解析](https://lbs.qq.com/webservice_v1/guide-geocoder.html)、[逆地址解析](https://lbs.qq.com/webservice_v1/guide-gcoder.html)、[驾车路线与单位](https://lbs.qq.com/service/webService/webServiceGuide/route/webServiceRoute)、[SN签名](https://lbs.qq.com/faq/serverFaq/webServiceKey)。`node scripts/maps-smoke.js` 仅执行离线合成冒烟，输出不含真实位置、请求 URL 或密钥，不代表真实服务联调通过。

本人列表以 updatedAt、_id 双降序分页，cursor 为 `updatedAt_id`；受邀列表按成员记录 _id 升序分页，每页批量获取行程并过滤无效记录。前端把 cursor 当不透明值原样传回，不能因为空页就忽略 nextCursor。排序和新查询目前尚待云端部署验证。

#### 独立自驾路线规划

`route.plan` 接收 1–6 个景点。缺省 `mode: 'fixed'`，保留原顺序和时段。传 `mode: 'optimize'` 可推荐新顺序。只有同一连续时段内连续标记 `movable: true` 的点可以互换，默认固定在原位置。时段为 `上午`、`下午`、`晚上` 或 `未定`，缺省为 `未定`。可用 `precedence: [['A','B']]` 指定 A 必须先于 B。推荐只供预览，采用顺序时由调用方在用户确认后执行原行程更新流程。

起点、景点和指定终点都需要请求内唯一 `id`。传 `location` 时，`locationSource` 填 `confirmed-coordinate` 或 `confirmed-poi`，由调用方先取得用户确认。也可单独传 `knowledgeId`，服务端读取当前知识版本中具有字段来源的坐标。缺坐标时 `missing` 列出点位 ID。候选 POI 保留来源标签，`entranceVerified: false` 表示车辆入口尚未核实。必须明确 `end.type` 为 `last-stop`（在原计划最后一个景点结束）、`return`（返回起点）或 `destination`（另带 `end.point`）。

以下为接口形状示例，坐标仅用于离线测试。

```js
{
  mode: 'optimize',
  origin: {id: 'start', locationSource: 'confirmed-coordinate',
    location: {lat: 22.50, lng: 113.00, coordinateSystem: 'GCJ-02'}},
  stops: [
    {id: 'A', period: '上午', movable: true, locationSource: 'confirmed-coordinate',
      location: {lat: 22.51, lng: 113.00, coordinateSystem: 'GCJ-02'}},
    {id: 'B', period: '上午', movable: true, locationSource: 'confirmed-poi',
      location: {lat: 22.52, lng: 113.00, coordinateSystem: 'GCJ-02'}}
  ],
  end: {type: 'return'}
}
```

返回 `originalOrder`、`recommendedOrder`、`changed` 和 `changeReason`。发生变化时，原因区分顺序约束、原顺序包含不可达路段和矩阵估算车程较少。每个 `legs` 元素含 `fromId`、`toId`、`distanceMeters`、`durationSeconds` 和腾讯压缩 `polyline`。首对为 GCJ-02 纬度和经度，之后每对为相对于上一个点的差值，除以 1,000,000 后累加。顶层距离和车程来自各段实际驾车估算之和。需要比较多个合法顺序时，`selection` 给出同批有向矩阵估算的原顺序和推荐顺序秒数。若原顺序不可达，其矩阵秒数为空。出发时间、实时路况和店铺开放会影响实际到达时间，展示时保留估算口径。

固定模式最多 7 次驾车查询。推荐模式至多增加 1 次矩阵请求，只有一个合法顺序时直接查驾车路线。请求前检查剩余的账号调用预算，每次地图请求单独记数。规划阶段预算 30 秒，每次地图调用最多 5 秒。生产适配器在同一云函数实例对规划驾车请求间隔至少 1 秒，腾讯仍按实际账号额度限流。失败返回 `status: 'unverified'` 与 `reason`，总量为空。任一驾车路段失败时返回对应 `failedLeg`。缺坐标、约束冲突、矩阵下无可达完整路线、账号限流、未授权和超时均有对应原因。查询结果临时展示，持久化仅涉及限额计数。

### 6.2 幂等与冲突

创建默认以用户和 requestId 派生 ID，记录内容指纹，同请求不同内容返回 IDEMPOTENCY_CONFLICT。手动创建行程以及 `bill.create` / `packing.create({tripId,entry,draftId?})` 可传 draftId（同 requestId 格式），此时使用用户和 draftId 派生固定记录 ID；修改草稿生成新 requestId，保留 draftId，已有不同内容返回 CONFLICT，不能再建一条。旧调用不带 draftId 保持原行为。更新/删除记录最近一次请求；重复提交同样内容可确认结果，后续修改已发生时旧请求不得覆盖新记录。软删记录不能被原创建请求复活。

修改/删除必须传 expectedVersion，事务内核对权限、父记录状态和版本，再递增版本。旧版本返回 CONFLICT。超时不代表失败，内容不变时保留 payload、版本和请求 ID 重试；用户修改行程、账单或清单草稿后用新 requestId 提交新内容，仍带原版本，不能自动采用最新版本覆盖他人修改。前端冲突保留草稿，刷新最新记录并要求确认。版本控制不等于实时协作。同一文档被两个事务同时提交时，SDK 内部重试耗尽后抛出的是 `DATABASE_TRANSACTION_CONFLICT` 裸对象，适配层统一转成 `CONFLICT`，并发写入的败者不再拿到 `INTERNAL_ERROR`；本地由 `tests/backend/database.test.js` 与 `tests/backend/trips.test.js` 回归；2026-11-17 重新部署 api 后用小程序自动化在同一 `expectedVersion` 上并发发起 8 次 `trip.update` 复测，结果为 1 次成功、7 次 `CONFLICT`、0 次 `INTERNAL_ERROR`。

错误统一映射安全提示，不返回堆栈或原始服务商错误。当前业务使用 INVALID_INPUT、UNAUTHENTICATED、NOT_FOUND、FORBIDDEN、UNKNOWN_ACTION、IDEMPOTENCY_CONFLICT、CONFLICT 等；AI 已增加 AI_UNAVAILABLE、AI_FAILED、AI_TIMEOUT、AI_BUSY、AI_RATE_LIMITED、AI_INVALID_OUTPUT 和 AI_HISTORY_CHANGED。

### 6.3 本地缓存与迁移

缓存键为 `gx_cloud_v1_<userId>`，epoch 非零时再追加 `_<epoch>`，仅缓存已验证身份的本人行程。新会话首次必须联网确认身份，不能用上次缓存身份推定当前用户。只有明确网络错误可读已有本人缓存；身份失效或服务端权限拒绝不能用旧缓存兜底。离线只读，不排队保存，不显示云端写入成功；缓存列表按修改时间倒序。

本人清单也按身份隔离缓存；账单按功能规格 T05 只在线读取，缓存读写时移除旧版本留下的账单字段，保留路线与清单。照片不保存长期访问 URL，受邀数据仅在线加载。退出/身份变化清理缓存。旧本地数据只允许用户主动选择导入，复用 requestId 防重；未获云端确认前不删除原记录，演示成员与假照片不自动上传。

| 遗留键 | 用途与迁移说明 |
|---|---|
| gx_trips_v1、jm_itineraries | 原手动/助手行程分存；不再作为正式云端双数据源 |
| jm_ask | 跨页问题预填，消费后删除；不代表自动调用 AI |
| quiz_answers | 问卷原文留本机；仅规划时映射受支持标签 |
| jm_adjust_trip、gx_ai_notice_v2 | 本人行程调整预填（消费后删除）、会话保存用途提示确认 |
| blindbox_history、gx_reminders | 景点/城市盲盒的本机历史和旧版本地提醒。一天行程盲盒使用云端会话，当前备忘使用 reminders |
| taste_done、profile_guide_done | 旧引导标记 |

<a id="planned"></a>
## 7. 模块设计与实现边界

相册入口、微信通知和后台清理各有独立的启用条件。

### 7.1 账单与清单

bill.list/create/update/delete、packing.list/create/update/delete 独立操作集合，不保存整份 trip 覆盖其他模块。写入事务校验父行程未删除、owner、版本、配额和幂等；读操作检查各自共享开关。金额只接受整数分，前端元字符串转换需验证负数、多于两位小数和范围；`0.10 + 0.20` 应得到 30 分。账单汇总覆盖全部合法记录而非当前一页。清单勾选失败恢复状态或明确重试。

### 7.2 照片（本地实现）

`photo.prepare({tripId,size,mime})` 为可信创建者预留一个名额，30 分钟后过期；同 requestId 绑定原始声明，返回 id、chunkSize、totalParts、uploaded。`photo.chunk({id,index,base64})` 校验精确分块长度与内容指纹，不能覆盖已确认分块。`photo.complete({id})` 读取完整分块并执行真实解码，记录文件意图后才写入私有存储，提交 ready 后清理临时分块。没有发给客户端的临时云存储写凭据，原直接上传设计已替换。

`photo.list({tripId})` 只读 ready，服务端校验独立 photos 共享权限，批量签发短期地址；签发后再次确认记录和行程权限。单个文件不可读时仍显示其记录并允许创建者删除，不隐藏整本相册。`photo.delete({id})` 可取消待上传记录或删除已保存照片；仅创建者，重复请求安全。`photo.cleanup({tripId,cursor?})` 每次最多处理 5 个照片记录；已删除行程先分批清除关联记录。返回 `more` 表示关联记录尚有下一批，`pending` 表示需等待上传或重试失败。`photo.sweep({})` 推进本人一个持久任务，返回剩余任务状态及 `waiting`；任何实际删除未确认时保留任务。

分块传输最多 20 次请求/5 MiB 图片，是当前 20 张规模下避免客户端存储权限的取舍。若实际上传延迟不可接受，再验证单对象上传凭据与原生进度 API 后改为直传；当前不混用 SDK 的 PUT 元数据与 wx.uploadFile 的 POST 方式。照片真实平台可用性仍按本轮前置条件验收。

#### 照片启用前的验收条件

1. 云存储设为客户端 `read:false, write:false`，数据库 `photos`、`photo_parts`、`photo_cleanup_jobs` 同样禁止客户端直读写。不要使用默认公开可读规则；现有景点码由云函数写、开发者控制台导出，无需公开照片存储。
2. 建立 `photos(tripId,status,createdAt↓,_id↓)`、`photos(tripId,_id)`、`photo_cleanup_jobs(userId,updatedAt,_id)`、`photo_cleanup_jobs(userId,_id)`、`photo_cleanup_jobs(tripId,_id)` 升序索引（标 ↓ 的为降序）。分块按文档 ID 访问；不假设 expiresAt 自动启用 TTL。
3. API 运行时使用 Node.js 20.9+（既有云端记录为 20.19），在 Linux 环境重新安装锁定依赖与对应 Sharp 可选二进制；不能上传本机 macOS 的 node_modules。建议 512MB 内存、60 秒执行上限，必须不超过 60 秒：图片工作租约为 120 秒，存储写结果不确定时保留租约，防止清理抢在尚未结束的写入之前。
4. 核对 CloudBase SDK 返回的 COS URL 形态、实际 300 秒有效期、无客户端直读写、拒绝他人/撤销成员后签发链接，以及微信相册/拍摄隐私声明。当前仍缺平台账号验证；未把不确定的 `chooseMedia` 配置值写进 `requiredPrivateInfos`。实际媒体调用与正式版隐私授权流程须按微信平台控制台确认。

### 7.3 邀请与成员

invite.create/preview/accept/list/revoke、member.list/remove/leave。服务端用私有随机 inviteKey 与行程/请求 ID 派生 token，邀请记录只存其哈希；有效期固定 24 小时、单人一次性。重试同一创建请求恢复同一邀请，只有主动新建才产生新邀请。链接持有者可以申请加入，不等同于绑定指定微信好友。preview 只返回行程名称、城市、日期、有效状态和当前共享范围；用户主动确认加入。

accept 事务检查有效期、撤销、消耗与 10 人上限，创建唯一 viewer 关系；本人重复兑换返回相同结果，他人已消耗/过期/撤销统一失效。创建者不能被移除或降级。邀请并非权限快照，后续访问按最新共享开关；开启模块前提示全部现有及后续内容对有效成员可见。双账号验证必须覆盖加入、退出、撤销、移除、重复与并发兑换。

### 7.4 旅行助手

自然语言交给模型结合会话、当前条件及草稿理解。多日规划比较开放窗口、停留时间与站间车程，询问合理性只返回分析。保存、正式行程修改和历史恢复分别校验权限与版本。[完整工作流](docs/agent-规划.md)

### 7.5 删除清理与日志

账号清除使用禁止客户端直接读写的 `cleanup_jobs` 集合。查询索引：`trips(ownerId,_id)`、`memberships(userId,_id)`，以及 `memberships/trip_invites/bills/packing_items/reminders/trip_versions(tripId,_id)`，均升序。单条行程清理复用 `photo_cleanup_jobs`，无需新增集合；部署时核对 `reminders(tripId,_id)` 索引。用户文档保留 epoch；清理任务保留请求映射，行程和退出关系仅保留 ID/版本/状态边界，以阻止迟到重试重新产生数据。已完成任务不得因再次调用而启动新的删除。后台定时任务未部署时，界面必须明确重新进入续传，不承诺关掉小程序后自动完成物理清理。


单条 trip.delete 先软删除并递增版本，立即拒绝路线和子模块新访问，并在同一事务保存清理任务。每批处理关联账单、清单、邀请、成员、备忘或路线历史快照；删除当前批后再查询首批，无需对子记录维护游标。清理过全部关联记录和照片后，父行程只保留身份、版本、删除时间及最后删除请求指纹。照片先确认对象删除再写最小记录，失败保留线索，已确认的对象记录 `fileRemoved` 避免重复删除；新进入清理的照片会重置游标并递增任务版本，旧任务不能覆盖。客户端最多连续推进 10 页，剩余内容由“我的”继续；后台调度已有本地实现，默认关闭且未部署。账号级 user.clear 仍独立清除本人全部内容并退出受邀行程，统一阻断旧 epoch 及清理中账号的数据访问。TTL 不能代替对象文件清理。

定时入口只续传已有的删除意图或处理已超过保留期的记录，不替用户发起新的账号清除。每次最多删除 20 条已到期备忘、排队 20 个过期上传，并各推进一个账号任务和行程任务。任务轮转游标避免某个文件失败后一直阻挡其他行程；阶段失败只记录阶段名，不记录正文或私有 URL。120 秒持久租约阻止重叠执行，进程中断后可在租约到期后继续；40 秒后不启动下一阶段，函数执行上限仍必须不超过 60 秒。批量积压可能延后物理清除，不保证一个调度周期完成所有数据。

维护部署前置条件：

1. 新建 `maintenance_state` 并设置客户端 `read:false, write:false`，其固定文档 ID 为 `cleanup-v1`。补建 `reminders(expiresAt,_id)`、`photos(status,expiresAt,_id)`、`cleanup_jobs(done,_id)` 升序索引，并实际验证日期/数字到期查询；沿用其他清理索引。
2. 核对运行时、私有存储及 Linux 依赖，设置不超过 60 秒的执行上限。上传 `api/config.json` 中名称为 `cleanupExpired` 的定时器（七段表达式 `0 */5 * * * * *`），保持 `CLEANUP_ENABLED` 未开启，先确认真实事件及来源。
3. 入口同时要求平台注入的 `TRIGGER_SRC=timer`、固定 `Type/TriggerName`、有效时间字段、无小程序 OPENID，且拒绝非定时来源和多余参数。不要手动把 `TRIGGER_SRC` 配成 timer，也不要为排障删除来源校验。确认真实平台满足该边界后才显式设 `CLEANUP_ENABLED=true`；普通 API 请求无法调用维护函数。
4. 用合成数据验证：普通用户伪造事件被拒绝；到期前内容保留；到期后批次推进；中途失败、并发和超时后恢复；正在上传的对象不被提前清除。部署后分别验证触发器和实际清理结果。

配置依据：[CloudBase 定时触发器](https://docs.cloudbase.net/cloud-function/timer-trigger)、[平台环境变量](https://docs.cloudbase.net/cloud-function/function-configuration/env)、[腾讯云 Timer 事件结构](https://cloud.tencent.com/document/product/583/31927)。事件体中的 Type/TriggerName 不是独立的授权依据。

日志仅记录 requestId、action、耗时、安全错误码；不写聊天全文、明文 openid、照片私有 URL、token 或密钥。隐私说明区分软删、清理延迟与平台备份，不承诺即时物理删除。“清除我的数据”已新增独立 `user.clear` 接口和页面二次确认，当前 trip.delete 仍不等于清除账号。

### 7.6 云端备忘与待接通的微信通知

当前 `reminder.create({tripId?,scheduledAt,note})`、`reminder.list({cursor?,limit?})`、`reminder.update({id,expectedVersion,enabled})`、`reminder.delete({id,expectedVersion})` 已有本地实现。`scheduledAt` 是毫秒时间戳，前端统一以 `+08:00` 解析并回显，拒绝不存在的日期；内容 1–30 字。备忘只属于当前用户，关联行程也必须为本人创建，查看成员没有备忘入口或读取权限。

`reminders` 禁止客户端直读写。需要 `(userId,_id)` 升序索引，同时供列表和账号清除分页使用。用户记录中的 `reminderSlots` 仅保留最多 20 个未来备忘的 ID、时间和关联行程；创建事务清理过期槽位并检查配额，关闭不会释放配额。路线上其他编辑不会改动备忘。删除行程时同事务擦除仍占槽位的关联备忘内容并释放名额，列表重新校验父行程，过滤和清理其余旧记录。

删除/清除后保留防止旧请求恢复内容的最小记录，`expiresAt` 为原备忘时间加 7 天。列表按原始记录分页，即使本页仅有待清理记录也保留下一页游标；前端拉齐后按时间排序。读取时删除已超过保留期的记录；第 7.5 节的维护入口也会按服务端当前时间清理，已有本地边界/批次/重试测试，但定时器尚未部署。不能把“7 天后不再展示”称为云端自动清理已生效，亦不假设 TTL 自动生效。

一次性订阅模板尚未提供，接口固定返回 `notificationAvailable:false`，页面如实显示云端备忘和未开启微信通知。当前不调用发送 API、不收集订阅授权、不生成假成功记录。待模板可用后再接通逐条订阅、拒绝后保留备忘、重新授权、调度发送和失败状态；5 分钟内收到通知的验收未完成。

<a id="deploy"></a>
## 8. 部署与环境配置

### 8.1 发布前准备

核对项目 AppID 与云环境关联、账号成员权限、运行时和锁文件。业务接口仅原生小程序事件调用；维护入口另有受限平台定时来源，不配置 HTTP、公开触发器或跨应用访问；无需 AppSecret。当前云开发额度、协议和套餐必须在实际操作时核对，不把历史截图当实时余额，不自动接受新协议、开启续费或升级套餐。

资料变更后先生成快照，再执行本地检查。部署选择“上传并部署：云端安装依赖”，不上传本地 node_modules，不把密钥、凭据、私人照片或本机私有配置打包。

### 8.2 数据库与索引

users、trips、memberships 数据权限为仅管理员可读写，等价于 `{"read":false,"write":false}`；小程序只能经云函数访问。

| 用途 | 索引 | 状态 |
|---|---|---|
| 旧本人列表 | trips：ownerId、deletedAt、_id 全升序，名 trip_owner_deleted_id | 原控制台记录已建 |
| 新本人列表 | trips：ownerId 升序、deletedAt 升序、updatedAt 降序、_id 降序 | 发布前核对云端是否存在并验证排序查询 |
| 受邀列表 | memberships：userId、active、_id 全升序，名 member_user_active_id | 原控制台记录已建 |

核对平台对系统 _id、联合排序和 and/or 嵌套查询的支持与执行计划；不能通过放开权限修复查询失败。新索引生效后再评估旧索引，不在文档整理中删除云资源。

### 8.3 部署与回读顺序

1. 按第 5.2 节及各模块部署说明核对全部所需集合、访问规则和索引；第 8.2 节的三个集合是历史基础配置，不是完整清单。
2. 核对并上传 api 到指定环境，安装锁定的云端依赖。
3. 编译小程序，在“我的”确认身份，创建合成测试行程，从列表回读、编辑并刷新。
4. 在开发者工具 Console 执行 `scripts/cloud-smoke-console.js` 内容，核对十项结果；不要用 Node 直接执行该脚本。
5. 用第二个开发/体验账号及真机验证隔离、只读、撤销，再记录具体部署版本和未验收项。

SDK 适配依据为已安装 4.0.2 源码的 `throwOnNotFound:false`、`set({data})` 与事务回调返回值；升级时重查，不混用不同 SDK 返回结构。


<a id="validation"></a>

## 9. 本地检查和云端验收

在仓库根目录执行：

```sh
node --test tests/backend/*.test.js tests/client/*.test.js
node scripts/verify.js
node scripts/prepare-knowledge.js --check
node scripts/build-knowledge-vault.js --check
git diff --check
```

2026-12-07 的 原项目云环境 两天四站连续对话覆盖了生成与只读评估；四站的结构化开放窗口仍缺资料。细项见[排程实测](docs/agent-规划.md#agent-roadmap)。当次主分支合入后的本地回归为 465 项，456 项通过，9 项前端用例失败；同九项在合入前的远端基线也失败。小程序发布、真机播放与双账号共享需要各自的验收记录。
