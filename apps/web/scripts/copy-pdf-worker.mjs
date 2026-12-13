// Copies PDF.js's worker into public/ so the browser loads it from this origin
// (CSP worker-src 'self'; no CDN). Runs before dev and build.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const source = require.resolve('pdfjs-dist/build/pdf.worker.min.mjs');
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pdf.worker.min.mjs');
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
