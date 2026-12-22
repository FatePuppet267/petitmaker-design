/** Declarative inventory of local data capabilities. Planned rows are explicitly marked, not pretend gates. */
export const CAPABILITY_MANIFEST = Object.freeze([
  { id: 'projectProgress', label: '地图设计工作流状态', dataClasses: ['project'], scope: 'project', trigger: 'approved-workflow-automatic', defaultEnabled: true, enforced: true, independentSwitch: false, note: '开始授权项目后引擎为恢复任务保存权威状态；本轮尚未提供独立关闭的临时模式。' },
  { id: 'furniturePreferences', label: '项目家具偏好', dataClasses: ['project-preference'], scope: 'project', trigger: 'user-explicit', defaultEnabled: false, enforced: true, independentSwitch: false, note: '仅在用户明确说偏好时写当前项目状态；不依赖参考库。' },
  { id: 'referenceStorage', label: '参考库素材存储', dataClasses: ['user-image','derived-crop','metadata'], scope: 'cross-project-local', trigger: 'user-explicit', defaultEnabled: false, enforced: true, independentSwitch: true, note: '旧 allowReferenceLibrary 继续控制；与经验记忆互不依赖。' },
  { id: 'autoArchiveAccepted', label: '验收后自动归档到参考库', dataClasses: ['accepted-work-images','design-notes'], scope: 'cross-project-local', trigger: 'after-user-acceptance-automatic', defaultEnabled: false, enforced: true, independentSwitch: true, requires: ['referenceStorage'], note: '旧 autoUpdateReferenceLibrary 单独 opt-in；关闭不动已有归档。' },
  { id: 'experienceMemory', label: '经验卡记忆', dataClasses: ['confirmed-principles'], scope: 'cross-project-local', trigger: 'graded', defaultEnabled: false, enforced: true, independentSwitch: true, levels: ['off','manual','assisted','proactive'], note: '独立 capability-settings；工具统一门禁。' },
  { id: 'previewEvidence', label: '真实预览与验收证据', dataClasses: ['screenshots','area-audit','hashes'], scope: 'project', trigger: 'real-review-workflow-automatic', defaultEnabled: true, enforced: true, independentSwitch: false, note: 'P0审计确认为固定核心证据：用户明确请求真实预览/评审时写入截图、选区审计、哈希与账本，不提供关闭开关，已有证据不会被静默清除；fileLifecycle 也不移动项目/证据/交付物。不能把“核心固定写入”与“可独立选择的能力”混为一谈。' },
  { id: 'profileAspectCompletion', label: '参考画像、动态方面与补完素材', dataClasses: ['metadata','model-observation-draft','user-confirmed-judgements','completion-queue'], scope: 'reference-library-local', trigger: 'user-requested + optional assisted-proposal', defaultEnabled: false, enforced: true, independentSwitch: true, planned: false, requires: ['referenceStorage'], levels: ['off','manual','assisted'], note: '独立 capability-settings；默认 off，依赖参考库但不被参考库开关自动打开。关闭时画像/观察草稿/自定义方面词表/补完写与补完读取在 ReferenceLibrary 统一拒绝；已有数据只读保留，不清除，不改变基础整体/内置方面审批。' },
  { id: 'candidateReview', label: '少量参考候选审阅', dataClasses: ['candidate-images','candidate-metadata'], scope: 'reference-library-local', trigger: 'user-explicit-only', defaultEnabled: false, enforced: true, independentSwitch: true, planned: false, requires: ['referenceStorage'], levels: ['off','manual'], note: '独立 capability-settings；默认 off。reviewBrief 会把含 hidden/未认可已存素材的候选摘要与图片只发给本次模型；off 时 ReferenceLibrary.reviewReferenceCandidates 硬拒且不返回图，普通已批准检索仍可用。manual 仅用户明确要求/同意，最多3条、candidateStatus、不改 hidden/审批/权重、无写入。无自动/assisted等级。' },
  { id: 'crossSessionTaskMemory', label: '跨会话交接摘要/索引', dataClasses: ['derived-project-summary'], scope: 'cross-project-index', trigger: 'model-requested read-only overview', defaultEnabled: true, enforced: true, independentSwitch: true, planned: false, requires: ['projectProgress'], note: 'P2首片：仅pm_status(action=overview)按需从权威项目状态派生，只读、不写索引、不切换项目、不继承pins；独立 off/manual 开关，默认 manual。尚无自动注入。' },
  { id: 'fileLifecycle', label: '本地文件维护与回收站', dataClasses: ['storage-inventory','maintenance-state','quarantine-manifest'], scope: 'local', trigger: 'graded-user-opt-in', defaultEnabled: false, enforced: true, independentSwitch: true, planned: false, levels: ['off','manual','auto_safe'], note: '独立 capability-settings；默认 off。off/corrupt 不扫描/不写维护提醒/不新增移入回收站/不永久删除；已有回收站仍可恢复。manual 仅用户明确点击；auto_safe 须用户明确选择，设置页触发每7天至多一次仅将 requiresConfirmation:false 的 derived-index/staging 移入可恢复 .trash 并写 manifest，浏览器profile/下载缓存/参考源图/项目证据交付物不自动移动。两档都永不自动永久删除；purge 须满30天冷却、再次确认并精确 batchId，逐文件校验类别/哈希。不因沉默推定同意。' },
]);
/** Effective levels from existing authoritative settings; absent switches are reported as null/not-yet-exposed. */
export function effectiveCapabilities(referenceSettings, memorySettings) {
  const ref = !!referenceSettings?.allowReferenceLibrary;
  const auto = ref && !!referenceSettings?.autoUpdateReferenceLibrary;
  return CAPABILITY_MANIFEST.map((row) => {
    if (row.id === 'referenceStorage') return { ...row, level: ref ? 'user-explicit' : 'off' };
    if (row.id === 'autoArchiveAccepted') return { ...row, level: auto ? 'automatic-after-acceptance' : 'off' };
    if (row.id === 'experienceMemory') return { ...row, level: memorySettings?.experienceMemory || 'off' };
    if (row.id === 'furniturePreferences') return { ...row, level: 'project-explicit-only' };
    if (row.id === 'crossSessionTaskMemory') return { ...row, level: memorySettings?.crossSessionTaskMemory || 'off' };
    if (row.id === 'profileAspectCompletion') return { ...row, level: ref ? (memorySettings?.profileAspectCompletion || 'off') : 'off', ...(ref ? {} : { blockedByRequirement: true }) };
    if (row.id === 'candidateReview') return { ...row, level: ref ? (memorySettings?.candidateReview || 'off') : 'off', ...(ref ? {} : { blockedByRequirement: true }) };
    if (row.id === 'fileLifecycle') return { ...row, level: memorySettings?.fileLifecycle || 'off' };
    if (row.planned) return { ...row, level: 'not-implemented' };
    return { ...row, level: row.enforced ? 'active' : 'pending-policy' };
  });
}
