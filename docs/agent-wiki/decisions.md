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
