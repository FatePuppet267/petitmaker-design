/**
 * Host-owned settings for the local reference library.
 *
 * The UI-host row and the preset row are separate plugin instances. They must
 * therefore share this one small file, not keep a copy in each dataDir. The
 * file lives under the DSH home; the content it points at (the reference
 * library itself) defaults to a hidden directory inside the workspace.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REFERENCE_SETTINGS_SCHEMA_VERSION = 1;
export const DEFAULT_REFERENCE_LIBRARY_SEGMENTS = ['.petitmaker-design', 'reference-library'];
export const DEFAULT_REFERENCE_SETTINGS = Object.freeze({
  allowReferenceLibrary: false,
  autoUpdateReferenceLibrary: false,
  referenceLibraryPath: '',
});

export class ReferenceSettingsError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ReferenceSettingsError';
    this.code = code;
  }
}

function isInside(root, candidate) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function normalizeText(value, field) {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new ReferenceSettingsError('E_SETTINGS_TYPE', `${field} must be a string`);
  const clean = value.trim();
  if (/[\0\r\n]/.test(clean)) throw new ReferenceSettingsError('E_SETTINGS_PATH', `${field} contains control characters`);
  if (clean.length > 1024) throw new ReferenceSettingsError('E_SETTINGS_PATH', `${field} is longer than 1024 characters`);
  return clean;
}

/** Validate a UI payload. Only the three documented keys are accepted. */
export function validateReferenceSettingsInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ReferenceSettingsError('E_SETTINGS_TYPE', 'settings must be a JSON object');
  }
  const allowed = new Set(Object.keys(DEFAULT_REFERENCE_SETTINGS));
  const unknown = Object.keys(input).filter((key) => !allowed.has(key));
  if (unknown.length) throw new ReferenceSettingsError('E_SETTINGS_FIELD', `unknown setting: ${unknown.join(', ')}`);
  for (const key of ['allowReferenceLibrary', 'autoUpdateReferenceLibrary']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') {
      throw new ReferenceSettingsError('E_SETTINGS_TYPE', `${key} must be true or false`);
    }
  }
  const allow = input.allowReferenceLibrary === true;
  return {
    allowReferenceLibrary: allow,
    // Automatic writes require the master permission. Storing false here makes
    // the invariant explicit even if a caller sends an inconsistent payload.
    autoUpdateReferenceLibrary: allow && input.autoUpdateReferenceLibrary === true,
    referenceLibraryPath: normalizeText(input.referenceLibraryPath, 'referenceLibraryPath'),
  };
}

/**
 * Stores validated settings atomically. `settingsDir` is shared by all plugin
 * rows; `workspaceRoot` is only the base for default/relative paths and is not
 * written into the settings file.
 */
export class ReferenceSettingsStore {
  constructor({ settingsDir, workspaceRoot }) {
    if (!settingsDir) throw new ReferenceSettingsError('E_SETTINGS_DIR', 'settingsDir is required');
    if (!workspaceRoot) throw new ReferenceSettingsError('E_WORKSPACE', 'workspaceRoot is required');
    this.settingsDir = path.resolve(settingsDir);
    this.workspaceRoot = path.resolve(workspaceRoot);
    this.settingsFile = path.join(this.settingsDir, 'reference-settings.json');
  }

  defaults() { return { ...DEFAULT_REFERENCE_SETTINGS }; }

  read() {
    let raw;
    try { raw = fs.readFileSync(this.settingsFile, 'utf8'); } catch (error) {
      if (error && error.code === 'ENOENT') return { ...DEFAULT_REFERENCE_SETTINGS };
      throw new ReferenceSettingsError('E_SETTINGS_IO', `could not read reference settings: ${error?.message || error}`);
    }
    let stored;
    try { stored = JSON.parse(raw); } catch {
      throw new ReferenceSettingsError('E_SETTINGS_CORRUPT', 'reference settings file is not valid JSON; refusing to replace it automatically');
    }
    if (!stored || stored.schemaVersion !== REFERENCE_SETTINGS_SCHEMA_VERSION) {
      throw new ReferenceSettingsError('E_SETTINGS_VERSION', 'reference settings file has an unsupported schemaVersion');
    }
    const { schemaVersion, ...input } = stored;
    // A legacy/externally edited file with allow=false and auto=true is read
    // fail-closed: automatic writes remain off until the user saves the form.
    const normalized = validateReferenceSettingsInput(input);
    return normalized;
  }

  /** Resolve the directory actually addressed by a settings record. */
  resolve(settings = this.read()) {
    const custom = settings.referenceLibraryPath || '';
    const isDefault = custom === '';
    let libraryRoot;
    if (isDefault) {
      libraryRoot = path.join(this.workspaceRoot, ...DEFAULT_REFERENCE_LIBRARY_SEGMENTS);
    } else if (path.isAbsolute(custom)) {
      libraryRoot = path.resolve(custom);
    } else {
      libraryRoot = path.resolve(this.workspaceRoot, custom);
    }
    libraryRoot = path.resolve(libraryRoot);
    const insideWorkspace = isInside(this.workspaceRoot, libraryRoot);
    if (!isDefault && !path.isAbsolute(custom) && !insideWorkspace) {
      throw new ReferenceSettingsError('E_SETTINGS_OUTSIDE', 'relative referenceLibraryPath must stay inside the workspace; use an absolute path to choose an outside directory');
    }
    const filesystemRoot = path.parse(libraryRoot).root;
    if (libraryRoot === filesystemRoot) {
      throw new ReferenceSettingsError('E_SETTINGS_ROOT', 'reference library cannot be a filesystem root');
    }
    if (libraryRoot === this.workspaceRoot) {
      throw new ReferenceSettingsError('E_SETTINGS_ROOT', 'reference library must be a dedicated directory, not the workspace root itself');
    }
    try {
      const stat = fs.lstatSync(libraryRoot);
      if (!stat.isDirectory()) throw new ReferenceSettingsError('E_SETTINGS_NOT_DIRECTORY', 'reference library path exists but is not a directory');
    } catch (error) {
      if (error instanceof ReferenceSettingsError) throw error;
      if (!error || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) {
        throw new ReferenceSettingsError('E_SETTINGS_IO', `could not inspect reference library path: ${error?.message || error}`);
      }
    }
    return { path: libraryRoot, isDefault, insideWorkspace, workspaceRoot: this.workspaceRoot };
  }

  write(input) {
    const normalized = validateReferenceSettingsInput(input);
    // Validate the target too. A bad path is rejected before it is saved.
    this.resolve(normalized);
    fs.mkdirSync(this.settingsDir, { recursive: true });
    const stored = { schemaVersion: REFERENCE_SETTINGS_SCHEMA_VERSION, ...normalized };
    const temp = `${this.settingsFile}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(stored, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
      fs.renameSync(temp, this.settingsFile);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch { /* no temp left or rename already consumed it */ }
      throw new ReferenceSettingsError('E_SETTINGS_IO', `could not save reference settings: ${error?.message || error}`);
    }
    return normalized;
  }

  /** Serialisable form for the Client settings page. Never initializes a library. */
  view() {
    try {
      const settings = this.read();
      const resolved = this.resolve(settings);
      return {
        ok: true,
        schemaVersion: REFERENCE_SETTINGS_SCHEMA_VERSION,
        settings,
        effectivePath: resolved.path,
        isDefaultPath: resolved.isDefault,
        insideWorkspace: resolved.insideWorkspace,
        workspaceRoot: this.workspaceRoot,
        defaultPath: path.join(this.workspaceRoot, ...DEFAULT_REFERENCE_LIBRARY_SEGMENTS),
        settingsFile: this.settingsFile,
      };
    } catch (error) {
      return {
        ok: false,
        schemaVersion: REFERENCE_SETTINGS_SCHEMA_VERSION,
        error: String(error?.message || error),
        code: error?.code || 'E_SETTINGS',
        settings: { ...DEFAULT_REFERENCE_SETTINGS },
        workspaceRoot: this.workspaceRoot,
        defaultPath: path.join(this.workspaceRoot, ...DEFAULT_REFERENCE_LIBRARY_SEGMENTS),
        settingsFile: this.settingsFile,
        // Fail closed: the page cannot accidentally turn features on while a
        // corrupt settings file needs attention.
        needsRepair: true,
      };
    }
  }
}
