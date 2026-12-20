import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

@Schema({ timestamps: true, collection: "notification_campaigns" })
export class NotificationCampaign {
  @Prop({ required: true, unique: true, index: true }) submissionKey!: string;
  @Prop({ required: true }) name!: string;
  @Prop({ required: true }) createdBy!: string;
  @Prop({ type: Object, required: true }) content!: Record<string, any>;
  @Prop({ type: Object, required: true }) audience!: Record<string, any>;
  @Prop({ type: [String], required: true }) channels!: string[];
  @Prop({ type: Date, required: true, index: true }) scheduledAt!: Date;
  @Prop({ default: "scheduled", index: true }) status!: string;
  @Prop({ type: String, default: null }) cursor?: string | null;
  @Prop({ default: false }) expansionComplete!: boolean;
  @Prop({ type: Date, default: null }) leaseUntil?: Date | null;
  @Prop({ type: String, default: null }) lastError?: string | null;
  @Prop({ type: Date, default: null }) completedAt?: Date | null;
}
export type NotificationCampaignDocument = HydratedDocument<NotificationCampaign>;
export const NotificationCampaignSchema = SchemaFactory.createForClass(NotificationCampaign);

@Schema({ timestamps: true, collection: "notification_campaign_deliveries" })
export class CampaignDelivery {
  @Prop({ required: true, index: true }) campaignId!: string;
  @Prop({ required: true }) userId!: string;
  @Prop({ required: true }) businessId!: string;
  @Prop({ required: true }) channel!: string;
  @Prop({ default: "queued", index: true }) status!: string;
  @Prop({ type: String, default: null }) providerId?: string | null;
  @Prop({ type: String, default: null }) deviceId?: string | null;
  @Prop({ type: String, default: null }) errorCode?: string | null;
  @Prop({ default: 0 }) attempts!: number;
  @Prop({ type: [Object], default: [] }) attemptHistory!: Array<{ at: Date; outcome: string; code?: string }>;
  @Prop({ type: Date, default: Date.now, index: true }) availableAt!: Date;
  @Prop({ type: Date, default: null }) leaseUntil?: Date | null;
  @Prop({ type: Date, default: null }) acceptedAt?: Date | null;
  @Prop({ type: Date, default: null }) confirmedAt?: Date | null;
}
export type CampaignDeliveryDocument = HydratedDocument<CampaignDelivery>;
export const CampaignDeliverySchema = SchemaFactory.createForClass(CampaignDelivery);
CampaignDeliverySchema.index({ campaignId: 1, userId: 1, channel: 1 }, { unique: true });
CampaignDeliverySchema.index({ status: 1, availableAt: 1 });

// Device attempts live separately so existing user-level campaign indexes remain valid.
export class CampaignPushDelivery extends CampaignDelivery {}
export const CampaignPushDeliverySchema = CampaignDeliverySchema.clone();
CampaignPushDeliverySchema.clearIndexes();
CampaignPushDeliverySchema.set("collection", "notification_campaign_push_deliveries");
CampaignPushDeliverySchema.index({ campaignId: 1, userId: 1, deviceId: 1 }, { unique: true });
CampaignPushDeliverySchema.index({ status: 1, availableAt: 1 });

@Schema({ timestamps: true, collection: "notification_recipient_groups" })
export class NotificationRecipientGroup {
  @Prop({ required: true }) name!: string;
  @Prop({ type: [String], default: [] }) userIds!: string[];
}
export const NotificationRecipientGroupSchema = SchemaFactory.createForClass(NotificationRecipientGroup);
