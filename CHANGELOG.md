# Changelog

## Unreleased · Admin analytics and order lifecycle (2 December 2026)

- Fix the Monitoring server error by selecting only required order fields. Reconcile orders in resumable batches of 100 against the matching Stripe environment, store payment time from Stripe, classify legacy test sessions across all order statuses, and report test, unlinked, expired, failed-check, and paid orders separately. Revenue and delivery actions exclude test session IDs even before the classification pass.

- Upload product images directly to Vercel Blob with short-lived server-issued tokens and post-upload image-signature checks, avoiding Vercel Function request-size limits while preserving admin authorization. Allow Vercel Blob storage and API endpoints in the browser CSP, derive upload extensions from the resolved image type, and re-verify Blob bytes before product records can reference them. Rate-limit product uploads per admin and retain completed images when a multi-file batch partially fails. Keep unchanged legacy image URLs editable while validating new image references.
- Normalize CHF prices, sale prices and shipping values to integer cents in the product form. Prevent Stripe test orders from clearing a guest browser cart, and reject webhook events whose Stripe mode conflicts with an order that has no recorded Checkout Session.
- Add embedded Vercel Web Analytics metrics for pageviews, visitors, daily traffic, popular pages, referrers, and shop events. Analytics credentials remain server-side; custom events contain no customer or order identifiers.
- Count product-page visits through a client-side Vercel event rather than writing analytics during server page rendering, so route caching does not suppress counts.
- Add admin order tracking from paid to shipped to delivered, with conditional status transitions and localized customer status labels. Revenue reporting now uses verified `paidAt` data so delivered orders remain included.
- Add a database migration for the `DELIVERED` status. Apply `npx prisma migrate deploy` before using delivery completion in a deployed database.
- Remove simulated mail orders, Stripe test checkout creation, and dashboard reset actions from Admin. Keep only the read-only Stripe overview and explicit Stripe payment reconciliation.
- Add Vercel Analytics environment setup and order lifecycle notes to the README.

## Unreleased · Admin review follow-up (2 December 2026)

- Make failed-payment badges high-contrast red and label them explicitly as payment failures.
- Count product-page visits through a rate-limited same-origin endpoint and show product view totals and rankings without requiring a Vercel API token. Keep Vercel's broader traffic dashboard linked from Admin.
- Add an idempotent cleanup migration for legacy `Product.stock` columns and return a clear admin-only message when product creation detects a database schema mismatch. Product and category creation now share one transaction.

## Unreleased · Checkout, privacy and security hardening (29 November 2026)

- Treat the catalog as made to order: remove stock tracking from the storefront, product editor and database schema. Aggregate guest cart quantities, cap each product at 20 units, and validate checkout totals.
- Keep customer carts intact until payment confirmation. The Stripe webhook removes only ordered product lines from the account cart, and the guest cart is cleared only after the success page reads a paid order. Success pages now reflect the actual order state.
- Remove guest placeholder accounts by allowing guest orders to have a null user reference. Include a data migration that detaches historical orders from old placeholder accounts and deletes those unused accounts.
- Secure product prices, visibility, cart mutations, upload scopes and public product responses. Upload file extensions now come from detected image bytes; upload failures return sanitized messages. Contact acknowledgments no longer repeat user-submitted text.
- Require order ownership before cancelling a Checkout Session. Preserve the current account email until a requested new address is verified, notify the old address, and make verification links require an explicit confirmation POST so scanners cannot consume them.
- Add database-backed shared rate limits, equalize the missing-account login path, remove repetitive per-login security emails, set logout cookie flags, and handle registration uniqueness races as 409 responses.
- Prevent production dashboard resets and restrict test resets to test orders. Stop making serial Stripe API calls during ordinary admin page views. Admin product counts now exclude archived products.
- Require an explicit strong `ADMIN_PASSWORD` to create the seeded admin and only change an existing admin password when that variable is set. Add migration baseline and security update migrations; declare `dotenv` directly and remove the unused Prisma config import.
- Upgrade Next.js to 16.4.6 and Nodemailer to 10.6.1, remove the unused Vercel CLI dependency, and update linting for Next.js 16.
- Validation performed with TypeScript, ESLint, mail-flow tests and a production build. Production database migration and live Stripe/mail behavior still require a backed-up deployment environment.

## Unreleased · Admin sign-in rollout recovery (2 December 2026)

- Keep authentication working if the app deploys before the `RateLimitBucket` migration. The limiter logs the missing table and temporarily uses per-instance limits until PostgreSQL migrations are applied.
- Limit login and session queries to the fields they use, avoiding unnecessary reads of password hashes and additive account columns.
- Keep the account profile readable if deployment precedes the `pendingEmail` column migration; email-change actions continue to require the database migration.

## Unreleased · Separate account, support and order mail senders (25 November 2026)

- Split transactional `From` addresses by purpose: account/welcome/security notifications use `MAIL_FROM_ACCOUNT` (info@ default), contact enquiries and acknowledgements use `MAIL_FROM_SUPPORT` (info@ default), and paid-order/customer and operator notifications use `MAIL_FROM_ORDER` (order@ default). The legacy `MAIL_FROM` is an order-only fallback.
- Keep operator recipient routing and reply-to handling unchanged; add regression tests for all three sender categories, update environment examples and setup/production instructions.
- Sending domain must be verified and SMTP aliases authorized; separate From addresses do not themselves guarantee inbox delivery.

This file records notable product, infrastructure, security and operational changes. Routine changes are grouped by feature rather than duplicated commit by commit; historical entries remain below.

## Unreleased · Shop manager mail routing and transactional presentation (PR #4, 25 November 2026)

- New operations-only recipient policy: each paid order and support enquiry is **always attempted** to `Alp.Kasemi@alps3Dp.ch`, independent of configured `ADMIN_ORDER_EMAIL` or `MAIL_SUPPORT_EMAIL`. Optional addresses receive their own deduplicated copies; the manager is also the support fallback when no additional mailbox is configured. Customer account, login, reset and verification links remain private.
- Per-recipient SHA-256-derived idempotency keys for Resend operator order notices prevent different operator recipients from sharing one deduplication key. Individual delivery attempts continue after failures, with sanitized partial-failure logging. A failed *optional* support copy does not make an enquiry already accepted for the designated manager appear unsent to the customer; a manager failure is reported.
- Reworked every HTML mail around the original website logo, a restrained white layout, compact typography, subtle separators and no oversized gradients. Subjects and copy are concise, with essential order number, purchased items, subtotal, shipping, total, delivery address, date, payment method and relevant account links. Plain-text alternatives remain available.
- Removed obsolete environment-based logo and gradient overrides to keep mail branding aligned with the website. Updated recipient regression tests, documentation, configuration examples, deployment checklist and mail deliverability recommendations.
- Mailbox/inbox placement and production sender authentication cannot be proven by repository tests. A persistent outbox/retry mechanism for post-payment mail remains outstanding.

## 2026-11-25 · Resend transport and account recovery (merged PR #2 and PR #3)

### Verification and account recovery hardening (PR #3)

- Added authenticated, rate-limited resend of an unreceived account-verification email, accessible in the account security page while the email remains unverified.
- Revoked old account-verification links on email address change to prevent an old inbox from verifying a newly configured address.
- Invalidated prior password-reset links when a new one is issued, atomically consumed a reset token to prevent concurrent reuse, and revoked all active sessions on a successful password change.
- Removed an unreliable session-count check that could send duplicate welcome emails on a later login. Registration remains the source of welcome + verification. The November 29 security hardening later removed routine login emails entirely to reduce unnecessary mail and login latency.
- Made order customer and operator notifications independent: a customer delivery failure no longer skips attempting the operator notification.
- Added safe simulated transport tests and route-level integration checks for registration, verification, reset, contact and signed Stripe webhook paths. No real recipient or live payment was used.
- Fixed double HTML escaping of display names in welcome and support messages.
- Registration now reports whether Resend accepted its verification message instead of always claiming mail was sent. Email address changes similarly explain when the new verification email could not be sent, while correctly reporting that the address was already changed.
- **Copilot review fixes:** Two concurrency races were closed after PR #3 review. User-row locking (`SELECT ... FOR UPDATE` within Prisma transactions) serializes email changes, verification resends and consumption, preventing stale links from verifying a changed address; the same lock serializes replacement of password-reset tokens across concurrent requests. Expanded integration tests exercise those races. This fix was merged in commit `6ed8f959`.
- **Important:** Provider acceptance, DNS authentication, recipient inbox placement and a durable order-mail retry queue remain separate external release requirements.

### Resend transport fixes (PR #2)

- Corrected transactional-mail provider selection: Resend now wins when `RESEND_API_KEY` is configured, with an explicit `MAIL_PROVIDER` override for SMTP.
- Handle Resend SDK `{ data, error }` results; rejected sends are no longer silently counted as successes. Sanitize error logging to avoid exposing customer addresses and reset links.
- Include a readable plain-text alternative for all transactional messages while retaining the existing site logo and branded HTML.
- Add Resend idempotency keys for Stripe customer and operator order notifications to reduce accidental duplicate provider sends within the documented 24-hour window.
- Document sender/domain verification, real mailbox destinations, contact and checkout tests, and the remaining lack of a durable post-payment email retry queue.
- Add isolated mail-provider regression tests and a GitHub Actions workflow for TypeScript and mail checks.

## 2026-11-24 · Vercel Web Analytics (merged PR #1)

- Integrated Vercel Web Analytics into the Next.js App Router root layout.
- Updated the analytics dependency and lockfile and restricted the Content Security Policy to allow the required Vercel analytics script and network endpoints.

## 2026-10-14 · Registration and order email consolidation

- Consolidated registration onboarding and verification into one customer email rather than sending two near-duplicate registration messages.
- Standardized order email composition through `sendOrderEmailsForOrder` across the Stripe webhook, admin test orders and Stripe reconciliation, including complete order line items and shipping details.
- Improved registration and password reset form feedback and extended the IONOS/SMTP setup notes. The earlier provider-precedence behavior was subsequently corrected in PR #2.

---

<p align="center"><img src="public/images/logo.jpeg" alt="Alp3D Shop Logo" width="72"></p>

All notable changes to Alp3D Shop are documented in this file.

## 2026-09-26

Storefront improvements: the product search now sits above the result grid, includes ranked live suggestions for product titles, descriptions, and categories, and supports keyboard navigation. Its suggestion panel uses an opaque theme surface. When filters are collapsed, the filter toggle shares a toolbar with search and the product grid expands to the full available width. The first three product-card images are requested eagerly at high priority; a theme-aware shimmer placeholder prevents a white flash while images load.

Theme and branding updates: the saved light/dark choice is now limited to an explicit user selection, otherwise the site follows the device preference and live system changes. Previously saved automatic values are ignored. The intro plays a short static version for reduced-motion users, repeats on a fresh visit, and skips an ordinary refresh. The Alps3Dp logo is registered as both the browser favicon and Apple touch icon. The Bestellen, Drucken, and Liefern icons now use contrasting theme-aware colors.

Admin payment reporting was corrected. A verified paid Checkout Session is no longer rejected solely because its customer email changed during Stripe Checkout. Admin-only dashboard and analytics requests reconcile batches of up to 20 oldest pending Stripe sessions when webhook delivery was missed, and the cancel return now expires its matching open session and marks the order failed. Checkout-session creation failures also mark their orders failed. Revenue and unit counts use paid Stripe orders and their payment timestamps, include shipped paid orders, and exclude manual/test orders; the dashboard separates paid and pending counts. Monitoring now sums clicks across all visible products rather than only the top four. Dashboard and monitoring data are checked against a server-side admin session before querying or reconciling orders.

## 2026-09-01

TWINT support was removed from the customer checkout, account area, and Stripe administration view. Alp3D Shop now creates Stripe Checkout sessions with card payments only. The checkout API enforces this server-side, so TWINT cannot be re-enabled through a direct request. Existing historical order data remains unchanged.

## 2026-08-24

This pass focused on Stripe webhook correctness across production, preview, and custom-domain environments.

The project now resolves its public base URL more carefully. Request-driven flows such as Stripe Checkout redirects no longer rely only on `APP_URL` or `NEXT_PUBLIC_APP_URL`; they prefer the actual host serving the request. That prevents Stripe test and live sessions from redirecting shoppers back to a stale preview domain when the storefront is being accessed through the real production host.

The Stripe admin overview was also improved so webhook detection is no longer falsely reported as missing when Stripe is already configured for the same `/api/webhooks/payment` path on a different domain. The admin panel now distinguishes between an exact match and a domain mismatch, shows the registered URL it found, and makes it clearer when the remaining issue is environment configuration rather than a broken webhook endpoint.

## 2026-08-20

A follow-up pass fixed a real, live bug: the storefront home page could show a raw browser error ("Unexpected end of JSON input") instead of the product grid whenever an API response wasn't valid JSON. The root cause was a widespread pattern across nearly every client-side data fetch (storefront, cart, checkout, account, auth, admin) that assumed `response.json()` always succeeds. All of these now go through one shared, defensive JSON parser (`src/lib/fetch-json.ts`) instead of each screen duplicating its own try/catch, so a bad response shows a proper error message instead of crashing. `getAppBaseUrl()`'s production fallback was also corrected to the canonical `www.alps3dp.ch` host. Product image uploads no longer force an incorrect `image/webp` content type on JPEG/PNG/GIF files; the content type is now derived from the actual file extension.

Major navigation and admin design overhaul.

Replaced the old logo with the new circular Alps3Dp mark (`public/images/logo.jpeg`) across the site header, sidebar, and social/share metadata. Replaced the top navbar with a left-hand sidebar (`src/components/site-sidebar.tsx`): primary links now show icons, the cart badge lives inline, and the account area (login, account settings, logout, theme toggle) is anchored to the bottom of the sidebar instead of a top-right dropdown. On small screens the sidebar collapses into a slim top bar with a slide-in drawer. The main content area shifts right (`md:ml-64`) to make room for it on desktop.

Introduced a violet accent (matching the reference dashboard design) for the sidebar, admin dashboard stat cards, and the admin product form, layered on top of the existing light/dark theme system rather than replacing it site-wide.

The storefront product filters are now collapsible via a "Filter" button with a custom hamburger icon (longer middle bar), instead of always being visible.

Simplified the admin "new/edit product" form into three clearly numbered sections - Produktbilder, Basisdaten, and Preis/Lager/Sichtbarkeit - so editing a product doesn't require scanning one long unlabeled grid of fields. The admin dashboard's stat cards gained a staggered fade-in and hover-lift animation.

## 2026-08-16

**Temporary:** the checkout's "please verify your email" requirement for signed-in customers is commented out in `src/app/api/checkout/route.ts` until mail delivery is configured, so checkout can be tested end to end without SMTP/Resend set up. Re-enable it once email is live.

Fixed two admin bugs that both stemmed from the same root cause: API routes throwing unhandled errors and returning a non-JSON response, which the admin UI then failed to parse ("Unexpected end of JSON input"). Deleting a product that had ever been ordered failed outright, because orders keep a database reference to their products; deletion now catches that case and returns a clear message asking to hide the product instead. Uploading images (including drag-and-drop) could hit the same class of failure if image storage wasn't configured. Both API routes now always return JSON, and the admin product screen parses responses defensively and shows a real error message instead of crashing. Deleting a product now also asks for confirmation first.

Reworked product deletion and visibility based on follow-up feedback. Deleting a product now always removes it from every list (storefront and admin), regardless of order history: if it was never ordered it's hard-deleted, otherwise it's soft-deleted (a new `Product.deletedAt` column) so past orders keep a valid reference in the background. The "hide" button no longer just pre-fills the edit form and waits for a manual save - clicking it now immediately toggles visibility, while the product still stays in the admin list (shown as "Versteckt") so it can be restored or edited later. All storefront and admin product queries now consistently exclude soft-deleted rows.

**Action required for production:** this adds a new nullable `deletedAt` column to the `Product` table. Apply it to the production database before relying on delete/hide in production (for example `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);`, or `prisma db push` if you've confirmed there's no unrelated schema drift to review first).

This update focused on checkout completeness, code clarity, and removing dead code.

Checkout now supports guest orders end to end: anonymous shoppers get a browser-side cart, can check out with any email address, and are no longer required to match a signed-in account's email. The invoice/manual payment option was removed in favor of Stripe card and TWINT only, and Stripe now redirects shoppers to dedicated, animated `/success` and `/failed` pages instead of back into the checkout form. Stripe configuration errors (for example, a publishable key pasted into the secret key field) are now detected and reported with an actionable message. Password resets now invalidate all existing sessions for the account, and transactional mail delivery fails loudly in production instead of silently no-op'ing when no provider is configured.

The codebase also received a documentation pass: business-critical modules (payments, checkout, the Stripe webhook, auth, sessions, rate limiting) gained explanatory comments, and confirmed-unused legacy code was removed, including the early demo-data placeholders in `src/lib/data.ts`, an unused integration-roadmap file, and dead helper functions in the client session hook's supporting module.

A follow-up pass the same day fixed a real bug and closed a security gap. Drag-and-drop image uploads in the admin product form could silently reject valid images: the browser-side filter only trusted `File.type`, which some Windows/browser combinations leave empty for dropped (as opposed to picked) files, so it now also falls back to checking the file extension. The cart page could briefly show a signed-in user's stale local guest-cart items if their server-side cart was empty, because it inferred guest status from an ambiguous empty-list response; it now checks the real session state first, matching how checkout already behaved. The account password- and email-change endpoints had no rate limiting despite verifying the current password, so both now enforce per-account limits, and changing the password now signs out every other active session. The storefront home page now uses time-based revalidation instead of querying the database on every request.

## 2026-07-10

This update focused on production readiness, documentation quality, and security hardening.

The project documentation was rewritten to be clearer for non-technical readers and to present the product in a more professional way. The README now explains the purpose of the website, the complete customer journey, and the technologies in use in a concise and human tone. Repository policy files were also rewritten to improve readability and consistency.

On the implementation side, checkout and payment handling were hardened. The checkout endpoint now enforces verified account email usage, webhook processing now verifies payment state and amount consistency before applying order state changes, and admin reset operations now require explicit confirmation and are rate-limited. File upload validation was strengthened with server-side signature checks for supported image types.

Deployment defaults were also adjusted to reduce operational risk. The Vercel build process no longer performs implicit database push/seed steps during standard production builds.
