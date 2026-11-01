import { describe, it, expect } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from '../lib/codeview.js';

describe('lesson only: the code without the page\'s panels', () => {
  const raw = readFileSync(new URL('../01-anatomy.js', import.meta.url), 'utf8');
  const only = parse(raw, { noUi: true }).text;
  it('drops the panels, the tree and the readouts, keeps the scene', () => {
    for (const w of ['panels', 'refreshPanel', 'treeEl', 'hud.textContent', "getElementById('inset')"]) expect(only).not.toContain(w);
    for (const w of ['new THREE.Scene()', 'OrbitControls', 'renderer.setAnimationLoop', 'addMesh(']) expect(only).toContain(w);
    expect(only).not.toMatch(/@ui|@\/ui|@key/);
  });
  it('still parses as a module', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'lo-')), 'lesson.mjs');
    writeFileSync(f, only);
    expect(() => execFileSync(process.execPath, ['--check', f])).not.toThrow();
  });
  it('the full view keeps the code, only the markers go', () => {
    const full = parse(raw).text;
    expect(full).toContain('refreshPanel');
    expect(full).not.toMatch(/@ui|@\/ui/);
  });
});
