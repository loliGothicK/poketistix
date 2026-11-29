"use client";

import { useAtom, useAtomValue } from "jotai";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { isAuthenticatedAtom } from "@/store/auth";
import {
  dismissedBannerIdsAtom,
  readNotificationIdsAtom,
  type AnnouncementNotification,
} from "@/store/notifications";

const emptySubscribe = () => () => {};

export function useNotifications(notifications: readonly AnnouncementNotification[]) {
  const isAuthenticated = useAtomValue(isAuthenticatedAtom);
  const [readIds, setReadIds] = useAtom(readNotificationIdsAtom);
  const [dismissedBannerIds, setDismissedBannerIds] = useAtom(dismissedBannerIdsAtom);
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const isVisible = mounted && isAuthenticated === true;

  const readIdSet = useMemo(() => new Set(readIds), [readIds]);
  const dismissedBannerIdSet = useMemo(() => new Set(dismissedBannerIds), [dismissedBannerIds]);

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !readIdSet.has(n.id)),
    [notifications, readIdSet],
  );

  const activeBanner = useMemo(
    () =>
      notifications.find(
        (n) =>
          n.priority === "important" && !readIdSet.has(n.id) && !dismissedBannerIdSet.has(n.id),
      ) ?? null,
    [notifications, readIdSet, dismissedBannerIdSet],
  );

  const markAsRead = useCallback(
    (id: string) => {
      setReadIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    },
    [setReadIds],
  );

  const markAllAsRead = useCallback(() => {
    setReadIds((prev) => {
      const next = new Set(prev);
      for (const n of notifications) {
        next.add(n.id);
      }
      return Array.from(next);
    });
  }, [notifications, setReadIds]);

  const dismissBanner = useCallback(
    (id: string) => {
      setDismissedBannerIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    },
    [setDismissedBannerIds],
  );

  return {
    isVisible,
    readIdSet,
    unreadCount: unreadNotifications.length,
    activeBanner,
    markAsRead,
    markAllAsRead,
    dismissBanner,
  };
}
