import { Platform } from "react-native";
import type { SelectionSourceKind } from "./store";

/**
 * 桌面端 / Web 端专用辅助（唯一接触 DOM 的文件）：
 * 1. 全局划词监听 + 浮出「侧边提问」按钮；
 * 2. 去掉面板内 TextInput 聚焦时的浏览器默认绿色外框线；
 * 3. 支持面板右上角「关闭」按钮直接关闭 Explorer 里的当前标签页。
 *
 * 如未来 Paseo 升级导致 DOM 标记变化，只需调整下面这一小段选择器常量即可。
 */
const SOURCES: ReadonlyArray<{ kind: SelectionSourceKind; selector: string }> = [
  { kind: "chat", selector: '[data-testid="agent-chat-scroll"]' },
  { kind: "markdown", selector: '[data-testid="markdown-preview-frame"]' },
  { kind: "file", selector: '[data-testid="file-source-editor"]' },
];
const PANE_SELECTOR = '[data-testid^="workspace-pane-"]';
const EXPLORER_SELECTOR = '[data-testid="workspace-explorer-sidebar"]';
const ACTIVE_TAB_SELECTOR = '[role="tab"][aria-selected="true"], [data-testid^="workspace-tab-"][aria-selected="true"]';
const ACTIVE_AGENT_TAB_SELECTOR = '[data-testid^="workspace-tab-agent_"][aria-selected="true"]';
const AGENT_TAB_PREFIX = "workspace-tab-agent_";
const OWN_PANEL_ID = "side-ask-panel";
const OWN_PANEL_SELECTOR = `#${OWN_PANEL_ID}`;
const PANEL_STYLE_ID = "side-ask-panel-style";

export interface WebSelectionResult {
  workspaceId: string;
  sourceKind: SelectionSourceKind;
  sourceTitle: string;
  sourceAgentId: string | null;
  quote: string;
}

// 本项目 tsconfig 不引入 DOM lib，按需声明最小类型
interface DomRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}
interface DomEvent {
  readonly target: DomNode | null;
  preventDefault(): void;
  stopPropagation(): void;
}
interface DomKeyEvent extends DomEvent {
  readonly key: string;
  readonly shiftKey: boolean;
}
interface DomNode {
  readonly nodeType: number;
  readonly parentElement: DomElement | null;
  contains(node: DomNode | null): boolean;
}
interface DomStyle {
  readonly color: string;
  readonly backgroundColor: string;
  readonly fontFamily: string;
  setProperty(name: string, value: string, priority?: string): void;
}
interface DomElement extends DomNode {
  readonly style: DomStyle;
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  textContent: string | null;
  innerHTML: string;
  closest(selector: string): DomElement | null;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): ArrayLike<DomElement>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  appendChild<T extends DomNode>(child: T): T;
  click(): void;
  remove(): void;
  getClientRects(): ArrayLike<DomRect>;
  attachShadow(init: { mode: "open" }): {
    innerHTML: string;
    querySelector(selector: string): DomElement | null;
  };
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
}
interface DomRange {
  readonly startContainer: DomNode;
  readonly endContainer: DomNode;
  getClientRects(): ArrayLike<DomRect>;
  getBoundingClientRect(): DomRect;
}
interface DomSelection {
  readonly isCollapsed: boolean;
  readonly rangeCount: number;
  getRangeAt(index: number): DomRange;
  toString(): string;
}

declare const window: {
  readonly location: { readonly pathname: string; readonly hash: string };
  readonly innerWidth: number;
  readonly innerHeight: number;
  getSelection(): DomSelection | null;
  getComputedStyle(element: DomElement): DomStyle;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
};
declare const document: {
  readonly body: DomElement;
  readonly head?: DomElement;
  getElementById(id: string): DomElement | null;
  createElement(tag: string): DomElement;
  addEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DomEvent) => void, capture?: boolean): void;
};

interface CapturedSelection {
  result: WebSelectionResult;
  rect: DomRect;
  anchor: DomElement;
}

const PANEL_RESET_CSS = `
#${OWN_PANEL_ID} textarea,
#${OWN_PANEL_ID} textarea:focus,
#${OWN_PANEL_ID} textarea:focus-visible,
#${OWN_PANEL_ID} input,
#${OWN_PANEL_ID} input:focus,
#${OWN_PANEL_ID} input:focus-visible {
  outline: none !important;
  box-shadow: none !important;
}
`;

const BUTTON_STYLE = `
:host { all: initial; }
.pill {
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 10px;
  background: var(--sa-bg, #ffffff);
  border: 1px solid var(--sa-border, rgba(0,0,0,0.12));
  box-shadow: var(--sa-shadow, 0 8px 24px rgba(0,0,0,0.12));
}
button {
  all: unset;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 7px;
  font-family: var(--sa-font, system-ui, sans-serif);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 16px;
  color: var(--sa-fg, #18181b);
  cursor: pointer;
  white-space: nowrap;
  user-select: none;
  transition: background-color 120ms ease;
}
button:hover {
  background: var(--sa-hover, rgba(0,0,0,0.06));
}
svg {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
  opacity: 0.8;
}
`;

const ASK_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
  '<path d="M8 10h8"/><path d="M8 14h5"/>' +
  "</svg>";

/** 关闭右侧 Explorer 中当前激活的「划词问答」标签页（仅桌面/Web 端）。 */
export function closeOwnExplorerTab(): boolean {
  if (Platform.OS !== "web" || typeof document === "undefined") return false;
  const panel = document.getElementById(OWN_PANEL_ID);
  const sidebar = panel?.closest(EXPLORER_SELECTOR);
  if (!sidebar) return false;
  const activeTab = sidebar.querySelector('[data-testid^="workspace-tab-"][aria-selected="true"]');
  const chip = activeTab?.parentElement;
  if (!activeTab || !chip) return false;
  const buttons = Array.from(chip.querySelectorAll('[role="button"], button'));
  const closeBtn = buttons.find((el) => el !== activeTab && !activeTab.contains(el));
  if (!closeBtn) return false;
  closeBtn.click();
  return true;
}

/** 安装全局划词浮钮与面板输入框样式修正（仅 Web / 桌面端生效，移动端为空操作）。 */
export function installSelectionTrigger(
  onAsk: (result: WebSelectionResult) => void,
  getLabel: () => string = () => "Side Ask",
): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  let panelStyle = document.getElementById(PANEL_STYLE_ID);
  if (!panelStyle && document.head) {
    panelStyle = document.createElement("style");
    panelStyle.setAttribute("id", PANEL_STYLE_ID);
    panelStyle.textContent = PANEL_RESET_CSS;
    document.head.appendChild(panelStyle);
  }

  const host = document.createElement("div");
  host.setAttribute("data-side-ask-bar", "");
  for (const [k, v] of [
    ["position", "fixed"],
    ["top", "0"],
    ["left", "0"],
    ["z-index", "2147483000"],
    ["display", "none"],
  ] as const) {
    host.style.setProperty(k, v, "important");
  }

  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>${BUTTON_STYLE}</style><div class="pill"><button type="button">${ASK_ICON}<span></span></button></div>`;
  const button = shadow.querySelector("button")!;
  const labelEl = shadow.querySelector("span")!;
  labelEl.textContent = getLabel();
  document.body.appendChild(host);

  let current: CapturedSelection | null = null;
  let timer = 0;

  const hide = () => {
    current = null;
    host.style.setProperty("display", "none", "important");
  };

  const show = (captured: CapturedSelection) => {
    current = captured;
    labelEl.textContent = getLabel();
    applyTheme(host, captured.anchor);
    host.style.setProperty("display", "block", "important");

    const width = button.offsetWidth + 8 || 96;
    const height = button.offsetHeight + 8 || 34;
    const gap = 8;
    const left = clamp(
      captured.rect.left + captured.rect.width / 2 - width / 2,
      gap,
      window.innerWidth - width - gap,
    );
    const above = captured.rect.top - height - gap;
    const top =
      above >= gap
        ? above
        : clamp(captured.rect.bottom + gap, gap, window.innerHeight - height - gap);

    host.style.setProperty("left", `${Math.round(left)}px`, "important");
    host.style.setProperty("top", `${Math.round(top)}px`, "important");
  };

  const sync = () => {
    timer = 0;
    const captured = readSelection(host);
    if (captured) show(captured);
    else hide();
  };

  const schedule = () => {
    if (timer) return;
    timer = window.setTimeout(sync, 16);
  };

  const onButtonMouseDown = (event: DomEvent) => {
    // 防止点击浮钮时清空页面文字选区
    event.preventDefault();
  };

  const onButtonClick = (event: DomEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!current) return;
    const payload = current.result;
    hide();
    onAsk(payload);
  };

  const insideHost = (event: DomEvent) => event.target !== null && host.contains(event.target);

  const onPointerDown = (event: DomEvent) => {
    if (!insideHost(event)) hide();
  };
  const onPointerUp = (event: DomEvent) => {
    if (!insideHost(event)) schedule();
  };
  const onKeyUp = (event: DomEvent) => {
    const keyEvent = event as DomKeyEvent;
    if (keyEvent.key === "Escape") {
      hide();
      return;
    }
    if (keyEvent.shiftKey && !insideHost(event)) schedule();
  };
  const onSelectionChange = () => {
    if (!current) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) hide();
  };
  const onViewportChange = () => {
    if (current) schedule();
  };

  button.addEventListener("mousedown", onButtonMouseDown);
  button.addEventListener("click", onButtonClick);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerUp, true);
  document.addEventListener("keyup", onKeyUp, true);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("scroll", onViewportChange, true);
  window.addEventListener("resize", onViewportChange);

  return () => {
    window.clearTimeout(timer);
    button.removeEventListener("mousedown", onButtonMouseDown);
    button.removeEventListener("click", onButtonClick);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerUp, true);
    document.removeEventListener("keyup", onKeyUp, true);
    document.removeEventListener("selectionchange", onSelectionChange);
    window.removeEventListener("scroll", onViewportChange, true);
    window.removeEventListener("resize", onViewportChange);
    host.remove();
    document.getElementById(PANEL_STYLE_ID)?.remove();
  };
}

function readSelection(ignoreHost: DomElement): CapturedSelection | null {
  const workspaceId = currentWorkspaceIdFromLocation();
  if (!workspaceId) return null;

  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const quote = selection.toString().trim();
  if (!quote) return null;

  const range = selection.getRangeAt(0);
  const start = elementOf(range.startContainer);
  const end = elementOf(range.endContainer);
  if (!start || !end) return null;
  if (ignoreHost.contains(start) || start.closest(OWN_PANEL_SELECTOR)) return null;
  if (start.closest("textarea, input")) return null;

  // 匹配选区所在的标签页内容区域（对话 / Markdown 预览 / 代码编辑器）
  let matched: { kind: SelectionSourceKind; container: DomElement } | null = null;
  for (const source of SOURCES) {
    const container = start.closest(source.selector);
    if (container && end.closest(source.selector) === container) {
      matched = { kind: source.kind, container };
      break;
    }
  }
  if (!matched) return null;

  const rects = range.getClientRects();
  const rect = rects.length > 0 ? rects[0]! : range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;

  const sourceAgentId =
    matched.kind === "chat" ? readAgentIdInPane(matched.container) : null;
  const sourceTitle = readTabTitleInPane(matched.container);

  return {
    result: {
      workspaceId,
      sourceKind: matched.kind,
      sourceTitle,
      sourceAgentId,
      quote,
    },
    rect,
    anchor: start,
  };
}

function currentWorkspaceIdFromLocation(): string | null {
  const route = `${window.location.pathname}${window.location.hash}`;
  const match = route.match(/\/workspace\/([^/?#]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return match[1]!;
  }
}

function readAgentIdInPane(from: DomElement): string | null {
  const tab = findUniqueVisibleInPane(from, ACTIVE_AGENT_TAB_SELECTOR);
  const testId = tab?.getAttribute("data-testid") ?? "";
  return testId.startsWith(AGENT_TAB_PREFIX) ? testId.slice(AGENT_TAB_PREFIX.length) || null : null;
}

function readTabTitleInPane(from: DomElement): string {
  const tab = findUniqueVisibleInPane(from, ACTIVE_TAB_SELECTOR);
  return tab?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function findUniqueVisibleInPane(from: DomElement, selector: string): DomElement | null {
  const pane = from.closest(PANE_SELECTOR);
  if (!pane) return null;
  const matches = Array.from(pane.querySelectorAll(selector)).filter(
    (el) => el.getClientRects().length > 0,
  );
  return matches.length === 1 ? matches[0]! : null;
}

function elementOf(node: DomNode | null): DomElement | null {
  if (!node) return null;
  return node.nodeType === 1 ? (node as DomElement) : node.parentElement;
}

function parseRgb(color: string): [number, number, number, number] | null {
  const match = color.match(/rgba?\(([^)]+)\)/);
  if (!match) return null;
  const parts = match[1]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
}

function applyTheme(host: DomElement, anchor: DomElement): void {
  const style = window.getComputedStyle(anchor);
  const fg = style.color || "#18181b";
  let bgRgb: [number, number, number, number] | null = null;
  let bg = "#ffffff";
  for (let node: DomElement | null = anchor; node; node = node.parentElement) {
    const candidate = window.getComputedStyle(node).backgroundColor;
    const parsed = parseRgb(candidate);
    if (parsed && parsed[3] > 0.9) {
      bgRgb = parsed;
      bg = candidate;
      break;
    }
  }
  const dark = bgRgb ? (0.2126 * bgRgb[0] + 0.7152 * bgRgb[1] + 0.0722 * bgRgb[2]) / 255 < 0.5 : false;
  host.style.setProperty("--sa-fg", fg);
  host.style.setProperty("--sa-bg", bg);
  host.style.setProperty("--sa-border", dark ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.11)");
  host.style.setProperty("--sa-hover", dark ? "rgba(255,255,255,0.09)" : "rgba(0,0,0,0.06)");
  host.style.setProperty(
    "--sa-shadow",
    dark ? "0 10px 28px rgba(0,0,0,0.45)" : "0 8px 24px rgba(0,0,0,0.12)",
  );
  host.style.setProperty("--sa-font", style.fontFamily || "system-ui, sans-serif");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
