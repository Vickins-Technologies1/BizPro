import { Platform } from "react-native";
import * as Device from "expo-device";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { createId } from "@/utils/id";
import { secureStore } from "@/storage/secure";
import {
  listNotifications as apiListNotifications,
  markNotificationRead as apiMarkNotificationRead,
  registerDevicePushToken as apiRegisterDevicePushToken,
  type NotificationRecord
} from "@/services/apiClient";
import { navigateFromNotification } from "@/navigation/navigationRef";

type NotificationSource = "remote" | "local";

export type AppInboxNotification = NotificationRecord & {
  source: NotificationSource;
};

type NotificationCache = {
  version: 1;
  entries: AppInboxNotification[];
};

type RegisterPushInput = {
  businessId: string;
  userId: string;
  deviceId: string;
  deviceName: string;
  platform: "android" | "ios" | "web";
  requestPermission?: boolean;
};

type StoredPushRegistration = {
  businessId: string;
  userId: string;
  deviceId: string;
  pushToken: string;
};

const DEFAULT_CACHE: NotificationCache = { version: 1, entries: [] };
let listenersInstalled = false;
let lastHandledResponse: string | null = null;
let registrationInFlight: Promise<PushRegistrationResult> | null = null;
let activeRegistration: RegisterPushInput | null = null;

type PushRegistrationResult =
  | { status: "registered"; token: string }
  | { status: "unavailable" | "not-requested" | "denied" | "error"; message: string };

function hasNotificationPermission(permission: Awaited<ReturnType<typeof Notifications.getPermissionsAsync>>) {
  // iOS provisional authorization permits quiet notification delivery.
  return permission.status === "granted" || (Platform.OS === "ios" && permission.ios?.status === 3);
}

async function ensureAndroidChannel() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("biz-pro", {
    name: "Dira OS",
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: "#2563EB"
  });
}

export async function getNotificationPermissionState() {
  if (Platform.OS === "web" || !Device.isDevice) return { available: false, granted: false, canAskAgain: false };
  const permission = await Notifications.getPermissionsAsync();
  return { available: true, granted: hasNotificationPermission(permission), canAskAgain: permission.canAskAgain !== false };
}

function configureNotificationHandler() {
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
        shouldShowBanner: true,
        shouldShowList: true
      })
    });
  } catch (error) {
    console.warn("[notifications] Native notification handler unavailable", error);
  }
}

function parseCache(raw: string | null): NotificationCache {
  if (!raw) return DEFAULT_CACHE;
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationCache>;
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      return DEFAULT_CACHE;
    }
    return { version: 1, entries: parsed.entries.filter(Boolean) as AppInboxNotification[] };
  } catch {
    return DEFAULT_CACHE;
  }
}

async function readCache() {
  return parseCache(await secureStore.getNotifications());
}

async function writeCache(cache: NotificationCache) {
  await secureStore.setNotifications(JSON.stringify(cache));
}

function mergeNotifications(entries: AppInboxNotification[]) {
  return [...entries].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt));
}

function normalizeNotification(input: Partial<AppInboxNotification> & Pick<AppInboxNotification, "id" | "title" | "body" | "category" | "priority" | "sentAt" | "createdAt" | "updatedAt">): AppInboxNotification {
  return {
    ...input,
    businessId: input.businessId ?? "",
    audienceUserId: input.audienceUserId ?? null,
    routeName: input.routeName ?? null,
    routeParams: input.routeParams ?? null,
    metadata: input.metadata ?? null,
    readAt: input.readAt ?? null,
    source: input.source ?? "local"
  };
}

export async function getStoredNotifications() {
  const cache = await readCache();
  return mergeNotifications(cache.entries);
}

export async function upsertStoredNotification(notification: AppInboxNotification) {
  const cache = await readCache();
  const next = cache.entries.filter((entry) => entry.id !== notification.id);
  next.unshift(notification);
  await writeCache({ version: 1, entries: mergeNotifications(next) });
  return notification;
}

export async function markStoredNotificationRead(id: string) {
  const cache = await readCache();
  const next = cache.entries.map((entry) => (entry.id === id ? { ...entry, readAt: new Date().toISOString() } : entry));
  await writeCache({ version: 1, entries: next });
}

export async function clearStoredNotifications() {
  await secureStore.clearNotifications();
}

export async function loadNotificationInbox() {
  const [remote, local] = await Promise.all([apiListNotifications().catch(() => []), getStoredNotifications()]);
  const merged = new Map<string, AppInboxNotification>();
  for (const notification of local) {
    merged.set(notification.id, notification);
  }
  for (const notification of remote) {
    merged.set(
      notification.id,
      normalizeNotification({
        ...notification,
        source: "remote"
      })
    );
  }
  const entries = mergeNotifications(Array.from(merged.values()));
  await writeCache({ version: 1, entries });
  return entries;
}

export async function markNotificationRead(id: string) {
  const current = (await getStoredNotifications()).find((notification) => notification.id === id);
  if (current) {
    await markStoredNotificationRead(id);
  }
  return apiMarkNotificationRead(id).catch(() => current ?? null);
}

export async function recordLocalNotification(input: {
  businessId?: string;
  title: string;
  body: string;
  category?: string;
  priority?: AppInboxNotification["priority"];
  routeName?: string | null;
  routeParams?: Record<string, unknown> | null;
  audienceUserId?: string | null;
  metadata?: Record<string, unknown> | null;
}) {
  const now = new Date().toISOString();
  const notification = normalizeNotification({
    id: createId(),
    businessId: input.businessId ?? "",
    title: input.title,
    body: input.body,
    category: input.category ?? "general",
    priority: input.priority ?? "normal",
    routeName: input.routeName ?? null,
    routeParams: input.routeParams ?? null,
    metadata: input.metadata ?? null,
    audienceUserId: input.audienceUserId ?? null,
    sentAt: now,
    readAt: null,
    createdAt: now,
    updatedAt: now,
    source: "local"
  });
  await upsertStoredNotification(notification);
  return notification;
}

export async function registerPushNotifications(input: RegisterPushInput): Promise<PushRegistrationResult> {
  if (registrationInFlight) {
    return registrationInFlight;
  }

  registrationInFlight = registerPushNotificationsInternal(input);
  try {
    return await registrationInFlight;
  } catch (error) {
    console.warn("[notifications] Notification setup failed", error);
    return { status: "error", message: "Notifications could not be enabled on this device. Please try again." };
  } finally {
    registrationInFlight = null;
  }
}

async function registerPushNotificationsInternal(input: RegisterPushInput): Promise<PushRegistrationResult> {
  if (Platform.OS === "web") {
    return { status: "unavailable" as const, message: "Push notifications are not available on web." };
  }

  if (!Device.isDevice) {
    return { status: "unavailable" as const, message: "Push notifications require a physical device." };
  }

  // Android requires a channel before the permission prompt on Android 13.
  await ensureAndroidChannel();
  const permission = await Notifications.getPermissionsAsync();
  let finalPermission = permission;
  if (!hasNotificationPermission(permission) && permission.canAskAgain !== false && input.requestPermission) {
    finalPermission = await Notifications.requestPermissionsAsync();
  }
  if (!hasNotificationPermission(finalPermission) && !input.requestPermission) {
    return { status: "not-requested" as const, message: "Notification permission has not been requested." };
  }
  if (!hasNotificationPermission(finalPermission)) {
    return { status: "denied" as const, message: "Notifications are disabled. You can enable them in Settings." };
  }

  activeRegistration = input;

  const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId ?? null;
  if (!projectId) {
    return { status: "error", message: "Push notifications are not configured for this app build." };
  }

  try {
    const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    const previousRaw = await secureStore.getPushRegistration();
    let previous: StoredPushRegistration | null = null;
    try {
      previous = previousRaw ? (JSON.parse(previousRaw) as StoredPushRegistration) : null;
    } catch {
      previous = null;
    }

    const unchanged = previous?.businessId === input.businessId && previous.userId === input.userId && previous.deviceId === input.deviceId && previous.pushToken === token;
    if (!unchanged) {
      await apiRegisterDevicePushToken({ ...input, pushToken: token });
      await secureStore.setPushRegistration(JSON.stringify({
        businessId: input.businessId,
        userId: input.userId,
        deviceId: input.deviceId,
        pushToken: token
      } satisfies StoredPushRegistration));
    }
    return { status: "registered", token };
  } catch (error) {
    console.warn("[notifications] Push registration failed", error);
    return { status: "error", message: "Notifications could not be enabled on this device. Check your connection and try again." };
  }
}

export function configureNotificationListeners() {
  if (listenersInstalled) {
    return () => undefined;
  }
  listenersInstalled = true;
  configureNotificationHandler();
  void Notifications.setNotificationCategoryAsync("dira-business", [
    { identifier: "VIEW_DETAILS", buttonTitle: "View details", options: { opensAppToForeground: true } },
    { identifier: "MARK_READ", buttonTitle: "Mark as read", options: { opensAppToForeground: false } }
  ]).catch((error) => console.warn("[notifications] Could not configure notification actions", error));

  const receivedSubscription = safeAddListener(() => Notifications.addNotificationReceivedListener((notification) => {
    const content = notification.request.content;
    const data = (content.data ?? {}) as Record<string, unknown>;
    void upsertStoredNotification(
      normalizeNotification({
        id: String(data.notificationId ?? createId()),
        businessId: String(data.businessId ?? ""),
        audienceUserId: data.audienceUserId ? String(data.audienceUserId) : null,
        title: content.title ?? "Dira OS alert",
        body: content.body ?? "",
        category: String(data.category ?? "general"),
        priority: (data.priority as AppInboxNotification["priority"]) ?? "normal",
        routeName: data.routeName ? String(data.routeName) : null,
        routeParams: (data.routeParams as Record<string, unknown> | undefined) ?? null,
        metadata: (data.metadata as Record<string, unknown> | undefined) ?? null,
        sentAt: String(data.sentAt ?? new Date().toISOString()),
        readAt: null,
        createdAt: String(data.createdAt ?? new Date().toISOString()),
        updatedAt: new Date().toISOString(),
        source: "remote"
      })
    );
  }));

  function handleResponse(response: Notifications.NotificationResponse) {
    const key = `${response.notification.request.identifier}:${response.actionIdentifier}`;
    if (key === lastHandledResponse) return;
    lastHandledResponse = key;
    const data = (response.notification.request.content.data ?? {}) as Record<string, unknown>;
    const notificationId = data.notificationId ? String(data.notificationId) : null;
    if (notificationId) {
      void markNotificationRead(notificationId).catch(() => undefined);
    }
    if (response.actionIdentifier !== "MARK_READ" && data.routeName) {
      navigateFromNotification(String(data.routeName), (data.routeParams as Record<string, unknown> | undefined) ?? null);
    }
    void Notifications.clearLastNotificationResponseAsync().catch((error) => {
      console.warn("[notifications] Could not clear the last notification response", error);
    });
  }

  const responseSubscription = safeAddListener(() => Notifications.addNotificationResponseReceivedListener(handleResponse));

  const pushTokenSubscription = safeAddListener(() => Notifications.addPushTokenListener(() => {
    const registration = activeRegistration;
    if (!registration) return;
    // The listener reports a native token. Refresh the Expo token used by the API.
    void registerPushNotifications({ ...registration, requestPermission: false })
      .catch((error) => console.warn("[notifications] Push token refresh registration failed", error));
  }));

  void safeGetLastNotificationResponse().then((response) => {
    if (!response) return;
    handleResponse(response);
  });

  return () => {
    receivedSubscription.remove();
    responseSubscription.remove();
    pushTokenSubscription.remove();
    activeRegistration = null;
    listenersInstalled = false;
  };
}

function safeAddListener<T extends { remove: () => void }>(register: () => T): T {
  try {
    return register();
  } catch (error) {
    console.warn("[notifications] Native listener unavailable", error);
    return { remove: () => undefined } as T;
  }
}

async function safeGetLastNotificationResponse() {
  try {
    return await Notifications.getLastNotificationResponseAsync();
  } catch (error) {
    console.warn("[notifications] Could not read the last notification response", error);
    return null;
  }
}
