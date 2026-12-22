/**
 * User-facing library of official PetitMaker saves.
 *
 * Files are ordinary `petitmaker.map` version-3 JSON files in a visible folder.
 * The small index only caches display names, hashes and timestamps. Existing
 * files dropped into the folder are adopted automatically; the plugin never
 * edits a library file until the user explicitly chooses overwrite or save-as.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const INDEX_NAME = '.library-index.json';
const README_NAME = 'README.txt';

function now() { return new Date().toISOString(); }
function sha256(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function same(a, b) { return String(a).toLowerCase() === String(b).toLowerCase(); }

function atomicWrite(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporary, bytes);
  fs.renameSync(temporary, file);
}

export function validateOfficialSaveBytes(bytes) {
  let save;
  try { save = JSON.parse(Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('不是有效的 JSON 存档'); }
  if (!save || typeof save !== 'object' || save.format !== 'petitmaker.map') throw new Error('不是谷地工坊的官方存档（format 不是 petitmaker.map）');
  if (save.version !== 3) throw new Error(`只支持 version 3 的官方存档，当前是 ${save.version}`);
  if (typeof save.cells !== 'string' || !Array.isArray(save.objects)) throw new Error('存档缺少 cells 或 objects，无法作为地图库文件');
  const templateId = save.templateId || (save.template && save.template.id);
  if (!templateId) throw new Error('存档既没有 templateId 也没有内嵌地图模板');
  return save;
}

function cleanName(name, fallback = '未命名地图') {
  let value = String(name ?? '').replace(/\.json$/i, '').trim();
  if (!value) value = fallback;
  value = value.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!value || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) value = `_${value || fallback}`;
  return value.slice(0, 80) || fallback;
}

export class MapLibrary {
  constructor(directory) {
    this.dir = path.resolve(directory);
    this.indexPath = path.join(this.dir, INDEX_NAME);
    this.backupsDir = path.join(this.dir, '.backups');
    this.ensure();
  }

  ensure() {
    fs.mkdirSync(this.dir, { recursive: true });
    if (!fs.existsSync(this.indexPath)) atomicWrite(this.indexPath, JSON.stringify({ version: 1, maps: [] }, null, 2));
    const readme = path.join(this.dir, README_NAME);
    if (!fs.existsSync(readme)) {
      fs.writeFileSync(readme, [
        'PetitMaker 本地地图库',
        '',
        '这里的 .json 文件都是官方谷地工坊可读的完整地图存档。',
        '把新的官方地图 JSON 放进这个文件夹后，插件会在 pm_library_list 时自动发现它。',
        '插件只会在用户明确选择“保存到当前地图”时改写已有文件；改写前会备份到 .backups 文件夹。',
        '“另存为新地图”会新建另一个 .json，不覆盖已有地图。',
        '',
      ].join('\r\n'));
    }
  }

  readIndex() {
    this.ensure();
    try {
      const index = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      if (!index || !Array.isArray(index.maps)) throw new Error('invalid index');
      return index;
    } catch {
      return { version: 1, maps: [] };
    }
  }

  writeIndex(index) {
    atomicWrite(this.indexPath, JSON.stringify(index, null, 2));
  }

  entryPath(entry) {
    return path.join(this.dir, path.basename(entry.fileName));
  }

  /**
   * Read files and index entries, adopt unknown valid JSON files, drop missing
   * files from the active list and report anything that cannot be adopted.
   */
  sync() {
    const index = this.readIndex();
    let changed = false;
    const warnings = [];
    const byFile = new Map(index.maps.map((entry) => [entry.fileName.toLowerCase(), entry]));
    const present = new Set();
    for (const dirEntry of fs.readdirSync(this.dir, { withFileTypes: true })) {
      if (!dirEntry.isFile() || !dirEntry.name.toLowerCase().endsWith('.json') || dirEntry.name === INDEX_NAME) continue;
      present.add(dirEntry.name.toLowerCase());
      let entry = byFile.get(dirEntry.name.toLowerCase());
      const file = path.join(this.dir, dirEntry.name);
      let bytes;
      try { bytes = fs.readFileSync(file); } catch (error) { warnings.push(`无法读取 ${dirEntry.name}：${error.message}`); continue; }
      if (!entry) {
        try { validateOfficialSaveBytes(bytes); }
        catch (error) { warnings.push(`${dirEntry.name} 不是可识别的地图存档：${error.message}`); continue; }
        entry = {
          id: `map-${crypto.randomUUID().slice(0, 8)}`,
          name: cleanName(dirEntry.name.slice(0, -5), '未命名地图'),
          fileName: dirEntry.name,
          description: '',
          createdAt: (() => { try { return fs.statSync(file).mtime.toISOString(); } catch { return now(); } })(),
          updatedAt: now(),
          bytes: bytes.length,
          hash: sha256(bytes),
        };
        index.maps.push(entry);
        byFile.set(dirEntry.name.toLowerCase(), entry);
        changed = true;
      } else {
        const hash = sha256(bytes);
        if (entry.hash !== hash || entry.bytes !== bytes.length) {
          entry.hash = hash; entry.bytes = bytes.length; entry.updatedAt = now(); changed = true;
        }
      }
    }
    const missing = new Set(index.maps.filter((entry) => !present.has(entry.fileName.toLowerCase())).map((entry) => entry.id));
    if (missing.size) {
      for (const id of missing) warnings.push(`地图库中有一条记录的文件已丢失：${id}`);
      index.maps = index.maps.filter((entry) => !missing.has(entry.id));
      changed = true;
    }
    if (changed) this.writeIndex(index);
    return { index, warnings };
  }

  list() {
    const { index, warnings } = this.sync();
    return {
      maps: index.maps.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map((entry) => ({
        id: entry.id, name: entry.name, description: entry.description || '', updatedAt: entry.updatedAt, bytes: entry.bytes,
      })),
      warnings,
    };
  }

  getEntry(id) {
    const { index } = this.sync();
    return index.maps.find((entry) => entry.id === id) || null;
  }

  read(entryId) {
    const entry = this.getEntry(entryId);
    if (!entry) throw new Error(`地图库里找不到地图 id：${entryId}`);
    const bytes = fs.readFileSync(this.entryPath(entry));
    validateOfficialSaveBytes(bytes);
    return { entry, bytes, path: this.entryPath(entry) };
  }

  uniqueName(name) {
    const { index } = this.sync();
    const wanted = cleanName(name, '未命名地图');
    const names = new Set(index.maps.map((entry) => entry.name.toLowerCase()));
    if (!names.has(wanted.toLowerCase())) return wanted;
    for (let n = 2; n < 1000; n++) {
      const candidate = `${wanted} (${n})`;
      if (!names.has(candidate.toLowerCase())) return candidate;
    }
    return `${wanted} (${Date.now()})`;
  }

  uniqueFileName(name) {
    const { index } = this.sync();
    const base = cleanName(name, '未命名地图');
    const files = new Set(index.maps.map((entry) => entry.fileName.toLowerCase()));
    let candidate = `${base}.json`;
    for (let n = 2; files.has(candidate.toLowerCase()) || fs.existsSync(path.join(this.dir, candidate)); n++) candidate = `${base} (${n}).json`;
    return candidate;
  }

  createEntry(name, bytes, description = '') {
    validateOfficialSaveBytes(bytes);
    const { index } = this.sync();
    const displayName = this.uniqueName(name);
    const fileName = this.uniqueFileName(displayName);
    const entry = {
      id: `map-${crypto.randomUUID().slice(0, 8)}`,
      name: displayName,
      fileName,
      description: String(description || '').slice(0, 500),
      createdAt: now(), updatedAt: now(), bytes: bytes.length, hash: sha256(bytes),
    };
    atomicWrite(path.join(this.dir, fileName), bytes);
    index.maps.push(entry);
    this.writeIndex(index);
    return entry;
  }

  /** Copy an official save from another folder into the library, without overwriting anything. */
  importFile(filePath, name = null, description = '') {
    const bytes = fs.readFileSync(path.resolve(filePath));
    validateOfficialSaveBytes(bytes);
    return this.createEntry(name || path.basename(filePath, path.extname(filePath)), bytes, description);
  }

  saveAs(name, bytes, description = '') {
    return this.createEntry(name, bytes, description);
  }

  overwrite(entryId, bytes, expectedHash) {
    validateOfficialSaveBytes(bytes);
    const entry = this.getEntry(entryId);
    if (!entry) throw new Error(`地图库里找不到地图 id：${entryId}`);
    if (expectedHash && entry.hash !== expectedHash) {
      throw new Error('地图库中的原图在这次工作开始后已经变化，不能直接覆盖；请选择“另存为新地图”或不保存，以免丢掉其他修改。');
    }
    const file = this.entryPath(entry);
    const oldBytes = fs.readFileSync(file);
    const oldHash = sha256(oldBytes);
    if (oldHash !== entry.hash) throw new Error('地图库索引与文件内容不一致，已停止覆盖；请重新加载地图。');
    const backupDir = path.join(this.backupsDir, entry.id);
    fs.mkdirSync(backupDir, { recursive: true });
    const backup = path.join(backupDir, `${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 15)}-${oldHash.slice(0, 12)}.json`);
    atomicWrite(backup, oldBytes);
    const backups = fs.readdirSync(backupDir).filter((name) => name.endsWith('.json')).sort();
    for (const old of backups.slice(0, Math.max(0, backups.length - 5))) {
      try { fs.unlinkSync(path.join(backupDir, old)); } catch { /* keep the newer backup */ }
    }
    atomicWrite(file, bytes);
    const nextHash = sha256(bytes);
    const index = this.readIndex();
    const target = index.maps.find((item) => item.id === entryId);
    if (target) {
      target.hash = nextHash; target.bytes = bytes.length; target.updatedAt = now();
      this.writeIndex(index);
      Object.assign(entry, target);
    }
    return { entry, backupPath: backup, oldHash, newHash: nextHash };
  }
}
