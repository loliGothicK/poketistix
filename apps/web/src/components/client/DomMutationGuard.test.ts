import { afterEach, describe, expect, it } from "vitest";
import { installDomMutationGuard } from "./DomMutationGuard";

describe("installDomMutationGuard", () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  it("does not throw NotFoundError when removeChild is called on a text node wrapped by browser translation", () => {
    restore = installDomMutationGuard();

    const button = document.createElement("button");
    const fontTag: string = "font";
    const font = document.createElement(fontTag);
    const text = document.createTextNode("保存");
    font.appendChild(text);
    button.appendChild(font);

    // Simulates React calling hostParent.removeChild(deletedFiber.stateNode)
    // after Google Translate moved the text node inside <font>.
    expect(() => button.removeChild(text)).not.toThrow();
    expect(button.removeChild(text)).toBe(text);
  });

  it("removes a normal direct child as expected", () => {
    restore = installDomMutationGuard();

    const parent = document.createElement("div");
    const child = document.createElement("span");
    parent.appendChild(child);

    const removed = parent.removeChild(child);
    expect(removed).toBe(child);
    expect(parent.childNodes.length).toBe(0);
  });

  it("does not throw NotFoundError when insertBefore referenceNode was moved out of parent", () => {
    restore = installDomMutationGuard();

    const parent = document.createElement("div");
    const fontTag: string = "font";
    const font = document.createElement(fontTag);
    const refText = document.createTextNode("label");
    font.appendChild(refText);
    parent.appendChild(font);

    const newNode = document.createElement("span");
    expect(() => parent.insertBefore(newNode, refText)).not.toThrow();
    expect(parent.insertBefore(newNode, refText)).toBe(newNode);
  });

  it("inserts normally when referenceNode is a direct child or null", () => {
    restore = installDomMutationGuard();

    const parent = document.createElement("div");
    const existing = document.createElement("span");
    parent.appendChild(existing);

    const inserted = document.createElement("b");
    parent.insertBefore(inserted, existing);
    expect(parent.firstChild).toBe(inserted);
  });
});
