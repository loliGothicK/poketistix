import { atomWithStorage } from "jotai/utils";

export type NotificationPriority = "normal" | "important";

export interface AnnouncementNotification {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly date: string;
  readonly priority: NotificationPriority;
  readonly tags: readonly string[];
}

/**
 * 既読済みの通知ID（ブログ記事スラッグ）を localStorage に永続化する。
 */
export const readNotificationIdsAtom = atomWithStorage<readonly string[]>(
  "poketistix_read_notifications_v1",
  [],
);

/**
 * 閉じた重要バナーの通知IDを localStorage に永続化する。
 */
export const dismissedBannerIdsAtom = atomWithStorage<readonly string[]>(
  "poketistix_dismissed_banners_v1",
  [],
);
