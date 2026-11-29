import { allPosts } from "content-collections";
import type { AnnouncementNotification } from "@/store/notifications";

const isDev = process.env.NODE_ENV !== "production";

/**
 * 指定ロケール向けに、`notify: true` が設定された公開ブログ記事から
 * クライアントへ渡す軽量な通知一覧を生成する（新しい順）。
 */
export function getAnnouncementNotifications(lang: string): readonly AnnouncementNotification[] {
  const targetLocale = lang === "ja" ? "ja" : "en";
  return allPosts
    .filter((post) => post.locale === targetLocale && post.notify && (isDev || !post.draft))
    .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
    .map((post) => ({
      id: post.slug,
      slug: post.slug,
      title: post.title,
      description: post.description,
      date: post.date.toISOString(),
      priority: post.notifyPriority,
      tags: post.tags,
    }));
}
