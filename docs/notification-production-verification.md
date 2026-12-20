# Notification production verification

## Assessment

Production approval remains **BLOCKED**. Local results below do not establish real provider delivery or deployment health.

| Requirement | Classification | Evidence or dependency |
| --- | --- | --- |
| API and admin TypeScript | VERIFIED | Local TypeScript checks passed |
| Mobile TypeScript and platform export | VERIFIED | TypeScript passed; Expo exported Android, iOS and web bundles |
| API production build | VERIFIED | Nest production build passed |
| Notification, email and navigation smoke tests | VERIFIED | All three local smoke tests passed |
| Isolated MongoDB integration | VERIFIED | Temporary MongoDB suite passed with simulated provider responses |
| Multi-device campaigns | VERIFIED | Temporary MongoDB integration test with simulated Expo tickets and receipts, independent invalid registration, retry and one user-level recipient |
| Email outcomes | VERIFIED | Local database test of internal event mapping, duplicate suppression, ordering and campaign status updates |
| Real email delivery | BLOCKED | No selected webhook provider or configured external event adapter |
| Subscription renewal payments | BLOCKED | Existing plan changes set payment to unpaid. No authoritative renewal payment event is exposed |
| Subscription expiry | IMPLEMENTED, NOT VERIFIED | Existing expiry worker records an expiry notification |
| Admin production build | IMPLEMENTED, NOT VERIFIED | The local build stopped during page-data collection because local `BETTER_AUTH_URL` is unset. The user reports the Vercel environment is configured. No Vercel build result was available to verify |
| Admin proxy and authentication | BLOCKED | Authorized reviewer must verify deployment configuration and actual integration |
| Worker deployment | IMPLEMENTED, NOT VERIFIED | Workers run in the API process. Deployment and restart behavior need environment verification |
| Android push | IMPLEMENTED, NOT VERIFIED | Physical device and real Expo credentials required |

## Payment and subscription events

The payment worker scans persisted states, deduplicates by payment and outcome, and uses notification preferences. Posted and reconciled payments produce confirmations. Failed, reversed and refunded states produce their respective notices. Pending states produce none. The first scan starts at deployment time and intermediate changes between scans can be missed.

The subscription plan operation sets payment to unpaid. Its notice now describes the plan change without implying payment or renewal. Expiry is recorded from the subscription state. Successful renewal, failed renewal, retry and recovery notifications require a payment provider or persisted lifecycle source that associates an authoritative payment with the subscription. No such source was identified in the current workflow.

## Push delivery

Each campaign has one user-level recipient record per channel. Push delivery expands to separate device records with independent leases, attempts, Expo tickets and receipts. Duplicate tokens within the recipient are suppressed. Invalid registrations are marked inactive until registration refreshes them. User inbox records remain per user. Dashboard user counts and device counts are separate.

Expo acceptance and provider confirmation do not prove device display. An interrupted submission can have an unknown outcome and is not automatically resubmitted. Existing in-flight legacy tickets continue through the previous receipt path.

## Email outcomes

SMTP records message identifiers and response codes. Acceptance means the SMTP server accepted the message. It does not establish inbox placement.

The internal `EmailDeliveryEvent` interface and `recordDeliveryEvent` method support delivered, bounced, rejected and complaint outcomes keyed by provider and message ID. Events are deduplicated and older outcomes do not replace newer ones. Campaign workers periodically reflect outcomes in recipient status. Tests use simulated events.

An external provider adapter is still required. Set `MAIL_PROVIDER` to the configured provider name so outbox message IDs can be matched to events. Map documented event identifiers and timestamps and submit only verified events to the internal method. An authorized reviewer must implement and verify the provider's authenticity mechanism. Configure the selected provider's event subscription and credentials in the deployment environment. No public webhook endpoint is enabled here. Provider delivery means the provider's documented delivery milestone, not confirmed inbox placement.

## Worker deployment

Build the shared package and API using the repository's pnpm workspace commands, then run `pnpm --filter @vbo/api start:prod` from the repository root. The production launcher requires the API build output and shared runtime. Keep the API process running under the deployment supervisor independently of browser sessions.

Provide the deployment's MongoDB connection and database name. Push uses the Expo project configured in the mobile build and `EXPO_PUSH_ACCESS_TOKEN` when required. Email uses `MAIL_ENABLED`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `MAIL_FROM_ADDRESS` and the provider's required SMTP credentials. Keep credentials in the deployment secret store.

Campaign and payment workers poll every five seconds. Campaign expansion uses batches of 250 users, push batches contain up to 100 messages, and email processing uses bounded batches. MongoDB records retain scheduled work across restarts. Claims use leases; expired in-flight push submissions become unknown to avoid automatic duplicate sends. Transient failures retry with backoff up to the attempt limit. Multiple API instances may run workers, so verify lease recovery and provider outcomes under deployment load.

Require a healthy API and database connection, recent campaign and payment worker timestamps, and monitoring of failed or unknown deliveries and growing queue age. The dashboard exposes campaign worker health and error summaries. Verify email worker operation when mail is enabled. Perform a scheduled campaign and controlled restart in staging before deployment approval.

## Admin build

The example environment lists `BETTER_AUTH_URL`, `ADMIN_PUBLIC_URL` and `ADMIN_API_BASE_URL`. The supplied public Admin URL is `https://biz-pro-admin.vercel.app`. The user reports that the Vercel environment already has its values configured. Those remote values do not populate a local shell build, and no remote build result was available here. The API base URL and callback configuration still need deployment verification. The alternate `DIRA_NEXT_BUILD_DIR` avoids the earlier local output-directory failure. Authentication settings and proxy verification remain with the authorized reviewer.

## Local verification

Run `apps/api/test/run-notification-integration.ps1` with `mongod` on PATH. It starts a temporary local instance and uses a fresh test database. Provider responses are simulated. The suite covers campaign creation, targeting, schedule and restart recovery, cancellation, retry, push receipts, independent device failures, email outcomes, read states, preferences, low-stock recovery and persisted payment states. Registration, employee creation and subscription lifecycle integration coverage remains outstanding.

## Physical Android procedure

Use an installed Android development or production build linked to a dedicated Expo project, with the project's Android push credentials configured by its owner. Use test accounts and a staging API with push delivery enabled. Record device model, OS, build identifier and timestamps without recording tokens.

| Scenario | Expected result |
| --- | --- |
| Permission | Android permission prompt appears where required and denial is handled |
| Registration and refresh | Device registers and refreshed token replaces the previous token |
| Foreground, background, terminated | Push appears in each supported state |
| Actions and deep links | Correct destination and referenced invoice open |
| Mark as read | Per-user read state and unread count update |
| Multiple devices | Each eligible device receives a push and recipient count stays at one per user |
| Logout and switching accounts | Delivery follows the current account and business |
| Invalid registration | Only the invalid device is retired |

Physical execution remains outstanding. Record each observed result before approving deployment.
