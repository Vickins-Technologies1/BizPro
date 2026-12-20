import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";

@Schema({ timestamps: true, collection: "notification_read_states" })
export class NotificationReadState {
  @Prop({ required: true }) businessId!: string;
  @Prop({ required: true }) userId!: string;
  @Prop({ required: true }) notificationId!: string;
  @Prop({ type: Date, default: null }) readAt!: Date | null;
}

export type NotificationReadStateDocument = HydratedDocument<NotificationReadState>;
export const NotificationReadStateSchema = SchemaFactory.createForClass(NotificationReadState);
NotificationReadStateSchema.index({ businessId: 1, userId: 1, notificationId: 1 }, { unique: true });
NotificationReadStateSchema.index({ businessId: 1, userId: 1, readAt: 1 });

@Schema({ timestamps: true, collection: "notification_preferences" })
export class NotificationPreference {
  @Prop({ required: true }) businessId!: string;
  @Prop({ required: true }) userId!: string;
  @Prop({ type: Object, default: {} }) settings!: Record<string, boolean>;
}
export type NotificationPreferenceDocument = HydratedDocument<NotificationPreference>;
export const NotificationPreferenceSchema = SchemaFactory.createForClass(NotificationPreference);
NotificationPreferenceSchema.index({ businessId: 1, userId: 1 }, { unique: true });

export const DEFAULT_NOTIFICATION_PREFERENCES = {
  push: true, email: true, inventory: true, payment: true, subscription: true, business: true, security: true
};
