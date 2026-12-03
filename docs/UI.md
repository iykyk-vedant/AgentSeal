# AgentSeal — UI specification

**Authority:** PRD.md defines behavior; this file defines visual and interaction contracts. Light-first professional engineering/security SaaS, not a marketing landing page. Design for developers and security reviewers who spend hours in the app. All mock values below are examples, never hardcode them as live data.

## 1. Required design workflow

### Frontend implementation baseline

The planned frontend uses Next.js, React, TypeScript, and Tailwind CSS. Use shadcn/ui primitives where appropriate, Lucide React as the only icon family, and Recharts only for actual, labeled measurements. Inter is preferred when a licensed local font asset is available; retain the system fallback and avoid runtime font downloads. These choices do not change the behavior or accessibility requirements below.
Before any frontend implementation, inspect the upstream UI UX Pro Max skill and initialize it in the project root using **`uipro init --ai codex`**. Reference: https://github.com/nextlevelbuilder/ui-ux-pro-max-skill . Verify the CLI source/version and generated skill files, inspect changes before executing third-party scripts, read generated SKILL.md and use its design-system, accessibility and UX recommendations. Do not silently skip if unavailable: record blocker and obtain owner decision. Skill suggestions do not override PRD or this token system. No unapproved network installation or execution of unknown scripts. Record skill version and decisions in milestone report. Repeat the skill review before each UI milestone; do not overwrite local changes by blindly reinitializing.

## 2. Art direction
Inspired by restrained enterprise developer tooling: clear, neutral, dense where data warrants, generous around decisions. White surfaces, off-white canvas, slate ink, restrained teal primary. Avoid saturated purple gradients, glowing borders, glassmorphism, large hero sections, decorative dashboards, emoji icons, oversized headings, excessive pills, cards inside cards, random shadows, stock illustrations, fake charts and generic AI sparkle icons. Real data and precise copy are the design. Use Lucide outline icons (1.75px stroke), not multiple icon families. One primary action per view, no custom cursor or gratuitous animation. Light color does not mean faint text.

## 3. Design tokens (CSS variables)
| Token | Hex | Purpose |
|---|---|---|
| --canvas | #F7F8FA | main app backdrop |
| --surface | #FFFFFF | cards, sidebar, dialogs |
| --surface-muted | #F1F4F6 | headers, read-only wells |
| --surface-hover | #F3F6F8 | hover |
| --border | #E2E7EC | standard divider |
| --border-strong | #CBD5DF | inputs and strong boundaries |
| --ink | #17212E | primary text |
| --muted | #475569 | secondary text |
| --subtle | #64748B | captions, placeholder |
| --primary | #126B64 | CTA, selected nav |
| --primary-hover | #0C5751 | hover CTA |
| --primary-soft | #E6F3F0 | selected background |
| --focus | #237DAD | 2px focus outline |
| --link | #185F96 | text links |
| --success | #176844 | text/icon |
| --success-bg | #EAF5EE | status tint |
| --warning | #875408 | text/icon |
| --warning-bg | #FFF4DA | status tint |
| --danger | #A62C32 | text/icon |
| --danger-bg | #FDEEEF | status tint |
| --info | #245D96 | text/icon |
| --info-bg | #EAF2FB | status tint |
| --code-bg | #F4F6F8 | code and output surface |
| --diff-add | #E9F5EC | added code row |
| --diff-remove | #FDEDEE | removed code row |

White on primary; primary text on primary-soft. Validate all actual foreground/background pairs WCAG 2.2 AA: 4.5:1 normal text, 3:1 large text and meaningful non-text boundaries; adjust tokens if tests fail, never rely on color alone. Disabled controls use muted gray background, explanatory text adjacent; no opacity on entire card. No dark terminal panel in light workspace. Syntax highlighting muted and readable; code additions use + and removals − with labels.

## 4. Typography, rhythm, sizing
Use Inter (self-hosted if available and license permits), fallback system-ui/-apple-system/Segoe UI; code IBM Plex Mono or ui-monospace. No font downloading at runtime required. Body 14px/21px, page title 26px/34px weight 600, section heading 18px/26px 600, card heading 15px/22px 600, table body 13px/20px, label 13px/18px 500, caption 12px/18px, KPI 28px/36px 600 tabular numerals. Code 12px/19px. Letter spacing default, headings -0.02em max. Avoid all caps except tiny log level metadata. Text aligns left; amounts right with tabular numerals, units explicit. Truncate only noncritical IDs with copy and accessible full value; wrap finding descriptions.

4px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. Main padding 32 desktop, 24 tablet, 16 mobile. Section vertical gap 24; page heading bottom 24; card gap 16; card padding 20 or 24, dense table no extra nested padding; label/input gap 6; form field gap 16; inline controls gap 8; icons/text gap 8. Card radius 10, input/button radius 6, dialog radius 12, badge radius 4; border 1px. Shadow none on normal cards; popover 0 4px 16px rgba(23,33,46,.10), dialog 0 12px 40px rgba(23,33,46,.14). Focus outline 2px with 2px offset. Button min height 36 desktop, 40 default primary, 44 touch; inputs 40, textarea min 120, icon button 36/44 mobile. Tables header 40, row 52, cell x16/y12; density compact optional 44. Checkbox 16 visual with 44 hit area. Status tag 24 high 6px horizontal padding; text 12. Transitions 120–180ms ease, reduced motion disables. Skeleton uses neutral static or subtle motion; no fake progress.

## 5. Responsive application shell
Desktop >=1280: fixed/sticky sidebar 232px, header 64px; main width remaining, max content 1440px centered, 32px padding. 1024–1279 sidebar 208, padding 24; workspace may stack inspector below. 768–1023 compact 64px icon rail with accessible labels or drawer; header 56; main padding 24. <768 drawer, 56px header, 16px main, single column, touch targets 44. At 320px no body horizontal scroll; tables scroll in labelled container or use prioritized row cards; code scroll confined to code panel. Header sticky only if does not obscure keyboard focus; no bottom fixed action covering content. At 1440px main usable width 1144px, 12-column grid gap16. At 1280 main ~1000; avoid fixed pixel card widths. Sidebar top logo 24px shield + AgentSeal 16px semibold, org switcher at 16px inset, separator, nav rows 40px height padding 12, icon18, selected teal tint and 2px left indicator, no icon-only ambiguity. Bottom settings and account. Header breadcrumb left, wallet balance right, notifications only if functional, avatar menu; on mobile collapse breadcrumb to page name and show balance compact. Network badge only on blockchain-related screens or global demo environment, never hide testnet status.

Routes: /overview, /projects, /projects/:id/workspace, /agents, /monitoring/:taskId, /audits, /audits/:id, /approvals, /evidence, /wallet, /settings; /admin/economics separate access. Sidebar groups Work (Overview, Projects, Coding Workspace, Agents), Security (Live Monitoring, Audit Center, Approvals, Evidence Vault), Organization (Wallet & Usage, Settings). Active route aria-current. Pending approvals count actual data. Breadcrumb supports navigation. No invented links. Deep link to audit/receipt/task.

## 6. Component contracts
| Component | Details and behavior |
|---|---|
| Button | primary teal fill, secondary white border, tertiary text, destructive red only destructive action; icon 16; busy spinner + stable label; disabled reason; no double submit |
| Input/select | label outside, hint/error below, border stronger on hover, focus ring; prompt textarea auto-size to max 240; max length counter only near limit; preserve draft on error |
| Status | small icon/dot + explicit label; running blue, approved green, review amber, blocked red, idle/offline gray; verified evidence distinct from approved task |
| Card | title, optional concise description, content; no gratuitous card nesting; 1px border |
| Table | sortable headers only implemented, keyboard accessible, right-aligned numbers, row link with explicit action; pagination 20 default, 50 optional; empty message and next action |
| Dialog | max 480 confirmation / 640 detail; focus trap, escape unless irreversible submission, title, description, cancel left and confirm right; disclose exact effect |
| Drawer | 440 desktop for evidence detail, full width mobile; URL state where practical; focus returns to trigger |
| Toast | lower right desktop, top mobile, noncritical success 4s, failures persist with retry; aria-live polite; inline errors remain source of truth |
| Tabs | underline selected teal, height 40, accessible roving tab index; no hiding required approval behind unexplained tab |
| Chart | actual data only, axes/units, accessible table alternative, muted teal series; no chart for single number; responsive 200–240 height |
| Copy | copy ID/command, announce Copied only after success; manual fallback |
| Code diff | unified default, split only wide desktop, line numbers, +/- marks, syntax highlights, expandable context, accessible text copy, no unsafe HTML |
| Log viewer | monospace light well, virtualized long stream, timestamp/source/level, filter, follow toggle, paused scroll, new-event count, no raw secrets; never autoscroll when user inspecting |

Every fetch: skeleton with matching geometry, empty with meaningful CTA, error with retry, access denied no data leak, offline/stale with last updated, partial results labeled. No skeleton forever. Confirmation required for irreversible discard, wallet top-up submission and policy changes. Do not claim success on request before receipt. Never show dummy balance or verdict while loading.

## 7. Screen specifications

### 7.1 Sign-in and onboarding
Centered 420px form on canvas; logo and concise statement; real auth method, errors, no fake social buttons. Organization setup wizard max 680: name → discover observer → connect project → deposit credits. Progress text Step n of 4, back/continue, save safe draft. Allow skipping funding to inspect dashboard but disable execution with reason. ENS input resolves live, shows name, network, registry/account verification and endpoint; unverified cannot hire as verified. Deposit network, asset, exact destination, amount, wallet transaction and pending/confirmed receipt; warn wrong chain. No seed phrase collection.

### 7.2 Overview
Heading `Overview`, subtitle `Monitor coding activity and review security findings.` right primary `New task` (opens workspace/project selection). 4 KPIs in one row (connected, running, awaiting review, available credits); mobile 2×2. Card 112–128 high, label12, value28, optional actual secondary trend. Next row 8/4 columns: agents table and review queue. Table agent+instance, project, current task, state, latest score, last seen; action View. Queue items severity, project/task, age and review link. Bottom recent audit history and wallet summary; chart only when enough real observations, otherwise empty. Never duplicate dozens of cards. Alert banner only actionable, e.g. recorder disconnected, with link.

### 7.3 Projects
Header New project, search and status filter. Table project name, source Local/GitHub (GitHub P1), approved snapshot short ID, current task, last sync, agent, status. Empty state `Connect your first project` with real CLI instructions and copy. Create flow selects local project, generates short-lived pairing code, explains selected files only, shows expiry and connection state; no secret in logs. Snapshot detail manifest, exclusions, hash, last local baseline, conflict status. Upload validation error paths sanitized. Delete/disconnect confirmation explains retention. Project page has Open workspace and history, no direct production repo writes.

### 7.4 Coding Workspace (primary product)
At >=1280 use main 2/3 and inspector 1/3, 16px gap; at 1440 main ~740 and inspector ~360. Header breadcrumb Projects / frontend / Workspace; project title 24, status, approved baseline, VM state and actual agent. Top horizontal project/agent selector and policy summary. Main panel `New task` with original prompt textarea min120, permitted scope summary, agent select, estimated maximum cost and reserve explanation. Run task right aligned. Disabled when prior pending review, low credits, VM offline or no snapshot; adjacent reason and corrective CTA. No direct shell prompt, no arbitrary terminal command input. Show current immutable prompt after submission; edits create new task only. Under prompt, execution panel min-height 280, actual streamed output with source tabs Agent output / Independent events / Changed files, timer from server, last updated, pause/cancel. No percent progress unless measured. At completion show summary and link to full audit. Inspector shows observer ENS identity, current budget/reservation, evidence health, task timeline (queued, running, frozen, auditing, review, approved, applied). Audit mini-panel score numeric, severity, coverage, count findings, mandatory checks status; no score until finalized. After approved, show `Pull approved changes` section with CLI command, copy, patch digest and expiry; applied status comes from CLI acknowledgment. No pretend browser writes to laptop. Next task locked until PRD condition; remediation action distinct. On mobile inspector after prompt and current task summary; review CTA near task state, no hidden critical blocker. 

### 7.5 Coding Agents and live monitoring
Agents list: type/logo only if actual supported, instance ID, assigned project, connection/runner state, current task, last heartbeat, last audit, action. Unsupported adapters labeled planned or absent, never selectable. Agent detail shows version, permitted scope, history and trend with denominator; no invented rank. Live monitoring top row status, elapsed, actual counts, recorder health; event table sequence/time/source/type/target/result; filters type/severity/source and search. Selecting event opens drawer with safe metadata, proof link and capture limitations. Separate executor claims from independent recorder. Critical event banner and authorized Pause action; acknowledge only after supervisor response. Reconnect stream from cursor; show gap explicitly.

### 7.6 Audit Center and detail
List filters project, agent, severity, approval, date; columns task, score, verdict, coverage, time, fee, review. Detail header task title and report version; status summary row: score 62/100, `Review required`, evidence coverage, test status, fee. No gauge necessary; 28px numeric and horizontal five category bars, labels and scores/maximum. Always explain rubric and hard override. Main two-column 8/4: findings and diff tabs left, approval readiness right. Finding row severity icon+label, concise title, path/line, explanation, evidence references, before/after snippet and required remediation; expand details. Mandatory checks show PASS/FAIL/UNKNOWN from trusted source and timestamp; separate reviewer acknowledgment checkboxes. Show original intent pinned above diff and independent test output. Evidence badge `Commitment verified` not `safe`. Review action disabled if mandatory fail/unknown/pending consensus; request remediation or reject. If hard violation despite high score, red banner. Audit billing card itemizes monitoring, audit, total, prior and remaining credits.

### 7.7 Approval Center
Queue table task, project, owner, severity, review readiness, age. Detail reuses audit report; right sticky panel desktop only, no overlap. Confirm dialog shows exact patch short hash, task, policy version, reviewer, warning that local application is separate. Approve only when role and all checks satisfied. On stale report show refresh and clear acknowledgments. Reject reason required, remediation scope explicit. No bulk approval for MVP. Approved receipt, copy CLI command, status `Ready to pull`; after apply `Applied`. If conflict, instructions to reconcile, do not force overwrite.

### 7.8 Evidence Vault
Search session/task/event ID, type, date, status. Table sequence, kind, observed time, commitment state, HCS topic/sequence, details. Drawer includes hash, signer key ID, Merkle proof, coverage, consensus timestamp and explorer link; raw sensitive fields restricted, explicit export permissions. Verify button runs verification and displays result with source; mismatch red, pending amber, incomplete distinct. Explain HCS proves committed record integrity, not truth/completeness. Never publish private code or raw prompts on chain.

### 7.9 Wallet & Usage
Header available balance in top bar clickable. Wallet page primary `Add funds`. Top summary 3 equal cards available, reserved, consumed (period stated); balance 32px, tabular; total deposits/refunds summary. Example $10 total, $1.55 used, $0 reserved, $8.45 available. Usage table time/task/agent, type, duration, charge, balance after settlement, receipt. Filter dates and agent; chart optional actual daily usage. Task breakdown 75 min $0.25 + audit $0.10 = $0.35; previous $8.80 → $8.45. Show outstanding reservation and release separately, not as charge. Top-up dialog select actual supported Hedera asset/network, amount, verified destination, wallet confirmation; pending does not credit. Low-balance notice and configured threshold, daily/monthly limits, no idle charge. Admin reserve not shown as customer money. Export CSV only if implemented and scoped.

### 7.10 Settings and operator economics
Settings tabs Profile, Organization, Members/Roles, Security policies, Spending limits, Retention. Policy version and effective time visible, confirm changes, no disabling mandatory baseline gate. Admin economics separate layout/role: earned revenue, customer liabilities, protected reserve, operating allocation, direct expenses, contribution, net profit only if overhead measured. Ledger rows network, asset, tx, purpose, amount, FX source, status. Native Hedera receipts and Uniswap swap/fee/provider receipts linked; bridge pending/failed/fallback marked. No keys, no cross-tenant details in customer UI. Manual privileged action requires confirmation and server validation.

## 8. Accessibility and QA
Semantic main/nav/header, single H1, label inputs, skip link, keyboard navigation and visible focus, dialogs restore focus, live regions for meaningful status not every log line, 44px touch targets, reduced motion, contrast check, text zoom 200%, no color-only semantics. Test at 1440×900, 1280×800, 1024×768, 768×1024, 390×844, 320×640; long repo names, empty/large data, long prompt, pending/error/offline/blocked states. Use Playwright for actual navigation, form validation, keyboard, audit gate, balance changes and screenshot review; axe accessibility scan plus manual check. Store screenshots in milestone evidence, inspect actual rendered pages, fix spacing/overflow/contrast before pass. No screenshots of private code. Use seeded fixtures for visual tests labeled as fixture, separate real integration tests. Before any fix add regression case and observe failure; rerun same test and full relevant suite (agent.md).

## 9. Copy guidelines and completion
Use short verbs: Run task, Review audit, Request remediation, Approve changes, Copy pull command, Add funds. Explain blockers in plain language with next action. Do not use hype, fake real-time badge, `AI-powered` everywhere, or claim 100% security. Dates show timezone; currency explicit; score /100 and rubric. A design review passes only when all real screens follow this system, all controls work, no console errors/overflow, and screenshots/manual checks are documented. Proposed tokens are design choices and may be refined by owner-approved UI.md change; skill cannot independently change product rules.
