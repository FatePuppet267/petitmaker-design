# PetitMaker 谷地设计师 · DSH 插件

> 中文说明在前，English below.
>
> 一款在 DeepSeek Harness（DSH）里陪你做花园地图的社区插件。它不是《星布谷地》或 DSH 的官方产品。当前是 **0.6.0-dev.5 开发预览版**，功能和文案仍可能调整。

## 重要声明：AI 生成代码与使用风险

**本项目大部分代码由 AI 编程助手（在 DeepSeek Harness 中）按维护者要求生成和修改，不是经过正式软件工程审计、信息安全认证或第三方安全测试的生产软件。** 我们不对项目代码的安全性、完整性、稳定性或适用于特定目的作任何明示或默示保证。代码可能存在缺陷、错误判断、权限/路径处理疏漏、兼容问题、数据损坏风险或未发现的安全问题。

**使用本项目（包括让模型自动修改地图、生成或保存文件、读取参考资料、安装第三方素材、提供付费服务等）所产生的风险由使用者自行承担。** 在适用法律允许的最大范围内，维护者和贡献者不对数据丢失、地图或存档损坏、隐私泄露、模型错误、服务中断、账号或平台限制、商业损失，以及其他直接或间接的严重后果负责。请先备份地图和重要资料，先在隔离环境或副本上试用，确认适合自己后再用于重要项目；不要把本插件用于你无法承受出错损失的任务。

## 它能帮你做什么

- **先聊清楚想法**：用途、喜欢的氛围、想放什么、想避开什么，都可以慢慢说，不必一次答完。
- **亲手选择设计范围**：通过交互式 2D 地图拖出范围并确认，不需要手输坐标或记技术参数。
- **先看概念图**：模型会先画出各区的布局、大小关系、风格和主要路线；你觉得不对可以要求重画。
- **按确认的方向施工**：可以只在已确认的方案和范围内自动布置，越出范围会被宿主拦下。
- **看真实成图**：生成官方站点里的真实 3D 画面，以及带橙色边界的范围核对图，方便你判断有没有越界。
- **不满意可整体重来**：已开始施工后，经你明确确认可退回概念阶段，并一起恢复改图前的底图；回退前会询问是否留存当前已改版本的可恢复快照，旧审批和旧施工不会沿用。
- **由你决定是否保存**：模型自检通过不等于你满意；最终验收、保存为新地图、覆盖或丢弃，都由你明确决定。

## 三种合作方式

插件设置里的「模型工作自主度」只决定新任务里谁来拿主意，**不会顺便允许改地形、使用参考图/记忆、验收或保存**。

| 档位 | 适合谁 | 会发生什么 |
|---|---|---|
| 按步骤协作（默认） | 想逐步把关的人 | 你选底图、说明想要什么和是否允许改地形、亲自圈范围并确认方案；模型按确认方案施工，完成后给你看成品。 |
| 给我推荐 | 想让模型先出主意、再由自己拍板的人 | 模型先推荐底图、范围和地形做法，你确认后再开始；概念图仍要你同意。 |
| 委托完成（实验性） | 想少操心、愿意让模型自行拿主意的人 | 你明确选择此档并授权开始后，模型会自己选底图、范围和方案，内部推进到成品。仍要你验收，仍不会自动保存。 |

是否允许改地形是**单独的许可**。不允许时，模型会走平地造景：可以摆花草、路径和家具，但不能改高度或水体。允许时，它可以积极利用地形丰富设计。无论选哪档，都不能替你验收、自动保存或自动打开其它能力。

## 安装

环境：DSH（当前开发验证使用 0.3.0-rc.4 系列）、Windows、已安装 Microsoft Edge，并能访问 `https://petitmaker.com.cn/`。

1. 从 GitHub Releases 下载插件包，或在 DSH 的 **插件 → 添加插件** 里选择本仓库目录/发布包。
2. 安装或更新后，如界面没有更新，请刷新或重启 DSH。
3. 新建会话，在 Agent 预设里选择 **谷地设计师**。普通聊天会话不会看到这些工具。
4. 在插件设置里按需要调整「模型工作自主度」和其他隐私开关；不确定时保留默认最小权限即可。

首次使用不需要登录游戏官网，也不需要手动导入存档、配对设备或截图。

设置页还提供「插件更新」：点「检查更新」会查询本仓库的 GitHub Releases；只有作者发布了带 GitHub SHA-256 校验值的 `.tgz` 资源且版本更新时，才会显示「下载并更新」。安装前会再次校验下载包的哈希与大小，并交给 DSH 官方插件管理器安装；安装完成可能需要完全退出并重开 DSH。没有 Release、网络失败或校验不通过时不会改动当前插件。

## 使用前请知道

### 已知限制

- 这是开发预览版，不是正式稳定版；接口、工具名、文件格式和界面文案仍可能调整。
- 真实模型完成一座小花园可能需要约 10–16 分钟，大部分时间花在模型思考而不是工具执行；目录内容较长时可能更久。
- 最终用户可见说明已尽量要求只展示简短摘要与真实预览位置，但模型仍偶尔可能写出本地图片 Markdown 路径或中英混杂；这些是体验问题，不代表可以跳过验收/保存门禁。
- 模型自检、真实 3D 画面和范围核对图都不是用户验收，更不是第三方验收。是否接受成品必须由你明确说。
- 模型会按规则使用真实目录物件，但实际美观程度、植物搭配和“好不好看”仍需要你自己判断。

### 实验性功能

- **委托完成**是实验性档位：模型可自行选择底图和范围并在内部推进；即使自动批准内部草稿，也会记录为 `delegated_auto`，不会冒充你的验收。仍不会自动保存，不会自动获得地形许可或打开其它能力。
- 参考图、记忆、后台资料补充、文件维护等高级设置在设置页分开控制，默认多为关闭；开启前请先读对应说明。
- 本次整理没有改变业务逻辑或放宽任何权限门禁，只调整了面向用户的说明文字与发布目录内容。

### 素材库效果尚未验证

- 内置 **Starter Pack（谷地工坊示例蓝图与预览图）** 只是可选的本地参考素材，**目前没有充分证据证明它能稳定提升设计质量**；请不要把它当成保证好看的模板或设计效果的证明。
- 参考库、候选参考、经验卡和“记住偏好”等效果因任务与模型而异；一次真实试验可能变好也可能变差，不应被宣传为稳定收益。
- Starter Pack 是第三方素材，授权范围与代码不同；详见下方「许可与来源」。

## 隐私与本地文件

- 地图库、进行中的项目、设置、参考库和预览图默认保存在你本机的 DSH 数据目录/工作区，不会自动上传到公共网站。
- 当你在任务里使用参考图、候选参考或已确认的经验短句时，被选中的文本摘要和图片会发给**当前配置的模型服务商**作为本次输入；不同服务商的隐私规则由你自行选择与了解。
- 关闭某项能力不会删除已有本地数据；参考库图片、项目和地图只有在你明确操作时才删除或写入。
- 保存到地图库只在你明确验收并选择保存方式后发生；覆盖已有地图前会先备份。

### 使用素材库/参考库功能时的隐私风险（请务必读）

- **本地保存不等于绝对安全。** 参考库会把图片、缩略图、标题、备注、设计思路、标签、特征摘要等复制到本机 DSH 工作区/数据目录；这些文件默认不加密，可能被同机的其他软件、共用电脑的人、备份工具、截图或误操作看到。请不要把身份证件、私人照片、未公开项目、客户机密或你不希望留存的素材加进参考库。
- **被选中的参考素材会发给模型服务商。** 当你检索、采用、查看候选参考或使用参考图特点时，相关图片、缩略图、标题、备注、摘要等会作为当前任务的模型输入发送给当前配置的模型供应商，并可能按该供应商的规则被处理、记录或保留。不要加入你不允许发送给模型服务的敏感资料。
- **自动归档会复制成品信息。** 开启“验收成品后，自动保存为参考”后，你明确接受的作品、可见设计思路和实际采用的参考会保存到本地参考库；即使新作品默认不参与检索，它仍然存在。删除原始项目、移除地图库条目或关闭此开关，不会自动删除已经归档到参考库的副本、缩略图或预览截图。
- **候选参考可能包含默认不启用的旧素材。** 开启“一次看少量旧参考候选”并请求查找时，模型可能收到隐藏或尚未认可的本地参考摘要和图片；请确认你愿意把这些内容发给当前模型供应商。
- **日志、截图和转交他人也可能泄露信息。** 不要直接公开含本地路径、会话内容、项目状态、参考图片、真实地图或截图的日志；分享前请手动检查并清理。需要彻底移除本地资料时，请按设置页的参考库内容/回收站功能逐项确认删除，并自行处理备份、截图和外部副本。
- 以上是风险说明，不是完整的安全或隐私合规清单；处理个人信息、他人作品或商业机密时，请自行做法律、版权和隐私评估。

## 开发与测试

- 源码入口：`index.js`（Host/Agent 工具）、`client.js`（DSH 前端设置/选择器/预览面板）。
- 逻辑模块在 `lib/`、`engine/`；面向公开的架构说明见 `docs/ARCHITECTURE.md`。
- 自动化测试：`test/*.test.mjs`，29 个测试文件、149 项测试。可在仓库目录使用 Node 逐个运行，例如：

```powershell
Get-ChildItem test -Filter *.test.mjs | ForEach-Object { node $_.FullName; if ($LASTEXITCODE) { exit $LASTEXITCODE } }
```

- 发布打包使用 `pnpm pack`；不要把 `node_modules/`、本地日志、真实地图/聊天数据或个人实验证据提交到仓库。
- 为了让公开仓库不携带真实站点截图，依赖历史真实截图的 1 项像素启发测试在缺少该截图时会自动跳过；开发验证环境包含该私有截图时全量 149 项通过。公开仓库仍包含其余测试代码与小型合成 fixture。

## 许可与来源

- **本插件原创代码**：Apache License 2.0，见根目录 [LICENSE](./LICENSE)。
- **上游 PetitMaker / 谷地工坊的引擎数据或兼容预检快照**：如 `engine/data` 中来自上游的文件，继续按 `licenses/PetitMaker-LICENSE.txt`、`licenses/PetitMaker-NOTICE.txt` 的原始条款与署名处理；它们不是本插件 Apache-2.0 授权的一部分。
- **Starter Pack**：单独第三方授权，不在 Apache-2.0 范围内。来源与限制见 [starter-pack/NOTICE.md](./starter-pack/NOTICE.md) 与 [licenses/STARTER-PACK-AUTHORIZATION-SUMMARY.md](./licenses/STARTER-PACK-AUTHORIZATION-SUMMARY.md)。当前授权仅限独立、非商业的开源辅助设计插件仓库/发布包中的展示与本地参考；商业化另行确认。不要在删除来源和版权说明后再分发。
- 项目名称、图标、上游作品及其他第三方名称/素材不随代码许可证一并授予商标或再授权。**本项目是社区作品，不是官方发行或认可。**

---

# PetitMaker Garden Designer — a DSH plugin

> English section follows the Chinese section above.

A community plugin for **DeepSeek Harness (DSH)** that helps you design a garden map with a conversational assistant. It is **not** an official product of 星布谷地 / PetitMaker or DSH. This is a **0.6.0-dev.5 developer preview**; behavior and wording may still change.

## Important notice: AI-generated code and risk

**Most of this project's code was generated or modified by an AI coding assistant inside DeepSeek Harness under the maintainer's direction. It has not been formally software-audited, security-certified, or production-hardened by a third party.** We make no express or implied warranty about the security, completeness, reliability, or fitness for a particular purpose of the code. It may contain defects, incorrect judgments, permission/path-handling gaps, compatibility problems, data-loss risks, or undiscovered security issues.

**You use this project at your own risk**, including letting a model edit maps, generate or save files, read reference material, use third-party assets, or provide a paid service. To the maximum extent permitted by law, the maintainers and contributors are not responsible for lost data, damaged maps or saves, privacy leaks, model errors, service interruptions, account/platform restrictions, business losses, or other direct or indirect serious consequences. Back up maps and important data first, try the plugin on a copy or isolated environment, and do not use it where an error would be unacceptable.

## What it does

- **Talk before building**: describe the purpose, mood, plants, paths, seating, things to avoid, and whether terrain may change. You can add ideas over several turns.
- **Choose the area yourself on a 2D map**: drag and confirm a rectangle in the interactive picker; no typing coordinates or technical parameters.
- **Review a concept first**: the model draws zones, relative sizes, style, and main routes. Ask for changes until you approve it.
- **Build only what you approved**: work stays inside your confirmed area and authorization; edits outside are rejected by the host.
- **See real results**: a real 3D screenshot from the official site plus a range-audit image with an orange boundary.
- **You decide about saving**: model self-review is not your acceptance. Only an explicit user acceptance and save decision writes to the map library; overwriting an existing map is backed up first.

## Three ways to collaborate

The **model autonomy** setting decides who makes decisions for a new task. It does **not** grant terrain edits, reference/memory access, acceptance, or saving.

| Mode | Who it is for | What happens |
|---|---|---|
| Step by step (default) | People who want to check each decision | You choose the base map, explain the request and terrain permission, select the area yourself, and approve the concept. The model builds the approved design and shows the result. |
| Recommend for me | People who want options before deciding | The model recommends a base map, area, and terrain approach; you confirm before work starts. You still approve the concept. |
| Delegated (experimental) | People who want the model to take the lead | After you explicitly choose this mode and authorize a start, the model chooses the base map, area, and plan and works to a finished candidate. You still accept it; saving is never automatic. |

**Terrain editing is a separate permission.** With `terrainEditingAllowed:false`, only flat-ground planting, paths, and furniture is allowed—no height or water changes. With `true`, terrain design is encouraged to improve richness. No mode lets the model accept on your behalf, save automatically, or turn on other capabilities.

## Installation

Requirements: DSH (development tested around 0.3.0-rc.4), Windows, Microsoft Edge, and network access to `https://petitmaker.com.cn/`.

1. Download the plugin package from GitHub Releases, or use **DSH → Plugins → Add plugin** and choose this repository directory/release archive.
2. Refresh or restart DSH if the UI does not update.
3. Start a new session and select the **谷地设计师** agent preset. Ordinary chat sessions do not see these tools.
4. Adjust **模型工作自主度** and privacy toggles in settings; keeping the default least-permission choices is fine.

No game-site login, manual save import, device pairing, or screenshots are required.

The settings page also includes **Plugin update**: “Check for updates” queries this repository's GitHub Releases. An install button appears only when a newer `.tgz` asset is published with a GitHub SHA-256 digest. The download is verified again for digest and size before DSH's official plugin manager installs it. A full DSH restart may be needed. No release, network failure, or digest mismatch leaves the current plugin untouched.

## Please know before using

### Known limitations

- Developer preview, not a stable release; APIs, tool names, file formats, and UI wording may change.
- A real model run may take roughly 10–16 minutes for a small garden; most time is model reasoning, not tool execution. Large catalogs may make it slower.
- Final-reply rules aim for a short summary and host-rendered preview gallery, but a model may still occasionally write local Markdown image paths or mixed Chinese/English wording. This is a polish issue; it does not relax acceptance or saving gates.
- Model self-review, real 3D screenshots, and range audits are **not** user acceptance and not third-party certification. You explicitly accept the final result.
- The model uses real catalog items, but aesthetic quality and plant arrangement judgment remain yours.

### Experimental features

- **Delegated** is experimental: the model may choose the map, area, and plan itself. Internal draft approvals are recorded as `delegated_auto`; they never impersonate your acceptance. Saving, terrain permission, and other capabilities remain separate.
- Reference profiles, memory/experience cards, candidate review, and file maintenance are separately controlled advanced settings, mostly off by default. Read each explanation before enabling.
- This repository tidy-up changed user-facing descriptions and release contents only; it did not change business rules or loosen permission gates.

### Starter Pack / reference effects are not yet proven

- The optional bundled **Starter Pack** (community example blueprints and previews) is local reference material only. **There is not enough evidence that it reliably improves design quality.** Do not treat it as a guaranteed template or proof of design results.
- Reference library, candidate references, experience cards, and “remember my preferences” depend on the task and model; one run may look better or worse. These are not promised stable gains.
- The Starter Pack is third-party material with separate terms; see Licensing below.

## Privacy and local files

- Maps, projects, settings, reference libraries, and preview images stay in local DSH data/workspace by default; they are not automatically uploaded to a public website.
- When selected references, candidate references, or confirmed experience statements are used in a task, their chosen summaries/images are sent to the **currently configured model provider**. Choose a provider whose privacy terms you accept.
- Turning a capability off does not delete existing local data. Library images, projects, and maps are only removed/written on explicit actions.
- Saving to the map library happens only after your explicit acceptance and save decision. Existing maps are backed up before any overwrite.

### Privacy risks of the material/reference library

- **Local copies are not absolutely secure.** The reference library copies images, thumbnails, titles, notes, design rationale, tags, and feature summaries into local DSH workspace/data directories. These files are not encrypted by default and may be seen by other local software, other people using the computer, backup tools, screenshots, or accidents. Do not add private photos, unpublished work, client secrets, identity documents, or material you do not want retained.
- **Selected reference material is sent to the model provider.** When you search, adopt, view candidate references, or use reference-image profile features, the relevant images/thumbnails, titles, notes, and summaries are sent as input to the currently configured model provider for that task, and may be handled or retained under that provider's terms. Do not add material you are not allowed to send to the model service.
- **Automatic archiving copies finished-work metadata.** With “automatically save accepted works as references” enabled, works you explicitly accept, visible design notes, and actually adopted references are copied into the local library. They remain local data even if hidden from default retrieval. Turning the switch off, removing the original project, or deleting a map entry does not automatically delete archived library copies, thumbnails, or preview screenshots.
- **Candidate review can include old material hidden from normal retrieval.** If enabled and requested, the model may receive summaries and images of hidden or not-yet-approved local references. Make sure you are comfortable sending that content to your model provider.
- **Logs, screenshots, and sharing can leak data too.** Do not publish logs containing local paths, chats, project state, reference images, real maps, or screenshots without checking them. To fully remove local data, explicitly delete items using the reference-library/trash controls and separately handle backups, screenshots, and external copies. This is a risk notice, not a complete security or privacy compliance checklist.

## Development and tests

- Entry points: `index.js` (host/agent tools), `client.js` (DSH settings, picker, gallery).
- Logic modules: `lib/`, `engine/`; public architecture notes in `docs/ARCHITECTURE.md`.
- Automated tests: `test/*.test.mjs`, 29 files / 149 tests. Run each file directly, for example:

```powershell
Get-ChildItem test -Filter *.test.mjs | ForEach-Object { node $_.FullName; if ($LASTEXITCODE) { exit $LASTEXITCODE } }
```

- Build a package with `pnpm pack`. Do not commit `node_modules/`, local logs, real maps/chats, or private experiment evidence.
- To keep real site screenshots out of the public repository, one screenshot-dependent pixel-heuristic test skips automatically when that private image is absent; the full private development run passes all 149 tests. The public repository still includes the remaining test code and small synthetic fixtures.

## License and sources

- **Original plugin code**: Apache License 2.0; see [LICENSE](./LICENSE).
- **Upstream PetitMaker engine data / compatibility snapshots**: files originating from upstream in `engine/data` remain under their original upstream terms and attribution in `licenses/PetitMaker-LICENSE.txt` and `licenses/PetitMaker-NOTICE.txt`; they are not part of this plugin's Apache-2.0 grant.
- **Starter Pack**: separately authorized third-party material, not Apache-2.0. See [starter-pack/NOTICE.md](./starter-pack/NOTICE.md) and [licenses/STARTER-PACK-AUTHORIZATION-SUMMARY.md](./licenses/STARTER-PACK-AUTHORIZATION-SUMMARY.md). Current permission covers display/local reference in an independent, non-commercial open-source helper plugin repository and release package; commercial use needs separate confirmation. Do not redistribute after removing source/copyright notices.
- Names, icons, upstream artwork, and other third-party marks are not granted as trademarks by the code license. **This is a community project, not an official release or endorsement.**
