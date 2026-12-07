"use client";

import { useEffect } from "react";

const PATCHED_KEY = Symbol.for("poketistix.domMutationGuardPatched");

type PatchedNodeProto = typeof Node.prototype & {
  [PATCHED_KEY]?: boolean;
};

/**
 * ブラウザ翻訳機能（Chrome Google Translate 等）や拡張機能がテキストノードを
 * `<font>` 等でラップした際、React の `commitDeletionEffectsOnFiber` / `insertBefore` で
 * `NotFoundError: Failed to execute 'removeChild' on 'Node'` が発生して画面全体が
 * クラッシュするのを防ぐ防御パッチ。
 *
 * Ref: https://github.com/facebook/react/issues/11538
 */
export function installDomMutationGuard(): () => void {
  if (typeof Node === "undefined") {
    return () => {};
  }

  const proto = Node.prototype as PatchedNodeProto;
  if (proto[PATCHED_KEY]) {
    return () => {};
  }

  // oxlint-disable-next-line typescript/unbound-method
  const originalRemoveChild = proto.removeChild;
  // oxlint-disable-next-line typescript/unbound-method
  const originalInsertBefore = proto.insertBefore;

  proto.removeChild = function <T extends Node>(child: T): T {
    if (child && child.parentNode !== this) {
      return child;
    }
    return originalRemoveChild.call(this, child) as T;
  };

  proto.insertBefore = function <T extends Node>(newNode: T, referenceNode: Node | null): T {
    if (referenceNode && referenceNode.parentNode !== this) {
      return newNode;
    }
    return originalInsertBefore.call(this, newNode, referenceNode) as T;
  };

  proto[PATCHED_KEY] = true;

  return () => {
    proto.removeChild = originalRemoveChild;
    proto.insertBefore = originalInsertBefore;
    delete proto[PATCHED_KEY];
  };
}

export function DomMutationGuard() {
  useEffect(() => {
    installDomMutationGuard();
  }, []);

  return null;
}
