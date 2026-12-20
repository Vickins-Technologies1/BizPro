import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

@Schema({ timestamps: true, collection: "notification_worker_checkpoints" })
export class NotificationWorkerCheckpoint {
  @Prop({ required: true, unique: true }) name!: string;
  @Prop({ type: Date, required: true }) cursorAt!: Date;
  @Prop({ type: String, default: "" }) cursorId!: string;
  @Prop({ type: Date, default: null }) leaseUntil?: Date | null;
  @Prop({ type: Date, default: null }) lastRunAt?: Date | null;
  @Prop({ type: String, default: null }) lastError?: string | null;
}
export type NotificationWorkerCheckpointDocument = HydratedDocument<NotificationWorkerCheckpoint>;
export const NotificationWorkerCheckpointSchema = SchemaFactory.createForClass(NotificationWorkerCheckpoint);

@Schema({ timestamps: true, collection: "notification_payment_events" })
export class PaymentNotificationEvent {
  @Prop({ required: true, unique: true }) eventKey!: string;
  @Prop({ required: true, index: true }) businessId!: string;
  @Prop({ required: true }) paymentId!: string;
  @Prop({ required: true }) state!: string;
  @Prop({ required: true }) amount!: number;
  @Prop({ required: true }) currency!: string;
  @Prop({ type: String, default: null }) saleId?: string | null;
  @Prop({ type: String, default: null }) invoiceId?: string | null;
  @Prop({ default: "queued", index: true }) status!: string;
  @Prop({ default: 0 }) attempts!: number;
  @Prop({ type: Date, default: Date.now }) availableAt!: Date;
  @Prop({ type: Date, default: null }) leaseUntil?: Date | null;
  @Prop({ type: String, default: null }) lastError?: string | null;
}
export type PaymentNotificationEventDocument = HydratedDocument<PaymentNotificationEvent>;
export const PaymentNotificationEventSchema = SchemaFactory.createForClass(PaymentNotificationEvent);
PaymentNotificationEventSchema.index({ status: 1, availableAt: 1 });
