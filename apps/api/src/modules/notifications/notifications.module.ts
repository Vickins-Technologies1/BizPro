import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { businessSchemas, catalogSchemas, financeSchemas, opsSchemas } from "../schemas";
import { NotificationsController } from "./notifications.controller";
import { NotificationsService } from "./notifications.service";
import { NotificationPreference, NotificationPreferenceSchema, NotificationReadState, NotificationReadStateSchema } from "./notification-state.schema";
import { CampaignModule } from "./campaign.module";
import { NotificationWorkerCheckpoint, NotificationWorkerCheckpointSchema, PaymentNotificationEvent, PaymentNotificationEventSchema } from "./payment-events.schema";
import { PaymentEventsWorker } from "./payment-events.worker";

@Module({
  imports: [CampaignModule, MongooseModule.forFeature([...businessSchemas, ...catalogSchemas, ...financeSchemas, ...opsSchemas,
    { name: NotificationReadState.name, schema: NotificationReadStateSchema }, { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
    { name: NotificationWorkerCheckpoint.name, schema: NotificationWorkerCheckpointSchema }, { name: PaymentNotificationEvent.name, schema: PaymentNotificationEventSchema }
  ])],
  controllers: [NotificationsController],
  providers: [NotificationsService, PaymentEventsWorker],
  exports: [NotificationsService]
})
export class NotificationsModule {}
