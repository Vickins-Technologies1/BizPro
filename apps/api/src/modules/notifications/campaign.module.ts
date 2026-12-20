import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { businessSchemas, opsSchemas, subscriptionSchemas } from "../schemas";
import { PlatformAdminAuthGuard, PlatformAdminPermissionsGuard } from "../../common/platform-admin.guard";
import { CampaignController } from "./campaign.controller";
import { CampaignService } from "./campaign.service";
import { CampaignDelivery, CampaignDeliverySchema, CampaignPushDelivery, CampaignPushDeliverySchema, NotificationCampaign, NotificationCampaignSchema, NotificationRecipientGroup, NotificationRecipientGroupSchema } from "./campaign.schemas";
import { NotificationPreference, NotificationPreferenceSchema } from "./notification-state.schema";
import { NotificationWorkerCheckpoint, NotificationWorkerCheckpointSchema } from "./payment-events.schema";

@Module({
  imports: [MongooseModule.forFeature([...businessSchemas, ...opsSchemas, ...subscriptionSchemas,
    { name: NotificationCampaign.name, schema: NotificationCampaignSchema },
    { name: CampaignDelivery.name, schema: CampaignDeliverySchema },
    { name: CampaignPushDelivery.name, schema: CampaignPushDeliverySchema },
    { name: NotificationRecipientGroup.name, schema: NotificationRecipientGroupSchema },
    { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
    { name: NotificationWorkerCheckpoint.name, schema: NotificationWorkerCheckpointSchema }
  ])],
  controllers: [CampaignController],
  providers: [CampaignService, PlatformAdminAuthGuard, PlatformAdminPermissionsGuard],
  exports: [CampaignService]
})
export class CampaignModule {}
