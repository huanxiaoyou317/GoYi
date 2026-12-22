# 编辑与巡检

每个条目使用 JSON 格式的 YAML 文件头和 Markdown 正文。稳定 ID 全库唯一。places、works、foods 和 guides 保存实体，raw 保存来源标题、链接和按 locator 定位的引文。关系以 workId、placeId 引用两个端点。字段来源的查阅日期不代表关系核准日期。

迁移的取景主张均为 pending。编辑者核对原文能否直接证明两端的关系，填写引文、段落和实际 verifiedOn 后方可改为 verified。撤回时保留来源并记录原因，改为 withdrawn。缺少引文的旧来源登记仅供定位。不可把旧简介或取景说明当成逐字引文。

编辑后运行 node scripts/build-knowledge-vault.js 生成目录和云函数可携带的只读目录快照。使用 --check 检查生成结果。资源 URI 的路径相对于 wiki，raw 位于库根目录；规则使用 viking://agent/skills/goyi-planning/。更新记录追加到 log.md。

## 维护与出行日期

运行 `node scripts/check-vault-sources.js` 查看已到期与逾期的来源。显式运行 `node scripts/check-vault-sources.js --check-due` 才联网检查。相同来源一次只读一次；文本变化登记修订 ID、内容摘要哈希和涉及的字段，等待编辑者逐段比对；检查失败保留旧哈希并在次日重试。每周运行库构建检查，并复核到期公告、待核来源和仍无直接引文的关系。

临时公告登记为 kind 为 notice 的独立条目，关联 placeId、field、sourceId、locator、from、until、value、status 和 verifiedOn。景点开放时间公告可用 `operatingStatus: "maintenance"` 明确标记维护中。仅当适用的开放公告均已核准、内容一致且均标记维护时，客户端才用红字显示公告正文。以出行日匹配含首尾两天的适用期。同一字段有争议或尚未核准时显示待核实。到期的旧公告保留供历史查询。直接证据和实际核准前不能写入确定的新开放安排。

## 只读技能

查资料技能通过 URI 查实体、读取取景关系和原文定位，返回出处、候选点 ID 与待核事项。规划技能接收同一轮候选和出游条件，正式草稿经过摘要确认、逐站规则校验及另一轮保存确认。两项技能在同一 agent.run 请求中共享会话版本和运行时间预算。所有编辑操作仅在本地维护流程进行。

## 点位与道路接驳

仅在 wiki 条目头维护点位和字段来源。坐标必须带核实依据，岛屿与道路接驳点分开记录。前端兼容层的演示坐标不进入构建。数据库正式版本由管理员另行发布。

## 统一构建与兼容

运行 `node scripts/build-knowledge-vault.js`，再加 `--check` 校验。旧命令 `node scripts/prepare-knowledge.js` 也执行同一流程。生成的目录、cloudfunctions/api/knowledge.json、miniprogram/data/generated-*.js、knowledge-version.js 和 knowledge-version.json 不手改。

- place 与 food 必须有正整数 pointOrder。带 sceneCode 的核心景点单独排序，其他 POI 在另一组排序，每组序号唯一，影响推荐次序。guide 只在配置 pointOrder 时输出为交通 POI。普通指南不占用点位名额。
- 非核心点位填写 cat 和 tags，按需维护 planning、tip。catalogueOnly 列出的 openHours 或 address 仅供资料问答使用，例如待核实的开放提示或点位接口尚不支持的地址范围。核实并符合接口规范后再从列表移除。
- displayWorks 通过 workId 关联作品，以兼容旧详情页的展示文案。展示来源状态与 filmed_at 关系的核准状态独立，不自动升级 pending。撤回关联时同步移除展示引用。
- 页面沿用 spot-data、poi-knowledge 的导出，服务端沿用 knowledge-context 和已发布版本。新增业务字段需在 scripts/prepare-knowledge.js 明确允许导出，避免正文或内部字段进入点位接口。
