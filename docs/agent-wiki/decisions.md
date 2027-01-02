# Decisions, 2026-12-25

- Deployment: frontend and backend both run as separate Vercel projects from `vercel-migration`; Render is retired. Environment variables are managed in Vercel project settings.
- Model provider: OpenCode Go subscription (`OPENCODE_API_KEY`, default base `https://opencode.ai/inference/go/v1`, model `deepseek-v4.1-flash`). `GROQ_API_KEY` remains a fallback when no OpenCode key is set. User is the only site user, so internal-use terms apply.
- Chat retries: frontend sends `client_request_id`; backend keeps a bounded 10-minute in-memory response cache keyed by `(user_id, request_id)` and replays successful replies on retry.
- Model input: last 6 chat turns are sent as bounded context; category hints are free text and resolved against the user's real categories; query periods include yesterday, last week, last month, this year. Unclear categories and unsupported requests get explicit replies listing what Purch can do.
- Transaction direction: `transactions.transaction_type` (`purchase|given|received|lent|borrowed`, default `purchase`). Inflows (`received`, `borrowed`) add to wallet balance and are excluded from spending analytics/budgets/queries. Migration: `docs/migrations/2026-12-25_transaction_type.sql`.

## 2026-12-28 — 001 mobile-first shell

- Spec-driven: Spec Kit initialized (`specify 1.5.1`, opencode integration). Constitution in `.specify/memory/constitution.md`; feature 001 in `specs/001-mobile-advisor-shell/`.
- Profile stored as one JSONB document in `user_profiles` (`GET/PUT /api/profile`); validates money fields, paydays, category/commitment lists. Migration also enables RLS on `user_profiles`, `wallets`, `wallet_ledger` (policies match JWT email or uid).
- Transaction edits/deletes now reconcile linked wallets through `wallet_backend.revise_transaction_wallet` and `void_transaction_wallet`. Manual `POST /api/transactions` is the same write path as chat (not retried client-side to avoid duplicates).
- Onboarding is a 5-step wizard (You, Money, Plan, Commitments, Rules); onboarding accounts are managed from Plan → `/wallets` instead of being created in the wizard.
- Next: 002 grounded advisor context; 003 markets + reminders. Markets tab is not shown yet.

## 2026-12-28 — 002 guided onboarding, personalization, premium Home

- Onboarding is discovery-first (You → Income → Spending → Dues & savings → Goals & risk → Review). No seeded owner values, no universal rules list. Estimates allowed.
- Profile gains: age, living_with, dependents, income_type, essential_spending, wants_spending, giving_spending, crypto_enabled, fi_age, risk_reaction. Backward compatible: old profiles without discovery fields fall back to category totals; crypto_enabled derived from cap when missing.
- Crypto is opt-in (default off, cap 0). Rules and coach note from `analyzeProfile()` are derived from the user's own numbers.
- Hard cap (UI + API): category limits ≤ monthly take-home; categories + debt/bill dues ≤ take-home. Giving commitments are excluded from dues (already counted in giving_spending).
- Onboarding runs full-screen without the dock; safe-area top padding applied to mobile pages.
- Home redesigned: brand mark + avatar, date line, serif greeting, dark hero card for left-to-spend, Needs/Wants/Giving row, personalised next-move note, hairline plan rows, recent activity.
- Backend FastAPI version bumped to "002" as a deploy marker (checked via /openapi.json).

## 2026-12-28 — 004 Hairline UI components

- Added `components/hairline/` (spending-ring, balance-meter, streak-chain + number-roll, text-morph, ui-interaction-motion) from Hairline registry JSON (MIT). No new npm deps.
- shadcn tokens (`--background`, `--foreground`, `--muted`, `--border`, `--ring`, `--chart-1..5`) + `@theme inline` added to globals.css.
- Home now includes: SpendingRing (categories vs budget, drill into top items loaded per open from transactions API), BalanceMeter (take-home vs spent + dues), StreakChain (daily check-in, stored in `profile.checkins`).
- Profile accepts `checkins` (validated, sorted, max 400). FastAPI version marker 004.

## 2026-12-28 — 005 Composer, what-if split, account cards, chat + wallets redesign

- Chat rewritten: Inter thread, suggestion chips, wallet-pick chips, tone selector, clear, and Hairline `Textarea` composer (grows to 6 rows, Cmd/Ctrl+Enter submits) with send action. Chat writes clear the client read cache so Home/Log reflect them.
- Plan gains "What-if salary split": Hairline `RatioBalancer` with Needs/Wants/Savings/Giving; drag to explore ratios, peso amounts from take-home; not persisted.
- Accounts (`/wallets`) redesigned: net worth strip, grouped hairline lists, add/edit/archive/restore/delete sheet, and original `WalletCardStack` fan-out cards (inspired by prav.in Wallet Stack; no paid code/licence used).
- Home: SpendingRing now shows legend + category label for single-category months; profile icon is a UserRound glyph; StreakChain colors are purple (#5b4bc4 → #a78bfa).
- Log: each row shows date + time; header shows "Last updated <time>".

## 2026-12-28 — 006 Chat branches, wallet actions, AI ask limits

- Chat page is now one container (thread + wallet picker + Hairline `Textarea` composer): removed the "Try ..." footer hint; loading uses Hairline `Skeleton` via `PageSkeleton`. Thread persists per tab in `sessionStorage` (`purch:chat:v3`) as turns with branches.
- Edit-and-resend uses Hairline `MessageEdit`: editing a sent message adds a branch (`1 / 2` pager), keeps earlier versions/answers, drops later turns. Wallet-pick answers + pending state live on each branch's answer, so stepping branches restores them. Resends/branches clear the client read cache.
- Tone selector now uses backend-valid tones (nonchalant/bestie/sarcastic/coach/rich tita/kapampangan); the old "neutral" value failed validation.
- Backend chat gains wallet management (`wallet_actions.py` local parser + `wallet_llm.extract_wallet_action` fallback): create wallet, rename, set balance, empty wallet, add/take an amount, transfer between wallets (atomic `wallet_backend.transfer` with `transfer_out`/`transfer_in` ledger rows). Success replies include new balances; success invalidates the analytics cache. "send X to <person>" without a source still falls through to the normal transaction flow.
- Fallback replies improved (static messages + `generate_fallback_reply` prompt) to describe logging, debts, budgets, spending questions, and wallet management, and what Purch can't do yet.
- AI ask limits: `rate_limit.py` sliding windows, 50 asks per 5h and 200 per rolling 24h per user, in-memory (resets on restart). `POST /api/chat` consumes one ask after validation (cached client retries and wallet-pick calls don't count); 429 detail says when the next ask opens. `GET /api/chat/usage` returns the snapshot; `ChatResponse.usage` rides along on replies.
- Chat page shows Hairline `UsageMeter`: two compact rings in the composer footer (5h, Today) and full bar meter(s) above the composer when ≤20% left or out. Meter reset label includes time. Frontend no longer retries 4xx (400/401/403/409/422/429).
- Home: StreakChain moved above the "Left to spend" hero; first logged transaction of the day auto-adds today's check-in, manual "Check in today" still works. Profile icon shows the user's initial or Google avatar (from Supabase `user_metadata.avatar_url`/`picture`). Dock: Home · Wallets · + · Chat · Log (Plan lives behind profile); Wallets active state on `/wallets`. Log/Plan/Wallets loading use `PageSkeleton`. `--surface` token added so Hairline `bg-surface` renders.
- FastAPI version marker 005 (needs Render redeploy).

## 2026-12-28 — 007 Tone picker removed, wallet cards vertical slider

- Chat header tone `<select>` removed (backend tone API and saved preference untouched; replies keep using the user's saved/default tone).
- `WalletCardStack` is now a vertical scroll-snap deck instead of a fan-out: the front card sits centered full-size with all labels visible, neighbours peek above/below (dimmed, scaled); swipe, wheel/trackpad, clicking a peeking card, or ↑/↓/Home/End brings another card to the front through `onSelect`. Single account renders flat (no peeks). `.wallet-slider` / `.wallet-snap` styles in globals.css.

## 2026-12-28 — 008 Multi-request wallet handling, caveman replies, launch entrance

- Wallet management now runs through the agent as a `wallet_action` action type (no longer a single-parse pre-branch in chat.py): decompose splits a message into ordered actions, `wallet_action_node` splits each segment into clauses (`wallet_actions.split_clauses`: "then", sentence periods, comma+space, "and <command verb>"; decimals and thousand separators stay intact) and runs `run_wallet_command` per clause.
- Wallet "focus" carries across clauses (and across actions in one `run_agent` call): follow-ups like "make the value 39.36 pesos", "set it to 250", "empty it" land on the wallet touched before. LLM fallback (`wallet_llm.extract_wallet_action(message, wallets, focus_hint)`) gets the focus wallet. A failed clause (e.g. overdraft) reports and later clauses still run.
- Fixed greedy/wrong wallet matches: hints with clause words are rejected; `match_wallet` / `detect_wallet_in_text` now use whole-word matching so "gcash" never matches a "Cash" wallet.
- `/choose-wallet` reply now restates the logged transaction ("Logged: breakfast — ₱99.00 (Food)") plus the wallet balance; pending_wallet carries `category`.
- AI assistant voice is terse caveman style (`CAVEMAN_STYLE` in llm/tone.py): short sentences, no filler/emoji, numbers/names exact. Tone picker stays removed; stored tone no longer changes reply style. Deterministic replies (wallet actions, debts, budget warnings, movement notes, static fallbacks) rewritten terse and emoji-free.
- Launch entrance: Hairline `LightWriting` (MIT, copied to components/hairline: light-writing.tsx + -path + -gl + -glyphs) mounted in root layout via `LaunchScreen`: writes "purch" in Purch purple (#5b4bc4 → #7c6edc → #a78bfa) on white, holds 700ms, fades out; once per browser-tab session (sessionStorage `purch:launch-seen:v1`), 4.5s safety-net dismiss.
- Tests: `test_chat_multi_actions.py` (HTTP chat seam with stubbed LLM + real graph + SQLite wallets: multi-step, unsplit segment, transfer+empty, failed clause, pronoun follow-up, log+wallet, choose-wallet summary, clause splitter), `test_assistant_voice.py` (caveman prompts + no emoji), word-boundary wallet matching test. 57 passed, 25 skipped.
- FastAPI version marker 006 (needs Render redeploy; frontend auto-deploys).

## 2026-12-28 — 009 Wallet cards: overlapping deck with slide up/down

- `WalletCardStack` reverted from the separated scroll-snap list to an overlapping deck: front card full-size at top, cards behind peek ~15px below each other (scale + brightness), max 3 visible.
- Sliding the front card up or down (pointer/touch drag on the card, mouse wheel/trackpad with 420ms throttle, ↑/↓/Home/End) commits past 54px or 0.45px/ms: the card slides to the back of the deck and the next/previous card rises to the front through `onSelect`. Short drags snap back. Pointer cancel just snaps back. `.wallet-deck` / `.wallet-deck-card` / `.wallet-deck-front` CSS in globals.css (replaces .wallet-slider/.wallet-snap).

## 2026-12-28 — 010 Wallet card colors

- Wallets page add/edit sheet has a Card color picker: 10-swatch palette (WALLET_PALETTE in WalletCardStack.tsx) plus a native custom color input. Saved to wallets.color through the existing create/update API; the selected swatch shows a check.
- Card stack uses the saved wallet color when present, else palette color by list index; text ink switches to dark on light custom colors (inkFor luminance check). Chat-created wallets keep color "" and use the index palette.
- Backend wallets router validates color: '' allowed, 3/6-digit hex only (422 otherwise), short hex expanded and lowercased. Tests in test_wallet_color.py. 60 passed, 25 skipped. FastAPI version marker 007.

## 2026-12-28 — 011 Pouch mascot for the AI Assistant

- New `frontend/components/PouchMascot.tsx`: original purple drawstring money-pouch character (inline SVG + CSS keyframes/transitions in globals.css, no new deps). Six moods: idle (breathe, blink, tassel sway), curious (head tilt, one brow up, small "o"), thinking (squash pulse, eyes up, bouncing thought dots), happy (bounce, arc eyes, open smile, blush, peso coin pops out), alert (shake, wide eyes, angled brows, wavy mouth, sweat drop), oops (slump, half-lidded eyes, droopy brows, frown). Reduced-motion: static poses.
- Chat page: big mascot in empty state; small live mascot in header once chatting (thinking while busy, curious while typing/awaiting wallet, alert at ask limit, oops on error, else idle); each assistant answer gets a 30px mascot in that answer's mood; "Thinking…" bubble shows the thinking mascot.
- Backend ChatResponse gains `mood` (idle/curious/happy/alert/oops): set by agent nodes (logged expense happy; budget >= 80% / over → alert; query unclear → oops; edit/budget/wallet success → happy; wallet failures alert/oops; missing amount/confirm prompts curious; fallback curious; wallet actions mixed outcomes: alert > oops > happy > curious), debt replies, conversion, edit confirm, pending wallet/edit/conversion → curious, awaiting wallet → curious, fatal errors → oops, choose_wallet → happy. Graph merges `mood` from segments. Old saved answers fall back to text-based deriveMood on the client.
- Tests: mood assertions in test_chat_multi_actions.py (63 passed, 25 skipped). FastAPI version marker 008.

## 2026-12-28 — 012 SVG app icon + launch-time preload

- App icon (SVG route, user chose SVG over ip-as-logo raster which needs an image model): Concept A "Pouch & Coin" — purple drawstring pouch with gold peso coin on deep-violet glow. `components/PurchIcon.tsx` (rounded variant for UI), `public/icon.svg` (full-bleed square), layout metadata icons point to /icon.svg; default app/favicon.ico removed.
- Brand marks updated from the old white "P" circle to the Purch icon: app top nav, landing navbar + footer lockup, Brand `mark` prop, login/register headers. Mascot stays the in-app purple pouch (6 moods).
- Preload during the "purch" LightWriting splash (`lib/preload.ts`, called from LaunchScreen): router.prefetch for /home /chat /wallets /log /plan, and when signed in warms the client read cache (profile, analytics 0/0, wallets active+all, transactions limit 200). Runs once per tab (routes) / per page load (data).
- `cachedJson` in lib/api.ts now shares in-flight promises for the same cache key (preload + mounted page don't double-fetch) and skips caching results started before an invalidation (epoch guard). invalidateRead/invalidateClientCache bump the epoch and drop matching in-flight entries.
- Verified sample board via html_preview (no console errors). Backend unchanged this round; v008 (mascot moods + wallet color validation) still needs Render Manual Deploy.

## 2026-12-28 — 013 Reverted icon swap, pouch website app icon, launch preload, cold-start wake overlay

- Reverted the in-app brand-mark swap from 2c822f4 (PurchIcon removed; top nav, landing navbar/footer, login/register and Brand mark back to the previous white "P" circles). Preload kept.
- Website app icon uses the current pouch mascot (happy face + gold peso coin on deep violet): public/icon.svg, rasterized to icon-192.png / icon-512.png / apple-icon.png via sharp; layout metadata icons point to svg + png + apple; default app/favicon.ico already removed. app/manifest.ts added (name Purch, standalone, theme #7c6edc, start /) so Add to Home Screen / Install app uses the icon.
- LaunchScreen now plays on every full page load (sessionStorage gate removed; root layout only mounts once per SPA session so in-app navigation doesn't replay it), so preloadApp runs each launch: router.prefetch /home /chat /wallets /log /plan + warms profile, analytics(0,0), wallets(true/false), transactions(limit 200) with in-flight dedupe.
- Cold-start handling: lib/api.ts tracks network activity (subscribeNet/getNetActivity; begin/end around authedFetch and whole retryFetch loop). retryFetch GETs now attempt up to 9 times with 0.8s→10s backoff (~52s) on network errors / 408 / 5xx, riding out Render 502 bursts; 4xx still fail fast.
- components/ServerWakeOverlay.tsx mounted in root layout: hidden until any API request has been pending 4.2s; then spinner ring around the thinking pouch + stages: 0–9s "Fetching data…", 9–26s "Waking up the server…" (copy explains the free server sleeps and first load can take up to a minute), 26s+ "Personalizing your experience…" (loading profile, wallets, budgets, recent spending), step dots + elapsed seconds, fades out when requests finish. Reduced motion supported.
- Sample board verified via html_preview (0 console errors). Frontend only; backend live still 006 until v008 is manually deployed.

## 2026-12-28 — 014 Use uploaded pouch artwork as mascot + website app icon

- Website app icon now comes from the user's uploaded pouch illustration: cropped the tile interior (170,170 684x684) and generated public/icon-512.png, icon-192.png, apple-icon.png (180) and mascot.webp (384, 8.9KB). Removed public/icon.svg; layout icons metadata and manifest now reference only PNGs (manifest background #faf6f1, 192/512 icons).
- PouchMascot.tsx rewritten (same API: mood, size, className, label) to render mascot.webp inside a cream rounded tile instead of the hand-drawn SVG. Moods are now expressed by motion in CSS: idle bob, curious tilt, thinking wobble, happy bounce, alert shake, oops droop + desaturate. Old SVG face CSS removed. Chat (empty state, header face, per-answer avatar, thinking bubble) and cold-start wake overlay pick up the new art automatically.
- In-app brand marks stay the reverted old "P" circles. No backend changes (live 008).
- Preview board (purch-pouch-assets-sample.html) verified with html_preview, 0 console errors; the bottom "Stages:" note was removed from the board.

## 2026-12-28 — 015 Expressive mascot, peeking icon, cold-start-only wake panel, advisor + chat history

- Mascot expressions: `public/mascot-base.webp` is the uploaded pouch artwork with its face inpainted out (row-interpolated fill). `PouchMascot.tsx` now renders that base + an SVG expression layer over the face (idle eyes/smile, curious look + one brow + "o", thinking up-look + brows + thought dots, happy arc eyes + open smile + tongue, alert wide eyes + angled brows + wavy mouth + sweat drop, oops drooped eyes + sad brows + frown), with matching CSS motion per mood (bob, tilt, wobble, bounce, shake, droop) and blinking. Same component API; old `public/mascot.webp` no longer used.
- Website app icon: pouch peeking from bottom-right at a -22° slant, half body with belly coin, on pure white (#ffffff). Built by chroma-keying the cream tile off the mascot, rotating, trimming and compositing; regenerated icon-512.png / icon-192.png / apple-icon.png. Manifest background_color #ffffff.
- Cold-start wake overlay now only while waiting for the Render instance: api.ts NetActivity gains `awake` (false until any HTTP response during this page load; resets after 10 min idle); ServerWakeOverlay is eligible only when requests are pending and `!awake`. Chat waits, page switches and dashboard refreshes never trigger it once the server has answered. Copy stages unchanged; stage timing uses the request start captured when shown.
- Auto check-in: `lib/checkin.ts` (autoCheckInToday) appends today to profile.checkins when missing. Called after Log refresh whenever today's transaction exists (create/edit), and from chat putAnswer when the answer starts with "Logged" (transaction logged / wallet chosen). Home's existing effect kept; deduped per page and invalidates read cache via profile save.
- Advisor: decompose gains an `advice` action ("should I buy X?", "can I afford...", "is it worth it?", "how do I save more?") that never logs a phantom transaction. `services/advisor_context.py` builds a live snapshot (profile income/EF/limits/bills/check-ins, wallets, category budgets vs month spend, month total, recent 8 transactions) and `llm/tone.py generate_fallback_reply` now answers as a terse caveman advisor: grounds every number in the snapshot, uses chat history for remembered facts, lists short Pros/Cons when they fit, gives a Buy/Wait/Skip verdict, asks one follow-up when price/need is missing, refuses licensed investing/tax/legal advice. Both `advice` and `chat` route to fallback_reply_node. Tests: 66 passed, 25 skipped. FastAPI version 009.
- Chat memory + history sidebar: chat page now keeps multiple chats per user in localStorage (`purch:chats:v1:<userId>`: title, pinned, updatedAt, turns; migrates the old single-thread key), sends up to 16 history messages (700 chars each) for context. Hamburger button in the chat header toggles a slide-over sidebar (same button closes it; backdrop also closes) containing Hairline `ChatHistory` (components/hairline/chat-history.tsx, MIT) with search, grouping by day, pin, inline rename, delete with Undo; new chat button; auto titles from the first message after the first answer (shimmer "New chat" until then). Added ui-shimmer/ui-fade-in keyframes to globals.css.
- Chat layout: replaced the invalid arbitrary height class (calc without spaces) with `.chat-shell` CSS so the chat card fills the viewport above the dock — removes the big empty gap under the composer.
- Sample board (purch-icon-expressions-sample.html) verified with html_preview, 0 console errors; rendered inline via html_render.

## 2026-12-29 — 016 Mascot cleanup, cross-device chat history, persistent per-account ask limits

- Mascot: public/mascot-base.webp regenerated with transparent background (cream tile + ground shadow keyed out) and arms + feet removed via a geometric silhouette mask (smooth bezier arm gaps, rounded bottom ellipse covering the feet). .pouch-mascot CSS drops the cream tile/radius/shadow so the pouch floats on whatever background (white page, grey chat, wake card); subtle drop-shadow only. Face expression overlay unchanged.
- Cross-device chat history: docs/migrations/2026-12-29_chat_threads_and_asks.sql adds chat_threads (id text pk, user_id, title, pinned, generating, turns jsonb, timestamps, RLS owner policy) and chat_asks (id bigserial, user_id, asked_at, RLS). New services/chat_store.py (valid_id, list_threads, get_thread, upsert_thread with owner check on conflict, delete_thread, asks_snapshot/asks_consume) and routers/chats.py: GET /api/chats (metadata list), GET /api/chats/{id} (full turns), PUT /api/chats/{id} (title/pinned/generating/turns, 80 turns max, 400KB cap, 409 if another account owns the id), DELETE. Returns 503 with migration hint until tables exist.
- Frontend: api.chats client; chat page merges server threads on load (newer remote marks needsLoad and fetches full turns when opened; local chats without syncedAt / newer than server are pushed), debounced PUT of dirty chats (650ms), DELETE on delete/clear, loading state while fetching a remote thread. localStorage stays as the offline cache/migration source.
- Per-account ask limits: rate_limit.snapshot/consume now delegate to chat_asks in Postgres when available (persistent across restarts/devices, keyed by the authenticated account id from JWT), falling back to the existing in-memory sliding windows when the table is missing or on SQLite. Windows unchanged: 50 per rolling 5h, 200 per rolling 24h.
- Tests: tests/test_chat_threads.py (persistent ledger delegation + fallback, chats router validation/scoping/503). 70 passed, 25 skipped. FastAPI version 010.

## 2026-12-29 — 017 Fix advisor runtime errors, OpenCode LLM routing, health diagnostics

- Root causes from Render logs: (1) Postgres-patched query_transactions returns {transactions,total,count} while advisor_context expected a list → 'str' has no attribute 'get' aborted the spending snapshot; fixed to handle both shapes and capped snapshot to 2200 chars (fits groq_helper system limit). (2) Render has no OPENCODE_API_KEY, so groq_client fell back to Groq where the default conversation model qwen/qwen3.6-27b was retired (404) → every advisor/greeting reply raised and hit the static "Didn't catch that" fallback.
- groq_client: Groq fallback models fixed (thinking openai/gpt-oss-120b, conversation llama-3.3-70b-versatile); provider_name() helper; OpenCode Go stays primary whenever OPENCODE_API_KEY is set (base https://opencode.ai/inference/go/v1, model deepseek-v4.1-flash). groq_helper fallback map drops dead qwen; deepseek stays single-model on OpenCode endpoint.
- /health now reports llm provider + model so env setup can be verified. Fallback exception copy is honest ("Couldn't reach the advisor just now…"). FastAPI version 011.
- Frontend: retryFetch treats storage-not-ready 503s (chat tables missing) as non-retryable; chat page disables cloud chat sync for the rest of the page load after first failure (stops PUT/GET 503 spam seen in Render logs).
- ACTION REQUIRED: add OPENCODE_API_KEY (from opencode.ai/console) to Render purch-api Environment, and run docs/migrations/2026-12-29_chat_threads_and_asks.sql in Supabase SQL editor. Tests: 70 passed, 25 skipped; frontend build passes.

## 2026-12-29 — 018 Faster AI replies (fewer sequential LLM calls)

- New agent/fast_path.py: local single-intent router runs before decompose_message in graph.run_agent. Greetings/small talk → chat; advice questions (should I / can I afford / worth it / what do you think / how do I save / ok ba / sulit ba) → advice; simple parking-lot purchases ("coffee 150 gcash", "log breakfast 99", "fries 100 php") → log_transaction; set/remove/delete budget → budget actions; query openers (how much / what did I spend / show / list ...) → query_transactions; wallet commands the local wallet_actions parser already understands → wallet_action (zero LLM calls). Anything multi-clause (and/then/;/newline) or ambiguous returns None → normal LLM decomposer. Cuts common chat from 2 sequential LLM calls to 1 (and simple wallet ops to 0).
- Removed the extra tone-comment LLM call after logging transactions (nodes._finalize_transaction and chat.py currency-conversion path): terse confirmation only. Saves a full call whenever a stored tone was set.
- advisor_context budgets now use the Postgres one-query get_all_budgets_and_spending helper when present (falls back to per-category lookups), instead of 2 queries per category; query_transactions dict/list shapes handled.
- LLM client: OpenAI/Groq SDK timeout 45s, max_retries=0 (wrapper owns bounded retries); llm/context now keeps last 10 history messages at 260 chars each.
- /api/chat logs "chat handled in X.XXs (mood=…, error=…)" (no user content) for latency checks in Render logs.
- Optional speed knob: set LLM_MODEL=deepseek-v4.1-flash-fast in Render env (listed among OpenCode Go models) to use the fast variant; default stays deepseek-v4.1-flash.
- Tests: tests/test_fast_path.py (routing matrix, wallet fast path, graph skips decompose). 74 passed, 25 skipped. FastAPI version 012.

## 2026-12-29 — 019 Log grouped by day; fast model active

- Log page groups transactions by local day (newest day first, newest entry first per day) with headers: Today / Yesterday / weekday + date (year added when different), plus each day's total and entry count. Rows inside a day show time only (e.g. 9:05 PM).
- Verified live backend /health: version 012, llm=opencode, model=deepseek-v4.1-flash-fast (LLM_MODEL set in Render).

## 2026-12-29 — 020 Dynamic advisor + web lookup, Home net-worth/left-to-spend slideshow, launch UI pass

- Advisor prompt rewritten (llm/tone.py generate_fallback_reply): dynamic, honest, not a people-pleaser; checks snapshot + USER'S OWN MONEY RULES; flags bad ideas; Pros/Cons when useful; 2-3 options + "Suggestion:"; asks one follow-up when price/need/data missing; can say "cannot answer properly and why"; mentions web check when WEB RESULTS exist; no emoji/markdown; under ~110 words. Conversation memory is sent; when req.history is empty chat.py falls back to chat_store.latest_thread_messages(user_id, 8) so a fresh device still has recent context.
- New services/web_lookup.py (dependency-free): Bing News RSS first, Google News RSS fallback; currency questions prepend exact live FX from open.er-api.com. DDG HTML (bot challenge) and Bing general web RSS (junk results for bots) were tested and rejected. needs_web gets time-sensitive/price/rate questions, excludes personal budget questions. nodes.fallback_reply_node injects WEB RESULTS or an explicit "could not check online, don't guess" note.
- Fast path refinements: _QUERY_RE now only matches personal spending queries, so general money questions ("what is inflation?", "how much is an iPhone 17?") go straight to the advisor in 1 LLM call instead of decomposer+advisor; "can you transfer ...?" strips the polite wrapper and executes as wallet_action.
- Money rules now applied: advisor snapshot mirrors every rule from analyzeProfile() in Plan (pay yourself first, debt rule, emergency fund, high-risk cap/long-term/no-investments, savings-rate rule, risk-reaction rule) plus MONTHLY PLAN spending+dues/surplus line; snapshot cap 3600 chars. Plan's "Your rules" are no longer just display text.
- chat_store: ensure_schema() auto-creates chat_threads + chat_asks + indexes + RLS policies, now each statement in its own transaction so one failing policy cannot roll back the CREATE TABLEs. available() bootstraps then retries. The persistent asks ledger (50/5h, 200/24h per account) fixes the request counter resetting on app close / restart once tables exist.
- Home: dark hero is now a horizontal slideshow (CSS scroll-snap, hidden scrollbar, swipe left/right, dots + prev/next buttons, index label). Slide 1 (default on first load) = Net worth from active wallets: net worth, assets − debts, split bar, Cash & savings / Owed to you / Debts. Slide 2 = Left to spend exactly as before. Home now fetches wallets together with profile/analytics.
- Landing (app/page.tsx) rewritten: removed the gradient browser/dashboard mockup and stale persona/phone copy; live features only (chat-first logging, wallets & transfers, category budgets with 80% warnings, honest Personal Assistant with memory + web check, money rules + streak, cross-device sync); no model names or secrets; dead /about /contact /guides /faq links removed; legal + register links; metadata description updated.
- Wallets: tapping the front card opens its editor; drags suppress the trailing click so sliding never opens the sheet; removed the "Selected: …" row and its hint; custom color is now a circular swatch (pipette icon, check when custom selected) that opens the native color picker. Hint text on the card says "Tap to edit · slide to switch".
- Log: each transaction row gets a wallet-coloured accent bar and dot using the same card colors as Accounts (neutral when the wallet was deleted/unknown). Chat page heading is now "Personal Assistant".
- Plan: Monthly categories show this month's spent vs limit horizontal progress bar (purple, amber ≥80%, red ≥100%), amount left/over, and editable limit; Home shows a category-limit alert banner at ≥80% linking to Plan. Chat logging already warns at ≥80% / over budget.
- Register + legal: required checkbox agreeing to Terms & Conditions and consenting to Privacy Policy (email and Google sign-up; signup metadata stores terms version/time; Google flow keeps a local acceptance record). New /legal/terms page with Terms & Conditions + Privacy Policy drafted around RA 10173, its IRR, NPC issuances, RA 8792, RA 10175: AI/no-financial-advice disclaimers, acceptable use, liability, processors (Supabase, Vercel, Render, OpenCode Go, Groq, DuckDuckGo), cross-border transfers, data subject rights, DPO + NPC complaint details. Draft still needs Philippine counsel review before scaling.
- Streak card polish: gradient wash + soft glows, flame badge, tier pill (Started/Week strong/Heating up/On fire/Century), Best pill, hides zero freezes, "Chain kept — see you tomorrow" done copy.
- Tests: backend 85 passed, 25 skipped (new tests/test_advisor_dynamic.py, extra fast-path and ensure_schema cases); frontend npm run build passes. FastAPI version 013. Render needs Manual Deploy to activate 013; web lookup and schema bootstrap then verifiable live.

## 2026-12-29 — 021 Log any transaction type + split income across wallets + transfers

- Log + Add is no longer expense-only. Type chips: Expense, Income, Transfer, Borrowed, Lent, Given. Type-aware fields:
  - Expense / Lent / Given: own categories with Need/Want/Giving kind, "Paid from" wallet (optional) subtracts.
  - Income (received) / Borrowed: income/loan category presets, "Deposit to" primary wallet adds, optional "Split to other wallets": rows of wallet + amount. Primary gets the remainder after splits; with no primary the splits must cover the full total. Each allocation gets its own transaction row ("received"/"borrowed") and wallet ledger update, so every wallet is updated and each split appears as its own record (edit/delete adjusts only that wallet).
  - Transfer: From and To wallet selects; creates one Log entry (type transfer, category Transfer, item "Transfer to {to}" or note) and atomically moves the balance with two wallet_ledger rows linked to that transaction id. Editing the amount revises both wallets; deleting reverses both. Front-end validates same-account and balance; backend is authoritative.
- Backend: VALID_TRANSACTION_TYPES adds "transfer". Spend filters (db_backend 3 places, db/models 2, analytics 2) now exclude 'received', 'borrowed', AND 'transfer'; analytics recent query also uses the spend filter so transfers/income never show as spending. TransactionRow returns transaction_type. TransactionCreate accepts transaction_type, to_wallet_id, splits; POST /api/transactions returns transaction_ids/allocations. wallet_backend.transfer takes optional transaction_id for ledger linkage.
- Fixed latent bug: pg_insert_transaction accepted wallet but never wrote the transactions.wallet column. Added supports_wallet_column() and now inserts wallet when present (so manual Log rows show what account was used). Covered by a SQLite test.
- Frontend API types extended (TransactionRow.transaction_type; transactions.create body + response). Log day headers now show "out", "in" (transfers excluded) and entry count; rows show type prefix (Income/Borrowed/Given/Lent), signed amounts (income + green, outflow −, transfer purple), wallet colour accent incl. transfer source account. Edit sheet shows a type pill and type-aware labels; split income records each edit individually. Delete copy is transaction-generic.
- Tests: new tests/test_manual_transactions.py (7 cases: expense/income/borrowed/lent/given wallet effects, primary+split allocation math, full-split no-primary rule, over/duplicate/non-income split rejection, transfer both-wallet move + ledger linkage, transfer validation/cleanup, pg insert wallet/type persistence). Backend 92 passed, 25 skipped; frontend npm run build passes. FastAPI version 013 (not yet deployed to Render).

## 2026-12-29 — 022 Dock plus works on Log, instant Add sheet, edit transaction accounts, DB schema self-check

- Mobile dock middle + is now a button (DockAddButton) instead of a Link. On any other page it router.push("/log?add=1"); when already on /log it dispatches window event "purch:add-entry" and the Log page opens the Add sheet immediately (previously the same-path query navigation did nothing).
- Log page no longer blocks the Add sheet on transactions + wallets refresh. It loads the profile, opens the Add sheet immediately if ?add=1 (and clears the query param), then refreshes entries/wallets in the background. Removes the ~2s wait when tapping + from another screen.
- Editing transactions can now change accounts:
  - Edit sheet prefills current account(s); single-wallet entries (expense/income/borrowed/lent/given) get an Account selector including "No account"; transfers get From + To selectors. Archived current account stays selectable on edit.
  - API PUT /api/transactions/{id} accepts wallet_id (positive = move, 0 = unlink, null/omitted = unchanged) and to_wallet_id for transfer destinations.
  - wallet_backend.relink_transaction_wallet reverses the entry's old ledger rows and applies the new account effect atomically (new amount). wallet_backend.relink_transfer_wallets reverses both old transfer rows, checks the new source balance after reversal, and writes new transfer_out/transfer_in rows linked to the same transaction id. Both roll back on failure.
  - Amount + account changes combine correctly: amount revise runs first, then relink uses the new amount. Editing a transfer to an account without enough funds returns 400 and restores the revised amount. Non-transfer unlinking returns the balance to the old wallet. pg_update_transaction and the SQLite update_transaction accept the wallet field.
- Database: db_backend.ensure_transaction_schema() runs at Postgres startup (lifespan) and idempotently runs ALTER TABLE ... ADD COLUMN IF NOT EXISTS for transactions.transaction_type and transactions.wallet (same as docs/migrations/2026-12-25_transaction_type.sql), then clears column caches. Failures log and never block boot. chat_threads/chat_asks keep their first-use ensure_schema bootstrap.
- Tests: 6 new cases (non-transfer wallet move/unlink, missing target wallet, transfer wallet+amount change, insufficient-funds revert, SQLite ledger relink helpers, startup schema alters). Backend 99 passed, 25 skipped; frontend npm run build passes. FastAPI version 014.

## 2026-12-29 — 023 PWA install, offline manual Log, service worker, Web Push notifications

- Service worker (frontend/public/sw.js): install precaches /offline, /home, /log, /wallets, /plan (HTML + hashed JS/CSS chunks found in each page) + icons/manifest; best-effort RSC prefetch into a separate cache for offline client-side navigation. Pages are network-first with cached fallback; /_next/static and images cache-first; RSC network-first with pathname-keyed cache; API requests are never cached. Inline self-contained offline fallback HTML. Push + notificationclick handlers. Cache version purch-v1 (bump VERSION when changing SW behavior).
- PWA metadata: app/layout.tsx adds manifest link + appleWebApp {capable, title Purch, statusBarStyle default} + formatDetection; app/manifest.ts adds id, scope "/", start_url "/home", orientation portrait, lang en-PH, categories, maskable icon. app/offline/page.tsx fallback route. components/PwaBoot.tsx registers /sw.js in production, handles waiting worker, exposes beforeinstallprompt via window event, and warms /home /log /wallets /plan prefetch after SW ready so offline navigation has cached RSC.
- Install help: /install page (components/InstallHelp.tsx) with device-specific steps (iPhone/iPad Safari Share > Add to Home Screen; Android Chrome Install app; desktop), one-tap install when beforeinstallprompt is available, installed/standalone state, offline note, install-first-then-login guidance, and PushNotificationsCard. Links added in landing footer, Plan Account section, and PageShell profile menu.
- Offline use: components/OfflineSync.tsx (rendered in PageShell) replays queued offline Log creates whenever online; lib/offline.ts stores per-user snapshot (profile, transactions, wallets) + queue in localStorage. Log opens from snapshot offline; new entries (all types, including split income and transfers) are queued with a temp negative id and amber "Pending sync" row; tapping a pending row offers discard; flushed queue items go through the normal create API then refresh merges any still-pending rows. Editing/deleting existing entries offline is blocked with a clear message. Log refresh writes snapshot; useAuthGuard caches identity in localStorage and trusts it offline so an installed PWA can relaunch without network. AI chat is disabled offline: useOnline hook disables composer, shows pause banner linking to Log, guards send/resend/choose-wallet/ask, skips server sync effects.
- Web Push backend: requirements adds pywebpush>=2.0. services/push_notifications.py auto-creates push_config, push_subscriptions, push_budget_alerts + RLS (per-statement transactions, startup + lazy ensure). VAPID keys: env VAPID_PRIVATE_KEY/VAPID_PUBLIC_KEY if set, else generated P-256 keypair once and persisted in push_config (survives restarts), ephemeral fallback if DB unavailable. send_push uses pywebpush with VAPID claims; 404/410 removes stale subscriptions. routers/push.py: GET /api/push/key, POST /api/push/subscribe, /unsubscribe, /test (authenticated; endpoint/keys validated). Budget notifications: notify_budget_alert sends once per category/month at 80% and 100% (dedupe table, only if user has subscriptions), triggered as FastAPI BackgroundTasks from manual Log create/update (purchase/given/lent) and chat-logged outflows. docs/migrations/2026-12-30_web_push.sql for manual DB setup if API role lacks DDL rights.
- Web Push frontend: lib/push.ts (support detection incl iOS standalone requirement, base64url VAPID key conversion, subscribe/unsubscribe/test/resync on shared-device login/sign-out cleanup) + api.push methods. components/PushNotificationsCard.tsx: status, Enable notifications, Send test, Turn off on this device, permission/unsupported messages. Added to /install and Plan > Notifications. Sign out (PageShell + Plan) unsubscribes push for that device to avoid cross-account leaks. Budget alerts are delivered on devices where notifications were enabled and persist across restarts via push_config.
- Tests: backend tests/test_push_notifications.py (keypair validity, payload + VAPID claims, 410 cleanup, notify counts, route validation, test route) + budget task scheduling test. Backend 106 passed, 25 skipped; frontend npm run build passes. FastAPI version 015. Not yet verified end-to-end on a real phone/browser push service until deployed; iOS Web Push needs installed Home Screen app (iOS 16.4+); DB auto-schema needs table-owner DDL rights or run the migration SQL.
- Offline fail-fast: api.ts retryFetch now throws immediately when navigator.onLine is false, skipping the 52s Render cold-start GET retry ladder; Home/other pages show their error state quickly while Log opens from the offline snapshot.-

## 2026-12-29 — 024 Mobile Log polish: split row layout, offline button contrast, clear connection errors, faster pending sync, no empty-Log flash

- Split wallet row: .m-input's width:100% overrode Tailwind w-[108px], so the amount input took the full row and crushed the wallet select. Row now uses inline flex sizing (select flex:1 1 0% width auto min-width 0; amount input fixed 92px shrink-0; remove button 36px) so the chosen wallet is visible and nothing overflows on phones.
- Offline/Install buttons: unlayered `a { color: inherit }` beat Tailwind text-white on the dark "Open Log" links, making the label invisible. Added inline colors on the offline route and InstallHelp links.
- Load failed cause: api.ts exports isConnectivityError() + friendlyApiError(); Home error card now says "You're offline or can't reach Purch." and explains internet connection cause (or server/storage issue) with Try again. Log fallback shows the friendly cause + "Showing saved data". Raw "Load failed"/"Failed to fetch" no longer shown.
- Pending sync: OfflineSync now retries on online + focus + pageshow + visibilitychange and a 5s timer while a queue exists (iOS PWA online event is unreliable). Log's online handler replays queue + refreshes quietly; shared flush promise prevents double-posting.
- Log opening: added logLoaded state + local snapshot hydration. Normal online open shows cached snapshot immediately if present, otherwise a neutral skeleton (never "No transactions yet" then data popping in). Online->offline->online refreshes quietly without the page skeleton. /log?add=1 still opens Add immediately. Removed load() call on online event to avoid skeleton flash.
- Frontend npm run build passes. Backend unchanged (v015 still needs Render deploy).

## 2026-12-29 — 025 Friendly push + welcome copy, Log Reminders (multi-time), Settings page + profile menu, silent cached pages

- Push Notifications: redesigned PushNotificationsCard (soft gradient header, icon badge, status pill, friendly "Stay on Top of Your Money" / "This Device Is Connected" states, welcome message result, Good to Know footer). Title-case headings and buttons. Test notification is now "Welcome Notification" (backend send_test + body/tag purch-welcome); budget push titles Title Case ("Food Budget at 85%", "Food Budget Over Limit") with friendlier bodies. No "From Purch" copy anywhere.
- Log Reminders: profile.reminder_times: string[] (24h HH:MM, up to 12, backend clean_profile validates/dedupes/sorts; frontend normalizeReminderTimes). ReminderTimesEditor component (add/remove multiple times, up to 8, friendly empty state) added to Onboarding step 1 (new accounts default to ["20:00"]) and new /settings page.
- Reminder delivery: push_notifications.due_reminder_times() looks at 20-minute window (handles midnight crossing) using profile timezone (Asia/Manila); run_due_reminders() scans onboarded profiles with reminder_times, skips users with no push subscriptions, dedupes via new push_reminder_sends table, sends "Time to Log Your Transactions" push to /log. Triggered by POST /api/push/reminders/run (optional X-Cron-Secret / REMINDER_CRON_SECRET) + in-process 60s loop in FastAPI lifespan (works while awake) + free GitHub Actions workflow .github/workflows/reminder-cron.yml every 5 min (public repo, default branch; curl POST to Render). Migration SQL updated with push_reminder_sends.
- Settings + menu: new /settings page (Log Reminders save, Push Notifications card, Install App link, Signed In As email, Sign Out). Plan page no longer hosts notification card; Account links point to Settings/Install and Sign Out. Home avatar is now a menu: "Signed In As <email>", Plan, Settings, Sign Out. PageShell topnav profile menu updated same (Plan / Settings / Sign Out + Signed In As email). Shared lib/signout.ts removes device push subscription then signs out.
- Silent cached pages: api.ts adds peekCache() (in-memory data up to 24h). Home, Wallets, and Plan hydrate from cached profile/analytics/wallets immediately on mount then refresh silently in background; silent failures keep cached UI instead of showing skeleton/error; Wallets mutations use silent reload. /settings and /install added to preload route prefetch. Service worker cache bumped to purch-v3.
- Tests: new reminder tests (welcome copy, due window + midnight, run_due_reminders send/dedupe/skip, cron secret, profile reminder validation). Backend 111 passed, 25 skipped; frontend npm run build passes. FastAPI version 016 (needs Render deploy; GitHub Actions workflow activates on push).

## 2026-12-29 — 026 Navbar/dock fix, profile icon on Plan & Settings, trimmed Plan, named notifications ("Welcome to Purch")

- Mobile dock moved out of the page wrapper via createPortal to document.body and CSS changed from left:50% translateX(-50%) to left/right:0 + auto margins, z-index 60; root wrapper overflow-hidden -> overflow-x-clip. Fixes the dock floating mid-page on long Plan/Settings pages on iOS.
- Shared components/ProfileMenu.tsx: round avatar button + menu with "Signed In As <email>", Plan, Settings, Sign Out. Used on Home, Plan, and Settings page headers (profile icon now visible on Plan & Settings like Home). Desktop topnav profile menu already updated.
- Plan page now stops at the financial plan + rules (+ Save Plan + disclaimer): Account section removed (Signed In As, Settings link, Install App, Manage Accounts/wallets, Redo Setup Questions, Sign Out all gone from Plan). Settings page gains "Redo Setup Questions" link in Account card.
- Notification naming: send_test title is now "Welcome to Purch" (button "Send Welcome Message", success "Welcome to Purch sent to N devices"); budget pushes are "Budget Alert: {Category} at {pct}%" / "Budget Alert: {Category} Over Limit"; log reminder is "Log Reminder: Time to Log Your Transactions". No app-controlled "From Purch" text remains. Note: iOS may still render its own system attribution line "from Purch" from the installed Home Screen app name — web push payloads cannot control/remove that system subtitle.
- Backend version 017 (copy change); service worker cache v4. Backend 111 passed, 25 skipped; frontend npm run build passes.

## 2026-12-29 — 027 Real dock fix (in-flow app shell), profile menu on all pages, Plan trimmed, reminder delay fix

- Navbar floating: root cause was position:fixed bottom dock on iOS viewport; portal didn't cure it. PageShell is now a full-height app shell (flex h-[100dvh] flex-col md:h-[calc(100dvh-24px)], overflow hidden); main.purch-main scrolls internally (flex:1, min-height:0, overflow-y:auto); MobileDock sits in normal flow at bottom of the shell (no fixed/portal), safe-area padding kept, desktop variant becomes bottom pill with 14px margin. Can no longer float mid-page while scrolling.
- shared ProfileMenu used on Home, Plan, Settings. Plan page now contains only plan sections through Your Rules + Save Plan + disclaimer (Account section deleted). Settings Account card gets Redo Setup Questions; retains Log Reminders, Push Notifications, Install App, Signed in as, Sign Out.
- Notification names (backend v018): "Welcome to Purch" test/welcome push; "Budget Alert: {Category} at {pct}%" / "Budget Alert: {Category} Over Limit"; "Log Reminder: Time to Log Your Transactions". No app-controlled "From Purch" text (iOS system subtitle from installed app name cannot be removed by web push).
- Reminder delay cause: GitHub Actions scheduled cron never fired (0 scheduled runs) and Render free sleeps; reminders only sent when backend awake. Fixes: in-process reminder loop now every 20s while awake; GET + POST /api/push/reminders/run supported; added Supabase pg_cron + pg_net SQL (docs/migrations/2026-12-30_reminder_pg_cron.sql) to hit the endpoint every minute for reliable free delivery/wake-up. GitHub workflow kept as fallback; manual workflow_dispatch verified success.
- SW cache v5. Backend 111 passed, 25 skipped; frontend build passes. Backend v018 needs Render deploy; pg_cron SQL needs one-time run in Supabase.

## 2026-12-29 — 028 Pending sync diagnostics/retry + timeouts, reminder row layout, instant cached page transitions, auto-hide notes

- Pending offline sync: OfflineSync now emits purch:offline-sync-status on failed attempts; queue items store attempts + lastError; flushOfflineQueue returns lastError (maps 401 to "Session expired. Sign out and sign in again.", network/timeout to connection message, otherwise backend detail). Log shows amber "N entries waiting to sync" banner with exact reason + Retry Sync button; Retry runs flush + refresh. authedFetch now bounds every request with AbortController (30s normal, 90s chat) so stalled mobile connections can't wedge the flushing lock forever. Pending row click still discards.
- ReminderTimesEditor layout: time input now full-width with 52px right padding; remove X button absolutely positioned inside right side so it no longer overlaps the native iOS time input.
- Instant cached navigation: Home/Plan/Settings/Wallets lazy-init state synchronously from peekCache (SSR safe because server cache is empty), so Plan/Settings → Home paints full content immediately, no skeleton. Home effect refreshes silently. Settings prewarms analytics + wallets cache for Home. Wallets falls back to wallets:false cache. api.profile.save is write-through: updates profile cache with saved data instead of clearing it (analytics kept), so Home/Plan stay instant after saving. Wallets silent reload.
- Notes/toasts: Settings saved/error, Plan saved/error, Wallets error, and Log page error auto-clear after 5s when a profile is loaded; ToastProvider already auto-dismisses at 5s. Sync pending banner stays while pending.
- SW cache bumped purch-v6. Backend unchanged (111 passed, 25 skipped; live v018). Frontend build passes; deploy via Vercel. If pending row persists after reopening app, the new banner shows why.

## 2026-12-29 — 029 Wallet id sequence fix (v019), wallet sections split, mascot branding, legal modal, trimmed landing nav

- Pending sync root cause: live Supabase `wallets.id` and `wallet_ledger.id` were `integer NOT NULL` with no default/sequence, so `apply_transaction` ledger INSERT failed and every replay returned 500 "Could not update the account balance. Nothing was saved." Backend `db_backend.ensure_wallet_sequences()` runs idempotent DO blocks at startup (lifespan, after `ensure_transaction_schema()`): creates `wallets_id_seq` / `wallet_ledger_id_seq`, `setval(MAX(id)+1)`, sets DEFAULT, OWNED BY. Added manual SQL `docs/migrations/2026-12-30_wallet_id_sequences.sql`. Backend version bumped 018 -> 019. Test added; backend 112 passed, 25 skipped.
- Wallets page sections split: Cash, Bank & E-Wallets, Savings, Owed to You, Debts. (Bank & E-Wallets includes Bank + Other; Debts includes Debt + Loan.)
- Landing nav now only Features + How it works; Legal and Contact remain in footer only.
- Branding: `/icon-192.png` pouch mascot now shown beside "Purch" in landing navbar/footer brand, login, register, app topnav/Brand mark. Removed "P"/text-only logo.
- Legal: content extracted to `components/LegalContent.tsx`; `/legal/terms` page renders it; new `components/LegalModal.tsx` (Terms/Privacy tabs, sticky header, scroll lock, Escape close) opened from register page instead of navigating away. Terms checkbox logic unchanged.
- Frontend build passes. Frontend deploy via Vercel; backend v019 requires manual Render deploy (or run migration SQL in Supabase if API role lacks DDL).

## 2026-12-29 — 030 Reminder notification tap opens Log Add sheet (same as dock + button)

- Backend reminder push payload url changed from `/log` to `/log?add=1`; test updated. Included in uncommitted backend v019.
- Log page already opens Add sheet when `/log?add=1` is loaded, or when `purch:add-entry` event fires while already on Log.
- SW bumped to purch-v7. Push handler stores tag in notification data. Notification click: log reminders (tag `log-reminder*` or `/log` urls) target `/log?add=1`; budget/welcome notifications keep their own url. For reminders, SW asks an existing same-origin window to run the in-app add action via `PURCH_OPEN_ADD` (MessageChannel ack, 900ms timeout) and falls back to `client.navigate` / `openWindow` if no ack or no window.
- PwaBoot listens for service worker messages: on `PURCH_OPEN_ADD`, if pathname is `/log` dispatch `purch:add-entry` (instant sheet), else `router.push("/log?add=1")`; acks success.
- Backend tests 112 passed, 25 skipped; frontend build passes; `node --check frontend/public/sw.js` passes. Needs Vercel (SW v7) + Render v019 deploy.

## 2026-12-29 — 031 Wallet ledger entry_type check constraint fix (v020) + advisor failure diagnostics/retry

- Log root cause after v019: ids now auto-generate (899+), but live legacy CHECK `wallet_ledger_entry_type_check` rejected `entry_type='income'` on every inflow (inflow transactions, income splits, borrowed). `apply_transaction` rolled back the wallet update and the route deleted the saved transaction row (ids advanced, nothing saved).
- Fix: `db_backend.ensure_wallet_entry_types()` runs idempotent DO block at startup (after ensure_wallet_sequences): inspects `pg_get_constraintdef`; if constraint missing or lacks `income`/`initial`/`manual_adjustment`, drops `wallet_ledger_entry_type_check` and re-adds CHECK allowing purchase, income, transfer_in, transfer_out, initial, manual_adjustment with NOT VALID (legacy rows not scanned). Added manual SQL `docs/migrations/2026-12-30_wallet_ledger_entry_types.sql`. Backend version bumped 019 -> 020.
- Advisor "Couldn't reach the advisor just now": comes from `agent/nodes.py:fallback_reply_node` catching any exception from `generate_fallback_reply`; previously swallowed silently so Render logs had no reason. Now logs `advisor reply failed (<category>): <error>` with classify_error. `generate_fallback_reply` retries once (0.6s pause), uses 25s per-attempt timeout and max_tokens 800, handles None/empty content with finish_reason diagnostic instead of AttributeError. Web lookup skips explainer questions ("how does bitcoin work?", "explain how bitcoin works") unless live cue words appear, avoiding pointless news lookup.
- Tests: 114 passed, 25 skipped. Frontend unchanged (SW v7). Render v020 deploy needed. If advisor still fails after v020, Render log line `advisor reply failed (...)` names the provider/network/timeout cause.

## 2026-12-29 — 032 Web lookup follow-ups actually run + live crypto price (v021)

- Why "yes check again" lied about checking: needs_web(current message) saw no bitcoin/price keyword in "yes check again", so no lookup ran; the model just repeated the prior failure text. Fix: web_lookup.resolve_query(message, history) reuses the last time-sensitive user question from history when the new message is a short follow-up/affirmative ("yes check again", "try again", "check now", "how about now?"). fallback_reply_node now calls resolve_query then search_web; prompt says never claim a web check happened unless THIS prompt includes WEB RESULTS, and prefer CRYPTO PRICE/FX RATE live lines over stale news snippets.
- Why crypto lookups could come back empty: search_web only used Bing News RSS -> Google News RSS, whose failures were swallowed silently (`except Exception: continue`), so a blocked/empty RSS response on Render produced no results and no logs. Added per-source logging under logger `purch.web` (`web lookup <source> failed/no usable items`).
- Added live crypto price line: CoinGecko simple/price (bitcoin, ethereum, solana, ripple/xrp, dogecoin, cardano, binancecoin, tether; USD + PHP + 24h change), Yahoo Finance chart fallback (price, PHP=X conversion, % vs previous close). FX and crypto lines are prepended before news snippets. Verified locally: search_web("what is the price of bitcoin right now?") returns live CoinGecko line + news in ~2.8s.
- Backend version bumped 020 -> 021. Tests 118 passed, 25 skipped. No frontend changes. Render v021 deploy needed; after that, if RSS sources still fail from Render, logs show `purch.web` warnings with the exact error/status.

## 2026-12-29 — 033 Web lookup SSL CA fix (certifi) + /health/web diagnostics (v022)

- Live backend confirmed 021; chat still got empty web results ("No live web results loaded"). Pasted Render logs ended 05:49:09 UTC while chat was ~1:50 PM PH (~05:50 UTC), so no POST /api/chat or purch.web lines were included.
- Likely Render-only failure: web_lookup used urllib.request.urlopen with default SSL context; Render's Python image may lack a system CA bundle for urllib while openai/httpx succeed via certifi/truststore. v022 adds `_open_url()` using `ssl.create_default_context(cafile=certifi.where())` (fallback to system context) for all FX/crypto/RSS fetches.
- Added public diagnostic GET /health/web -> web_lookup.probe(): per-source status/bytes/ms or exact error for coingecko, yahoo, fx, bing_news, google_news, plus ca source, proxy_configured, version. Fixed source list, no user input, safe to expose.
- Backend version 022. Tests 119 passed, 25 skipped. Local probe: all 5 sources 200 OK with certifi. Render deploy needed; call https://purch-api.onrender.com/health/web to see exactly what Render can reach.

## 2026-12-29 — 034 Render web probe: Bing/Google/FX 200, CoinGecko+Yahoo 429; add CoinPaprika + /health/web?q= (v023)

- Live v022 /health/web from Render: ca=certifi, proxy_configured=false; coingecko HTTP 429, yahoo HTTP 429 (shared Render IP rate-limited), fx 200 (458ms), bing_news 200 (12093 bytes), google_news 200 (100000 bytes read).
- v023 adds CoinPaprika as crypto price fallback between CoinGecko and Yahoo (USD/PHP/24h change, per-coin ticker endpoint; verified locally). `_crypto_line` now tries CoinGecko -> CoinPaprika -> Yahoo; shared `_crypto_entry` formatting.
- `/health/web` now supports `?q=<question>`: runs web_lookup.search_web(q), returns needs_web, search_len, search_preview plus per-source probe; probe reports RSS `items` count and includes coinpaprika. Lets us verify actual Render web lookup output directly without user chat auth.
- Backend version 023. Tests 120 passed, 25 skipped. Render deploy needed; verify via https://purch-api.onrender.com/health/web?q=what%20is%20the%20price%20of%20bitcoin%20right%20now

## 2026-12-29 — 035 Web results moved into user turn as LIVE WEB RESULTS + advisor self-test (v024)

- v023 /health/web?q= verified Render search_web works: coinpaprika 200, bing 11 items, google 79 items, search_len 1148 with live Bitcoin price; yet chat still refused. Root cause class: fresh web results were buried inside the system USER SNAPSHOT and competed with stale assistant history ("can't check online") generated by earlier failed turns.
- v024: fallback_reply_node now passes successful lookup as `live_web` separate from user snapshot; generate_fallback_reply appends a trailing `LIVE WEB RESULTS (authoritative, fetched just now for this reply; ignore older chat messages...)` block to the USER message (never truncated by history formatting). System prompt explicitly: use LIVE WEB RESULTS, quote live CRYPTO PRICE/FX RATE first, ignore earlier assistant messages claiming web failed; only claim online check if LIVE WEB RESULTS present.
- /health/web?q=...&advise=1 runs the actual advisor fallback_reply_node for two fixed self-test queries only ("what is the price of bitcoin right now" and "yes check again" with synthetic prior refusal history), returns advice_preview; lets us verify model behavior live without user auth. Other queries ignore advise.
- Backend version 024. Tests 121 passed, 25 skipped, including live_web placement in user message and followup rerun.

## 2026-12-29 — 036 Crypto price multi-source fallback chain (v025)

- v024 self-test on Render proved LIVE WEB RESULTS pipeline works: advisor self-test quoted live Bitcoin price for both "what is the price of bitcoin right now" and "yes check again" follow-up with stale refusal history. Render v024 probe: coinpaprika 200, bing/google/fx 200, coingecko/yahoo 429.
- User's app reply said lookup ran but no bitcoin price number came through -> that request's live_web had news only, meaning crypto price source returned empty (CoinPaprika transient failure; CoinGecko/Yahoo permanently 429 on Render). Single crypto source was fragile.
- v025 `_crypto_line` now tries in order: CoinGecko -> CoinPaprika -> Blockchain.info ticker (BTC, USD+PHP) -> Binance 24h (USDT~USD, PHP via FX) -> CoinLore (USD+24h, PHP via FX) -> Yahoo Finance. FX rate cached 300s in `_fx_cache`; numeric parsing via `_num`. Probe includes blockchain, binance, coinlore.
- fallback_reply_node logs `advisor web lookup ok: query=... chars=...` or `advisor web lookup empty: query=...` for Render log verification.
- Backend version 025. Tests 123 passed, 25 skipped. Need Render deploy; check /health/web?q=...&advise=1 live.

## 2026-12-29 — 037 Finance data wiring + sources output + live thinking trace / web research (v026)

- Backend finance data: web_lookup.search_web_bundle(query) now returns {text, sources}. Live FX/crypto lines include source catalog links; added World Bank macro block for PH (inflation FP.CPI.TOTL.ZG, GDP growth NY.GDP.MKTP.KD.ZG, unemployment SL.UEM.TOTL.ZS, lending FR.INR.LEND; latest available year, 1h cache) with World Bank indicator links; static official source links for SSS, Pag-IBIG, PhilHealth, BIR, BSP, PSE, DOE, PSA when query mentions them; RSS news items now produce clickable source links (Bing apiclick redirects unwrapped). search_web() remains wrapper. /health/web probe adds worldbank; ?q= returns sources_preview.
- Advisor: LIVE WEB RESULTS prompt updated to name sources briefly, prefer live CRYPTO PRICE/FX RATE/PHILIPPINES MACRO lines (with year for annual macro), be direct (first line = answer). fallback_reply_node uses search_web_bundle and emits activity trace steps.
- Activity trace + streaming: new services/activity.py TraceRecorder in contextvar (steps, queries, sources, status, started_at, duration_ms, search_status). graph.run_agent sets intent step; fallback node sets snapshot/search/answer steps. ChatResponse adds sources + trace. New POST /api/chat/stream returns NDJSON: trace snapshots while worker thread runs send_message, then final answer or error. Existing /api/chat still works and includes trace/sources. Chat history turns JSON persist them automatically.
- Frontend: installed Hairline thinking-trace + web-research components (components/hairline) and keyframes (ui-sheen, ui-fade-up, ui-breathe, ui-drop-in). lib/api has ChatSource/ChatTrace types and streamChat NDJSON client with auth, 90s timeout, one transient retry. Chat page streams /api/chat/stream; live trace only appears after 900ms (fast replies bypass), final trace shown only if duration_ms >= 900 or error; answers render folded ThinkingTrace + WebResearch and clickable Sources chips. SW bumped purch-v8. Frontend build passes; backend 128 passed, 25 skipped.
- Deploy: Vercel frontend + Render backend v026. Verify /health/web?q=... for sources and test chat streaming in app.

## 2026-12-29 — 038 Render auto-deploy via deploy hook (GitHub Actions + local .env)

- Render deploy hook URL stored locally in gitignored backend/.env as RENDER_DEPLOY_HOOK_URL and in GitHub Actions repo secret RENDER_DEPLOY_HOOK_URL (never committed/printed).
- Added .github/workflows/render-deploy.yml: on push to vercel-migration touching backend/**, docs/migrations/** or the workflow itself (plus workflow_dispatch), POSTs the hook to trigger a Render deploy. Frontend-only pushes skip Render; Vercel still auto-deploys frontend.
- Pushing the workflow triggers the first auto-deploy of backend v026 (finance data sources + chat stream trace).

## 2026-12-29 — 039 TDD: mixed question live lookup, inflation/BSP triggers, chat auto-scroll fix (v027)

- Mixed user question "Explain how bitcoin works and would you recommend it to my finances investing to it given that it is low and projected to rise in 4 years?" had two root causes: (1) fast_path saw "and" -> decompose split into clauses, (2) needs_web explainer shortcut skipped lookup because no price keyword. Fixed fast_path: pure question starting what/why/how/explain/would/should... with "and" and no app command (log/set/transfer...) routes directly to one advice call; real mixed commands still decompose. Extended needs_web live cues with invest/recommend/should i/worth it/projected/rise/drop/crash/bull/bear/portfolio/exposure/undervalued etc. Pure "how does bitcoin work?" still skips web.
- "what is inflation now in Philippines" got no lookup because _TRIGGER missed bare inflation/now/philippines and BSP keywords. Added inflation bare (explainer skip keeps "what is inflation?" false), bsp/bangko sentral/policy rate to triggers; live cues now include now/philippines/bsp/policy rate; BSP official link added for inflation queries. World Bank macro + PSA/BSP/news sources now returned.
- Chat scroll jumped down on its own: scroll effect ran smooth scrollTo on every liveTrace/traceReady update. Replaced with stick-to-bottom ref (onScroll near-bottom check), instant scrollTop only on turns/error/loaded, no smooth scrolling; send/resend set stick true. SW bumped purch-v9.
- Added opt-in live smoke tests backend/tests/test_live_app.py (run with PURCH_LIVE_TESTS=1; skipped by default): checks prod version/stream route, exact mixed bitcoin question returns live CRYPTO PRICE + quoted number + sources, inflation question returns World Bank/PSA/BSP sources, frontend chat page 200. /health/web advise allowlist includes both exact queries. Backend version 027. Tests: 133 passed, 29 skipped; frontend build passes.

## 2026-12-29 — 039a Live smoke tests green

- Added retry in opt-in live smoke test for transient Render 502/503/504 during instance restarts. Workflow path filter narrowed to backend/app/**, requirements/Procfile/runtime, docs/migrations/** so test-only/docs pushes do not rebuild Render.
- Ran PURCH_LIVE_TESTS=1 pytest tests/test_live_app.py -q against production: 4 passed (v027 live, exact mixed Bitcoin question returned live CoinPaprika price + quoted it + sources, inflation question returned World Bank/PSA/BSP sources, frontend chat page 200).

## 2026-12-29 — 040 Phase 0: model-driven planner replaces keyword gating for advice/questions (v028)

- New agent/planner.py: plan_turn(message, history) makes one structured LLM tool call (plan_response) returning {language: english|filipino|taglish, needs_personal_data: bool, search_queries: 0-2 generic queries, fallback: bool}. Prompt handles English/Tagalog/Taglish/messy input, explains when live search is needed (prices, FX, crypto, inflation/CPI, BSP/policy/lending rates, GDP, unemployment, news, forecasts, product prices, tables, market-dependent advice) vs pure explainers/greetings/personal-only/math/logging, and forbids personal data in search queries (emails/phones scrubbed server-side, max 2 queries/160 chars). plan_or_fallback uses legacy web_lookup.resolve_query only if planner raises.
- fallback_reply_node now calls planner.plan_or_fallback; emits activity step "Planned response" (language + queries), runs search_web_bundle for up to 2 planner queries, merges text/sources deduped, feeds live_web; trace search_started accepts a list. generate_fallback_reply prompt adds: reply in the user's language. Removed keyword gating from normal question path (resolve_query only planner fallback). fast_path deterministic action lane unchanged; pure questions with "and" still single advice.
- TDD: tests/test_planner.py (Tagalog inflation, Taglish crypto advice, coercion/limits, missing tool call, fallback only on error), fallback-node planner integration tests (Tagalog query, no-query explainer skips search, multi-query merge). Backend 141 passed, 29 skipped.

## 2026-12-29 — 041 Phase 1: planner wired to server-side tools + source list, privacy-gated snapshot (v029)

- New agent/tools.py: personal_snapshot(user_id) -> advisor_context.build_user_snapshot (best effort), finance_search(query) -> web_lookup.search_web_bundle, run_plan_tools(user_id, plan) executes allowed tools in order. Returns {context, web_text, sources, tools_used}. External finance_search receives only planner search_queries (generic, max 2); snapshot/user_id never passed to search. sources deduped by URL.
- fallback_reply_node now calls planner.plan_or_fallback then tools.run_plan_tools; planner step trace shows language + tools used; empty web result appends WEB LOOKUP failure note; logs assistant plan (language/tools/query count/fallback flag) and web lookup ok/empty. Normal question path no longer calls web_lookup.needs_web/resolve_query (only planner failure fallback inside plan_or_fallback). Personal snapshot is fetched only when plan.needs_personal_data is true; general/explainer/live-only questions send no snapshot to the answer model.
- TDD: tests/test_tools.py (finance search only, personal snapshot only when requested, mixed keeps snapshot out of external queries + dedupes sources) + privacy integration test (snapshot not fetched when planner says false) + planner email/phone scrub test. Live smoke test adds Tagalog query "Magkano ang inflation ngayon sa Pilipinas?" expecting live data + Filipino/Taglish reply.
- Backend version 029. Tests 146 passed, 30 skipped.

## 2026-12-29 — 041a Phase 1 verify: enforce planner language in reply prompt (v030)

- Live Tagalog smoke test first returned English on one run: planner language was not enforced in answer prompt. fallback_reply_node now appends "REPLY LANGUAGE: filipino|taglish. Answer in natural Filipino/Taglish, not plain English." to context when planner detects Filipino/Taglish. Unit test asserts it; backend version 030.

## 2026-12-29 — 042 Phase 2: golden assistant eval harness + observability; keyword lookup only on planner failure (v031)

- Added tests/evals/assistant_cases.json + tests/test_assistant_eval.py: 7 golden multilingual cases (Tagalog inflation live, Taglish bitcoin advice, pure explainer no search/no personal, Tagalog budget-only personal, English greeting, mixed personal+live, empty live lookup honest). Each case asserts planner->tools privacy (snapshot call count), search queries, merged live text, language directive, sources in activity trace, and honest WEB LOOKUP note.
- Observability: trace plan step now appends "keyword fallback" when planner fallback used; assistant plan log now includes personal=<bool>, tools, query count, fallback flag alongside language. Existing warning log when planner fails remains. Test asserts trace detail and logs.
- Live smoke suite adds Taglish bitcoin advice query "Ok ba mag-invest sa bitcoin ngayon?" expecting live crypto price quoted + Taglish reply; /health/web advise allowlist updated.
- Backend version 031. Tests: 154 passed, 31 skipped. Phase sequence: v028 planner, v029 tools/privacy, v030 language enforcement, v031 eval/observability.

## 2026-12-29 — 043 Fix batch: reminders, natural chat, wallet in Log, push prompt, profile context, pay frequency, EF nudge, cashflow, Home charts (v032 / SW v10)

- Reminders: header-less pg_cron pings now allowed even if REMINDER_CRON_SECRET is set (wrong provided secret still 401), reminder runs log due/sent/skipped; registration success and onboarding finish call enablePush() to pop notification permission + subscribe; Settings Push card still allows enable/test. Existing users with reminders but no subscription must enable notifications in Settings.
- Natural conversation: fast_path routes personal narration ("I am 23 years old", "I'm 23", "I feel...", "My age is...") to chat before purchase parsing; added narration block words + decompose prompt treats personal facts/stories as chat, never log_transaction. Advisor prompt: respond naturally/supportively to answers/stories/feelings, never force logging/classification, remember user facts.
- Profile context: advisor snapshot profile line now includes age, living situation, dependents, income schedule (paid monthly/twice a month/weekly + days); emergency fund line always present ("not set up yet"/"still building"/funded + gentle nudge instruction); new advisor_context.profile_card(user_id) baseline sent even when full snapshot not needed (age/schedule/EF status, no balances); tone prompt tailors to profile and gently urges emergency fund when relevant without forcing.
- Pay schedule: income_sources support frequency monthly|semimonthly|weekly + paydays[] (payday kept as first for compat); top-level paydays allows 0-5 days. Onboarding asks "Paid how often?" once/twice/weekly; monthly one payday, twice two paydays, weekly note no fixed day. Profile validation/tests updated.
- Wallet in Log: _set_transaction_wallet helper used in _apply_wallet_for_tx, _apply_wallet_for_last_tx, _default_cash_for_last_tx and choose_wallet; choose_wallet now updates transaction.wallet + invalidates analytics cache.
- Cashflow/graphs: analytics adds income_total (received transactions this month); Home cashflow uses logged income when present (label "Income logged") else take-home plan; chooseWallet/chat invalidates cache. Home now fetches transactions limit 1000.
- Home visuals: replaced StreakChain with Hairline ActivityHeatmap (daily transaction count, chart-1 purple, 26 weeks); replaced SpendingRing/Where it went with Hairline DonutChart title "Where Your Money Went This Month" using chart-1..5 palette; added Hairline ComboChart "Daily Spending" (daily spend bars + 7-day average). Installed registry components activity-heatmap, donut-chart, combo-chart. SW bumped purch-v10.
- Backend tests: 159 passed, 31 skipped (added narration, income frequency, profile card/age/EF, tools baseline tests). Frontend build passes.

## 2026-12-29 — 044 Lighter chart green, fix Â· mojibake in heatmap, advisor timeout fix for long answers (v033 / SW v11)

- Daily Spending line: --chart-2 changed from #2f9e63 to lighter green #7bd8a5 (also donut second slice).
- Â· in heatmap readout: registry components copied had mojibake "Â·" and BOM; normalized activity-heatmap/donut-chart/combo-chart to clean UTF-8 and replaced with "·". Readout now "3 transactions · Sun, Oct 4".
- Advisor failure "Couldn't reach the advisor just now" for salary breakdown question (27s trace, Writing answer failed): per-attempt timeout was 25s (too short for complex answers) and max_tokens 800; raised to timeout 40s, max_tokens 1400, still 2 attempts; frontend chat/stream timeout raised 90s -> 120s. Added live smoke probe with salary 8205 history + exact breakdown question; unit test asserts timeout/token budget.
- Backend 160 passed, 32 skipped; frontend build passes. SW purch-v11.

## 2026-12-29 — 045 Chat timeout 180s, max_tokens 1500 (v034 / SW v12)

- Frontend chat + stream timeout raised 120s -> 180s. Backend advisor max_tokens raised 1400 -> 1500 (40s per attempt x2 stays within 180s). Backend version 034, SW purch-v12. Tests 160 passed, 32 skipped; frontend build passes.

## 2026-12-29 — 046 Logging Activity streak pill + Settings reminder time input overflow fix (SW v13)

- Logging Activity heatmap header action: warm amber pill (Flame icon + current consecutive check-in streak + "day(s) streak") on the right corner; currentStreak uses local dates, today not logged yet doesn't break streak until day ends.
- Settings iOS overflow: ReminderTimesEditor input[type=time] was forcing rows/card wider than screen; .m-input now max-width 100%, min-width 0, box-sizing border-box; time/date/datetime inputs use appearance:none; reminder row wrapper + card overflow-hidden, min-w-0 max-w-full. Frontend build passes; SW purch-v13.

## 2026-12-29 — 047 Transfer fee %, commitments as Log categories, HTML entity cleanup, clearer budget alerts (v035 / SW v14)

- Transfer fee %: manual Log transfer form adds "Transfer fee (%) optional" input with note "Fee x% = ₱y. Source loses amount+fee; destination gets amount." Backend TransactionCreate/Update accept fee_pct (0-100), transactions.fee_pct auto-migrated (ensure_transaction_schema), wallet_backend.transfer / relink_transfer_wallets debit source amount+fee and credit destination amount (fee included in transfer_out ledger description); edit/re-link handles amount/fee/wallet atomically; offline queue/API types carry fee_pct; transaction list returns fee_pct.
- Tithes & Offering not in Log categories: manual Log categories now merge profile.categories with commitments (giving -> Giving kind, debt/bill -> Need). Backend resolve_category now also checks profile categories + commitments (so chat resolves Tithes & Offering instead of Other). Budget alert copy now says "{Category} budget at x%" / "of your ₱limit {Category} budget" so budget name is explicit.
- HTML entity in chat ("Tithes &amp; Offering"): LLM extraction now html.unescapes item + category_hint; resolve_category unescapes hint/existing names. Tests added for commitment match, extraction unescape, transfer fee math/relink.
- Backend 165 passed, 32 skipped; frontend build passes. SW purch-v14; backend v035.

## 2026-12-29 — 048 Monthly categories everywhere in manual Log, budgets table sync, budget alert opens Monthly categories (v036 / SW v15)

- Log now merges profile.categories + commitments + monthly budgets categories, so every monthly category is selectable when adding a transaction (so budget spending updates). Plan adding/editing/removing monthly categories now syncs budgets table in profile.save (upsert limits, delete removed/zero limit rows) so push budget alerts and analytics budgets match Plan.
- Budget alert notification url changed to /plan#monthly-categories; Plan section has id="monthly-categories" + hash scroll effect; notification click lands on Monthly categories budget section.
- Backend 165 passed, 32 skipped; frontend build passes. Backend v036, SW purch-v15.

## 2026-12-30 — 049 Semantic message router + current-message grounding + multi-budget trim (v037)

- New backend/app/agent/router.py: one structured route_message call per chat message returns reply language, ordered actions (log_transaction, wallet_action, query_transactions, set/zero/delete_budget, edit_transaction, advice, chat), optional budget category/amount, needs_personal_data, up to 2 generic search_queries, and needs_clarification + question.
- graph.run_agent now uses the semantic router first (no keyword gate). Budget actions with router category/amount become deterministic set/delete commands and skip extraction LLM. Attached reply plan is reused by fallback_reply_node so advice/search does not call planner again. Clarify action returns the question without running handlers. Legacy fast_path/decompose/planner runs only when router call fails.
- Prompt grounding in shared user_content + tone/planner/router: recent history is background only; answer/act only on current message; never repeat prior answer or copy prior search queries.
- Multi-line budget trim lists (Category ₱old → ₱new) parse into set_budget actions; budget_action_node deterministically parses set X budget to N, syncs profile category monthly_limit after set/zero/delete, invalidates analytics cache.
- Tests: 175 passed, 32 skipped; frontend build passes. Backend v037, SW purch-v15.

## 2026-12-30 — 050 Query reply language follows current message, sources separator + mojibake fix, heatmap includes today, Log -> Logs (v038 / SW v16)

- Router prompt now states language follows CURRENT MESSAGE, not thread history (Tagalog/Taglish message in English thread still filipino/taglish).
- query_transactions_node uses router plan language: budget remaining, total spent, list, unclear/missing messages reply in Filipino/Taglish when plan language is filipino/taglish, instead of always English.
- Sources line mojibake fixed in web-research.tsx (double-encoded middle dot, quotes); thinking-trace visible mojibake fixed too.
- Home Logging Activity passes end=todayStr so today's zero-transaction cell is visible even before first log of the day.
- User-visible page label Log renamed to Logs in dock, page heading, offline/chat copy.
- Tests: 178 passed, 32 skipped; frontend build passes. Backend v038, SW purch-v16.

## 2026-12-30 — 051 Remove desktop top nav pill; skip launch splash on landing page (SW v17)

- Removed the dark top nav pill from PageShell (logo, Wallets, Chat, Logs, profile). App uses the single bottom dock everywhere, including desktop. Main content top padding reduced since fixed nav is gone.
- LaunchScreen now checks the initial pathname and stays hidden on "/" landing page only. Installed app start_url is /home, so app launch splash still plays there; navigating from landing does not replay it.
- Frontend build passes. Backend unchanged (v038), SW purch-v17.

## 2026-12-30 — 052 Landing install section with actual OS screenshots + Purch icon; remove /install page (SW v18)

- Landing page adds "Add Purch to your Home Screen" section between How it works and CTA: Android Chrome 3 steps, iPhone/iPad Safari 4 steps, real OS screenshots in public/install-steps with Purch page and icon-192 mascot composited in.
- Removed "Actual Android Chrome screenshots with Purch branding." and "Actual iOS Safari screenshots with Purch branding." notes; removed Full install guide link.
- Removed /install route + components/InstallHelp.tsx; removed Install App row from Settings and /install from preload routes.
- Frontend build passes; backend unchanged v038; SW purch-v18.

## 2026-12-30 — 053 No-Spend Day Check-in: 8 PM window, 1-day grace, last-reminder prompt (v039 / SW v19)

- Formal naming: feature "No-Spend Day Check-in"; buttons "Confirm No-Spend Day" and "Confirm Yesterday as No-Spend Day"; confirmed state "No-Spend Day Confirmed".
- Backend: profile no_spend_days (validated/sorted), POST /api/profile/no-spend. Rules: after 8:00 PM local profile time, today or yesterday only, reject existing transaction/check-in/no-spend duplicate (409), reject before 8 PM or older dates (400). Marks target date in both checkins and no_spend_days; profile category/budget sync unaffected.
- Home: Logging Activity card footer with No-Spend Day Check-in. Today button disabled before 8 PM; 1-day grace button for yesterday after 8 PM. Streak counts checkins + no_spend_days and shows grace pending when yesterday is the only gap. Logging Activity heatmap still counts transactions only; end date still today. /home#logging-activity scrolls to card.
- Reminders: last chronological reminder per user checks transaction/checkin for that date; if day already counted it is skipped. Otherwise sends "Last Reminder: Log Today or Confirm No-Spend Day" -> /home#logging-activity (or notes 8 PM opening if last reminder is before 20:00). Earlier reminders stay normal Log reminders. SW notification click now uses exact URL: only /log?add=1 opens Add sheet; /home#logging-activity opens Home card.
- Review: backend 184 passed, 32 skipped; frontend build passes. Backend v039, SW purch-v19.

## 2026-12-30 — 054 Landing: install cards stacked Android then iPhone/iPad; tighter feature copy (SW v20)

- Install section cards now always stack vertically: Android first, iPhone/iPad below; step grids capped in width on desktop.
- Rewrote the six "What Purch does today" feature descriptions: removed em dashes, clipped tails, forced triads, and sales phrasing; kept concrete features.
- Frontend build passes; backend unchanged v039; SW purch-v20.

## 2026-12-31 — 055 Architecture deepening: single owners for budgets, money movement, profile state, turn planning, persistence, check-ins, offline sync, plan math (v040 / SW v21)

- Category budgets: app/services/category_budgets.py owns set/zero/delete, income-cap validation, profile category mirror and table sync. budgets routes, profile save and chat budget node call it.
- Money movement: app/services/money_movement.py owns record single/transfer/split, update and delete with wallet effects; manual transactions routes and chat log/edit/delete use it.
- Profile state: app/services/profile_store.py owns reads, atomic mutations, history protection on PUT, transaction check-in, save + budget mirror. New POST /api/profile/checkin. No-Spend uses profile_store.mutate_profile.
- Turn planning: agent/router.py owns action/language vocab, routing, plan_turn fallback; graph calls one plan_turn; planner delegates to router; no duplicate planner prompt.
- Persistence: app/services/persistence.py selects Postgres/SQLite once; db/models.py is a stable facade; sqlite_adapter.py holds SQLite implementation; bootstrap no longer mutates module namespaces.
- Calendar: app/services/local_calendar.py owns local now/day/month bounds and No-Spend cutoff; no_spend, push reminders, time_utils delegate to it.
- Frontend check-ins: lib/checkin.ts owns date keys, streak/grace, 8 PM No-Spend state, auto check-in and confirm writes; Home uses deriveActivityState and planMath; Log/Chat use autoCheckInToday via endpoint.
- Offline: lib/offline.ts owns queue, snapshot, flush, status subscriptions and background sync start; OfflineSync is a thin starter; Log subscribes instead of DOM events/direct queue replay.
- Plan math: lib/profile.ts adds planMath, walletWorth, categoryLimitStatus; Home/Plan/Wallets use them; Home dues now uses same dues definition as cash flow.
- Removed orphan UI modules (BudgetStatusCard, ChatSidebar, MonthlySpendingCard, TransactionHistoryCard, WalletStrip, streak-chain, receipt, guest).
- Tests: 190 passed, 32 skipped; frontend build passes. Backend v040, SW purch-v21.

## 2026-12-31 — 056 Assistant thread fixes: general profile_query, shared multi-action results, exact profile card, capability truth (v041)

- Router ACTION_TYPES adds profile_query for any saved profile/finance fact: emergency fund saved/target, income/take-home, paydays, age, living situation, dependents, rules, limits overview, goals. Prompt marks needs_personal_data true and no web search; query_transactions stays only for spending/transactions/budget usage. Graph maps profile_query to full-snapshot advisor.
- Multi-action turns now pass prior action results into later actions (AgentState.prior_results); fallback advisor includes earlier results in context and loads personal snapshot whenever prior results exist.
- Transaction list replies include DB total and count and clean label ("Your transactions for all categories:"). Budget remaining with no category lists all budget summaries instead of the dead-end "only works per specific category" reply.
- profile_card includes exact emergency fund saved/target and monthly take-home, so baseline answers no longer contradict the full snapshot.
- Advisor prompt adds APP CAPABILITIES: chat can log/query/budget/wallet/advice; chat CANNOT edit EF saved/target, income, paydays, rules, profile settings, or move wallet money into EF; point user to Plan/Onboarding/Settings.
- Tests: 197 passed, 32 skipped. Backend v041, SW unchanged purch-v21.

## 2026-12-31 — 057 Prompt snapshot survival, chat load speed, full-thread guard (v042 / SW v22)

- Root cause of "assistant does not know me": groq_helper._trim_messages truncated every system prompt to 5200 chars; advisor system prompt prefix was 5236 chars before USER SNAPSHOT, so snapshot + prior action results were cut. Raised system/user caps (16000/12000), user truncation now keeps the end (current message + LIVE WEB RESULTS), format_history has a 1400-char total budget keeping newest lines, and snapshot parsing survives malformed paydays.
- Chat loading: chat_threads.turn_count column/backfill lets list_threads return metadata without jsonb_array_length over full turns blobs; old traces are stripped from all but newest 3 turns on read/save; latest_thread_messages loads only latest thread. get_thread returns turnCount.
- Frontend chat cache moved from localStorage (overflowed ~5MB) to IndexedDB per user with legacy migration; thread load effect no longer depends on whole chats array, dedupes retries on transient failure (4 GET attempts), keeps needsLoad true and shows Try again instead of empty chat; sidebar no longer shimmers remote metadata chats as New chat.
- Full thread: 60-turn limit exposed in UI; at limit composer/edit disabled and banner says start a new chat; request sends thread_turn_count and backend rejects >= MAX_TURNS with 409.
- Tests: backend 205 passed, 32 skipped; frontend build passed. Backend v042, SW purch-v22. Migration docs/migrations/2026-12-31_chat_turn_count.sql (backend best-effort applies on first use).

## 2027-01-02 — 058 Yesterday grace No-Spend check-in open all day (v043 / SW v23)

- Bug: yesterday grace button stayed disabled until 8 PM today, leaving only 8 PM-midnight and contradicting "confirm before midnight" copy. Yesterday is already final, so 1-day grace is now open all day today.
- Backend no_spend.check_no_spend_request gates only target==today on 8 PM; target==yesterday allowed anytime today (still today/yesterday only, no tx/duplicate rules unchanged).
- Frontend lib/checkin.ts canConfirmYesterday = showGrace (not noSpendOpen && showGrace); Home copy now says confirm yesterday before midnight (no 8 PM wait).
- Tests: backend 205 passed, 32 skipped; frontend build passed. Backend v043, SW purch-v23.
