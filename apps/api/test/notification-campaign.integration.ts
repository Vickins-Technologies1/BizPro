import "reflect-metadata";
import assert from "node:assert/strict";
import mongoose, { type Schema } from "mongoose";
import { Business, BusinessSchema, BusinessNotification, BusinessNotificationSchema, Device, DeviceSchema, Payment, PaymentSchema, Product, ProductSchema, Subscription, SubscriptionSchema, User, UserSchema } from "../src/modules/schemas";
import { NotificationPreference, NotificationPreferenceSchema, NotificationReadState, NotificationReadStateSchema } from "../src/modules/notifications/notification-state.schema";
import { CampaignDelivery, CampaignDeliverySchema, CampaignPushDelivery, CampaignPushDeliverySchema, NotificationCampaign, NotificationCampaignSchema, NotificationRecipientGroup, NotificationRecipientGroupSchema } from "../src/modules/notifications/campaign.schemas";
import { NotificationWorkerCheckpoint, NotificationWorkerCheckpointSchema, PaymentNotificationEvent, PaymentNotificationEventSchema } from "../src/modules/notifications/payment-events.schema";
import { CampaignService } from "../src/modules/notifications/campaign.service";
import { NotificationsService } from "../src/modules/notifications/notifications.service";
import { PaymentEventsWorker, paymentNotificationState } from "../src/modules/notifications/payment-events.worker";
import { EmailOutbox, EmailOutboxSchema } from "../src/modules/email/email.schemas";
import { EmailService } from "../src/modules/email/email.service";

async function main() {
  const uri = process.env.NOTIFICATION_TEST_MONGODB_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri)) throw new Error("An isolated loopback MongoDB test instance is required.");
  const connection = await mongoose.createConnection(uri, { dbName: `dira_notification_test_${Date.now()}`, serverSelectionTimeoutMS: 15000 }).asPromise();
  const definitions: Array<[string, Schema]> = [
    [Business.name, BusinessSchema], [BusinessNotification.name, BusinessNotificationSchema], [Device.name, DeviceSchema], [Payment.name, PaymentSchema],
    [Product.name, ProductSchema], [Subscription.name, SubscriptionSchema], [User.name, UserSchema], [NotificationPreference.name, NotificationPreferenceSchema],
    [NotificationReadState.name, NotificationReadStateSchema], [NotificationCampaign.name, NotificationCampaignSchema], [CampaignDelivery.name, CampaignDeliverySchema], [CampaignPushDelivery.name, CampaignPushDeliverySchema],
    [NotificationRecipientGroup.name, NotificationRecipientGroupSchema], [NotificationWorkerCheckpoint.name, NotificationWorkerCheckpointSchema], [PaymentNotificationEvent.name, PaymentNotificationEventSchema], [EmailOutbox.name, EmailOutboxSchema]
  ];
  const models = Object.fromEntries(definitions.map(([name, schema]) => [name, connection.model(name, schema)]));
  const m = (name: string) => models[name]!;
  try {
    await Promise.all(Object.values(models).map((model) => model.init()));
    const email: any = { isEnabled: () => false };
    const campaigns: any = new CampaignService(m(NotificationCampaign.name), m(CampaignDelivery.name), m(NotificationRecipientGroup.name), m(User.name), m(Business.name), m(Subscription.name), m(Device.name), m(BusinessNotification.name), m(NotificationPreference.name), email, m(NotificationWorkerCheckpoint.name), m(CampaignPushDelivery.name));
    const inbox: any = new NotificationsService(m(BusinessNotification.name), m(Device.name), m(NotificationReadState.name), m(NotificationPreference.name), m(Product.name), m(User.name), m(Business.name), email, { enqueueNotification: async () => undefined });
    const user = await m(User.name).create({ businessId: "biz", fullName: "Owner", role: "owner", isActive: true });
    const other = await m(User.name).create({ businessId: "biz", fullName: "Employee", role: "cashier", isActive: true });
    const shared = await inbox.createNotification({ businessId: "biz", title: "Shared", body: "Update", category: "business", dedupeKey: "shared-test" });
    await inbox.markRead("biz", String(user._id), String(shared._id));
    assert.ok((await inbox.listInboxPage("biz", String(user._id), { page: 1, pageSize: 20 })).items[0].readAt);
    assert.equal((await inbox.listInboxPage("biz", String(other._id), { page: 1, pageSize: 20 })).unreadCount, 1);
    await inbox.markUnread("biz", String(user._id), String(shared._id));
    assert.equal((await inbox.listInboxPage("biz", String(user._id), { page: 1, pageSize: 20 })).unreadCount, 1);
    await inbox.markAllRead("biz", String(user._id));
    assert.equal((await inbox.listInboxPage("biz", String(user._id), { page: 1, pageSize: 20 })).unreadCount, 0);
    await inbox.setPreferences("biz", String(user._id), { push: false });
    assert.equal((await inbox.getPreferences("biz", String(user._id))).push, false);

    const productId = new mongoose.Types.ObjectId();
    await m(Product.name).collection.insertOne({ _id: productId, businessId: "biz", name: "Tea", stockOnHand: 2, lowStockThreshold: 5 });
    const stock = { businessId: "biz", productId: String(productId), productName: "Tea", stockOnHand: 2, threshold: 5 };
    await inbox.createLowStockNotification(stock);
    await inbox.createLowStockNotification(stock);
    const product = await m(Product.name).findById(productId);
    product!.stockOnHand = 10;
    await product!.save({ validateBeforeSave: false });
    product!.stockOnHand = 2;
    await product!.save({ validateBeforeSave: false });
    await inbox.createLowStockNotification(stock);
    assert.equal(await m(BusinessNotification.name).countDocuments({ category: "inventory" }), 2);

    assert.equal((await campaigns.estimate({ type: "owners" })).count, 1);
    assert.equal((await campaigns.estimate({ type: "employees" })).count, 1);
    const scheduledAt = new Date(Date.now() + 60000).toISOString();
    const input = { name: "Scheduled", submissionKey: "test-campaign", channels: ["push"], content: { title: "Update", body: "Hello" }, audience: { type: "all_users" }, scheduledAt };
    const campaign = await campaigns.create(input, "admin");
    await assert.rejects(() => campaigns.create(input, "admin"));
    await campaigns.expandNext();
    assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(campaign._id) }), 0);
    await campaigns.cancel(String(campaign._id));
    assert.equal((await campaigns.detail(String(campaign._id), 1, 20)).campaign.status, "cancelled");
    const immediate = await campaigns.create({ ...input, submissionKey: "immediate", scheduledAt: new Date().toISOString() }, "admin");
    await campaigns.expandNext();
    assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(immediate._id) }), 2);
    await m(CampaignDelivery.name).updateOne({ campaignId: String(immediate._id) }, { $set: { status: "failed" } });
    assert.equal((await campaigns.retry(String(immediate._id))).retried, 1);

    await m(CampaignDelivery.name).updateMany({}, { $set: { status: "skipped" } });
    await m(Device.name).create({ businessId: "biz", userId: String(other._id), deviceName: "Android", platform: "android", pushToken: "test-token" });
    const push = await campaigns.create({ ...input, submissionKey: "push-test", scheduledAt: new Date().toISOString(), audience: { type: "users", ids: [String(other._id)] } }, "admin");
    await campaigns.expandNext();
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "ticket-1" }] }), { status: 200 });
      await campaigns.processPush();
      assert.equal(await m(CampaignPushDelivery.name).countDocuments({ campaignId: String(push._id), status: "receipt_pending", providerId: "ticket-1" }), 1);
      await m(CampaignPushDelivery.name).updateOne({ campaignId: String(push._id) }, { $set: { availableAt: new Date() } });
      globalThis.fetch = async () => new Response(JSON.stringify({ data: { "ticket-1": { status: "ok" } } }), { status: 200 });
      await campaigns.pollReceipts(m(CampaignPushDelivery.name));
      await campaigns.syncPushRecipients();
      assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(push._id), status: "provider_confirmed" }), 1);

      const retryCampaign = await campaigns.create({ ...input, submissionKey: "retry-limit", scheduledAt: new Date().toISOString(), audience: { type: "users", ids: [String(other._id)] } }, "admin");
      await campaigns.expandNext();
      globalThis.fetch = async () => new Response("", { status: 503 });
      for (let attempt = 0; attempt < 5; attempt++) {
        await campaigns.processPush();
        await m(CampaignPushDelivery.name).updateMany({ campaignId: String(retryCampaign._id), status: "queued" }, { $set: { availableAt: new Date() } });
      }
      const exhausted = await m(CampaignPushDelivery.name).findOne({ campaignId: String(retryCampaign._id) });
      assert.equal(exhausted!.status, "failed");
      assert.equal(exhausted!.attempts, 5);
      assert.equal(exhausted!.attemptHistory.length, 5);

      const invalidCampaign = await campaigns.create({ ...input, submissionKey: "invalid-device", scheduledAt: new Date().toISOString(), audience: { type: "users", ids: [String(other._id)] } }, "admin");
      await campaigns.expandNext();
      globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ status: "error", details: { error: "DeviceNotRegistered" } }] }), { status: 200 });
      await campaigns.processPush();
      assert.equal(await m(CampaignPushDelivery.name).countDocuments({ campaignId: String(invalidCampaign._id), status: "failed", errorCode: "DeviceNotRegistered" }), 1);
      assert.ok((await m(Device.name).findOne({ userId: String(other._id) }))!.pushTokenInvalidAt);

      await m(Device.name).create([
        { businessId: "biz", userId: String(other._id), deviceKey: "phone", deviceName: "Phone", platform: "android", pushToken: "phone-token" },
        { businessId: "biz", userId: String(other._id), deviceKey: "tablet", deviceName: "Tablet", platform: "android", pushToken: "tablet-token" }
      ]);
      const multi = await campaigns.create({ ...input, submissionKey: "multi-device", scheduledAt: new Date().toISOString(), audience: { type: "users", ids: [String(other._id)] } }, "admin");
      await campaigns.expandNext();
      globalThis.fetch = async (_url, init) => {
        const messages = JSON.parse(String(init?.body)) as Array<{ to: string }>;
        return new Response(JSON.stringify({ data: messages.map((message) => message.to === "phone-token"
          ? { status: "ok", id: "phone-ticket" } : { status: "error", details: { error: "DeviceNotRegistered" } }) }), { status: 200 });
      };
      await campaigns.processPush();
      assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(multi._id) }), 1);
      assert.equal(await m(CampaignPushDelivery.name).countDocuments({ campaignId: String(multi._id) }), 2);
      await m(CampaignPushDelivery.name).updateMany({ campaignId: String(multi._id), status: "receipt_pending" }, { $set: { availableAt: new Date() } });
      globalThis.fetch = async () => new Response(JSON.stringify({ data: { "phone-ticket": { status: "ok" } } }), { status: 200 });
      await campaigns.pollReceipts(m(CampaignPushDelivery.name));
      await campaigns.syncPushRecipients();
      const deviceOutcomes = await m(CampaignPushDelivery.name).find({ campaignId: String(multi._id) }).select("status errorCode providerId").lean();
      assert.equal(await m(CampaignPushDelivery.name).countDocuments({ campaignId: String(multi._id), status: "provider_confirmed" }), 1, JSON.stringify(deviceOutcomes));
      assert.equal(await m(CampaignPushDelivery.name).countDocuments({ campaignId: String(multi._id), status: "failed" }), 1);
      const multiDetail = await campaigns.detail(String(multi._id), 1, 20);
      assert.equal(multiDetail.total, 1);
      assert.equal(multiDetail.deviceCounts.reduce((sum: number, row: { count: number }) => sum + row.count, 0), 2);
      assert.equal((await campaigns.retry(String(multi._id))).retried, 1);
      await campaigns.processPush();
      assert.equal(await m(CampaignPushDelivery.name).countDocuments({ campaignId: String(multi._id), status: "provider_confirmed" }), 1);
    } finally { globalThis.fetch = originalFetch; }

    const smtp: any = new EmailService(m(EmailOutbox.name), { get: (key: string) => ({ SMTP_HOST: "localhost", MAIL_FROM_ADDRESS: "test@example.com" } as Record<string, string>)[key] } as any);
    smtp.transporter = { sendMail: async () => ({ messageId: "test-message", response: "250 Accepted", rejected: [] }) };
    const mail = await m(EmailOutbox.name).create({ to: "test@example.com", template: "campaign", idempotencyKey: "email-test", state: "processing", variables: { subject: "Update", message: "Hello" } });
    await smtp.deliver(mail);
    const accepted = await m(EmailOutbox.name).findById(mail._id);
    assert.equal(accepted!.state, "sent");
    assert.equal(accepted!.providerMessageId, "test-message");
    assert.equal(accepted!.smtpResponseCode, 250);
    const rejected = await m(EmailOutbox.name).create({ to: "test@example.com", template: "campaign", idempotencyKey: "email-rejected", state: "processing" });
    smtp.transporter = { sendMail: async () => { throw Object.assign(new Error("Rejected"), { responseCode: 550, code: "EENVELOPE" }); } };
    await smtp.deliver(rejected);
    assert.equal((await m(EmailOutbox.name).findById(rejected._id))!.state, "failed");
    assert.equal((await m(EmailOutbox.name).findById(rejected._id))!.smtpResponseCode, 550);
    const providerMail = await m(EmailOutbox.name).create({ to: "test@example.com", template: "campaign", idempotencyKey: "provider-event", state: "sent", providerName: "test-provider", providerMessageId: "provider-message" });
    const event = { provider: "test-provider", messageId: "provider-message", eventId: "event-1", outcome: "delivered", occurredAt: new Date() };
    assert.equal((await smtp.recordDeliveryEvent(event)).matched, true);
    assert.equal((await smtp.recordDeliveryEvent(event)).matched, false);
    await smtp.recordDeliveryEvent({ ...event, eventId: "older-event", outcome: "bounced", occurredAt: new Date(0) });
    assert.equal((await m(EmailOutbox.name).findById(providerMail._id))!.deliveryOutcome, "delivered");
    await smtp.recordDeliveryEvent({ ...event, eventId: "complaint-event", outcome: "complaint", occurredAt: new Date(Date.now() + 1000) });
    assert.equal((await m(EmailOutbox.name).findById(providerMail._id))!.deliveryOutcome, "complaint");
    await m(CampaignDelivery.name).create({ campaignId: String(push._id), userId: String(user._id), businessId: "biz", channel: "email", status: "provider_accepted", providerId: String(providerMail._id), availableAt: new Date() });
    campaigns.email = smtp;
    await campaigns.processEmail();
    assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(push._id), channel: "email", status: "failed", errorCode: "complaint" }), 1);

    assert.equal(paymentNotificationState("reconciliation_pending"), null);
    assert.equal(paymentNotificationState("reconciled"), "confirmed");
    assert.equal(paymentNotificationState("failed"), "failed");
    assert.equal(paymentNotificationState("reversed"), "reversed");
    const worker: any = new PaymentEventsWorker(m(Payment.name), m(NotificationWorkerCheckpoint.name), m(PaymentNotificationEvent.name), inbox);
    await worker.scan();
    await m(Payment.name).create({ businessId: "biz", method: "cash", status: "paid", paymentState: "posted", amount: 12, currency: "KES" });
    await worker.scan();
    assert.equal(await m(PaymentNotificationEvent.name).countDocuments({ state: "confirmed" }), 1);
    await worker.deliverOne();
    assert.equal(await m(PaymentNotificationEvent.name).countDocuments({ status: "completed" }), 1);
    assert.equal(await m(BusinessNotification.name).countDocuments({ category: "payment" }), 1);
    await m(Payment.name).updateOne({ paymentState: "posted" }, { $set: { paymentState: "refunded" } });
    await worker.scan();
    await worker.deliverOne();
    assert.equal(await m(PaymentNotificationEvent.name).countDocuments({ state: "refunded", status: "completed" }), 1);

    const due = await campaigns.create({ ...input, submissionKey: "restart-scheduled", scheduledAt: new Date(Date.now() + 60000).toISOString() }, "admin");
    await campaigns.expandNext();
    assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(due._id) }), 0);
    await m(NotificationCampaign.name).updateOne({ _id: due._id }, { $set: { scheduledAt: new Date(Date.now() - 1000) } });
    const restarted = new CampaignService(m(NotificationCampaign.name), m(CampaignDelivery.name), m(NotificationRecipientGroup.name), m(User.name), m(Business.name), m(Subscription.name), m(Device.name), m(BusinessNotification.name), m(NotificationPreference.name), email, m(NotificationWorkerCheckpoint.name), m(CampaignPushDelivery.name)) as any;
    await restarted.expandNext();
    await restarted.expandNext();
    assert.equal(await m(CampaignDelivery.name).countDocuments({ campaignId: String(due._id) }), 2);
    console.log("Isolated MongoDB notification integration checks passed.");
  } finally { await connection.close(); }
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
