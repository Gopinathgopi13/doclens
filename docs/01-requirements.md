# DocLens — requirements and acceptance criteria

Source: ViralLens take-home brief (48 hours; TypeScript, Next.js, Tailwind CSS, Express). This is a proposed MVP, not a claim that any feature is implemented. Build from scratch; no ready-made chat-with-documents product/template.

## P0: release gates
| ID | Requirement | Acceptance criterion |
|---|---|---|
| R01 | Sign up, sign in, sign out | Two independent accounts can use the app; unauthenticated requests fail. |
| R02 | Private document library | Users upload, list, preview, replace and delete only their own documents. Guessed IDs never disclose another owner's content or metadata. |
| R03 | PDF processing | Multi-page text PDFs are processed asynchronously with page metadata and explicit status; representative tables preserve row/header associations where possible. Unsupported or unreadable pages are reported, not silently treated as fully indexed. |
| R04 | Grounded Q&A | Answer from selected ready documents; factual claims cite real source excerpts and pages; no evidence means abstain. |
| R05 | Replacement | Old version remains available with a clear status while replacement is processing; once activation commits, new requests cannot retrieve old content. Failed replacement retains old ready version. |
| R06 | Deletion | Remove PDF bytes, extracted text, vectors, jobs, and affected stored answers/citations; deleted content is unavailable to subsequent retrieval, preview or history. |
| R07 | Untrusted documents | Instructions inside uploaded documents are treated as data, never as system commands. No tools or external browsing in the answer model. |
| R08 | Usable workspace | Responsive, keyboard-accessible library and chat; meaningful empty, loading, error and retry states; source inspector. |
| R09 | Reproducibility | Fresh clone + configured environment + docker compose up --build starts the complete system; migrations run automatically. |
| R10 | Evidence | README, real commit history, AI instructions and real AI mistake/correction, short demo. |

## P1, only after P0 passes
Hybrid ranking improvements, conversation titles, batch upload, drag/drop, table regression fixtures, cancellation, modest rate-limit enhancements. Conversation history is optional only if deletion/replacement lifecycle cannot be made safe in time; otherwise ship it with invalidation.

## Explicit exclusions
OCR for scanned PDFs, other file formats, collaboration/sharing, agents/tools, billing, fine-tuning, enterprise SSO, elaborate analytics, Kubernetes. Communicate limitations in UI and README. PDFs with imperfect table reading must not be presented as reliably parsed. Initial limits: 20 MiB, 200 pages per PDF, 20 documents/account, 2 concurrent ingestion jobs/account, 2,000-character question; tune based on actual testing. No unsupported accuracy or privacy guarantees.
