import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { SelectionSourceKind } from "./store";

type PaseoApi = PluginClientContext["paseo"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;

export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
}

export interface ThinkingOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
}

export interface ModelOption {
  /** 唯一键：`provider\u001Fmodel` */
  key: string;
  provider: string;
  providerLabel: string;
  model: string;
  label: string;
  thinkingOptions: ThinkingOption[];
  defaultThinking?: string;
}

export const DEFAULT_QUESTION_EN = "Please explain this concisely.";
export const DEFAULT_QUESTION_ZH = "请简洁清晰地解释这段内容。";
const MAX_QUOTE_CHARS = 8_000;
const MAX_CONTEXT_CHARS = 12_000;

function isChineseLocale(locale?: string): boolean {
  return Boolean(locale && /^zh\b/i.test(locale));
}

/** 把选中的文字格式化成 Markdown 引用块。 */
export function formatQuoteBlock(raw: string): string {
  const text = clip(raw.replace(/\r\n?/g, "\n").trim(), MAX_QUOTE_CHARS);
  return text
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/** 组装发送给模型（以及乐观展示在对话中）的用户消息文本。 */
export function composeUserPrompt(
  question: string,
  quote?: string | null,
  defaultQuestion: string = DEFAULT_QUESTION_EN,
): string {
  const trimmedQuote = quote?.trim() ?? "";
  const trimmedQuestion = question.trim() || (trimmedQuote ? defaultQuestion : "");
  if (!trimmedQuestion) return "";
  if (!trimmedQuote) return trimmedQuestion;
  return `${formatQuoteBlock(trimmedQuote)}\n\n${trimmedQuestion}`;
}

/** 读取当前主机所有已启用且可选的模型及其思考强度选项。 */
export async function listModelOptions(
  paseo: PaseoApi,
  cwd?: string | null,
): Promise<ModelOption[]> {
  const snapshot = await paseo.providers.snapshot(cwd ? { cwd } : undefined);
  const options: ModelOption[] = [];
  for (const entry of snapshot.entries) {
    if (entry.enabled === false) continue;
    const providerLabel = entry.label ?? entry.provider;
    for (const model of entry.models ?? []) {
      if (model.isSelectable === false) continue;
      const thinkingOptions: ThinkingOption[] = (model.thinkingOptions ?? []).map((opt) => ({
        id: opt.id,
        label: opt.label || opt.id,
        description: opt.description,
        isDefault: opt.isDefault,
      }));
      const defaultThinking =
        model.defaultThinkingOptionId ??
        thinkingOptions.find((opt) => opt.isDefault)?.id ??
        thinkingOptions[0]?.id;
      options.push({
        key: `${entry.provider}\u001F${model.id}`,
        provider: entry.provider,
        providerLabel,
        model: model.id,
        label: model.label || model.id,
        thinkingOptions,
        defaultThinking: defaultThinking ?? undefined,
      });
    }
  }
  return options;
}

/**
 * 推断「自动模型」当前实际会使用的模型和默认思考强度，
 * 以便未手动切换模型时也可以直接调整思考强度。
 */
export async function resolveAutoModelOption(
  paseo: PaseoApi,
  workspaceId: string,
  sourceAgentId: string | null,
  models: ModelOption[],
): Promise<{ model: ModelOption | null; thinkingOptionId: string | null }> {
  if (models.length === 0) return { model: null, thinkingOptionId: null };

  const matchAgent = (agent: {
    provider?: string | null;
    model?: string | null;
    runtimeInfo?: { model?: string | null } | null;
    thinkingOptionId?: string | null;
  } | null) => {
    if (!agent?.provider) return null;
    const modelId = agent.model ?? agent.runtimeInfo?.model ?? null;
    const found =
      (modelId
        ? models.find((m) => m.provider === agent.provider && m.model === modelId)
        : null) ?? models.find((m) => m.provider === agent.provider);
    if (!found) return null;
    const thinking =
      agent.thinkingOptionId &&
      found.thinkingOptions.some((opt) => opt.id === agent.thinkingOptionId)
        ? agent.thinkingOptionId
        : (found.defaultThinking ?? null);
    return { model: found, thinkingOptionId: thinking };
  };

  if (sourceAgentId) {
    const ref = paseo.agents.ref(sourceAgentId);
    const snap = (await ref.refresh().catch(() => null))?.agent ?? ref.current();
    const matched = matchAgent(snap);
    if (matched) return matched;
  }

  const recent = await findRecentAgent(paseo, workspaceId).catch(() => null);
  const matchedRecent = matchAgent(recent);
  if (matchedRecent) return matchedRecent;

  const fallback = models[0] ?? null;
  return {
    model: fallback,
    thinkingOptionId: fallback?.defaultThinking ?? null,
  };
}

/**
 * 创建一个后台临时 agent（background: true）：
 * - 不会生成普通标签页，也不会出现在工作区侧边栏列表或子 Agent 列表中；
 * - 带 labels["side-ask"] = "ephemeral"，关闭时由服务端彻底删除磁盘文件。
 */
export async function startSideAskSession(
  paseo: PaseoApi,
  input: {
    workspaceId: string;
    sourceKind: SelectionSourceKind;
    sourceTitle: string;
    sourceAgentId: string | null;
    prompt: string;
    selectedModel?: ModelOption | null;
    thinkingOptionId?: string | null;
    priorTurns?: ChatTurn[];
    locale?: string;
    sessionTitle?: string;
    noProviderError?: string;
  },
): Promise<string> {
  const { provider, modeId, thinkingOptionId, recentTurns } = await resolveSessionConfig(
    paseo,
    input.workspaceId,
    input.sourceAgentId,
    input.selectedModel ?? null,
    input.thinkingOptionId ?? null,
    input.noProviderError,
  );

  const systemPrompt = buildSystemPrompt({
    sourceKind: input.sourceKind,
    sourceTitle: input.sourceTitle,
    recentTurns,
    priorTurns: input.priorTurns ?? [],
    locale: input.locale,
  });

  const agent = await paseo.workspaces.ref(input.workspaceId).agents.create({
    config: {
      provider,
      modeId,
      thinkingOptionId,
      systemPrompt,
    },
    background: true,
    labels: { "side-ask": "ephemeral" },
    title: input.sessionTitle ?? (isChineseLocale(input.locale) ? "划词问答（临时）" : "Side Ask (Ephemeral)"),
    prompt: input.prompt,
  });

  return agent.id;
}

/** 在当前临时会话里继续追问。 */
export async function sendFollowUp(
  paseo: PaseoApi,
  agentId: string,
  prompt: string,
): Promise<void> {
  if (!prompt.trim()) return;
  await paseo.agents.ref(agentId).send(prompt, { activeTurnBehavior: "steer" });
}

/** 终止临时 agent，并通知服务端删除落盘 JSON 记录。 */
export async function destroySideAskSession(
  paseo: PaseoApi,
  purge: (input: { agentId: string }) => Promise<{ removed: boolean }>,
  agentId: string,
): Promise<void> {
  await paseo.agents.ref(agentId).archive().catch(() => {});
  await purge({ agentId }).catch(() => {});
}

/** 读取临时对话中的用户/助手消息列表（合并流式分片）。 */
export async function readTurns(agent: AgentHandle, limit = 100): Promise<ChatTurn[]> {
  const page = await agent.timeline.refetch({
    direction: "tail",
    limit,
    projection: "projected",
  });
  const turns: ChatTurn[] = [];
  for (const entry of page.entries) {
    const item = entry.item;
    if (item.type !== "user_message" && item.type !== "assistant_message") continue;
    const role = item.type === "user_message" ? "user" : "assistant";
    const last = turns[turns.length - 1];
    if (last && last.role === role) {
      last.text = `${last.text}\n\n${item.text}`;
    } else {
      turns.push({ role, text: item.text });
    }
  }
  return turns;
}

async function resolveSessionConfig(
  paseo: PaseoApi,
  workspaceId: string,
  sourceAgentId: string | null,
  selectedModel: ModelOption | null,
  selectedThinkingId: string | null,
  noProviderError?: string,
): Promise<{
  provider: string;
  modeId?: string;
  thinkingOptionId?: string;
  recentTurns: ChatTurn[];
}> {
  let recentTurns: ChatTurn[] = [];
  let sourceSnapshot: Awaited<ReturnType<AgentHandle["refresh"]>> | null = null;

  if (sourceAgentId) {
    const parent = paseo.agents.ref(sourceAgentId);
    const [refetched, turns] = await Promise.all([
      parent.refresh().catch(() => null),
      readTurns(parent, 24).catch(() => [] as ChatTurn[]),
    ]);
    sourceSnapshot = refetched;
    recentTurns = turns;
  }

  // 若用户手动指定了模型，优先使用用户选择的模型（仍保留主对话上下文）
  if (selectedModel) {
    return {
      provider: `${selectedModel.provider}/${selectedModel.model}`,
      thinkingOptionId: selectedThinkingId ?? selectedModel.defaultThinking,
      recentTurns,
    };
  }

  // 1. 若划词来自对话标签页，继承该对话的模型和参数（用户手动调整的思考强度优先）
  const snapshot = sourceSnapshot?.agent ?? (sourceAgentId ? paseo.agents.ref(sourceAgentId).current() : null);
  if (snapshot?.provider) {
    const model = snapshot.model ?? snapshot.runtimeInfo?.model ?? null;
    return {
      provider: model ? `${snapshot.provider}/${model}` : snapshot.provider,
      modeId: snapshot.currentModeId ?? undefined,
      thinkingOptionId: selectedThinkingId ?? snapshot.thinkingOptionId ?? undefined,
      recentTurns,
    };
  }

  // 2. 否则（Markdown 预览 / 代码文件），继承当前工作区最近使用过的对话模型
  const recent = await findRecentAgent(paseo, workspaceId);
  if (recent?.provider) {
    const model = recent.model ?? recent.runtimeInfo?.model ?? null;
    return {
      provider: model ? `${recent.provider}/${model}` : recent.provider,
      modeId: recent.currentModeId ?? undefined,
      thinkingOptionId: selectedThinkingId ?? recent.thinkingOptionId ?? undefined,
      recentTurns: [],
    };
  }

  // 3. 工作区里还没有任何对话时，回退到首个可用 Provider
  const available = await paseo.providers.listAvailable();
  const first = available.providers.find((item) => item.available);
  if (!first) {
    throw new Error(
      noProviderError ??
        "No available model provider found. Please configure one in Paseo settings first.",
    );
  }
  return {
    provider: first.provider,
    thinkingOptionId: selectedThinkingId ?? undefined,
    recentTurns: [],
  };
}

async function findRecentAgent(paseo: PaseoApi, workspaceId: string) {
  const result = await paseo.agents.list({
    scope: "active",
    includeBackground: false,
    page: { limit: 100 },
  });
  const candidates = result.entries
    .map((entry) => entry.agent)
    .filter(
      (agent) =>
        agent.workspaceId === workspaceId &&
        !agent.archivedAt &&
        !agent.background &&
        !agent.internal &&
        !agent.providerUnavailable &&
        agent.status !== "closed",
    );

  candidates.sort((a, b) => timestampOf(b) - timestampOf(a));
  return candidates[0] ?? null;
}

function buildSystemPrompt(input: {
  sourceKind: SelectionSourceKind;
  sourceTitle: string;
  recentTurns: ChatTurn[];
  priorTurns: ChatTurn[];
  locale?: string;
}): string {
  const zh = isChineseLocale(input.locale);
  const untitled = zh ? "未命名" : "Untitled";
  const sourceLabel = zh
    ? input.sourceKind === "chat"
      ? "主对话"
      : input.sourceKind === "markdown"
        ? `Markdown 文档（${input.sourceTitle || untitled}）`
        : `代码/文件（${input.sourceTitle || untitled}）`
    : input.sourceKind === "chat"
      ? "Main chat"
      : input.sourceKind === "markdown"
        ? `Markdown document (${input.sourceTitle || untitled})`
        : `Code/file (${input.sourceTitle || untitled})`;

  const lines = zh
    ? [
        "你是 Paseo 右侧边栏的临时划词问答助手。",
        "用户正在阅读内容，对选中的片段做快速追问，结束后该对话会被直接删除。",
        "请直接、清晰、简洁地回答；除非用户明确要求，否则不要修改文件、不要执行命令。",
        `当前内容来源：${sourceLabel}`,
      ]
    : [
        "You are a temporary side-ask assistant in Paseo's Explorer sidebar.",
        "The user is reading content and asking quick follow-up questions about a highlighted snippet. This ephemeral chat will be deleted when closed.",
        "Answer directly, clearly, and concisely. Do not modify files or run commands unless explicitly requested.",
        `Content source: ${sourceLabel}`,
      ];

  const speaker = (role: "user" | "assistant") =>
    zh ? (role === "user" ? "用户" : "助手") : role === "user" ? "User" : "Assistant";
  const suffix = zh ? "\n…（已截断）" : "\n… (truncated)";

  if (input.recentTurns.length > 0) {
    const transcript = input.recentTurns
      .map((turn) => `${speaker(turn.role)}: ${turn.text}`)
      .join("\n\n");
    lines.push(
      "",
      zh
        ? "以下是主对话的近期上下文（仅供参考，帮助理解用户的引用）："
        : "Recent turns from the source chat (for reference only, to understand the quoted snippet):",
      clip(transcript, MAX_CONTEXT_CHARS, suffix),
    );
  }

  if (input.priorTurns.length > 0) {
    const sideTranscript = input.priorTurns
      .map((turn) => `${speaker(turn.role)}: ${turn.text}`)
      .join("\n\n");
    lines.push(
      "",
      zh
        ? "以下是本次侧边栏临时对话的先前轮次（切换模型/思考强度前）："
        : "Previous turns in this temporary sidebar conversation (before switching model or thinking effort):",
      clip(sideTranscript, MAX_CONTEXT_CHARS, suffix),
    );
  }

  return lines.join("\n");
}

function timestampOf(agent: { lastUserMessageAt?: string | null; updatedAt?: string | null }): number {
  const value = Date.parse(agent.lastUserMessageAt ?? agent.updatedAt ?? "");
  return Number.isFinite(value) ? value : 0;
}

function clip(text: string, limit: number, suffix = "\n… (truncated)"): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}${suffix}`;
}
