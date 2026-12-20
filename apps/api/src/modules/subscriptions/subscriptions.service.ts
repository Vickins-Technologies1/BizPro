import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { PLAN_EMPLOYEE_LIMITS, PLAN_NAMES, PLAN_PRICING, type PlanTier } from "@vbo/shared";
import { Subscription, SubscriptionDocument, SubscriptionPlan, SubscriptionPlanDocument } from "../schemas";
import { NotificationsService } from "../notifications/notifications.service";

@Injectable()
export class SubscriptionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SubscriptionsService.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(
    @InjectModel(Subscription.name) private readonly subscriptionModel: Model<SubscriptionDocument>,
    @InjectModel(SubscriptionPlan.name) private readonly planModel: Model<SubscriptionPlanDocument>,
    private readonly notifications: NotificationsService
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.expireDue().catch((error: unknown) => this.logger.warn(`Subscription expiry check failed: ${String(error)}`)), 60000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async expireDue() {
    const due = await this.subscriptionModel.find({ status: { $in: ["TRIAL", "ACTIVE"] }, $or: [
      { status: "TRIAL", trialEndsAt: { $lte: new Date() } }, { status: "ACTIVE", expiresAt: { $lte: new Date() } }
    ] }).limit(100);
    for (const subscription of due) await this.expire(subscription);
  }

  private async expire(subscription: SubscriptionDocument) {
    const updated = await this.subscriptionModel.findOneAndUpdate({ _id: subscription._id, status: subscription.status }, { $set: { status: "EXPIRED" } }, { new: true });
    if (updated) await this.notifications.createNotification({ businessId: subscription.businessId, title: "Subscription expired", body: "Review your subscription to continue using your workspace.", category: "subscription", routeName: "Settings", dedupeKey: `subscription-expired:${subscription._id}:${String(subscription.expiresAt ?? subscription.trialEndsAt)}` }).catch((error: unknown) => this.logger.warn(`Expiry notification failed: ${String(error)}`));
  }

  plans() {
    return this.planModel.find({ active: true }).sort({ monthlyPrice: 1 }).lean();
  }

  async current(businessId: string) {
    const subscription = await this.subscriptionModel.findOne({ businessId }).sort({ createdAt: -1 });
    if (!subscription) return null;
    if (subscription.status === "TRIAL" && subscription.trialEndsAt && subscription.trialEndsAt <= new Date()) {
      await this.expire(subscription);
      subscription.status = "EXPIRED";
    }
    return subscription.toObject();
  }

  async setPlan(businessId: string, planCode: PlanTier) {
    const updated = await this.subscriptionModel.findOneAndUpdate(
      { businessId },
      {
        businessId,
        planCode,
        planName: PLAN_NAMES[planCode],
        monthlyPrice: PLAN_PRICING[planCode],
        employeeLimit: PLAN_EMPLOYEE_LIMITS[planCode],
        status: "ACTIVE",
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        paymentStatus: "unpaid"
      },
      { upsert: true, new: true }
    );
    if (updated) await this.notifications.createNotification({ businessId, title: "Subscription plan updated", body: `Your plan is now ${PLAN_NAMES[planCode]}. Payment remains unpaid.`, category: "subscription", routeName: "Settings", dedupeKey: `subscription-plan:${updated._id}:${updated.expiresAt?.toISOString()}` }).catch((error: unknown) => this.logger.warn(`Subscription notification failed: ${String(error)}`));
    return updated;
  }
}
