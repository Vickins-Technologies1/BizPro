import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Payment, PaymentDocument } from "../schemas";
import { NotificationsService } from "./notifications.service";
import { NotificationWorkerCheckpoint, NotificationWorkerCheckpointDocument, PaymentNotificationEvent, PaymentNotificationEventDocument } from "./payment-events.schema";

export function paymentNotificationState(state: string) {
  if (state === "posted" || state === "reconciled") return "confirmed";
  if (["failed", "reversed", "refunded"].includes(state)) return state;
  return null;
}

@Injectable()
export class PaymentEventsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentEventsWorker.name);
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  constructor(
    @InjectModel(Payment.name) private readonly payments: Model<PaymentDocument>,
    @InjectModel(NotificationWorkerCheckpoint.name) private readonly checkpoints: Model<NotificationWorkerCheckpointDocument>,
    @InjectModel(PaymentNotificationEvent.name) private readonly events: Model<PaymentNotificationEventDocument>,
    private readonly notifications: NotificationsService
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), 5000);
    this.timer.unref?.();
    void this.tick();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.scan();
      for (let i = 0; i < 50; i++) if (!(await this.deliverOne())) break;
    } catch (error) { this.logger.error(`Payment notification worker failed: ${error instanceof Error ? error.message : String(error)}`); }
    finally { this.running = false; }
  }

  private async scan() {
    const name = "payment-notifications";
    const now = new Date();
    await this.checkpoints.updateOne({ name }, { $setOnInsert: { cursorAt: now, cursorId: "" } }, { upsert: true });
    const checkpoint = await this.checkpoints.findOneAndUpdate({ name, $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
      { $set: { leaseUntil: new Date(Date.now() + 120000) } }, { new: true });
    if (!checkpoint) return;
    try {
      const cursor = checkpoint.cursorId && Types.ObjectId.isValid(checkpoint.cursorId)
        ? { $or: [{ updatedAt: { $gt: checkpoint.cursorAt } }, { updatedAt: checkpoint.cursorAt, _id: { $gt: new Types.ObjectId(checkpoint.cursorId) } }] }
        : { updatedAt: { $gte: checkpoint.cursorAt } };
      const rows = await this.payments.find({ ...cursor, reversalOfPaymentId: null, paymentState: { $in: ["posted", "reconciled", "failed", "reversed", "refunded"] } })
        .sort({ updatedAt: 1, _id: 1 }).limit(200).lean();
      if (rows.length) {
        await this.events.bulkWrite(rows.flatMap((payment) => {
          const state = paymentNotificationState(payment.paymentState);
          if (!state) return [];
          const paymentId = String(payment._id);
          return [{ updateOne: { filter: { eventKey: `payment:${paymentId}:${state}` }, update: { $setOnInsert: {
            businessId: payment.businessId, paymentId, state, amount: payment.amount, currency: payment.currency,
            saleId: payment.saleId ?? null, invoiceId: payment.invoiceId ?? null, status: "queued", availableAt: now
          } }, upsert: true } }];
        }));
        const last = rows[rows.length - 1] as unknown as { _id: unknown; updatedAt: Date };
        await this.checkpoints.updateOne({ _id: checkpoint._id }, { $set: { cursorAt: last.updatedAt, cursorId: String(last._id), lastRunAt: now, lastError: null, leaseUntil: null } });
      } else await this.checkpoints.updateOne({ _id: checkpoint._id }, { $set: { lastRunAt: now, lastError: null, leaseUntil: null } });
    } catch (error) {
      await this.checkpoints.updateOne({ _id: checkpoint._id }, { $set: { lastError: "PaymentScanFailed", leaseUntil: null } });
      throw error;
    }
  }

  private async deliverOne() {
    const now = new Date();
    const job = await this.events.findOneAndUpdate({ availableAt: { $lte: now }, $or: [{ status: "queued" }, { status: "processing", leaseUntil: { $lte: now } }] },
      { $set: { status: "processing", leaseUntil: new Date(Date.now() + 120000) }, $inc: { attempts: 1 } }, { sort: { availableAt: 1 }, new: true });
    if (!job) return false;
    try {
      await this.notifications.notifyPaymentEvent(job);
      await this.events.updateOne({ _id: job._id }, { $set: { status: "completed", leaseUntil: null, lastError: null } });
    } catch (error) {
      const failed = job.attempts >= 8;
      await this.events.updateOne({ _id: job._id }, { $set: { status: failed ? "failed" : "queued", leaseUntil: null,
        lastError: "PaymentNotificationFailed", availableAt: new Date(Date.now() + Math.min(3600000, 1000 * 2 ** job.attempts)) } });
      this.logger.warn(`Payment notification ${failed ? "failed" : "scheduled for retry"}; event=${job._id}`);
    }
    return true;
  }
}
