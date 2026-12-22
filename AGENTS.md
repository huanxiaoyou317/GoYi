# Go邑项目约定

本文件适用于本 Git 工作树，供 Codex、Antigravity 等编程助手接手。当前用户指令与已确认的任务范围优先；实际权限由宿主、工具、账号和云环境控制。

## 工作基准

- 默认以 `main` 为准，接手时核对所在分支、提交、工作区和 `origin/main`。若当前在其他分支，保留现场，可只读对照 `main`，切换或合并须按用户明确指定的范围执行。
- `feature/knowledge-snapshot` 和 2026-11-17 的原版测试交接仅供历史对照。历史测试与部署记录只说明当时的版本和环境，当前云端状态以实际回读为准。
- 要求检查或讨论时仅分析。已明确授权的本地修改、修复和验证可在范围内直接进行，范围外问题先记录讨论。提交、推送、部署和操作真实数据按各自授权范围执行。
- 本文件是 Go邑项目协作规则的维护入口。辅助目录引用本文件，历史交接材料不覆盖当前用户决定。

## 红线（未经明确授权禁止执行）

- **禁止部署或改线上配置**：不上传云函数、不改云环境/集合权限/索引、不注册定时触发器。
- **禁止开启未验收开关**：保持 `PHOTO_STORAGE_READY`、`CLEANUP_ENABLED` 关闭，不放宽权限、不产生付费。
- **禁止破坏 Git 历史**：不用 `git reset --hard` 或强推覆盖，不自动合并其他分支，不丢弃他人未提交改动。
- **禁止泄露敏感/无效数据**：密钥留在服务端或仓库外，不读取、展示或写入源码、日志及截图；排除 `project.config.json` 的本机差异和私有配置；演示坐标不得进入知识快照；默认使用合成数据验证，取得明确授权才处理真实用户数据。禁止用真实账号测试清空数据操作。

## 项目入口

Go邑是面向江门五邑影视取景地的导览和旅行规划微信小程序。原生小程序从 `miniprogram/services/request.js` 调用 原项目云环境中的 Node.js 事件云函数 `api`。

- **前端**：`miniprogram/pages/` 放页面，`miniprogram/services/` 放云调用与数据服务。规划、盲盒和行程详情分别从 `pages/ai/`、`pages/day-blindbox/`、`pages/cloud-trip/` 查起。
- **后端**：`cloudfunctions/api/index.js` 接收微信上下文，`core.js` 分发 action，`modules/` 实现业务，`shared/` 提供权限、校验、规划等共用逻辑，`database.js` 封装云开发文档数据库。媒体涉及云存储。
- **测试与脚本**：`tests/backend/`、`tests/client/` 放 Node.js 测试，`scripts/` 放知识快照、静态校验和云端冒烟脚本。
- **文档与范围**：功能范围见 [docs/功能规格.md](docs/功能规格.md)，架构、接口和部署参考 [README.md](README.md) 及 [设计文档](docs/设计文档.md)。11 月 28 日阶段联调记录可在 `16fc78d^` 的 `docs/` 中查阅，当前部署状态仍以实际回读为准。修改功能时沿页面、服务、云函数和测试定位，复用现有接口及错误码。遇到范围外问题，先记版本、复现步骤、预期和实际，交用户讨论。
- **自主旅行规划 Agent**：主分支的旅行助手通过 `agent.run` 处理自然语言与草稿。正式行程修改预览和草稿保存仍使用对应的 `chat.*` 接口。修改时按模块运行测试，再运行全量回归。接口、只读白名单、模型实测与部署状态见 [Agent 运行与验收](docs/agent-规划.md#agent-roadmap)。

## 必须保持的业务边界

- **身份与权限**：身份取自服务端 `getWXContext()` 的 `OPENID` 和 `APPID`。资源访问在云函数校验，保留所有者写入、有效成员只读、撤销或退出后失权等规则；业务集合禁止客户端直读写。
- **规划与草稿**：规划先收集条件并展示摘要，再以当前会话 `version` 和 `summaryId` 确认生成，过期摘要须重新确认；普通问答与规划按既有意图区分。生成草稿与用户确认保存是独立动作，日期待定的草稿按现有保存流程确认日期。修改已有行程时，服务端复核所有权、目标版本及用户选定的天或点位范围。
- **事务、幂等与并发**：保留写入事务、`requestId` 幂等和 `expectedVersion` 并发检查。超时重试复用同一操作标识，相同标识的不同请求内容须判冲突。草稿保存保留按消息定位和重复提交回读逻辑。
- **历史与恢复**：历史列表、预览和恢复由所有者操作。用户预览确认后才恢复，恢复校验当前版本并生成新版本，保留被替换路线。`trip_versions` 保存最近五份路线快照。恢复限于路线及随路线保存的规划字段，账单、清单、成员等关联业务各自保留。
- **删除与账号隔离**：保留删除行程和清除账号的数据级联、分批重试及账号 `epoch` 隔离，含 `trip_versions`。

## 依赖、知识与本地验证

- **依赖**：`cloudfunctions/api/` 的 `package.json` 和 `package-lock.json` 管理依赖，要求 Node.js 20.9+。安装用 `npm ci --prefix cloudfunctions/api`，依赖变更同步更新锁文件，部署使用云端 Linux 依赖（含 Sharp 对应二进制）。
- **知识快照**：点位、规划属性、字段来源及作品关联统一维护在 `knowledge-vault/`，参见 [编辑约定](knowledge-vault/SCHEMA.md)。运行 `node scripts/build-knowledge-vault.js` 同步前端、云端快照和 Viking 目录，使用 `--check` 校验。保留旧构建命令兼容入口。
- **验证命令**（在仓库根目录用 PowerShell 执行；只改 Markdown 时审阅内容与 `git diff --check` 即可）：
  - 单文件测试：`node --test tests/backend/<测试文件>.test.js`
  - 全量检查（`verify.js` 包含 JS、JSON 和快照检查）：
    ```powershell
    $testFiles = Get-ChildItem -Path tests/backend/*.test.js, tests/client/*.test.js
    node --test $testFiles.FullName
    node scripts/verify.js
    git diff --check
    ```

## Git、部署与接棒交付

- **接手核对**：先确认 `git rev-parse --show-toplevel`、`git status --short --branch`、当前提交和 `origin`。公开副本位于 `https://github.com/huanxiaoyou317/GoYi.git`。`feature/knowledge-snapshot` 是老师分支，切换或合并按用户指定范围执行。
- **拉取与同步**：开始工作、切换阶段、推送或部署前，以及收到更新提醒时，执行 `git fetch origin --prune` 并核对全部远端分支。若 `origin` 的抓取规则只覆盖部分分支，显式抓取 `git fetch origin '+refs/heads/*:refs/remotes/origin/*'`。选定分支干净且可快进时用 `git pull --ff-only`，有本地修改或分叉时保留现场。默认不设置后台轮询。
- **提交与推送**：写入前核对改动范围，提交时逐个指定文件，检查 `git diff --cached --name-status` 和 `git diff --cached --check -- <本次文件>`，保留他人已有修改与暂存内容。若另有暂存项，用 `git commit --only -m "说明" -- <本次文件>` 隔离提交。推送只用明确的目标分支，先核对待推提交，再用 `git ls-remote --heads origin refs/heads/<分支>` 回读并对比完整哈希。
- **部署与验收**：获得部署授权后，先核对目标 Git 提交、AppID、环境、函数、运行时、集合权限和索引，备份当前线上 `api` 与本次涉及的配置并记录恢复位置。上传后回读函数源码和相关配置，核对一致后再验证云端身份、合成数据写入与详情回读（`scripts/cloud-smoke-console.js` 在微信开发者工具 Console 执行）。涉及成员权限用第二账号验证，涉及设备交互用真机验证；历史测试数量、本地替身测试、云端回读和真机结果各自对应实际执行记录。
- **接棒与交付**：计划、进度和验收记录按当前机器保存：Windows 使用公共交付目录 `%USERPROFILE%/Desktop/交付文件/` 下的任务目录；macOS 使用 `~/GoYi/tasks/` 下的任务目录。先核对目录存在且可写，不在另一系统上照搬或自动创建这些绝对路径；换机器时按用户指定位置调整。两处都是本机目录，不会自动同步，跨电脑交接须另行共享材料；项目约定和正式接口文档以 Git 中的文件为准，辅助记录不入提交。历史材料按原位置查阅。“接棒”指接手指定工作树与分支，核对交付记录、当前状态和已有授权后继续已约定事项，并在交付中留下实际提交、验证结果、待办和限制。
