import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { Business, BusinessDocument, BusinessNotification, BusinessNotificationDocument, Device, DeviceDocument, Product, ProductDocument, User, UserDocument } from "../schemas";
import { randomUUID } from "node:crypto";
import { Types } from "mongoose";
import { EmailService } from "../email/email.service";
import { buildBusinessLookup } from "../../common/business-lookup";
import { DEFAULT_NOTIFICATION_PREFERENCES, NotificationPreference, NotificationPreferenceDocument, NotificationReadState, NotificationReadStateDocument } from "./notification-state.schema";
import { CampaignService } from "./campaign.service";

type NotificationPriority = "low" | "normal" | "high" | "critical";

export type CreateNotificationInput = {
  businessId: string;
  audienceUserId?: string | null;
  title: string;
  body: string;
  category: string;
  priority?: NotificationPriority;
  routeName?: string | null;
  routeParams?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  dedupeKey?: string | null;
};

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectModel(BusinessNotification.name) private readonly notificationModel: Model<BusinessNotificationDocument>,
    @InjectModel(Device.name) private readonly deviceModel: Model<DeviceDocument>,
    @InjectModel(NotificationReadState.name) private readonly readStateModel: Model<NotificationReadStateDocument>,
    @InjectModel(NotificationPreference.name) private readonly preferenceModel: Model<NotificationPreferenceDocument>,
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Business.name) private readonly businessModel: Model<BusinessDocument>,
    private readonly emailService: EmailService,
    private readonly campaigns: CampaignService
  ) {}

  async getPreferences(businessId: string, userId: string) {
    const row = await this.preferenceModel.findOne({ businessId, userId }).lean();
    return { ...DEFAULT_NOTIFICATION_PREFERENCES, ...row?.settings };
  }

  async setPreferences(businessId: string, userId: string, input: Record<string, unknown>) {
    const settings = Object.fromEntries(Object.entries(input).filter(([key, value]) => key in DEFAULT_NOTIFICATION_PREFERENCES && typeof value === "boolean"));
    const current = await this.getPreferences(businessId, userId);
    const next = { ...current, ...settings };
    await this.preferenceModel.updateOne({ businessId, userId }, { $set: { settings: next } }, { upsert: true });
    return next;
  }

  async listInbox(businessId: string, userId: string) {
    const items = await this.notificationModel
      .find({
        businessId,
        $or: [{ audienceUserId: null }, { audienceUserId: userId }]
      })
      .sort({ createdAt: -1 })
      .lean();
    return this.withReadStates(items, businessId, userId);
  }

  async listInboxPage(businessId: string, userId: string, input: { page: number; pageSize: number; search?: string }) {
    const searchPattern = input.search ? escapeRegex(input.search) : null;
    const filter = {
      businessId,
      $or: [{ audienceUserId: null }, { audienceUserId: userId }],
      ...(searchPattern
        ? { $and: [{ $or: [{ title: { $regex: searchPattern, $options: "i" } }, { body: { $regex: searchPattern, $options: "i" } }, { category: { $regex: searchPattern, $options: "i" } }] }] }
        : {})
    };
    const [items, total, unreadCount] = await Promise.all([
      this.notificationModel.find(filter).sort({ createdAt: -1 }).skip((input.page - 1) * input.pageSize).limit(input.pageSize).lean(),
      this.notificationModel.countDocuments(filter),
      this.countUnread(filter, businessId, userId)
    ]);
    return {
      items: await this.withReadStates(items, businessId, userId),
      page: input.page,
      pageSize: input.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / input.pageSize)),
      unreadCount
    };
  }

  async registerDevice(input: { businessId: string; deviceKey: string; deviceName: string; platform: "android" | "ios" | "web"; pushToken: string; userId: string }) {
    const now = new Date();
    return this.deviceModel
      .findOneAndUpdate(
        { businessId: input.businessId, deviceKey: input.deviceKey },
        {
          businessId: input.businessId,
          deviceKey: input.deviceKey,
          deviceName: input.deviceName,
          platform: input.platform,
          userId: input.userId,
          pushToken: input.pushToken,
          pushTokenUpdatedAt: now,
          pushTokenInvalidAt: null,
          lastSeenAt: now,
          trusted: true,
          deletedAt: null
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      )
      .lean();
  }

  async markRead(businessId: string, userId: string, notificationId: string) {
    return this.setReadState(businessId, userId, notificationId, new Date());
  }

  async markUnread(businessId: string, userId: string, notificationId: string) {
    return this.setReadState(businessId, userId, notificationId, null);
  }

  private async setReadState(businessId: string, userId: string, notificationId: string, readAt: Date | null) {
    const notification = await this.notificationModel.findOne({ _id: notificationId, businessId, $or: [{ audienceUserId: null }, { audienceUserId: userId }] }).lean();
    if (!notification) throw new NotFoundException("Notification not found");
    await this.readStateModel.updateOne({ businessId, userId, notificationId }, { $set: { readAt } }, { upsert: true });
    return { ...notification, readAt };
  }

  private async withReadStates<T extends { _id: unknown; audienceUserId?: string | null; readAt?: Date | null }>(items: T[], businessId: string, userId: string) {
    const states = await this.readStateModel.find({ businessId, userId, notificationId: { $in: items.map((item) => String(item._id)) } }).lean();
    const byId = new Map(states.map((state) => [state.notificationId, state.readAt]));
    return items.map((item) => ({ ...item, readAt: byId.has(String(item._id)) ? byId.get(String(item._id)) ?? null : item.audienceUserId === userId ? item.readAt ?? null : null }));
  }

  private async countUnread(filter: Record<string, unknown>, businessId: string, userId: string) {
    const rows = await this.notificationModel.aggregate<{ count: number }>([
      { $match: filter },
      { $lookup: { from: "notification_read_states", let: { notificationId: { $toString: "$_id" } }, pipeline: [
        { $match: { businessId, userId, $expr: { $eq: ["$notificationId", "$$notificationId"] } } },
        { $limit: 1 }
      ], as: "readState" } },
      { $match: { $expr: { $cond: [
        { $gt: [{ $size: "$readState" }, 0] },
        { $eq: [{ $arrayElemAt: ["$readState.readAt", 0] }, null] },
        { $not: [{ $and: [{ $eq: ["$audienceUserId", userId] }, { $ne: [{ $ifNull: ["$readAt", null] }, null] }] }] }
      ] } } }, { $count: "count" }
    ]);
    return rows[0]?.count ?? 0;
  }

  async markAllRead(businessId: string, userId: string) {
    const cursor = this.notificationModel.find({ businessId, $or: [{ audienceUserId: null }, { audienceUserId: userId }] }).select("_id").lean().cursor();
    const readAt = new Date();
    let updatedCount = 0;
    let ids: string[] = [];
    const flush = async () => {
      if (!ids.length) return;
      const result = await this.readStateModel.bulkWrite(ids.map((notificationId) => ({ updateOne: {
        filter: { businessId, userId, notificationId }, update: [{ $set: { readAt: { $ifNull: ["$readAt", readAt] } } }], upsert: true
      } })));
      updatedCount += result.modifiedCount + result.upsertedCount;
      ids = [];
    };
    for await (const item of cursor) { ids.push(String(item._id)); if (ids.length >= 500) await flush(); }
    await flush();
    return { updatedCount };
  }

  async createNotification(input: CreateNotificationInput) {
    if (input.dedupeKey) {
      const existing = await this.notificationModel.findOne({ businessId: input.businessId, dedupeKey: input.dedupeKey }).lean();
      if (existing) {
        return existing;
      }
    }

    const notification = await this.notificationModel.create({
      businessId: input.businessId,
      audienceUserId: input.audienceUserId ?? null,
      title: input.title,
      body: input.body,
      category: input.category,
      priority: input.priority ?? "normal",
      routeName: input.routeName ?? null,
      routeParams: input.routeParams ?? null,
      metadata: input.metadata ?? null,
      dedupeKey: input.dedupeKey ?? null,
      readAt: null,
      sentAt: new Date()
    });

    void this.campaigns.enqueueNotification(notification.toObject()).catch((error) => {
      this.logger.warn(`Push queue failed for notification "${notification._id}": ${error instanceof Error ? error.message : String(error)}`);
    });
    if ((input.priority === "high" || input.priority === "critical") && !input.audienceUserId) {
      void this.sendBusinessAlertEmail(notification.toObject()).catch(() => {
        this.logger.warn(`Email alert could not be queued for notification "${notification._id}".`);
      });
    }

    return notification.toObject();
  }

  async notifyPaymentEvent(input: { businessId: string; paymentId: string; state: string; amount: number; currency: string; saleId?: string | null; invoiceId?: string | null }) {
    const labels: Record<string, string> = { confirmed: "Payment confirmed", failed: "Payment failed", reversed: "Payment reversed", refunded: "Payment refunded" };
    const title = labels[input.state];
    if (!title) return;
    const notification = await this.createNotification({ businessId: input.businessId, title,
      body: `${input.currency} ${Math.abs(input.amount).toFixed(2)} · ${title}.`, category: "payment", routeName: "Finance",
      routeParams: { paymentId: input.paymentId }, metadata: { paymentId: input.paymentId, saleId: input.saleId ?? null, invoiceId: input.invoiceId ?? null, state: input.state },
      dedupeKey: `payment:${input.paymentId}:${input.state}`
    });
    await this.campaigns.enqueueNotification(notification);
    await this.sendBusinessAlertEmail(notification);
  }

  async createLowStockNotification(input: {
    businessId: string;
    productId: string;
    productName: string;
    stockOnHand: number;
    threshold: number;
    audienceUserId?: string | null;
    routeName?: string | null;
    routeParams?: Record<string, unknown> | null;
  }) {
    const product = await this.productModel.findOneAndUpdate({ businessId: input.businessId,
      $or: [{ externalId: input.productId }, ...(Types.ObjectId.isValid(input.productId) ? [{ _id: input.productId }] : [])],
      lowStockAlertActive: { $ne: true }, $expr: { $lte: ["$stockOnHand", "$lowStockThreshold"] }
    }, { $set: { lowStockAlertActive: true } }, { new: true }).lean();
    if (!product) return null;
    try { return await this.createNotification({
      businessId: input.businessId,
      audienceUserId: input.audienceUserId ?? null,
      title: input.stockOnHand <= 0 ? "Critical stock shortage" : "Low stock alert",
      body:
        input.stockOnHand <= 0
          ? `${input.productName} is out of stock and needs urgent restocking.`
          : `${input.productName} is running low at ${input.stockOnHand} units. Reorder before stock runs out.`,
      category: "inventory",
      priority: input.stockOnHand <= 0 ? "critical" : "high",
      routeName: input.routeName ?? "ProductDetail",
      routeParams: input.routeParams ?? { productId: input.productId },
      metadata: {
        productId: input.productId,
        productName: input.productName,
        stockOnHand: input.stockOnHand,
        threshold: input.threshold
      },
      dedupeKey: `low-stock:${String(product._id)}:${randomUUID()}`
    }); } catch (error) {
      await this.productModel.updateOne({ _id: product._id }, { $set: { lowStockAlertActive: false } });
      throw error;
    }
  }

  private async sendBusinessAlertEmail(notification: { _id: unknown; businessId: string; title: string; body: string; category?: string; dedupeKey?: string | null }) {
    if (!this.emailService.isEnabled()) return;
    const business = await this.businessModel.findOne(buildBusinessLookup(notification.businessId)).select("email name").lean();
    if (!business?.email) return;
    const owner = await this.userModel.findOne({ businessId: notification.businessId, role: "owner", deletedAt: null }).select("_id").lean();
    if (owner) {
      const preferences = await this.getPreferences(notification.businessId, String(owner._id));
      if (!preferences.email || (notification.category && (preferences as Record<string, boolean>)[notification.category] === false)) return;
    }
    await this.emailService.enqueue({
      to: business.email,
      template: notification.category === "payment" ? "payment" : "admin_notice",
      businessId: notification.businessId,
      idempotencyKey: notification.dedupeKey ? `business-alert:${notification.dedupeKey}` : `business-alert:${String(notification._id)}`,
      variables: { businessName: business.name, message: notification.title, details: notification.body }
    });
  }

  private async sendPush(notification: {
    _id: unknown;
    businessId: string;
    audienceUserId?: string | null;
    title: string;
    body: string;
    category: string;
    priority: NotificationPriority;
    routeName?: string | null;
    routeParams?: Record<string, unknown> | null;
    metadata?: Record<string, unknown> | null;
    sentAt: Date;
    createdAt?: Date;
  }) {
    const devices = await this.deviceModel
      .find({
        businessId: notification.businessId,
        deletedAt: null,
        pushToken: { $ne: null },
        pushTokenInvalidAt: null,
        ...(notification.audienceUserId ? { userId: notification.audienceUserId } : {})
      })
      .lean();
    const tokens = devices.map((device) => device.pushToken).filter((token): token is string => Boolean(token));
    if (!tokens.length) {
      return;
    }

    const messages = tokens.map((token) => ({
      to: token,
      sound: notification.priority === "critical" ? "default" : undefined,
      title: notification.title,
      body: notification.body,
      priority: notification.priority === "critical" ? "high" : "normal",
      channelId: "biz-pro",
      categoryId: "dira-business",
      data: {
        notificationId: String(notification._id),
        businessId: notification.businessId,
        audienceUserId: notification.audienceUserId ?? null,
        category: notification.category,
        priority: notification.priority,
        routeName: notification.routeName ?? null,
        routeParams: notification.routeParams ?? null,
        metadata: notification.metadata ?? null,
        sentAt: (notification.sentAt ?? new Date()).toISOString(),
        createdAt: (notification.createdAt ?? new Date()).toISOString()
      }
    }));

    const response = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(process.env.EXPO_PUSH_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_PUSH_ACCESS_TOKEN}` } : {})
      },
      body: JSON.stringify(messages)
    });
    if (!response.ok) {
      const message = await response.text().catch(() => "");
      throw new Error(message || `Expo push request failed with status ${response.status}`);
    }
  }
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
