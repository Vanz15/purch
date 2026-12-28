# Feature Specification: Mobile-first advisor shell and per-user onboarding

**Feature Branch**: `001-mobile-advisor-shell`

**Created**: 2026-12-28

**Status**: Approved for implementation

**Input**: Mobile-first redesign of Purch for two private users (owner and partner). New user onboarding, manual + chat expense logging, plan dashboard, cloud profile. Visual reference: light airy mobile layout with a short greeting, rounded list card, and a dark bottom dock with a centered "+" action.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - First-run onboarding for every new account (Priority: P1)

A new person signs up, is guided through a short setup, and lands on her own Home screen with her numbers saved in the cloud.

**Why this priority**: the app becomes multi-user; without per-user setup the second user sees an empty or wrong app.

**Independent Test**: create a fresh account, complete the wizard, reload on another browser, and see the same profile; a second account sees none of the first account's data.

**Acceptance Scenarios**:

1. **Given** a signed-in user with no saved profile, **When** they open `/home`, **Then** they are redirected to `/onboarding`.
2. **Given** the onboarding wizard, **When** the user enters display name, monthly take-home, paydays, emergency-fund amounts, crypto cap, category limits and accepts the rules, **Then** the profile is saved to the cloud and `onboarding_complete` becomes true.
3. **Given** a completed profile, **When** the user signs in on another device, **Then** the same numbers load from the server.
4. **Given** a second user signs up, **When** they onboard, **Then** their profile, categories, wallets and transactions are separate from the first user's.

---

### User Story 2 - Mobile-first shell and Home (Priority: P1)

The user opens the app on a phone and sees a calm Home: greeting, this month's spending against plan, emergency-fund progress, monthly commitments, recent transactions, and one-tap paths to log, ask or plan.

**Why this priority**: it is the screen that replaces the workbook and tells the user whether they are on track.

**Independent Test**: load `/home` at 390px with a profile and at least one transaction; all cards render from real data, no horizontal scroll, primary actions reachable with the thumb.

**Acceptance Scenarios**:

1. **Given** a profile and transactions this month, **When** Home loads, **Then** it shows spent total, needs/wants/giving split, remaining budget, EF balance/target, monthly commitments and recent items from stored data.
2. **Given** an expense logged through chat, **When** Home reloads, **Then** the total includes it.
3. **Given** any main screen on a phone, **Then** a dark bottom dock shows Home, Log, "+", Chat, Plan with the active tab marked and the dock respects the bottom safe area.

---

### User Story 3 - Quick manual expense logging (Priority: P1)

The user taps "+" and records an expense in seconds without typing a sentence; it appears in the Log list and updates totals and the chosen account.

**Why this priority**: chat logging is optional, not mandatory; manual entry is faster at the counter.

**Independent Test**: add "coffee 120" from Cash, see the Log row, Home total and wallet balance change; edit and delete it and see both revert.

**Acceptance Scenarios**:

1. **Given** the quick-log sheet, **When** the user enters amount, description, kind, category and an optional account, **Then** a purchase transaction is stored for that user only.
2. **Given** an account was chosen, **Then** its balance decreases by the amount and the ledger records the movement.
3. **Given** an existing purchase, **When** the user edits the amount or deletes it, **Then** the linked account balance is corrected.
4. **Given** the category chips, **Then** they come from the user's own onboarding categories with sensible defaults if none exist.

---

### User Story 4 - Plan screen (Priority: P2)

The user edits income, paydays, EF amounts, crypto cap, category limits and commitments; Home reflects the changes immediately.

**Why this priority**: the plan needs tuning after the first 30 days, but onboarding already seeds it.

**Independent Test**: change a category limit and the EF target on `/plan`, save, reload Home and see new progress numbers.

**Acceptance Scenarios**:

1. **Given** `/plan`, **When** the user changes values and saves, **Then** `PUT /api/profile` persists them and Home uses them.
2. **Given** an invalid amount (negative or non-numeric), **Then** the save is rejected with a visible message.

---

### User Story 5 - Account basics (Priority: P2)

A signed-in user can see their identity, change chat tone, open accounts, sign out, and recover a forgotten password.

**Why this priority**: needed for a second person to join and live with the app daily.

**Independent Test**: sign out returns to landing; sign in returns to Home/onboarding; forgot-password sends a reset link.

**Acceptance Scenarios**:

1. **Given** no session, **When** visiting `/home`, `/log`, `/plan` or `/onboarding`, **Then** redirect to `/auth/login`.
2. **Given** the landing or login page, **Then** there is no guest entry point.
3. **Given** the login page, **When** the user requests a reset link, **Then** Supabase sends it and the callback leads to a new-password screen.

### Edge Cases

- Saved profile is missing a field → defaults are used; Home never crashes on partial data.
- Profile table migration not applied yet → API returns a clear 503 and the UI shows "setup storage missing" instead of a blank screen.
- Amount `0`, negative, or with commas/spaces → rejected or normalised before save.
- User picks an account that was archived or deleted → transaction still saves without a wallet movement.
- Offline / server error on save → form keeps its values and shows an error; no optimistic fake balance.
- Two users on the same browser → every request carries the current session token; cached profile is not shared.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: System MUST store one profile per authenticated user with display name, currency, timezone, monthly take-home, two paydays, EF current/target, crypto cap %, category budgets (name, kind, limit) and commitments (name, amount, due day, kind).
- **FR-002**: System MUST persist `onboarding_complete` per user and redirect incomplete users to `/onboarding`.
- **FR-003**: System MUST let a user create, edit and delete a manual purchase transaction scoped to their `user_id`.
- **FR-004**: When an account (wallet) is chosen, creating/editing/deleting the transaction MUST update that wallet's balance and ledger.
- **FR-005**: Home MUST show this month's spend vs plan, needs/wants/giving split, EF progress, monthly commitments, and recent transactions, all computed from DB values.
- **FR-006**: Every primary screen MUST use the mobile-first dock (Home, Log, +, Chat, Plan) and follow the mobile-native baseline (dvh, safe areas, 16px inputs, hover only on fine pointers).
- **FR-007**: The app MUST work for multiple independent users; no user can read or write another user's profile, wallets, transactions, budgets or ledger (app filter + RLS).
- **FR-008**: System MUST NOT offer guest sign-in; protected pages redirect to login.
- **FR-009**: Login MUST allow requesting a password reset email; the callback MUST route to a reset-password page.
- **FR-010**: The existing chat page and its expense logging MUST keep working with the new navigation, and transactions it creates MUST appear in Log and Home.
- **FR-011**: System MUST normalise "today"/"this month" queries to `Asia/Manila` rather than the server's UTC clock.
- **FR-012**: Existing `/analytics` and `/wallets` routes MUST redirect to the new destinations (Home/Plan/Log) rather than remain separate tabs.

### Key Entities

- **User Profile**: per-user settings + onboarding answers; one JSON document keyed by `user_id`; includes `onboarding_complete` flag.
- **Transaction**: purchase or other money movement; belongs to one user; optional wallet name; appears in Log and analytics.
- **Wallet**: a place money sits (Cash, GCash, bank); owned by one user; balance kept in sync with transactions.
- **Budget**: legacy per-category monthly limit; kept for analytics compatibility with chat.
- **Plan snapshot**: derived on the client from profile + analytics; never stored.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: A new user can finish onboarding in under 2 minutes on a phone.
- **SC-002**: A returning user can log a cash expense in under 10 seconds from Home.
- **SC-003**: A second account cannot see any of the first account's data (verified by test).
- **SC-004**: `frontend` production build passes and backend test suite passes with no new failures.
- **SC-005**: No horizontal scrolling at 390px on Home, Log, Chat, Plan, Onboarding.
- **SC-006**: Editing or deleting a wallet-linked transaction leaves the wallet balance equal to its starting balance minus the sum of remaining purchases.

## Assumptions

- Supabase project is restored and the pending `transaction_type` migration is applied by the owner.
- Currency is PHP (₱) for both users; timezone is Asia/Manila.
- Grounded advisor context (feature 002) and Markets/Reminders (feature 003) come after this feature; Home/Plan leave room for their cards.
- The existing FastAPI backend on Vercel and Next.js frontend project stay in place.
