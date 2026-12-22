/** Independent local-memory capabilities. Kept separate from the reference library on purpose. */
import fs from 'node:fs';import path from 'node:path';import { effectiveCapabilities } from './capability-registry.mjs';
export const CAPABILITY_SETTINGS_SCHEMA_VERSION = 1;
export const EXPERIENCE_MEMORY_LEVELS = Object.freeze(['off','manual','assisted','proactive']);
export const CROSS_SESSION_LEVELS = Object.freeze(['off','manual']);
export const PROFILE_ASPECT_LEVELS = Object.freeze(['off','manual','assisted']);
export const CANDIDATE_REVIEW_LEVELS = Object.freeze(['off','manual']);
export const FILE_LIFECYCLE_LEVELS = Object.freeze(['off','manual','auto_safe']);
export const CREATION_AUTONOMY_LEVELS = Object.freeze(['guided','assisted','delegated']);
export const CAPABILITY_DEFINITIONS = Object.freeze({
  creationAutonomy: {
    label: '模型工作自主度',
    data: '决定新任务里「谁来拿主意」。它不会顺便允许模型改地形、使用参考库或记忆，也不会替你验收、保存。',
    levels: [
      { id: 'guided', label: '按步骤协作（默认）', detail: '底图、范围、方案都由你决定；模型按你确认的方案施工，完成后拿成品给你看。不会自动保存。' },
      { id: 'assisted', label: '给我推荐', detail: '模型先推荐底图、范围和地形做法，你确认后才开工；概念图也要你同意。不会自动保存。' },
      { id: 'delegated', label: '委托完成（实验性）', detail: '只有你主动选这一档，模型才自己选底图、范围和方案并做到成品；仍要你验收，不会自动保存，也不能自动允许改地形或开启其它功能。' },
    ],
  },
  experienceMemory: {
    label: '设计心得（经验卡）',
    data: '只记住你确认过的简短设计心得，下次做别的花园时可以继续参考；不会保存聊天全文或参考图片。',
    levels: [
      { id: 'off', label: '关闭', detail: '不使用也不新增心得；以前保存的卡片仍然保留。' },
      { id: 'manual', label: '只做我明确要求的事', detail: '只有你明确要求时，才查看、整理或保存心得；不会主动提议。' },
      { id: 'assisted', label: '可以主动给建议，但要我确认', detail: '验收或收到反馈后，模型可以帮你整理心得候选并提醒你；只有你点确认后才会用于以后设计。' },
      { id: 'proactive', label: '可以主动找相关心得并提议', detail: '在已授权的任务里，模型可以主动查看你确认过的心得，也可以提新候选；永远不会自动确认。' },
    ],
  },
  crossSessionTaskMemory: {
    label: '在不同对话里找回旧项目',
    data: '只显示旧项目的标题、做到哪一步和下一步，方便新对话接着做；不会复制设计正文或聊天内容。',
    levels: [
      { id: 'off', label: '关闭', detail: '不读取其他项目；你明确指定某个项目时，只查看那一个。' },
      { id: 'manual', label: '只在我要求时查看', detail: '你在新对话里说想找回旧项目时，模型可以看最近项目的简短进度，再问你要不要继续。不会自动切换或改动项目。' },
    ],
  },
  profileAspectCompletion: {
    label: '参考图的特点与补充说明',
    data: '记录模型从参考图里实际看到的风格、颜色、布局等特点，以及你确认过的补充说明；不会改原图或自动认可参考。',
    levels: [
      { id: 'off', label: '关闭', detail: '不记录参考图特点，也不处理补充说明；已有的观察和确认记录只读保留。' },
      { id: 'manual', label: '只做我明确要求的事', detail: '你明确要求时，模型才会记录它实际看图得到的特点，或处理你确认过的补充说明、补一张素材的请求。' },
      { id: 'assisted', label: '可以主动给建议，但要我确认', detail: '添加或查看参考、收到你的反馈时，模型可以主动写下观察建议或问你要不要补充一张图；候选不会自动生效，也不会自动认可参考。' },
    ],
  },
  candidateReview: {
    label: '一次看少量旧参考候选',
    data: '按你的需求，从本地参考里最多挑3条，把标题、简短笔记、特点摘要和真实图片给本次模型看；不会把整个参考库都发出去，也不会自动认可或采用。',
    levels: [
      { id: 'off', label: '关闭', detail: '不主动给你看旧参考候选；你自己明确检索已认可的参考不受影响。' },
      { id: 'manual', label: '只在我明确要求时', detail: '你说想找匹配的旧参考或灵感，或同意看看少量候选时，才会一次看最多3条。看完不代表你要采用，不选也没关系。' },
    ],
  },
  fileLifecycle: {
    label: '本地缓存清理与回收站',
    data: '只盘点可以重新生成的缓存和临时文件，以及回收站记录；不会把项目、地图、参考原图或交付物当作清理对象。',
    levels: [
      { id: 'off', label: '关闭', detail: '不扫描缓存，也不提醒清理；已有回收站仍可查看和恢复。' },
      { id: 'manual', label: '只在我点击确认后处理', detail: '设置页会列出可以清理的缓存；你点确认后才移到可恢复的回收站。永久删除还要等30天并再次确认；忽略提醒不算同意。' },
      { id: 'auto_safe', label: '只自动归档可重新生成的缓存', detail: '你开启后，打开设置页时最多每7天一次，把确认可重新生成的缓存和过期临时文件移到回收站；项目、地图、参考原图和交付物绝不会自动移动，也永远不会自动永久删除。' },
    ],
  },
});
export const DEFAULT_CAPABILITY_SETTINGS = Object.freeze({ creationAutonomy: 'guided', experienceMemory: 'off', crossSessionTaskMemory: 'manual', profileAspectCompletion: 'off', candidateReview: 'off', fileLifecycle: 'off' });
/** Only assisted/proactive allow a proactive experience-card reminder after acceptance; manual is user-asked only and off never reads. */
export function allowsExperienceProactiveReminder(access) { return !!access?.ok && ['assisted','proactive'].includes(access.level); }
export function validateCapabilitySettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('capability settings must be an object'), { code: 'E_CAPABILITY_SETTINGS' });
  const unknown = Object.keys(input).filter((key) => !['creationAutonomy','experienceMemory','crossSessionTaskMemory','profileAspectCompletion','candidateReview','fileLifecycle'].includes(key));
  if (unknown.length) throw Object.assign(new Error('unknown capability: ' + unknown.join(', ')), { code: 'E_CAPABILITY_SETTINGS' });
  if (input.creationAutonomy !== undefined && !CREATION_AUTONOMY_LEVELS.includes(input.creationAutonomy)) throw Object.assign(new Error('invalid creationAutonomy level'), { code: 'E_CAPABILITY_SETTINGS' });
  if (input.experienceMemory !== undefined && !EXPERIENCE_MEMORY_LEVELS.includes(input.experienceMemory)) throw Object.assign(new Error('invalid experienceMemory level'), { code: 'E_CAPABILITY_SETTINGS' });
  if (input.crossSessionTaskMemory !== undefined && !CROSS_SESSION_LEVELS.includes(input.crossSessionTaskMemory)) throw Object.assign(new Error('invalid crossSessionTaskMemory level'), { code: 'E_CAPABILITY_SETTINGS' });
  if (input.profileAspectCompletion !== undefined && !PROFILE_ASPECT_LEVELS.includes(input.profileAspectCompletion)) throw Object.assign(new Error('invalid profileAspectCompletion level'), { code: 'E_CAPABILITY_SETTINGS' });
  if (input.candidateReview !== undefined && !CANDIDATE_REVIEW_LEVELS.includes(input.candidateReview)) throw Object.assign(new Error('invalid candidateReview level'), { code: 'E_CAPABILITY_SETTINGS' });
  if (input.fileLifecycle !== undefined && !FILE_LIFECYCLE_LEVELS.includes(input.fileLifecycle)) throw Object.assign(new Error('invalid fileLifecycle level'), { code: 'E_CAPABILITY_SETTINGS' });
  return { creationAutonomy: input.creationAutonomy ?? DEFAULT_CAPABILITY_SETTINGS.creationAutonomy, experienceMemory: input.experienceMemory ?? DEFAULT_CAPABILITY_SETTINGS.experienceMemory, crossSessionTaskMemory: input.crossSessionTaskMemory ?? DEFAULT_CAPABILITY_SETTINGS.crossSessionTaskMemory, profileAspectCompletion: input.profileAspectCompletion ?? DEFAULT_CAPABILITY_SETTINGS.profileAspectCompletion, candidateReview: input.candidateReview ?? DEFAULT_CAPABILITY_SETTINGS.candidateReview, fileLifecycle: input.fileLifecycle ?? DEFAULT_CAPABILITY_SETTINGS.fileLifecycle };
}
export class CapabilitySettingsStore {
  constructor({ settingsDir }) { if (!settingsDir) throw new Error('settingsDir is required'); this.settingsDir = path.resolve(settingsDir); this.file = path.join(this.settingsDir, 'capability-settings.json'); }
  defaults() { return { ...DEFAULT_CAPABILITY_SETTINGS }; }
  read() {
    let raw; try { raw = fs.readFileSync(this.file, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return this.defaults(); throw Object.assign(new Error('cannot read capability settings'), { code: 'E_CAPABILITY_READ' }); }
    let stored; try { stored = JSON.parse(raw); } catch { throw Object.assign(new Error('capability settings are corrupt; refusing to replace automatically'), { code: 'E_CAPABILITY_CORRUPT' }); }
    if (stored?.schemaVersion !== CAPABILITY_SETTINGS_SCHEMA_VERSION) throw Object.assign(new Error('unsupported capability settings version'), { code: 'E_CAPABILITY_VERSION' });
    const { schemaVersion, ...input } = stored; return validateCapabilitySettings(input);
  }
  write(input) {
    const settings = validateCapabilitySettings(input); fs.mkdirSync(this.settingsDir, { recursive: true });
    const tmp = this.file + '.tmp-' + process.pid + '-' + Date.now(); fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: CAPABILITY_SETTINGS_SCHEMA_VERSION, ...settings }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    try { fs.renameSync(tmp, this.file); } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; } return settings;
  }
  /** Off fails closed before any store read/write. Corrupt/missing reads also fail closed for tools. */
  experienceAccess() {
    let level; try { level = this.read().experienceMemory; } catch (e) { return { ok: false, code: e?.code || 'E_CAPABILITY_READ', error: '经验记忆设置不可读，已按关闭处理；已有经验卡未被改动。' }; }
    if (level === 'off') return { ok: false, code: 'E_CAPABILITY_DISABLED', error: '经验记忆已关闭。请在 设置→谷地设计师→模型记忆 中单独开启；此能力不依赖参考库。' };
    return { ok: true, level };
  }
  crossSessionAccess() {
    let level; try { level = this.read().crossSessionTaskMemory; } catch (e) { return { ok: false, code: e?.code || 'E_CAPABILITY_READ', error: '跨会话项目记忆设置不可读，已按关闭处理；项目文件未被改动。' }; }
    if (level !== 'manual') return { ok: false, code: 'E_CAPABILITY_DISABLED', error: '跨会话项目记忆已关闭。请在设置→谷地设计师→模型记忆单独开启只读概览；不影响明确 projectId 的当前项目操作。' };
    return { ok: true, level };
  }
  /** Reference profile/dynamic aspect/completion metadata. Off/corrupt fails closed; existing files are never deleted. */
  profileAspectAccess() {
    let level; try { level = this.read().profileAspectCompletion; } catch (e) { return { ok: false, code: e?.code || 'E_CAPABILITY_READ', error: '参考画像/动态方面/补完设置不可读，已按关闭处理；已有参考资料未被改动。' }; }
    if (level === 'off') return { ok: false, code: 'E_CAPABILITY_DISABLED', error: '参考画像/动态方面/补完素材能力已关闭（默认）。请在 设置→谷地设计师→参考画像与动态方面 单独开启；它依赖参考库，但不由参考库开关自动开启。' };
    return { ok: true, level };
  }
  /** Candidate review discloses stored hidden/unapproved images to the current model. Explicit manual opt-in only. */
  candidateReviewAccess() {
    let level; try { level = this.read().candidateReview; } catch (e) { return { ok: false, code: e?.code || 'E_CAPABILITY_READ', error: '候选审阅设置不可读，已按关闭处理；已有参考资料未被改动。' }; }
    if (level !== 'manual') return { ok: false, code: 'E_CAPABILITY_DISABLED', error: '少量参考候选审阅能力已关闭（默认）。请在 设置→谷地设计师→参考候选审阅 单独开启“仅用户明确要求”；普通已批准参考检索不受影响。' };
    return { ok: true, level };
  }
  /** Local maintenance/quarantine/purge is explicit manual opt-in. Existing trash recovery remains available separately even when off. */
  fileLifecycleAccess() {
    let level; try { level = this.read().fileLifecycle; } catch (e) { return { ok: false, code: e?.code || 'E_CAPABILITY_READ', error: '文件维护设置不可读，已按关闭处理；已有回收站未被改动，恢复入口仍可用。' }; }
    if (!['manual','auto_safe'].includes(level)) return { ok: false, code: 'E_FILE_LIFECYCLE_DISABLED', error: '本地文件维护与回收站能力已关闭（默认）。请在 设置→谷地设计师→本地文件维护与回收站 单独开启 manual 或 auto_safe；已有回收站仍可校验恢复。' };
    return { ok: true, level };
  }
  view(referenceSettings = null) {
    let settings, error = null; try { settings = this.read(); } catch (e) { settings = this.defaults(); error = String(e?.message || e); }
    return { ok: !error, settings, error, definitions: CAPABILITY_DEFINITIONS, file: this.file, independentOfReferenceLibrary: true, appliesToCurrentModelCall: '工具返回的短规则会成为当前模型输入；本地存储本身不上传。', effective: referenceSettings ? effectiveCapabilities(referenceSettings, settings) : [] };
  }
}
