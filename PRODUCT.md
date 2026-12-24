# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

All of these groups matter equally (confirmed by the owner, 2026-11-24):

- **Patients and relatives**: on their own phones, while waiting in the hospital or from home. They follow their queue on `/track` (hospital LAN) or the online site (queonline.pages.dev). They need to know how many people are ahead, how long the wait is and where to go next. Many are elderly.
- **Counter and room staff**: on the `/staff` page on a PC at their counter, all day. They call next (Space), recall (R), start, finish, skip and route patients on (exam → cashier → pharmacy). Speed and not making mistakes come first.
- **Waiting-room TV** (`/display`): viewed from across the room. It shows the number just called, the room, the recently called list and a ticker, with a Thai voice announcement.
- **Kiosk** (`/kiosk`, touch screen): patients take a ticket (department → patient type → printed slip with QR).
- **Admins and executives**: set-up pages (departments, rooms, doctors, HIS stations, printers, voice, displays, online sync) and `/dashboard` with KPIs.

## Product Purpose

Qdee (คิวดี) is a real-time queue system for Thai hospitals. All screens stay in sync over WebSocket. Success means patients wait with less anxiety and fewer questions at the counter, and staff call the right patient to the right room without extra work.

## Positioning

- **Connected to the HIS (BITHIS)**: tickets are issued and patients moved between stations automatically from HIS data. A patient moved in the HIS no longer counts in the waiting line.
- **Online tracking that respects PDPA**: patients find their queue online by HN or ID card. HN, ID and name never leave the hospital; only keyed hashes (HMAC lookup keys) do.
- **Works without internet**: runs on the hospital LAN with pre-recorded Thai voice clips (a fixed room-name vocabulary).
- **Multi-branch network**: Pakkred 24191, Amata 40750, Laem Chabang 11854. Each branch keeps its own settings.

## Operating Context

- The hospital server runs Node/Express under PM2, on SQL Server (database MediQ) or JSON files in demo mode.
- The online server (SMARTTRACKING) receives snapshots. The Vue 3 + Vite frontend is also built standalone for Cloudflare Pages.
- Updates ship as zip files that never contain `config.json` or `.env`.
- Screens: patients' phones (often small, older Android), counter PCs, large TVs at a distance, and kiosk touch screens.

## Capabilities and Constraints

- All visible text is Thai. The brand name is "Qdee". Older technical names (MediQ) stay in code, file names and the database.
- The tracking page colours are ONE theme per hospital, chosen by an admin. The 10 theme ids are light, dark, lightgreen, green, navygold, purple, ocean, warm, pink and contrast (`frontend/src/trackTheme.js`, `displayThemes.js`). Patients cannot change it.
- Design must work through CSS variables on `:root` and `data-theme`. Hard-coded colours break the admin theme.
- Each branch sets its own data. Defaults must never overwrite a site's real settings.
- No external fonts or CDNs are allowed on the hospital LAN screens (offline).

## Brand Commitments

- Name: Qdee (คิวดี). Brand history: MediQ → ASPMediQ → Qdee; the change applies to visible text only.
- Voice: polite Thai (ครับ/ค่ะ style), short and clear, no jargon for patients.

## Evidence on Hand

- Real screens are in `frontend/src/views/`.
- No testimonials, statistics or case studies are on hand. Do not invent any.

## Product Principles

1. The patient always knows three things at a glance: their number, how many are ahead and where to go.
2. Staff actions are fast, keyboard-friendly and hard to get wrong.
3. Privacy first: nothing identifying leaves the hospital.
4. Offline-first: every screen must work on the LAN with no internet.
5. One look per hospital: theming goes through the admin's theme, never per-page hard-coded colours.

## Accessibility & Inclusion

- WCAG 2.1 AA is the required standard (owner's choice): contrast, focus visibility and touch-target size.
- AA must hold for every one of the 10 admin themes, not only the default.
- Elderly patients are a large share of users. Thai script needs generous line height and size.
