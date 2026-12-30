// Skill files on disk: install one drafted skill, remove one installed skill (used by the dashboard's Skills tab).
import { existsSync, lstatSync, realpathSync, mkdirSync, cpSync, rmSync, renameSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { loadConfig } from './lib.mjs';
import { parseFrontmatter } from '../ingest/extensions.mjs';
import { tr } from './i18n.mjs';

// The .claude dir to install into: the user's own, or the one of project `dir`.
export const targetDir = ({ dir, user }) => (user ? dirname(loadConfig().claudeProjectsDir) : join(resolve(dir), '.claude'));

// Write one new skill (full SKILL.md text) to <target>/skills/<name>/SKILL.md. Never overwrites.
// → { ok, path } or { ok: false, code: 'invalid' | 'exists', error }
export function installSkillText(name, content, { target }) {
  if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(name ?? '')) return { ok: false, code: 'invalid', error: tr('Tên skill chỉ gồm a-z, 0-9 và dấu gạch ngang (2-60 ký tự).') };
  if (typeof content !== 'string' || content.length > 20000) return { ok: false, code: 'invalid', error: tr('Nội dung skill trống hoặc quá dài (> 20 KB).') };
  const { fm, body } = parseFrontmatter(content);
  if (fm.name !== name || !fm.description || !body.trim()) return { ok: false, code: 'invalid', error: tr('SKILL.md cần frontmatter có name (trùng tên skill) + description, và có nội dung.') };
  const file = join(target, 'skills', name, 'SKILL.md');
  if (existsSync(file)) return { ok: false, code: 'exists', error: tr('Đã có skill "{name}" ở {file} — đổi tên khác.', { name, file }) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return { ok: true, path: file };
}

// Remove one installed skill by moving its folder to <trashDir>/<name>-<timestamp>/ (restorable, nothing is deleted).
// `file` must be <…>/skills/<name>/SKILL.md. A plain folder is moved. A symlink/junction (often into a shared repo) only has
// the LINK removed — its target is never touched — and the target is saved in LINK.txt in the trash so it can be recreated.
// A skill reached through a linked parent folder is refused (removing it would delete from the shared repo).
// → { ok, movedTo, link? } or { ok: false, code: 'invalid' | 'link' | 'missing', error }
export function removeSkillFolder(file, { trashDir }) {
  const f = resolve(file), dir = dirname(f);
  if (basename(f) !== 'SKILL.md' || basename(dirname(dir)) !== 'skills') return { ok: false, code: 'invalid', error: tr('Không phải thư mục skill (…/skills/<tên>/SKILL.md).') };
  if (!existsSync(f)) return { ok: false, code: 'missing', error: tr('Skill không còn trên đĩa — làm mới để cập nhật danh sách.') };
  const isLink = lstatSync(dir).isSymbolicLink();
  if (!isLink && realpathSync(dir) !== dir) return { ok: false, code: 'link', error: tr('Thư mục cha của skill là symlink/junction ({dir}) — gỡ thủ công để không xoá nhầm repo dùng chung.', { dir }) };
  const dest = join(trashDir, `${basename(dir)}-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`);
  mkdirSync(trashDir, { recursive: true });
  if (isLink) {
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'LINK.txt'), `link: ${dir}\ntarget: ${realpathSync(dir)}\n`);
    try { unlinkSync(dir); } catch { rmdirSync(dir); } // Windows junction: rmdir removes the link, not the target's contents
    return { ok: true, movedTo: dest, link: true };
  }
  try { renameSync(dir, dest); } catch { cpSync(dir, dest, { recursive: true }); rmSync(dir, { recursive: true, force: true }); } // other drive
  return { ok: true, movedTo: dest };
}
