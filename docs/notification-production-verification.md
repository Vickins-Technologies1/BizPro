# Notification production verification

## Payment events

The API payment worker scans persisted payment states and queues deduplicated notification events. Posted and reconciled payments produce confirmations. Failed, reversed and refunded states produce their respective notices. Pending states produce none. Notifications retain business and payment references and use the existing push and email preferences.

The first scan starts at deployment time. The worker observes current stored states, so transitions occurring entirely between scans can be missed. The existing subscription workflow does not provide an authoritative successful renewal payment event. Subscription payment and renewal notifications require that source before they can be verified.

## Email outcomes

SMTP acceptance records the provider message identifier and response information available from the transport. Acceptance means the SMTP server accepted the message. Inbox placement, bounce and complaint outcomes are unavailable through the current transport.

For a provider with delivery webhooks, connect its event feed to an adapter that maps provider message IDs to outbox records. Persist event IDs for deduplication and apply delivered, bounced, rejected and complaint outcomes to the corresponding campaign recipients. Keep temporary failures eligible for retry and mark permanent failures terminal. Verify this mapping with the selected provider's test environment before reporting delivery.

## Operations and local verification

The API process runs campaign and payment workers. Run an API instance continuously and monitor the notification dashboard for worker timestamps, errors and recipient attempt history. An interrupted push submission may have an unknown outcome and is not automatically resubmitted.

Campaign push delivery currently selects the most recently seen registered device for each user. Delivery to every registered device is not implemented. The campaign delivery record is keyed by user and channel.

On Windows, run `apps/api/test/run-notification-integration.ps1` with MongoDB's `mongod` on PATH. The runner creates a temporary local instance and test database. Provider responses in this test are simulated. Production scheduling, restarts and external provider delivery still require environment verification.

The local test covers campaign targeting, estimates, cancellation, retry, push tickets and receipts, invalid registrations, retry exhaustion, SMTP acceptance and rejection, read states, preferences, low-stock recovery and persisted payment states. Registration, employee creation and subscription lifecycle integration tests remain outstanding.

The admin build supports a separate output directory through `DIRA_NEXT_BUILD_DIR`. A production build requires the deployment's configured `BETTER_AUTH_URL`. The alternate output directory allowed compilation in the local check, with page-data collection stopping on the missing setting.

## Physical Android verification

All items below remain unverified on a physical device. Use a dedicated Expo project, test accounts and an installed development or production build.

| Scenario | Expected result |
| --- | --- |
| Android permission | Prompt appears where required and denial is handled |
| Registration and token refresh | Current token is registered and refreshed token replaces it |
| Foreground, background and terminated app | Test push appears in each supported state |
| Action buttons and deep links | Correct destination opens |
| Invoice navigation | Referenced invoice opens for the intended account |
| Mark as read | Read state and unread count update for the user |
| Multiple devices | Each registered device receives the intended notification |
| Logout and account switching | Notifications follow the current account and business |
| Invalid token | Provider rejection is recorded and invalid registration is retired |

Record device model, OS version, build identifier, test account, observed result and timestamp for each run. Avoid including push tokens in the report.
