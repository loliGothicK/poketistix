"use client";

import { useEffect } from "react";
import { atom, useSetAtom } from "jotai";

/**
 * ルートパラメータ [lang] から同期されたアクティブ言語。
 * SSR の App Shell 生成時は null のままにし、Suspense 配下の LangParamHydrator 経由で同期する。
 */
export const routeLangAtom = atom<string | null>(null);

export function LangParamHydrator({ lang }: { readonly lang: string }) {
  const setRouteLang = useSetAtom(routeLangAtom);

  useEffect(() => {
    setRouteLang(lang);
  }, [lang, setRouteLang]);

  return null;
}
