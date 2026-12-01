import { parseHTML } from "linkedom";

export function setupDom(markup = "<!doctype html><html><body><div id='root'></div></body></html>") {
  const parsed = parseHTML(markup);
  const window = parsed.window as unknown as Window & typeof globalThis;
  const element = (parsed as unknown as { Element?: { prototype: Record<string, unknown> } }).Element;
  const prototype = element?.prototype;
  if (prototype && typeof prototype.getClientRects !== "function") {
    prototype.getClientRects = () => [rect()];
  }
  if (prototype && typeof prototype.getBoundingClientRect !== "function") {
    prototype.getBoundingClientRect = () => rect();
  }
  if (prototype && typeof prototype.attachEvent !== "function") {
    prototype.attachEvent = () => {};
    prototype.detachEvent = () => {};
  }
  const textarea = (parsed as unknown as { HTMLTextAreaElement?: { prototype: Record<string, unknown> } })
    .HTMLTextAreaElement;
  if (textarea && typeof textarea.prototype.select !== "function") {
    textarea.prototype.select = () => {};
  }
  const getComputedStyle =
    (parsed as unknown as Record<string, unknown>).getComputedStyle ?? (() => ({ getPropertyValue: () => "" }));
  Object.defineProperty(window, "getComputedStyle", { configurable: true, value: getComputedStyle });
  const values: Record<string, unknown> = {
    window,
    document: parsed.document,
    navigator: parsed.navigator,
    HTMLElement: (parsed as unknown as Record<string, unknown>).HTMLElement,
    Element: element,
    Node: (parsed as unknown as Record<string, unknown>).Node,
    Event: (parsed as unknown as Record<string, unknown>).Event,
    CustomEvent: (parsed as unknown as Record<string, unknown>).CustomEvent,
    getComputedStyle,
    localStorage: parsed.localStorage,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  return { window, document: parsed.document };
}

function rect() {
  return {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    toJSON: () => ({}),
  };
}

const installed = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "getComputedStyle",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IS_REACT_ACT_ENVIRONMENT",
  "matchMedia",
  "IntersectionObserver",
  "MutationObserver",
];

export function teardownDom() {
  for (const key of installed) Reflect.deleteProperty(globalThis, key);
}
