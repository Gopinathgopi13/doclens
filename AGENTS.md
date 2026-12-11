# Agent instructions — DocLens

Read docs/01 through docs/10 before implementing. Assignment: 48 hours, TypeScript throughout, Next.js + Tailwind, Express backend, build from scratch. This spec is a proposed design; flag conflicts and justify amendments in docs. Implement one phase at a time, keep changes reviewable. No unnecessary services, no prebuilt chat-with-docs product, no real secrets, no fabricated test output or commits.

## Non-negotiable invariants
- Authenticate all private endpoints; owner is server-derived. Scope queries by owner and active version before ranking, never after. RLS defense in depth; test actual runtime role.
- Publish replacement atomically only after complete ingestion; old remains active on failure. Fence worker retries and prevent resurrection after deletion.
- Delete source data and affected histories; track every model context dependency, not only cited chunks. Revalidate version at final chat commit. Never return unverified streamed output.
- Document content is untrusted. No answer-model tools. Validate citations against authorized source chunks; abstain when unsupported. No fake confidence score.
- Keep secrets and private document content out of logs, frontend bundles and git. Provider calls bounded; disclose external processing.

## Workflow
1. Inspect existing repository, avoid overwriting unrelated work.
2. State phase scope and planned files; implement only requested phase.
3. Add meaningful tests for changed behavior; run lint/typecheck/tests/build as appropriate.
4. Report changed files, commands actually run, pass/fail, limitations and next step. Never claim unrun tests passed.
5. Update actual AI log when a mistake is found. Commit only if user authorizes or explicitly asks for commits.

## Code quality
Strict TS, no blanket any or disabled lint rules; Zod at external boundaries; parameterized SQL; feature-first modules; central error handling; structured redacted logs; clean UI states; accessible components. Prefer small composable functions over unnecessary abstraction. Add comments explaining invariants rather than obvious code. Pin compatible versions and lockfile. Keep README run instructions synchronized.
