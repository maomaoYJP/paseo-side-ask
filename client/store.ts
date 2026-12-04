export type SelectionSourceKind = "chat" | "markdown" | "file";

/** 划词捕获到的上下文，等待在侧边栏提问。 */
export interface SelectionDraft {
  id: number;
  workspaceId: string;
  sourceKind: SelectionSourceKind;
  sourceTitle: string;
  sourceAgentId: string | null;
  quote: string;
}

type Listener = () => void;

let nextDraftId = 1;
const draftsByWorkspace = new Map<string, SelectionDraft>();
const activeAgentsByWorkspace = new Map<string, string>();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeStore(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSelectionDraft(workspaceId: string): SelectionDraft | null {
  return draftsByWorkspace.get(workspaceId) ?? null;
}

export function setSelectionDraft(input: Omit<SelectionDraft, "id">): SelectionDraft {
  const draft: SelectionDraft = { ...input, id: nextDraftId++ };
  draftsByWorkspace.set(input.workspaceId, draft);
  emit();
  return draft;
}

export function clearSelectionDraft(workspaceId: string): void {
  if (!draftsByWorkspace.delete(workspaceId)) return;
  emit();
}

/** 记录当前存活的临时 agent，便于插件卸载或面板关闭时统一清理。 */
export function trackActiveAgent(workspaceId: string, agentId: string | null): void {
  if (agentId) {
    activeAgentsByWorkspace.set(workspaceId, agentId);
  } else {
    activeAgentsByWorkspace.delete(workspaceId);
  }
}

export function takeAllActiveAgents(): string[] {
  const ids = Array.from(activeAgentsByWorkspace.values());
  activeAgentsByWorkspace.clear();
  draftsByWorkspace.clear();
  return ids;
}
