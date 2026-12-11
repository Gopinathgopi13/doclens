import { describe, expect, it } from 'vitest';
import { deriveTitle, sanitizeFilename } from './upload.js';

describe('sanitizeFilename', () => {
  it.each([
    ['report.pdf', 'report.pdf'],
    ['../../etc/passwd', 'passwd.pdf'],
    ['C:\\Users\\me\\Policy 2024.PDF', 'Policy 2024.PDF'],
    ['in\u202Efdp.exe', 'infdp.exe.pdf'],
    ['tab\tand\nnewline.pdf', 'tabandnewline.pdf'],
    ['   ', 'document.pdf'],
    ['...hidden.pdf', 'hidden.pdf'],
    ['a<b>c:d"e|f?g*h.pdf', 'a_b_c_d_e_f_g_h.pdf'],
  ])('%j → %j', (raw, expected) => {
    expect(sanitizeFilename(raw)).toBe(expected);
  });

  it('caps the length at 255 characters and keeps the extension', () => {
    const name = sanitizeFilename(`${'x'.repeat(400)}.pdf`);
    expect(name).toHaveLength(255);
    expect(name.endsWith('.pdf')).toBe(true);
  });
});

describe('deriveTitle', () => {
  it('prefers the explicit title and falls back to the filename without extension', () => {
    expect(deriveTitle('  Annual   policy ', 'x.pdf')).toBe('Annual policy');
    expect(deriveTitle(undefined, 'Benefits 2024.pdf')).toBe('Benefits 2024');
  });
});
