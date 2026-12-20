# Notification campaigns

The API stores campaigns, recipient deliveries, recipient groups, per-user read states and preferences in MongoDB. The campaign worker runs in the API process and resumes scheduled work from stored records after restart. Run at least one API instance continuously for scheduled processing.

The admin page is `/notifications`. Its API endpoints are under `/api/platform-admin/notification-campaigns` and include `dashboard`, `groups`, `estimate`, campaign creation and listing, campaign details, `cancel` and `retry`.

## Providers

Push delivery uses the Expo project configured in the mobile app. Set `EXPO_PUSH_ACCESS_TOKEN` on the API when the Expo project requires it. Tickets and receipts are stored separately from provider confirmation. A successful Expo receipt confirms handoff to the underlying provider, and cannot prove display on a device. iOS notification images require a notification service extension.

Email uses the existing SMTP outbox. Configure `MAIL_ENABLED=true`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `MAIL_FROM_ADDRESS` and, when required, `SMTP_USER` and `SMTP_PASS`. Optional settings include `MAIL_FROM_NAME`, `MAIL_REPLY_TO`, `MAIL_TIMEOUT_MS` and `MAIL_MAX_RETRIES`. SMTP acceptance does not confirm inbox delivery. The existing SMTP transport has no bounce webhook integration.

User email addresses are optional. Employees can maintain them in employee management. For owners without a user email, campaigns use the business email when present. Recipients without a usable contact are recorded as failed.

## Verification limits

Use a dedicated test database, Expo project and SMTP account for end-to-end verification. Physical device display, SMTP inbox delivery and bounce handling cannot be established by the mocked smoke tests. An interrupted push submission can have an unknown outcome and is not automatically resubmitted.
