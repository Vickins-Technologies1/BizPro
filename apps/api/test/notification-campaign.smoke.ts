import assert from "node:assert/strict";
import { CampaignService } from "../src/modules/notifications/campaign.service";
import { renderEmail } from "../src/modules/email/email-templates";
import { NotificationsService } from "../src/modules/notifications/notifications.service";

async function main() {
  const rendered = renderEmail("campaign", { subject: "Release notes", message: "<strong>New reports</strong>", plainText: "New reports" });
  assert.equal(rendered.subject, "Release notes");
  assert.match(rendered.html, /<strong>New reports<\/strong>/);
  assert.match(rendered.text, /New reports/);

  const inbox: any = Object.create(NotificationsService.prototype);
  inbox.readStateModel = { find: ({ userId }: { userId: string }) => ({ lean: async () => userId === "one" ? [{ notificationId: "shared", readAt: new Date() }] : [] }) };
  const shared = [{ _id: "shared", audienceUserId: null, readAt: new Date() }];
  assert.ok((await inbox.withReadStates(shared, "business", "one"))[0].readAt);
  assert.equal((await inbox.withReadStates(shared, "business", "two"))[0].readAt, null);
  let shortage = false;
  const alerts: string[] = [];
  inbox.productModel = { findOneAndUpdate: () => ({ lean: async () => shortage ? null : (shortage = true, { _id: "product" }) }) };
  inbox.createNotification = async (input: { dedupeKey: string }) => { alerts.push(input.dedupeKey); };
  const stock = { businessId: "business", productId: "product", productName: "Tea", stockOnHand: 2, threshold: 5 };
  await inbox.createLowStockNotification(stock);
  await inbox.createLowStockNotification(stock);
  assert.equal(alerts.length, 1);
  shortage = false;
  await inbox.createLowStockNotification(stock);
  assert.equal(alerts.length, 2);
  assert.notEqual(alerts[0], alerts[1]);

  const service: any = Object.create(CampaignService.prototype);
  const query = (value: unknown) => ({ lean: async () => value, select() { return this; }, sort() { return this; } });
  const updates: Array<{ filter: any; update: any }> = [];
  const job = { _id: "delivery", campaignId: "campaign", businessId: "business", userId: "user", deviceId: "device", attempts: 1 };
  let claimed = false;
  service.pushDeliveries = { findOneAndUpdate: async () => { if (claimed) return null; claimed = true; return job; }, updateOne: async (filter: unknown, update: unknown) => { updates.push({ filter, update }); } };
  service.campaigns = { findById: () => query({ content: { title: "Update", body: "Hello", category: "business" } }) };
  service.devices = { findOne: () => query({ _id: "device", pushToken: "test-token" }) };
  service.preferences = { findOne: () => query(null) };
  service.notifications = { findOneAndUpdate: async () => ({ _id: "notification" }) };
  service.deliveries = { updateOne: async (filter: unknown, update: unknown) => { updates.push({ filter, update }); } };
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ status: "ok", id: "ticket" }] }), { status: 200 });
    await service.processDevicePush();
    assert.ok(updates.some(({ update }) => update.$set.status === "receipt_pending" && update.$set.providerId === "ticket"));
    assert.equal(updates.some(({ update }) => update.$set.status === "provider_confirmed"), false);
    updates.length = 0;
    service.pushDeliveries.find = () => ({ limit: () => ({ lean: async () => [{ ...job, providerId: "ticket", acceptedAt: new Date() }] }) });
    globalThis.fetch = async () => new Response(JSON.stringify({ data: { ticket: { status: "ok" } } }), { status: 200 });
    await service.pollReceipts(service.pushDeliveries);
    assert.ok(updates.some(({ update }) => update.$set.status === "provider_confirmed"));
    updates.length = 0; claimed = false;
    globalThis.fetch = async () => new Response(JSON.stringify({ data: [{ status: "error", details: { error: "MessageRateExceeded" } }] }), { status: 200 });
    await service.processDevicePush();
    assert.ok(updates.some(({ update }) => update.$set.status === "queued"));
  } finally { globalThis.fetch = originalFetch; }
  console.log("Notification campaign smoke checks passed.");
}
void main().catch((error: unknown) => { console.error(error); process.exitCode = 1; });
