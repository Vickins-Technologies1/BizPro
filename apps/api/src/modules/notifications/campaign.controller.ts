import { Body, Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { IsArray, IsObject, IsOptional, IsString } from "class-validator";
import { CurrentPlatformAdmin, PlatformAdminAuthGuard, PlatformAdminIdentity, PlatformAdminPermissions, PlatformAdminPermissionsGuard } from "../../common/platform-admin.guard";
import { CampaignService } from "./campaign.service";

class CampaignInput {
  @IsString() name!: string;
  @IsString() submissionKey!: string;
  @IsArray() channels!: string[];
  @IsObject() content!: Record<string, unknown>;
  @IsObject() audience!: Record<string, unknown>;
  @IsOptional() @IsString() scheduledAt?: string;
}
class AudienceInput { @IsObject() audience!: Record<string, unknown>; }
class GroupInput { @IsString() name!: string; @IsArray() userIds!: string[]; }

@Controller("platform-admin/notification-campaigns")
@UseGuards(PlatformAdminAuthGuard, PlatformAdminPermissionsGuard)
export class CampaignController {
  constructor(private readonly service: CampaignService) {}
  @Get("dashboard") @PlatformAdminPermissions("dashboard:view")
  dashboard() { return this.service.dashboard(); }
  @Get("groups") @PlatformAdminPermissions("platform_users:manage")
  groups() { return this.service.listGroups(); }
  @Post("groups") @PlatformAdminPermissions("platform_users:manage")
  group(@Body() input: GroupInput) { return this.service.createGroup(input.name, input.userIds); }
  @Post("estimate") @PlatformAdminPermissions("platform_users:manage")
  estimate(@Body() input: AudienceInput) { return this.service.estimate(input.audience); }
  @Get() @PlatformAdminPermissions("platform_users:manage")
  list(@Query("page") page?: string, @Query("limit") limit?: string, @Query("search") search?: string, @Query("status") status?: string) {
    return this.service.list(positive(page, 1), Math.min(100, positive(limit, 20)), search, status);
  }
  @Post() @PlatformAdminPermissions("platform_users:manage")
  create(@Body() input: CampaignInput, @CurrentPlatformAdmin() admin: PlatformAdminIdentity) { return this.service.create(input, admin.id); }
  @Get(":id") @PlatformAdminPermissions("platform_users:manage")
  detail(@Param("id") id: string, @Query("page") page?: string, @Query("limit") limit?: string) {
    return this.service.detail(id, positive(page, 1), Math.min(100, positive(limit, 20)));
  }
  @Post(":id/cancel") @PlatformAdminPermissions("platform_users:manage")
  cancel(@Param("id") id: string) { return this.service.cancel(id); }
  @Post(":id/retry") @PlatformAdminPermissions("platform_users:manage")
  retry(@Param("id") id: string) { return this.service.retry(id); }
}
function positive(value: string | undefined, fallback: number) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
