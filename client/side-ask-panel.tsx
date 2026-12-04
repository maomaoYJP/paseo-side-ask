import {
  type PluginWorkspacePanelProps,
  usePaseo,
  useRpc,
  useTranslation,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { copyText, Icon, Markdown, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from "react";
import {
  Animated,
  Platform,
  Pressable,
  Text,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from "react-native";
import { purgeAgentRpc } from "../shared/cleanup";
import {
  composeUserPrompt,
  destroySideAskSession,
  listModelOptions,
  readTurns,
  resolveAutoModelOption,
  sendFollowUp,
  startSideAskSession,
  type ChatTurn,
  type ModelOption,
} from "./agent";
import { messages } from "./i18n";
import {
  clearSelectionDraft,
  getSelectionDraft,
  subscribeStore,
  trackActiveAgent,
  type SelectionSourceKind,
} from "./store";
import { closeOwnExplorerTab } from "./web";

const SOURCE_ICONS: Record<SelectionSourceKind, string> = {
  chat: "MessageSquare",
  markdown: "FileText",
  file: "FileCode",
};

type PickerKind = "model" | "thinking" | null;

interface OptimisticTurn {
  text: string;
  baseTurnsCount: number;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** 格式化耗时（如 0.4s、12.8s、1m 05s）。 */
function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, ms) / 1000;
  if (totalSeconds < 60) {
    return `${totalSeconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

/** 将用户消息拆分为可选的「引用段」与「提问正文」，让气泡展示更清晰。 */
function splitUserTurn(text: string): { quote: string | null; body: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const quoted: string[] = [];
  let index = 0;
  while (index < lines.length && /^\s*>/.test(lines[index]!)) {
    quoted.push(lines[index]!.replace(/^\s*> ?/, ""));
    index += 1;
  }
  while (index < lines.length && !lines[index]!.trim()) {
    index += 1;
  }
  const quote = quoted.join("\n").trim();
  const body = lines.slice(index).join("\n").trim();
  if (!quote) return { quote: null, body: text.trim() };
  return { quote, body };
}

/** 三点呼吸脉冲动画 + 处理状态文案 + 实时计时。 */
function ProcessingIndicator({
  label,
  elapsedMs,
  accentColor,
  mutedColor,
}: {
  label: string;
  elapsedMs: number;
  accentColor: string;
  mutedColor: string;
}) {
  const dots = useRef([
    new Animated.Value(0.3),
    new Animated.Value(0.3),
    new Animated.Value(0.3),
  ]).current;

  useEffect(() => {
    const animations = dots.map((value, idx) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(idx * 180),
          Animated.timing(value, {
            toValue: 1,
            duration: 380,
            useNativeDriver: false,
          }),
          Animated.timing(value, {
            toValue: 0.25,
            duration: 380,
            useNativeDriver: false,
          }),
          Animated.delay((dots.length - 1 - idx) * 180),
        ]),
      ),
    );
    animations.forEach((anim) => anim.start());
    return () => {
      animations.forEach((anim) => anim.stop());
    };
  }, [dots]);

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        {dots.map((opacity, idx) => (
          <Animated.View
            key={idx}
            style={{
              width: 5,
              height: 5,
              borderRadius: 2.5,
              backgroundColor: accentColor,
              opacity,
            }}
          />
        ))}
      </View>
      <Text style={{ color: mutedColor, fontSize: 12 }}>{label}</Text>
      <Text
        style={{
          color: mutedColor,
          fontSize: 12,
          fontVariant: ["tabular-nums"],
        }}
      >
        {formatElapsed(elapsedMs)}
      </Text>
    </View>
  );
}

/**
 * 右侧 Explorer 栏中的固定「划词问答」侧边标签页。
 * - 使用 background: true 创建临时会话，不污染主对话与历史列表；
 * - 发送后消息立即上屏，附带实时处理动画与计时；
 * - 支持切换模型与思考强度；点击右上角「关闭」直接关闭标签页并删除临时记录。
 */
export function SideAskPanel({ theme, layout, workspaceId }: PluginWorkspacePanelProps) {
  const paseo = usePaseo();
  const { locale, t } = useTranslation(messages);
  const purgeAgent = useRpc(purgeAgentRpc);
  const workspaceDir = useWorkspace(workspaceId, (ws) => ws.directory);

  const selection = useSyncExternalStore(
    subscribeStore,
    () => getSelectionDraft(workspaceId),
    () => null,
  );

  const [agentId, setAgentId] = useState<string | null>(null);
  const [sessionConfigKey, setSessionConfigKey] = useState<string | null>(null);
  const [carriedTurns, setCarriedTurns] = useState<ChatTurn[]>([]);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [optimisticTurn, setOptimisticTurn] = useState<OptimisticTurn | null>(null);
  const [running, setRunning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [inputFocused, setInputFocused] = useState(false);

  // 处理计时状态
  const [turnStartedAt, setTurnStartedAt] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [turnDurations, setTurnDurations] = useState<Record<number, number>>({});

  // 模型 & 思考强度状态（selectedModel === null 表示自动跟随当前对话/工作区模型）
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [selectedModel, setSelectedModel] = useState<ModelOption | null>(null);
  const [autoModel, setAutoModel] = useState<ModelOption | null>(null);
  const [autoThinkingId, setAutoThinkingId] = useState<string | null>(null);
  const [selectedThinkingId, setSelectedThinkingId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<PickerKind>(null);

  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const activeAgentRef = useRef<string | null>(null);
  const optimisticRef = useRef<OptimisticTurn | null>(null);
  const turnStartedAtRef = useRef<number | null>(null);
  const carriedCountRef = useRef(0);
  const submittingRef = useRef(false);
  const paseoRef = useRef(paseo);
  const purgeRef = useRef(purgeAgent);

  optimisticRef.current = optimisticTurn;
  turnStartedAtRef.current = turnStartedAt;
  carriedCountRef.current = carriedTurns.length;
  submittingRef.current = submitting;
  paseoRef.current = paseo;
  purgeRef.current = purgeAgent;

  // 新划词到达时自动聚焦输入框
  useEffect(() => {
    if (!selection) return;
    setError(null);
    const timer = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [selection?.id]);

  // 实时计时器：处理中每 100ms 刷新耗时
  useEffect(() => {
    if (turnStartedAt === null) return;
    const tick = () => setElapsedMs(Date.now() - turnStartedAt);
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }, [turnStartedAt]);

  // 预加载可用模型列表
  const loadModels = useCallback(() => {
    void listModelOptions(paseo, workspaceDir)
      .then((list) => {
        setModels(list);
        setModelsLoaded(true);
      })
      .catch(() => {
        setModelsLoaded(true);
      });
  }, [paseo, workspaceDir]);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  // 在「自动模型」状态下推断默认使用的模型与思考强度
  useEffect(() => {
    if (models.length === 0) return;
    let cancelled = false;
    void resolveAutoModelOption(paseo, workspaceId, selection?.sourceAgentId ?? null, models).then(
      (resolved) => {
        if (cancelled) return;
        setAutoModel(resolved.model);
        setAutoThinkingId(resolved.thinkingOptionId);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [models, paseo, selection?.sourceAgentId, workspaceId]);

  const effectiveModel = selectedModel ?? autoModel;
  const thinkingOptions = effectiveModel?.thinkingOptions ?? [];
  const effectiveThinkingId = useMemo(() => {
    if (thinkingOptions.length === 0) return null;
    if (selectedThinkingId && thinkingOptions.some((opt) => opt.id === selectedThinkingId)) {
      return selectedThinkingId;
    }
    if (!selectedModel && autoThinkingId && thinkingOptions.some((opt) => opt.id === autoThinkingId)) {
      return autoThinkingId;
    }
    return effectiveModel?.defaultThinking ?? thinkingOptions[0]?.id ?? null;
  }, [autoThinkingId, effectiveModel?.defaultThinking, selectedModel, selectedThinkingId, thinkingOptions]);

  const activeThinkingOption = useMemo(
    () => thinkingOptions.find((opt) => opt.id === effectiveThinkingId) ?? null,
    [effectiveThinkingId, thinkingOptions],
  );

  // 停止计时并返回本次耗时（若已停止则返回 null）
  const stopTurnTimer = useCallback((): number | null => {
    setRunning(false);
    const started = turnStartedAtRef.current;
    if (started === null) return null;
    const duration = Date.now() - started;
    turnStartedAtRef.current = null;
    setTurnStartedAt(null);
    setElapsedMs(duration);
    return duration;
  }, []);

  // 订阅临时 agent 的流式回复与状态变化
  useEffect(() => {
    activeAgentRef.current = agentId;
    trackActiveAgent(workspaceId, agentId);
    if (!agentId) {
      setTurns([]);
      return;
    }

    const handle = paseo.agents.ref(agentId);
    let cancelled = false;
    let sawRunning = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const load = (completedDurationMs: number | null = null, finishIfAssistant = false) => {
      timer = null;
      void readTurns(handle, 100).then(
        (next) => {
          if (cancelled) return;
          setTurns(next);
          const pending = optimisticRef.current;
          if (pending && next.length > pending.baseTurnsCount) {
            optimisticRef.current = null;
            setOptimisticTurn(null);
          }
          const isAssistantLast = next.length > 0 && next[next.length - 1]?.role === "assistant";
          const finalDuration =
            completedDurationMs ?? (finishIfAssistant && isAssistantLast ? stopTurnTimer() : null);
          if (finalDuration !== null && isAssistantLast) {
            const displayIdx = carriedCountRef.current + next.length - 1;
            setTurnDurations((prev) => ({ ...prev, [displayIdx]: finalDuration }));
          }
        },
        (cause) => {
          if (!cancelled) setError(errorMessage(cause));
        },
      );
    };

    const scheduleLoad = () => {
      if (timer === null) {
        timer = setTimeout(() => load(), 160);
      }
    };

    load();
    void handle
      .refresh()
      .then((res) => {
        if (cancelled || !res) return;
        const status = res.agent.status;
        if (status === "running" || status === "initializing") {
          sawRunning = true;
          setRunning(true);
        } else if (status === "idle" && !submittingRef.current) {
          // 若回复极快在订阅前已完成，拉取最新消息后收尾计时
          load(null, true);
        }
      })
      .catch(() => {});

    const unsubscribeTimeline = handle.timeline.subscribe((event) => {
      if (cancelled) return;
      const type = event.event.type;
      if (type === "turn_started") {
        sawRunning = true;
        setRunning(true);
        scheduleLoad();
      } else if (type === "turn_completed") {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        const duration = stopTurnTimer();
        load(duration);
      } else if (type === "turn_failed" || type === "error") {
        setError(event.event.error);
        stopTurnTimer();
      } else {
        scheduleLoad();
      }
    });

    const unsubscribeAgent = handle.subscribe((update) => {
      if (cancelled || update.kind !== "upsert") return;
      const status = update.agent.status;
      if (status === "running" || status === "initializing") {
        sawRunning = true;
        setRunning(true);
      } else if ((status === "idle" || status === "closed" || status === "error") && sawRunning) {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        const duration = stopTurnTimer();
        load(duration);
      }
    });

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      unsubscribeTimeline();
      unsubscribeAgent();
    };
  }, [agentId, paseo, stopTurnTimer, workspaceId]);

  // 标签页被关闭（组件卸载）时，自动销毁并删除临时对话
  useEffect(() => {
    return () => {
      const current = activeAgentRef.current;
      activeAgentRef.current = null;
      trackActiveAgent(workspaceId, null);
      clearSelectionDraft(workspaceId);
      if (current) {
        void destroySideAskSession(paseoRef.current, purgeRef.current, current);
      }
    };
  }, [workspaceId]);

  // 点击右上角「关闭」：立即关闭该 Explorer 标签页，并在后台销毁和删除临时对话
  const closeTabAndDelete = useCallback(() => {
    const current = activeAgentRef.current;
    activeAgentRef.current = null;
    setAgentId(null);
    setSessionConfigKey(null);
    setCarriedTurns([]);
    setTurns([]);
    setOptimisticTurn(null);
    setQuestion("");
    setError(null);
    setRunning(false);
    setTurnStartedAt(null);
    setElapsedMs(0);
    setTurnDurations({});
    setOpenMenu(null);
    setCopiedIndex(null);
    trackActiveAgent(workspaceId, null);
    clearSelectionDraft(workspaceId);
    if (current) {
      void destroySideAskSession(paseoRef.current, purgeRef.current, current);
    }
    closeOwnExplorerTab();
  }, [workspaceId]);

  const submit = useCallback(async () => {
    if (submitting) return;
    const rawQuestion = question;
    const quoteSnapshot = selection?.quote ?? "";
    const sourceKind = selection?.sourceKind ?? "chat";
    const sourceTitle = selection?.sourceTitle ?? "";
    const sourceAgentId = selection?.sourceAgentId ?? null;

    const userPrompt = composeUserPrompt(rawQuestion, quoteSnapshot, t("defaultQuestion"));
    if (!userPrompt) return;

    const targetConfigKey = `${selectedModel?.key ?? "auto"}\u001F${selectedThinkingId ?? "default"}`;
    const configChanged = Boolean(agentId && sessionConfigKey !== targetConfigKey);

    // 1. 立即乐观上屏：清空输入与引用草稿，消息马上出现在对话框中，同时启动处理动画与计时
    const priorForNewSession = configChanged ? [...carriedTurns, ...turns] : [];
    const baseTurnsCount = !agentId || configChanged ? 0 : turns.length;
    const now = Date.now();

    setOpenMenu(null);
    setError(null);
    setQuestion("");
    clearSelectionDraft(workspaceId);
    if (configChanged) {
      setCarriedTurns(priorForNewSession);
      setTurns([]);
    }
    const nextOptimistic: OptimisticTurn = { text: userPrompt, baseTurnsCount };
    optimisticRef.current = nextOptimistic;
    setOptimisticTurn(nextOptimistic);
    turnStartedAtRef.current = now;
    setTurnStartedAt(now);
    setElapsedMs(0);
    setRunning(true);
    setSubmitting(true);

    try {
      if (!agentId || configChanged) {
        if (agentId) {
          const previous = agentId;
          activeAgentRef.current = null;
          void destroySideAskSession(paseo, purgeAgent, previous);
        }
        const newId = await startSideAskSession(paseo, {
          workspaceId,
          sourceKind,
          sourceTitle,
          sourceAgentId,
          prompt: userPrompt,
          selectedModel,
          thinkingOptionId: selectedThinkingId,
          priorTurns: priorForNewSession,
          locale,
          sessionTitle: t("sessionTitle"),
          noProviderError: t("noProviderError"),
        });
        setAgentId(newId);
        setSessionConfigKey(targetConfigKey);
      } else {
        await sendFollowUp(paseo, agentId, userPrompt);
      }
    } catch (cause) {
      optimisticRef.current = null;
      setOptimisticTurn(null);
      turnStartedAtRef.current = null;
      setTurnStartedAt(null);
      setRunning(false);
      if (rawQuestion.trim()) setQuestion(rawQuestion);
      setError(errorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  }, [
    agentId,
    carriedTurns,
    locale,
    paseo,
    purgeAgent,
    question,
    selectedModel,
    selectedThinkingId,
    selection,
    sessionConfigKey,
    submitting,
    t,
    turns,
    workspaceId,
  ]);

  const handleCopy = useCallback((text: string, index: number) => {
    void copyText(text)
      .then(() => {
        setCopiedIndex(index);
        setTimeout(() => {
          setCopiedIndex((prev) => (prev === index ? null : prev));
        }, 1200);
      })
      .catch(() => {});
  }, []);

  const onKeyPress = useCallback(
    (event: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
      if (Platform.OS !== "web") return;
      const native = event.nativeEvent as TextInputKeyPressEventData & {
        shiftKey?: boolean;
        isComposing?: boolean;
      };
      if (native.key !== "Enter" || native.shiftKey || native.isComposing) return;
      event.preventDefault();
      void submit();
    },
    [submit],
  );

  // 合并历史轮次、当前 agent 轮次与刚刚乐观发送的用户消息（无重复、无闪烁）
  const displayTurns = useMemo(() => {
    const active =
      optimisticTurn && turns.length <= optimisticTurn.baseTurnsCount
        ? [...turns, { role: "user" as const, text: optimisticTurn.text }]
        : turns;
    return carriedTurns.length > 0 ? [...carriedTurns, ...active] : active;
  }, [carriedTurns, optimisticTurn, turns]);

  const busy = running || submitting;
  const isStreamingReply =
    busy && displayTurns.length > 0 && displayTurns[displayTurns.length - 1]?.role === "assistant";

  // 新消息或处理状态出现时自动滚到底部
  useEffect(() => {
    if (displayTurns.length === 0 && !busy) return;
    const timer = setTimeout(() => scrollRef.current?.scrollToEnd({ animated: false }), 24);
    return () => clearTimeout(timer);
  }, [displayTurns.length, busy]);

  const styles = useMemo(() => {
    const padX = layout.compact ? 12 : 14;
    return {
      screen: {
        flex: 1,
        backgroundColor: theme.colors.surface0,
      },
      // 顶部极简状态栏
      toolbar: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        height: 36,
        paddingHorizontal: padX,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      statusGroup: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        flex: 1,
      },
      statusDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
      },
      statusText: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
      },
      closeBtn: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
      },
      closeBtnText: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
      },

      // 消息滚动区域
      body: {
        flex: 1,
      },
      bodyContent: {
        paddingHorizontal: padX,
        paddingTop: 14,
        paddingBottom: 16,
        gap: 16,
        flexGrow: 1,
      },

      // 空状态
      empty: {
        flex: 1,
        justifyContent: "center" as const,
        alignItems: "center" as const,
        paddingHorizontal: 20,
        paddingBottom: 24,
        gap: 10,
      },
      emptyIconWrap: {
        width: 40,
        height: 40,
        borderRadius: 12,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        marginBottom: 2,
      },
      emptyTitle: {
        color: theme.colors.foreground,
        fontSize: 14,
        fontWeight: "600" as const,
        textAlign: "center" as const,
      },
      emptyHint: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        lineHeight: 19,
        textAlign: "center" as const,
      },
      sourceChips: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        justifyContent: "center" as const,
        gap: 6,
        marginTop: 4,
      },
      sourceChip: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
      },
      sourceChipText: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
      },

      // 用户消息气泡
      userTurn: {
        alignSelf: "flex-end" as const,
        maxWidth: "90%" as const,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 12,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        gap: 6,
      },
      userQuoteBox: {
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
      },
      userQuoteText: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        lineHeight: 17,
      },
      userBodyText: {
        color: theme.colors.foreground,
        fontSize: 13,
        lineHeight: 20,
      },

      // 助手回复区
      assistantTurn: {
        gap: 6,
      },
      assistantActions: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 10,
        marginTop: 2,
      },
      actionChip: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: 6,
        paddingVertical: 3,
        borderRadius: 6,
      },
      actionChipText: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
      },
      durationText: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontVariant: ["tabular-nums"] as ("tabular-nums")[],
      },

      // 错误提示
      errorBox: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 8,
        marginHorizontal: padX,
        marginBottom: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 10,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
      },
      errorText: {
        flex: 1,
        color: theme.colors.statusDanger,
        fontSize: 12,
        lineHeight: 17,
      },

      // 下拉菜单（模型 / 思考强度共用）
      menuWrap: {
        marginHorizontal: padX,
        marginBottom: 6,
        maxHeight: 220,
        borderRadius: 10,
        backgroundColor: theme.colors.surface0,
        borderWidth: 1,
        borderColor: theme.colors.border,
        overflow: "hidden" as const,
      },
      menuHeader: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      menuHeaderText: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "600" as const,
      },
      menuList: {
        paddingVertical: 4,
      },
      menuOption: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
      },
      menuOptionActive: {
        backgroundColor: theme.colors.surface1,
      },
      menuOptionTextWrap: {
        flex: 1,
        gap: 1,
      },
      menuOptionTitle: {
        color: theme.colors.foreground,
        fontSize: 12,
        fontWeight: "500" as const,
      },
      menuOptionSub: {
        color: theme.colors.foregroundMuted,
        fontSize: 11,
      },

      // 底部一体化输入卡片
      composerWrap: {
        paddingHorizontal: padX,
        paddingTop: 4,
        paddingBottom: 12,
      },
      composerCard: {
        borderRadius: 12,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: inputFocused ? theme.colors.foregroundMuted : theme.colors.border,
        overflow: "hidden" as const,
      },
      quoteStrip: {
        marginHorizontal: 8,
        marginTop: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        gap: 4,
      },
      quoteHeader: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 6,
      },
      quoteMetaRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 5,
        flex: 1,
      },
      quoteMetaText: {
        flex: 1,
        color: theme.colors.foregroundMuted,
        fontSize: 11,
        fontWeight: "500" as const,
      },
      quotePreview: {
        color: theme.colors.foreground,
        fontSize: 12,
        lineHeight: 17,
      },
      input: {
        minHeight: 40,
        maxHeight: 132,
        paddingHorizontal: 12,
        paddingTop: 10,
        paddingBottom: 6,
        color: theme.colors.foreground,
        fontSize: 13,
        lineHeight: 20,
      },
      composerFooter: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        paddingHorizontal: 10,
        paddingBottom: 8,
        paddingTop: 2,
        gap: 8,
      },
      composerControls: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        flex: 1,
        minWidth: 0,
      },
      controlBtn: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 7,
        backgroundColor: theme.colors.surface2,
        flexShrink: 1,
      },
      controlBtnText: {
        color: theme.colors.foreground,
        fontSize: 12,
        flexShrink: 1,
      },
      sendBtn: {
        width: 28,
        height: 28,
        borderRadius: 8,
        backgroundColor: theme.colors.accent,
        alignItems: "center" as const,
        justifyContent: "center" as const,
      },
    };
  }, [theme, layout.compact, inputFocused]);

  const canSend = !submitting && (Boolean(question.trim()) || Boolean(selection));
  const sourceLabels: Record<SelectionSourceKind, string> = {
    chat: t("sources.chat"),
    markdown: t("sources.markdown"),
    file: t("sources.file"),
  };
  const currentModelLabel = selectedModel ? selectedModel.label : t("autoModel");

  return (
    <View nativeID="side-ask-panel" style={styles.screen}>
      {/* 顶部极简状态栏 + 直接关闭标签页按钮 */}
      <View style={styles.toolbar}>
        <View style={styles.statusGroup}>
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor: busy
                  ? theme.colors.statusWarning
                  : agentId
                    ? theme.colors.statusSuccess
                    : theme.colors.foregroundMuted,
              },
            ]}
          />
          <Text style={styles.statusText} numberOfLines={1}>
            {busy ? t("status.busy") : agentId ? t("status.active") : t("status.idle")}
          </Text>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("closeA11y")}
          onPress={closeTabAndDelete}
          style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.6 }]}
        >
          <Icon name="X" size={14} color={theme.colors.foregroundMuted} />
          <Text style={styles.closeBtnText}>{t("close")}</Text>
        </Pressable>
      </View>

      {/* 对话内容区 */}
      <ScrollView
        ref={scrollRef}
        style={styles.body}
        contentContainerStyle={styles.bodyContent}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      >
        {displayTurns.length === 0 && !busy ? (
          <View style={styles.empty}>
            <View style={styles.emptyIconWrap}>
              <Icon name="MessagesSquare" size={18} color={theme.colors.foregroundMuted} />
            </View>
            <Text style={styles.emptyTitle}>{t("emptyTitle")}</Text>
            <Text style={styles.emptyHint}>{t("emptyHint")}</Text>
            <View style={styles.sourceChips}>
              {(["chat", "markdown", "file"] as const).map((kind) => (
                <View key={kind} style={styles.sourceChip}>
                  <Icon
                    name={SOURCE_ICONS[kind]}
                    size={11}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={styles.sourceChipText}>{sourceLabels[kind]}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {displayTurns.map((turn, index) => {
          if (turn.role === "user") {
            const { quote, body } = splitUserTurn(turn.text);
            return (
              <View key={index} style={styles.userTurn}>
                {quote ? (
                  <View style={styles.userQuoteBox}>
                    <Text selectable style={styles.userQuoteText} numberOfLines={5}>
                      {quote}
                    </Text>
                  </View>
                ) : null}
                {body ? (
                  <Text selectable style={styles.userBodyText}>
                    {body}
                  </Text>
                ) : null}
              </View>
            );
          }

          const isLastStreaming = busy && index === displayTurns.length - 1;
          const copied = copiedIndex === index;
          const duration = turnDurations[index];
          return (
            <View key={index} style={styles.assistantTurn}>
              <Markdown>{turn.text}</Markdown>
              {!isLastStreaming && turn.text.trim() ? (
                <View style={styles.assistantActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("copyA11y")}
                    onPress={() => handleCopy(turn.text, index)}
                    style={({ pressed }) => [styles.actionChip, pressed && { opacity: 0.6 }]}
                  >
                    <Icon
                      name={copied ? "Check" : "Copy"}
                      size={12}
                      color={copied ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
                    />
                    <Text style={styles.actionChipText}>
                      {copied ? t("copied") : t("copy")}
                    </Text>
                  </Pressable>
                  {duration !== undefined ? (
                    <Text style={styles.durationText}>{formatElapsed(duration)}</Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}

        {busy ? (
          <ProcessingIndicator
            label={isStreamingReply ? t("generating") : t("thinking")}
            elapsedMs={elapsedMs}
            accentColor={theme.colors.accent}
            mutedColor={theme.colors.foregroundMuted}
          />
        ) : null}
      </ScrollView>

      {error ? (
        <View style={styles.errorBox}>
          <Icon name="AlertCircle" size={14} color={theme.colors.statusDanger} />
          <Text selectable style={styles.errorText}>
            {error}
          </Text>
        </View>
      ) : null}

      {/* 模型切换下拉列表 */}
      {openMenu === "model" ? (
        <View style={styles.menuWrap}>
          <View style={styles.menuHeader}>
            <Text style={styles.menuHeaderText}>{t("modelMenuTitle")}</Text>
          </View>
          <ScrollView contentContainerStyle={styles.menuList}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSelectedModel(null);
                setSelectedThinkingId(null);
                setOpenMenu(null);
              }}
              style={({ pressed }) => [
                styles.menuOption,
                selectedModel === null && styles.menuOptionActive,
                pressed && { opacity: 0.7 },
              ]}
            >
              <View style={styles.menuOptionTextWrap}>
                <Text style={styles.menuOptionTitle}>{t("autoModel")}</Text>
                <Text style={styles.menuOptionSub}>{t("autoModelDesc")}</Text>
              </View>
              {selectedModel === null ? (
                <Icon name="Check" size={14} color={theme.colors.accent} />
              ) : null}
            </Pressable>

            {models.map((item) => {
              const active = selectedModel?.key === item.key;
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="button"
                  onPress={() => {
                    setSelectedModel(item);
                    setSelectedThinkingId((prev) =>
                      prev && item.thinkingOptions.some((opt) => opt.id === prev) ? prev : null,
                    );
                    setOpenMenu(null);
                  }}
                  style={({ pressed }) => [
                    styles.menuOption,
                    active && styles.menuOptionActive,
                    pressed && { opacity: 0.7 },
                  ]}
                >
                  <View style={styles.menuOptionTextWrap}>
                    <Text style={styles.menuOptionTitle} numberOfLines={1}>
                      {item.label}
                    </Text>
                    <Text style={styles.menuOptionSub} numberOfLines={1}>
                      {item.providerLabel}
                    </Text>
                  </View>
                  {active ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}
                </Pressable>
              );
            })}

            {modelsLoaded && models.length === 0 ? (
              <View style={styles.menuOption}>
                <Text style={styles.menuOptionSub}>{t("noModels")}</Text>
              </View>
            ) : null}
          </ScrollView>
        </View>
      ) : null}

      {/* 思考强度切换下拉列表 */}
      {openMenu === "thinking" && thinkingOptions.length > 0 ? (
        <View style={styles.menuWrap}>
          <View style={styles.menuHeader}>
            <Text style={styles.menuHeaderText}>{t("thinkingMenuTitle")}</Text>
          </View>
          <ScrollView contentContainerStyle={styles.menuList}>
            {thinkingOptions.map((opt) => {
              const active = opt.id === effectiveThinkingId;
              return (
                <Pressable
                  key={opt.id}
                  accessibilityRole="button"
                  onPress={() => {
                    setSelectedThinkingId(opt.id);
                    setOpenMenu(null);
                  }}
                  style={({ pressed }) => [
                    styles.menuOption,
                    active && styles.menuOptionActive,
                    pressed && { opacity: 0.7 },
                  ]}
                >
                  <View style={styles.menuOptionTextWrap}>
                    <Text style={styles.menuOptionTitle} numberOfLines={1}>
                      {opt.label}
                    </Text>
                    {opt.description ? (
                      <Text style={styles.menuOptionSub} numberOfLines={1}>
                        {opt.description}
                      </Text>
                    ) : null}
                  </View>
                  {active ? <Icon name="Check" size={14} color={theme.colors.accent} /> : null}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {/* 一体化底部输入卡片 */}
      <View style={styles.composerWrap}>
        <View style={styles.composerCard}>
          {selection ? (
            <View style={styles.quoteStrip}>
              <View style={styles.quoteHeader}>
                <View style={styles.quoteMetaRow}>
                  <Icon
                    name={SOURCE_ICONS[selection.sourceKind]}
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                  <Text style={styles.quoteMetaText} numberOfLines={1}>
                    {sourceLabels[selection.sourceKind]}
                    {selection.sourceTitle ? ` · ${selection.sourceTitle}` : ""}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("removeQuoteA11y")}
                  onPress={() => clearSelectionDraft(workspaceId)}
                  style={({ pressed }) => [pressed && { opacity: 0.6 }]}
                >
                  <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
                </Pressable>
              </View>
              <Text style={styles.quotePreview} numberOfLines={3}>
                {selection.quote}
              </Text>
            </View>
          ) : null}

          <TextInput
            ref={inputRef}
            value={question}
            onChangeText={setQuestion}
            onKeyPress={onKeyPress}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            placeholder={selection ? t("placeholderWithQuote") : t("placeholderFollowUp")}
            placeholderTextColor={theme.colors.foregroundMuted}
            multiline
            editable={!submitting}
            style={styles.input}
          />

          <View style={styles.composerFooter}>
            <View style={styles.composerControls}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("switchModelA11y")}
                onPress={() => {
                  if (openMenu !== "model" && models.length === 0) loadModels();
                  setOpenMenu((prev) => (prev === "model" ? null : "model"));
                }}
                style={({ pressed }) => [styles.controlBtn, pressed && { opacity: 0.7 }]}
              >
                <Icon name="Cpu" size={12} color={theme.colors.foregroundMuted} />
                <Text style={styles.controlBtnText} numberOfLines={1}>
                  {currentModelLabel}
                </Text>
                <Icon
                  name={openMenu === "model" ? "ChevronUp" : "ChevronDown"}
                  size={12}
                  color={theme.colors.foregroundMuted}
                />
              </Pressable>

              {thinkingOptions.length > 0 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("switchThinkingA11y")}
                  onPress={() => setOpenMenu((prev) => (prev === "thinking" ? null : "thinking"))}
                  style={({ pressed }) => [styles.controlBtn, pressed && { opacity: 0.7 }]}
                >
                  <Icon name="Brain" size={12} color={theme.colors.foregroundMuted} />
                  <Text style={styles.controlBtnText} numberOfLines={1}>
                    {activeThinkingOption?.label ?? t("thinkingFallback")}
                  </Text>
                  <Icon
                    name={openMenu === "thinking" ? "ChevronUp" : "ChevronDown"}
                    size={12}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              ) : null}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("sendA11y")}
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={() => void submit()}
              style={({ pressed }) => [
                styles.sendBtn,
                !canSend && { opacity: 0.35 },
                pressed && canSend && { opacity: 0.8 },
              ]}
            >
              <Icon name="ArrowUp" size={15} color={theme.colors.accentForeground} />
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}
