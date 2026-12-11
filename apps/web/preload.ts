// Loaded before the Next.js server on every launch path: the Docker CMD
// (`node --import ./apps/web/preload.ts apps/web/server.js`) and the `dev`/`start` scripts
// (NODE_OPTIONS). Without it, per-IP rate limits could be bypassed with a spoofed header.
// Node runs this TypeScript directly (type stripping); it is not part of the Next.js build.
import { installForwardedForAppender } from './src/server/forwarded-for.ts';

installForwardedForAppender();
