# UI / UX — evidence-first SaaS workspace

Design goal: polished, restrained B2B product; no generic chatbot template. Design tokens: canvas #F7F8FA, surface #FFFFFF, ink #172033, muted #64748B, border #E2E8F0, accent #4F46E5; semantic status colors separate from brand. Dark mode optional. Use a consistent 4/8 spacing grid, 8–12px radius, subtle borders, minimal shadows, 14–16px body, strong heading hierarchy. Accessible contrast and focus rings; use icons with labels on important actions. Avoid excessive gradients, decorative metrics, fake system status and dashboard clutter.

## Navigation
- Sidebar: brand, New chat, Documents, recent chats, account menu. No empty analytics page or fake overview required.
- Main workspace: title, document scope selector, messages with inline citations, composer, evidence inspector (right panel on desktop, sheet on narrow screens).
- Library: header with upload action, search/filter, table on desktop and compact cards on mobile; columns name, version, status, pages, updated, actions. Status labels processing, ready, failed, replacing. Failed replacement keeps old version queryable with clear notice.
- Upload: drag/drop or file input, constraints, progress, background processing, error/retry. Do not imply indexing is ready on upload completion.
- Source inspector: source filename, version, page, exact excerpt, open original at page. Use PDF.js preview if feasible, authenticated download with page indicator as fallback. Never show made-up confidence percent.
- Replacement/deletion dialog: explain effect on related chat history before destructive action; confirm clear target. Refresh affected queries and clear stale display.
- Auth: simple split or centered card, email/password, form errors, keyboard navigation. Settings: minimal account/sign out only unless more is needed.

## Frontend engineering
Feature directories: auth, documents, chat, evidence. Shared API client, query-key factory, reusable primitives, error boundaries. TanStack Query handles server state and polling for pending documents; stop polling on terminal state, refetch on focus. Never store PDFs or chat content in persistent browser cache. Keep local UI state local; no global store until needed. Use abort signals for requests. Provide disabled/pending actions, keyboard access, screen-reader labels, responsive layouts and reliable error recovery. Avoid optimistic delete for irreversible actions. Test 1440px desktop and 390px mobile. Use real backend data; fixture states only in tests/dev.
