"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import type { AnnouncementNotification } from "@/store/notifications";
import { useNotifications } from "./useNotifications";

/**
 * 対象のブログ記事を直接開いた際に自動で既読化するリーフコンポーネント。
 * Next.js 16 Cache Components で usePathname() がレイアウト全体を suspend しないよう、
 * 呼び出し側で <Suspense fallback={null}> にラップして配置する。
 */
export function NotificationReadSync({
  notifications,
}: {
  readonly notifications: readonly AnnouncementNotification[];
}) {
  const pathname = usePathname();
  const { isVisible, readIdSet, markAsRead } = useNotifications(notifications);

  useEffect(() => {
    if (!isVisible) return;
    const match = pathname.match(/^\/(?:en|ja)\/blog\/(.+)$/);
    const currentSlug = match?.[1];
    if (!currentSlug) return;
    const matched = notifications.find((n) => n.slug === currentSlug);
    if (matched && !readIdSet.has(matched.id)) {
      markAsRead(matched.id);
    }
  }, [isVisible, pathname, notifications, readIdSet, markAsRead]);

  return null;
}
