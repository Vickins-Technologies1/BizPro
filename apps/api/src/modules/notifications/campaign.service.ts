import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Business, BusinessDocument, BusinessNotification, BusinessNotificationDocument, Device, DeviceDocument, Subscription, SubscriptionDocument, User, UserDocument } from "../schemas";
import { EmailService } from "../email/email.service";
import { CampaignDelivery, CampaignDeliveryDocument, NotificationCampaign, NotificationCampaignDocument, NotificationRecipientGroup } from "./campaign.schemas";
import { NotificationPreference, NotificationPreferenceDocument } from "./notification-state.schema";
import { NotificationWorkerCheckpoint, NotificationWorkerCheckpointDocument } from "./payment-events.schema";

const LEASE_MS = 120000;
const AUDIENCES = ["all_users", "all_businesses", "businesses", "owners", "employees", "users", "plan", "status", "group"];
const CHANNELS = ["push", "email"];

@Injectable()
export class CampaignService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CampaignService.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;

  constructor(
    @InjectModel(NotificationCampaign.name) private readonly campaigns: Model<NotificationCampaignDocument>,
    @InjectModel(CampaignDelivery.name) private readonly deliveries: Model<CampaignDeliveryDocument>,
    @InjectModel(NotificationRecipientGroup.name) private readonly groups: Model<NotificationRecipientGroup>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectModel(Business.name) private readonly businesses: Model<BusinessDocument>,
    @InjectModel(Subscription.name) private readonly subscriptions: Model<SubscriptionDocument>,
    @InjectModel(Device.name) private readonly devices: Model<DeviceDocument>,
    @InjectModel(BusinessNotification.name) private readonly notifications: Model<BusinessNotificationDocument>,
    @InjectModel(NotificationPreference.name) private readonly preferences: Model<NotificationPreferenceDocument>,
    private readonly email: EmailService,
    @InjectModel(NotificationWorkerCheckpoint.name) private readonly checkpoints: Model<NotificationWorkerCheckpointDocument>
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 5000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async audienceFilter(audience: Record<string, any>): Promise<Record<string, any>> {
    if (!AUDIENCES.includes(audience.type)) throw new BadRequestException("Unknown recipient group");
    const filter: Record<string, any> = { deletedAt: null, isActive: true };
    if (audience.type === "owners" || audience.type === "all_businesses") filter.role = "owner";
    if (audience.type === "employees") filter.role = { $ne: "owner" };
    if (audience.type === "users") filter._id = { $in: this.objectIds(audience.ids) };
    if (audience.type === "businesses") filter.businessId = { $in: this.strings(audience.ids) };
    if (audience.type === "status") {
      if (!["active", "suspended"].includes(audience.value)) throw new BadRequestException("Unknown account status");
      filter.isActive = audience.value === "active";
    }
    if (audience.type === "plan") {
      const rows = await this.subscriptions.find({ planCode: String(audience.value ?? "") }).select("businessId").lean();
      filter.businessId = { $in: rows.map((row) => row.businessId) };
    }
    if (audience.type === "group") {
      const group = await this.groups.findById(audience.value).lean();
      if (!group) throw new NotFoundException("Recipient group not found");
      filter._id = { $in: this.objectIds(group.userIds) };
    }
    return filter;
  }

  private strings(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > 10000 || value.some((item) => typeof item !== "string")) throw new BadRequestException("Provide a valid list of identifiers");
    return [...new Set(value as string[])];
  }
  private objectIds(value: unknown) {
    const ids = this.strings(value);
    if (ids.some((id) => !Types.ObjectId.isValid(id))) throw new BadRequestException("Invalid user identifier");
    return ids.map((id) => new Types.ObjectId(id));
  }

  async estimate(audience: Record<string, any>) { return { count: await this.users.countDocuments(await this.audienceFilter(audience)) }; }
  async enqueueNotification(notification: { _id: unknown; businessId: string; audienceUserId?: string | null; title: string; body: string; category: string; routeName?: string | null; routeParams?: Record<string, unknown> | null }) {
    const id = String(notification._id);
    await this.campaigns.updateOne({ submissionKey: `notification:${id}` }, { $setOnInsert: {
      name: notification.title, createdBy: "system", channels: ["push"], scheduledAt: new Date(), status: "scheduled",
      audience: notification.audienceUserId ? { type: "users", ids: [notification.audienceUserId] } : { type: "businesses", ids: [notification.businessId] },
      content: { title: notification.title, body: notification.body, category: notification.category, routeName: notification.routeName, routeParams: notification.routeParams, existingNotificationId: id }
    } }, { upsert: true });
  }
  async create(input: Record<string, any>, adminId: string) {
    const name = String(input.name ?? "").trim();
    const channels = Array.isArray(input.channels) ? [...new Set<string>(input.channels)] : [];
    const content = input.content ?? {};
    const audience = input.audience ?? {};
    const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : new Date();
    if (!name || name.length > 160 || !channels.length || channels.some((channel) => !CHANNELS.includes(channel)) || !Number.isFinite(scheduledAt.getTime())) throw new BadRequestException("Invalid campaign details");
    if (channels.includes("push") && (!String(content.title ?? "").trim() || !String(content.body ?? "").trim())) throw new BadRequestException("Push title and message are required");
    if (channels.includes("email") && (!String(content.subject ?? "").trim() || !String(content.emailBody ?? "").trim())) throw new BadRequestException("Email subject and body are required");
    if (channels.includes("email") && !this.email.isEnabled()) throw new BadRequestException("Email delivery is not configured");
    if (!input.submissionKey || typeof input.submissionKey !== "string" || input.submissionKey.length > 160) throw new BadRequestException("A submission identifier is required");
    await this.audienceFilter(audience);
    try {
      return await this.campaigns.create({ name, channels, audience, content, scheduledAt, createdBy: adminId, submissionKey: input.submissionKey });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw new ConflictException("This campaign was already submitted");
      throw error;
    }
  }

  async list(page: number, limit: number, search?: string, status?: string) {
    const filter: Record<string, any> = {};
    if (search) filter.name = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
    if (status) filter.status = status;
    const [items, total] = await Promise.all([this.campaigns.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(), this.campaigns.countDocuments(filter)]);
    return { items, total, page, limit };
  }
  async detail(id: string, page: number, limit: number) {
    const campaign = await this.campaigns.findById(id).lean();
    if (!campaign) throw new NotFoundException("Campaign not found");
    const [items, total, counts] = await Promise.all([
      this.deliveries.find({ campaignId: id }).select("userId businessId channel status errorCode attempts attemptHistory acceptedAt confirmedAt").sort({ _id: 1 }).skip((page - 1) * limit).limit(limit).lean(),
      this.deliveries.countDocuments({ campaignId: id }), this.deliveryCounts(id)
    ]);
    return { campaign, items, total, page, limit, counts };
  }
  private async deliveryCounts(campaignId?: string) {
    return this.deliveries.aggregate<{ _id: { channel: string; status: string }; count: number }>([
      ...(campaignId ? [{ $match: { campaignId } }] : []),
      { $group: { _id: { channel: "$channel", status: "$status" }, count: { $sum: 1 } } }
    ]);
  }
  async dashboard() {
    const [totalCampaigns, counts, recent, workers, errors] = await Promise.all([this.campaigns.countDocuments(), this.deliveryCounts(), this.campaigns.find().sort({ createdAt: -1 }).limit(10).lean(),
      this.checkpoints.find().select("name lastRunAt lastError").lean(),
      this.deliveries.aggregate([{ $match: { status: { $in: ["failed", "unknown"] } } }, { $group: { _id: "$errorCode", count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 10 } ])]);
    return { totalCampaigns, counts, recent, workers, errors };
  }
  async cancel(id: string) {
    const result = await this.campaigns.updateOne({ _id: id, status: "scheduled" }, { $set: { status: "cancelled", completedAt: new Date() } });
    if (!result.modifiedCount) throw new ConflictException("Only scheduled campaigns can be cancelled");
    return { cancelled: true };
  }
  async retry(id: string) {
    const result = await this.deliveries.updateMany({ campaignId: id, status: "failed" }, { $set: { status: "queued", availableAt: new Date(), errorCode: null, attempts: 0 }, $unset: { leaseUntil: 1 } });
    if (result.modifiedCount) await this.campaigns.updateOne({ _id: id, status: { $ne: "cancelled" } }, { $set: { status: "processing" }, $unset: { completedAt: 1 } });
    return { retried: result.modifiedCount };
  }
  async listGroups() { return this.groups.find().sort({ name: 1 }).lean(); }
  async createGroup(name: string, ids: unknown) {
    if (!name?.trim() || name.length > 160) throw new BadRequestException("A group name is required");
    const userIds = this.objectIds(ids).map(String);
    return this.groups.create({ name: name.trim(), userIds });
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.deliveries.updateMany({ status: "processing", leaseUntil: { $lte: new Date() }, channel: "push" }, { $set: { status: "unknown", errorCode: "WorkerInterrupted", leaseUntil: null } });
      await this.deliveries.updateMany({ status: "processing", leaseUntil: { $lte: new Date() }, channel: "email" }, { $set: { status: "queued", leaseUntil: null } });
      await this.expandNext();
      await this.processPush();
      await this.processEmail();
      await this.pollReceipts();
      await this.finishCampaigns();
      await this.checkpoints.updateOne({ name: "campaign-delivery" }, { $set: { lastRunAt: new Date(), lastError: null }, $setOnInsert: { cursorAt: new Date(), cursorId: "" } }, { upsert: true });
    } catch (error) {
      this.logger.error(`Campaign worker failed: ${error instanceof Error ? error.message : String(error)}`);
      await this.checkpoints.updateOne({ name: "campaign-delivery" }, { $set: { lastError: "CampaignWorkerFailed" }, $setOnInsert: { cursorAt: new Date(), cursorId: "" } }, { upsert: true }).catch(() => undefined);
    }
    finally { this.running = false; }
  }

  private async expandNext() {
    const now = new Date();
    const campaign = await this.campaigns.findOneAndUpdate({ status: { $in: ["scheduled", "processing"] }, expansionComplete: false, scheduledAt: { $lte: now }, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
      { $set: { status: "processing", leaseUntil: new Date(Date.now() + LEASE_MS) } }, { sort: { scheduledAt: 1 }, new: true });
    if (!campaign) return;
    try {
      const filter = await this.audienceFilter(campaign.audience);
      if (campaign.cursor) filter._id = { ...(filter._id ?? {}), $gt: new Types.ObjectId(campaign.cursor) };
      const users = await this.users.find(filter).select("_id businessId").sort({ _id: 1 }).limit(250).lean();
      if (users.length) {
        await this.deliveries.bulkWrite(users.flatMap((user) => campaign.channels.map((channel) => ({ updateOne: {
          filter: { campaignId: String(campaign._id), userId: String(user._id), channel },
          update: { $setOnInsert: { businessId: user.businessId, status: "queued", availableAt: now } }, upsert: true
        } }))));
      }
      await this.campaigns.updateOne({ _id: campaign._id }, { $set: { cursor: users.length ? String(users[users.length - 1]!._id) : campaign.cursor, expansionComplete: users.length < 250, leaseUntil: null } });
    } catch (error) {
      await this.campaigns.updateOne({ _id: campaign._id }, { $set: { status: "failed", lastError: error instanceof Error ? error.message : "Expansion failed", completedAt: now, leaseUntil: null } });
    }
  }

  private async claim(channel: string) {
    return this.deliveries.findOneAndUpdate({ channel, status: "queued", availableAt: { $lte: new Date() } },
      { $set: { status: "processing", leaseUntil: new Date(Date.now() + LEASE_MS) }, $inc: { attempts: 1 } }, { sort: { availableAt: 1 }, new: true });
  }
  private async failure(job: CampaignDeliveryDocument, code: string, transient: boolean) {
    const retry = transient && job.attempts < 5;
    await this.deliveries.updateOne({ _id: job._id }, { $set: { status: retry ? "queued" : "failed", errorCode: code, availableAt: new Date(Date.now() + Math.min(3600000, 1000 * 2 ** job.attempts)), leaseUntil: null }, $push: { attemptHistory: { at: new Date(), outcome: retry ? "retry_scheduled" : "failed", code } } });
  }
  private async optedOut(job: CampaignDeliveryDocument, category: unknown) {
    const row = await this.preferences.findOne({ businessId: job.businessId, userId: job.userId }).lean();
    const key = category === "billing" ? "payment" : ["inventory", "payment", "subscription", "security", "business"].includes(String(category)) ? String(category) : "business";
    return row?.settings?.[job.channel] === false || row?.settings?.[key] === false;
  }
  private async processPush() {
    const batch: Array<{ job: CampaignDeliveryDocument; message: Record<string, unknown> }> = [];
    for (let i = 0; i < 100; i++) {
      const job = await this.claim("push");
      if (!job) break;
      const [campaign, device] = await Promise.all([
        this.campaigns.findById(job.campaignId).lean(),
        this.devices.findOne({ businessId: job.businessId, userId: job.userId, deletedAt: null, pushToken: { $nin: [null, ""] } }).sort({ lastSeenAt: -1 }).lean()
      ]);
      if (!campaign || !device?.pushToken) { await this.failure(job, "NoPushToken", false); continue; }
      if (await this.optedOut(job, campaign.content.category)) { await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "skipped", errorCode: "PreferenceDisabled", leaseUntil: null } }); continue; }
      await this.deliveries.updateOne({ _id: job._id }, { $set: { deviceId: String(device._id) } });
      job.deviceId = String(device._id);
      const content = campaign.content;
      const notification = content.existingNotificationId ? { _id: content.existingNotificationId } : await this.notifications.findOneAndUpdate({ businessId: job.businessId, dedupeKey: `campaign:${job.campaignId}:${job.userId}` },
        { $setOnInsert: { audienceUserId: job.userId, title: content.title, body: content.body, category: content.category || "general", priority: "normal", routeName: content.routeName ?? null, routeParams: content.routeParams ?? null, sentAt: new Date() } }, { upsert: true, new: true });
      batch.push({ job, message: { to: device.pushToken, title: content.title, body: content.body, channelId: "biz-pro", categoryId: content.actionsEnabled === false ? undefined : "dira-business", ...(content.imageUrl ? { richContent: { image: content.imageUrl }, mutableContent: true } : {}), data: { notificationId: String(notification._id), businessId: job.businessId, routeName: content.routeName ?? null, routeParams: content.routeParams ?? null, category: content.category || "general" } } });
    }
    if (!batch.length) return;
    try {
      const response = await fetch("https://exp.host/--/api/v2/push/send", { method: "POST", headers: { "Content-Type": "application/json", ...(process.env.EXPO_PUSH_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_PUSH_ACCESS_TOKEN}` } : {}) }, body: JSON.stringify(batch.map((entry) => entry.message)), signal: AbortSignal.timeout(15000) });
      if (!response.ok) { for (const { job } of batch) await this.failure(job, `HTTP_${response.status}`, response.status === 429 || response.status >= 500); return; }
      const body = await response.json() as { data?: Array<{ status: string; id?: string; details?: { error?: string } }> };
      for (let index = 0; index < batch.length; index++) {
        const job = batch[index]!.job;
        const ticket = body.data?.[index];
        if (ticket?.status === "ok" && ticket.id) await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "receipt_pending", providerId: ticket.id, acceptedAt: new Date(), availableAt: new Date(Date.now() + 60000), leaseUntil: null }, $push: { attemptHistory: { at: new Date(), outcome: "expo_accepted" } } });
        else {
          const code = ticket?.details?.error ?? "InvalidTicket";
          if (code === "DeviceNotRegistered" && job.deviceId) await this.devices.updateOne({ _id: job.deviceId, businessId: job.businessId, userId: job.userId }, { $set: { pushToken: null } });
          await this.failure(job, code, code === "MessageRateExceeded");
        }
      }
    } catch {
      // A timeout can occur after provider acceptance. Do not automatically resend an uncertain submission.
      for (const { job } of batch) await this.deliveries.updateOne({ _id: job._id, status: "processing" }, { $set: { status: "unknown", errorCode: "SubmissionUncertain", leaseUntil: null } });
    }
  }

  private async processEmail() {
    for (let i = 0; i < 50; i++) {
      const job = await this.claim("email");
      if (!job) break;
      const [campaign, user, business] = await Promise.all([this.campaigns.findById(job.campaignId).lean(), this.users.findById(job.userId).lean(), this.businesses.findOne({ $or: [{ externalId: job.businessId }, ...(Types.ObjectId.isValid(job.businessId) ? [{ _id: job.businessId }] : [])] }).lean()]);
      const address = (user as { email?: string } | null)?.email ?? (user?.role === "owner" ? business?.email : null);
      if (!campaign || !address) { await this.failure(job, "NoEmailAddress", false); continue; }
      if (await this.optedOut(job, campaign.content.category)) { await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "skipped", errorCode: "PreferenceDisabled", leaseUntil: null } }); continue; }
      try {
        const result = await this.email.enqueue({ to: address, template: "campaign", businessId: job.businessId, idempotencyKey: `campaign:${job.campaignId}:${job.userId}`, variables: { subject: campaign.content.subject, message: campaign.content.emailBody, plainText: campaign.content.plainText, actionUrl: campaign.content.ctaUrl, actionLabel: campaign.content.ctaLabel } });
        await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "email_pending", providerId: result.id, availableAt: new Date(Date.now() + 15000), leaseUntil: null } });
      } catch { await this.failure(job, "EmailQueueFailed", true); }
    }
    const pending = await this.deliveries.find({ status: "email_pending", availableAt: { $lte: new Date() } }).limit(100).lean();
    const states = await this.email.getOutboxStates(pending.map((job) => job.providerId!).filter(Boolean));
    for (const job of pending) {
      const state = states.get(job.providerId ?? "");
      await this.deliveries.updateOne({ _id: job._id }, { $set: { status: state === "sent" ? "provider_accepted" : state === "failed" || !state ? "failed" : "email_pending", errorCode: state === "failed" ? "EmailDeliveryFailed" : null, availableAt: new Date(Date.now() + 15000) } });
    }
  }
  private async pollReceipts() {
    const jobs = await this.deliveries.find({ status: "receipt_pending", availableAt: { $lte: new Date() } }).limit(100).lean();
    if (!jobs.length) return;
    try {
      const response = await fetch("https://exp.host/--/api/v2/push/getReceipts", { method: "POST", headers: { "Content-Type": "application/json", ...(process.env.EXPO_PUSH_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_PUSH_ACCESS_TOKEN}` } : {}) }, body: JSON.stringify({ ids: jobs.map((job) => job.providerId) }), signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`HTTP_${response.status}`);
      const body = await response.json() as { data?: Record<string, { status: string; details?: { error?: string } }> };
      for (const job of jobs) {
        const receipt = body.data?.[job.providerId ?? ""];
        if (!receipt) {
          const expired = Date.now() - new Date(job.acceptedAt ?? 0).getTime() > 24 * 3600000;
          await this.deliveries.updateOne({ _id: job._id }, { $set: { status: expired ? "unknown" : "receipt_pending", errorCode: expired ? "ReceiptExpired" : null, availableAt: new Date(Date.now() + 60000) } });
        } else if (receipt.status === "ok") {
          await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "provider_confirmed", confirmedAt: new Date() }, $push: { attemptHistory: { at: new Date(), outcome: "provider_confirmed" } } });
        } else {
          const code = receipt.details?.error ?? "ReceiptError";
          if (code === "DeviceNotRegistered" && job.deviceId) await this.devices.updateOne({ _id: job.deviceId, businessId: job.businessId, userId: job.userId, pushTokenUpdatedAt: { $lte: job.acceptedAt ?? new Date() } }, { $set: { pushToken: null } });
          if (code === "MessageRateExceeded" && job.attempts < 5) {
            await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "queued", errorCode: code, providerId: null, availableAt: new Date(Date.now() + 1000 * 2 ** job.attempts) } });
          } else await this.deliveries.updateOne({ _id: job._id }, { $set: { status: "failed", errorCode: code } });
        }
      }
    } catch (error) { this.logger.warn(`Receipt polling failed: ${error instanceof Error ? error.message : String(error)}`); }
  }
  private async finishCampaigns() {
    const active = await this.campaigns.find({ status: "processing", expansionComplete: true }).select("_id").limit(100).lean();
    for (const campaign of active) {
      const pending = await this.deliveries.countDocuments({ campaignId: String(campaign._id), status: { $in: ["queued", "processing", "receipt_pending", "email_pending"] } });
      if (!pending) {
        const errors = await this.deliveries.countDocuments({ campaignId: String(campaign._id), status: { $in: ["failed", "unknown"] } });
        await this.campaigns.updateOne({ _id: campaign._id, status: "processing" }, { $set: { status: errors ? "completed_with_errors" : "completed", completedAt: new Date() } });
      }
    }
  }
}
