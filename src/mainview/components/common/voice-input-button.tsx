import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, LoaderCircle, Mic } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useIsCoarsePointer } from "../../lib/viewport";
import { useAppStore } from "../../store";
import { useMessage } from "../providers/message";
import { useRealtimeAsr, type RealtimeAsrTranscript } from "./use-realtime-asr";

const ASR_WAVEFORM_BARS = [0.35, 0.65, 0.95, 0.55, 0.8, 0.45, 0.9, 0.6, 0.38];
const DEFAULT_MAX_DURATION = 5 * 60 * 1000;
const ALT_DOUBLE_PRESS_WINDOW = 350;
const VOICE_INPUT_DEVICE_STORAGE_KEY = "fello.voice-input.device-id";

type ActiveVoiceRecording = {
  owner: symbol;
  stop: () => Promise<void>;
};

// VoiceInputButton instances share the renderer process, so keep the active
// recording at module scope to prevent multiple microphones from recording at once.
let activeVoiceRecording: ActiveVoiceRecording | null = null;
let voiceRecordingStartChain = Promise.resolve();

function getInputCursor(input: HTMLInputElement | HTMLTextAreaElement): number {
  return input.selectionStart ?? input.value.length;
}

/**
 * 触屏设备且输入框当前未聚焦时，输入语音转写不应抢焦点（否则会呼出软键盘）。
 * 已聚焦（键盘本来就开着）或桌面端沿用原来的聚焦 + execCommand 路径。
 */
function shouldAvoidFocus(
  input: HTMLInputElement | HTMLTextAreaElement | null,
  coarsePointer: boolean,
): boolean {
  return !!input && coarsePointer && document.activeElement !== input;
}

/** 不聚焦输入框，按起始位置与长度替换文本并通知 React（原生 value setter + input 事件） */
function replaceRangeWithoutFocus(
  input: HTMLInputElement | HTMLTextAreaElement,
  start: number,
  length: number,
  text: string,
) {
  const nextValue = input.value.slice(0, start) + text + input.value.slice(start + length);
  const setter =
    input instanceof HTMLTextAreaElement
      ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
      : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, nextValue);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export interface VoiceInputButtonRef {
  stop: () => Promise<void>;
}

export interface VoiceInputButtonProps {
  inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  disabled?: boolean;
  className?: string;
  /** Maximum recording duration in milliseconds. Set to 0 or a negative value to disable. */
  maxDuration?: number;
  ref?: Ref<VoiceInputButtonRef>;
}

/** Reusable microphone control with device selection, waveform and transcript insertion. */
export function VoiceInputButton({
  inputRef,
  disabled = false,
  className,
  maxDuration = DEFAULT_MAX_DURATION,
  ref,
}: VoiceInputButtonProps) {
  const { t } = useTranslation();
  const { toast } = useMessage();
  const isCoarsePointer = useIsCoarsePointer();
  const altDoublePressEnabled = useAppStore((state) => state.voiceInput.altDoublePress);
  const [instanceId] = useState(() => Symbol("VoiceInputButton"));
  const stopAsrRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const asrApplyingRef = useRef(false);
  const asrSegmentsRef = useRef(new Map<string, { start: number; length: number }>());
  const asrTailRef = useRef(0);
  /** `asrTailRef` 当前对应哪一段：只有这一段往后长时才推进尾指针（见 applyAsrTranscript）。 */
  const asrTailKeyRef = useRef<string | null>(null);
  const asrCurrentKeyRef = useRef<string | null>(null);
  const asrSequenceRef = useRef(0);
  const lastAltTapAtRef = useRef<number | null>(null);
  const suppressAltUntilRef = useRef(0);

  const freezeAsrSegments = useCallback(() => {
    asrSegmentsRef.current.clear();
    asrTailKeyRef.current = null;
    asrCurrentKeyRef.current = null;
    const textarea = inputRef.current;
    if (!textarea) return;
    asrTailRef.current = shouldAvoidFocus(textarea, isCoarsePointer)
      ? textarea.value.length
      : getInputCursor(textarea);
  }, [inputRef, isCoarsePointer]);

  const applyAsrTranscript = useCallback(
    (transcript: RealtimeAsrTranscript) => {
      const textarea = inputRef.current;
      if (!textarea) return;

      // 段 key = ASR 会话 + 句标识。服务商的 id / index 只在会话内唯一，而「停止后
      // 才补发的尾句 final」是异步到达的：不带会话前缀既会和上一会话的同名段相撞，
      // 也会让迟到的 final 认不回它原来那段 —— 被当成新句子追加，整段内容就重复了。
      const scope = transcript.asrSessionId ?? "session";
      const key = transcript.id
        ? `${scope}:id:${transcript.id}`
        : transcript.index !== undefined
          ? `${scope}:index:${transcript.index}`
          : (asrCurrentKeyRef.current ?? `${scope}:stream:${asrSequenceRef.current++}`);
      let segment = asrSegmentsRef.current.get(key);
      if (!segment) {
        segment = { start: asrTailRef.current, length: 0 };
        asrSegmentsRef.current.set(key, segment);
        asrTailKeyRef.current = key;
        asrCurrentKeyRef.current = key;
      }

      if (shouldAvoidFocus(textarea, isCoarsePointer)) {
        // 触屏且输入框未聚焦：直接改值，不抢焦点，避免每段转写都把软键盘弹出来
        replaceRangeWithoutFocus(textarea, segment.start, segment.length, transcript.text);
      } else {
        textarea.focus();
        textarea.setSelectionRange(segment.start, segment.start + segment.length);
        asrApplyingRef.current = true;
        try {
          document.execCommand("insertText", false, transcript.text);
        } finally {
          asrApplyingRef.current = false;
        }
        textarea.ownerDocument.dispatchEvent(new Event("selectionchange"));
      }
      segment.length = transcript.text.length;
      // 只推进「当前正在往后写」的那一段的尾指针：旧会话迟到的 final、或旧句的补发
      // 定稿命中旧段时，尾指针必须留在新会话的插入点上，否则后面的句子会被插回旧位置。
      if (asrTailKeyRef.current === key) {
        asrTailRef.current = segment.start + segment.length;
      }

      if (transcript.isFinal) {
        asrSegmentsRef.current.delete(key);
        if (asrTailKeyRef.current === key) asrTailKeyRef.current = null;
        if (asrCurrentKeyRef.current === key) asrCurrentKeyRef.current = null;
      }
    },
    [inputRef, isCoarsePointer],
  );

  const handleRecordingChange = useCallback(
    (recording: boolean) => {
      if (recording) {
        activeVoiceRecording = {
          owner: instanceId,
          stop: () => stopAsrRef.current(),
        };
        return;
      }
      // 停止时**不能**清段映射（即不能 freezeAsrSegments）：停音频后还要关会话
      // （finish-task），服务商补发的尾句 final 是在那之后才到的；映射一清，这条 final
      // 就认不回原来那段、被当成新句子追加到末尾 —— 整段内容重复一次。
      // 段 key 带 ASR 会话前缀，跨会话天然不会串，无需在这里清空。
      if (activeVoiceRecording?.owner === instanceId) {
        activeVoiceRecording = null;
      }
    },
    [instanceId],
  );

  const asr = useRealtimeAsr({
    onTranscript: applyAsrTranscript,
    onError: (message) => toast.error(message),
    onRecordingChange: handleRecordingChange,
  });
  const { start: startAsr, stop: stopAsr, refreshInputDevices } = asr;

  const handleStop = useCallback(async () => {
    await stopAsr();
  }, [stopAsr]);
  // stopAsrRef 只通过 useImperativeHandle 暴露的方法被父组件调用，在 effect 阶段同步最新值
  useEffect(() => {
    stopAsrRef.current = handleStop;
  });

  useImperativeHandle(
    ref,
    () => ({
      stop: handleStop,
    }),
    [handleStop],
  );

  const handleStart = useCallback(
    async (deviceId?: string) => {
      const startOperation = voiceRecordingStartChain.then(async () => {
        await activeVoiceRecording?.stop();

        const textarea = inputRef.current;
        if (!textarea) return;

        let cursorPosition: number;
        if (shouldAvoidFocus(textarea, isCoarsePointer)) {
          // 触屏且输入框未聚焦：追加到末尾并补分隔空格，全程不抢焦点（不呼出软键盘）
          cursorPosition = textarea.value.length;
          if (cursorPosition > 0 && !/\s$/.test(textarea.value)) {
            replaceRangeWithoutFocus(textarea, cursorPosition, 0, " ");
            cursorPosition += 1;
          }
        } else {
          textarea.focus();
          cursorPosition = getInputCursor(textarea);
          const before = textarea.value.slice(0, cursorPosition);
          if (before.length > 0 && !/\s$/.test(before)) {
            asrApplyingRef.current = true;
            try {
              document.execCommand("insertText", false, " ");
            } finally {
              asrApplyingRef.current = false;
            }
            cursorPosition = getInputCursor(textarea);
          }
        }
        // 同样不清段映射：上一会话的尾句 final 可能就在 `startAsr` 等待上一次收尾链时
        // 到达，清掉它就只能被追加到新光标处（重复一遍）。段 key 带会话前缀，留着旧段
        // 只会让那条 final 原地替换回它自己那段，不会被本次新会话当成新句子。
        asrCurrentKeyRef.current = null;
        asrTailKeyRef.current = null;
        asrTailRef.current = cursorPosition;
        await startAsr(deviceId);
      });
      voiceRecordingStartChain = startOperation.catch(() => undefined);
      await startOperation;
    },
    [startAsr, inputRef, isCoarsePointer],
  );

  const [savedDeviceId, setSavedDeviceId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(VOICE_INPUT_DEVICE_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [deviceMenuOpen, setDeviceMenuOpen] = useState(false);
  const [starting, setStarting] = useState(false);

  const rememberDevice = useCallback((deviceId: string) => {
    setSavedDeviceId(deviceId);
    try {
      localStorage.setItem(VOICE_INPUT_DEVICE_STORAGE_KEY, deviceId);
    } catch {
      // localStorage can be unavailable in restricted browser contexts.
    }
  }, []);

  const handleSelectDevice = useCallback(
    (deviceId: string) => {
      rememberDevice(deviceId);
      setDeviceMenuOpen(false);
    },
    [rememberDevice],
  );

  const handleMicClick = useCallback(async () => {
    if (disabled || !asr.configured || starting) return;
    setStarting(true);
    try {
      const devices = await refreshInputDevices();
      const hasSavedDevice =
        savedDeviceId != null && devices.some((device) => device.deviceId === savedDeviceId);
      if (hasSavedDevice) {
        await handleStart(savedDeviceId);
      } else {
        setDeviceMenuOpen(true);
      }
    } finally {
      setStarting(false);
    }
  }, [asr.configured, disabled, handleStart, refreshInputDevices, savedDeviceId, starting]);

  const handleShortcutToggle = useCallback(async () => {
    if (disabled || !asr.configured || starting) return;
    if (asr.recording) {
      await handleStop();
      return;
    }

    setStarting(true);
    try {
      const devices = await refreshInputDevices();
      const hasSavedDevice =
        savedDeviceId != null && devices.some((device) => device.deviceId === savedDeviceId);
      await handleStart(hasSavedDevice ? savedDeviceId : undefined);
    } finally {
      setStarting(false);
    }
  }, [
    asr.configured,
    asr.recording,
    disabled,
    handleStart,
    handleStop,
    refreshInputDevices,
    savedDeviceId,
    starting,
  ]);

  const handleDeviceMenuChange = useCallback(
    (open: boolean) => {
      setDeviceMenuOpen(open);
      if (open) void refreshInputDevices();
    },
    [refreshInputDevices],
  );

  useEffect(() => {
    lastAltTapAtRef.current = null;

    const handleKeyDown = (event: KeyboardEvent) => {
      const input = inputRef.current;
      if (!input || document.activeElement !== input) {
        lastAltTapAtRef.current = null;
        return;
      }

      if (event.key === "Escape") {
        lastAltTapAtRef.current = null;
        suppressAltUntilRef.current = 0;
        if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.shiftKey && asr.recording) {
          event.preventDefault();
          void handleStop();
        }
        return;
      }

      if (event.key !== "Alt") {
        lastAltTapAtRef.current = null;
        return;
      }
      if (
        !altDoublePressEnabled ||
        event.repeat ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        lastAltTapAtRef.current = null;
        return;
      }

      const now = Date.now();
      if (now < suppressAltUntilRef.current) {
        lastAltTapAtRef.current = null;
        return;
      }

      if (asr.recording) {
        lastAltTapAtRef.current = null;
        suppressAltUntilRef.current = now + ALT_DOUBLE_PRESS_WINDOW;
        event.preventDefault();
        void handleStop();
        return;
      }

      const lastTapAt = lastAltTapAtRef.current;
      if (lastTapAt !== null && now - lastTapAt <= ALT_DOUBLE_PRESS_WINDOW) {
        lastAltTapAtRef.current = null;
        event.preventDefault();
        void handleShortcutToggle();
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Alt") return;

      const input = inputRef.current;
      if (!input || document.activeElement !== input) {
        lastAltTapAtRef.current = null;
        return;
      }
      if (Date.now() < suppressAltUntilRef.current) {
        lastAltTapAtRef.current = null;
        return;
      }
      lastAltTapAtRef.current = Date.now();
    };

    const resetAltTap = () => {
      lastAltTapAtRef.current = null;
      suppressAltUntilRef.current = 0;
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", resetAltTap);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", resetAltTap);
    };
  }, [altDoublePressEnabled, asr.recording, handleShortcutToggle, handleStop, inputRef]);

  useEffect(() => {
    const textarea = inputRef.current;
    if (!textarea) return;
    const handleInput = () => {
      if (!asrApplyingRef.current && asr.recording) freezeAsrSegments();
    };
    textarea.addEventListener("input", handleInput);
    return () => textarea.removeEventListener("input", handleInput);
  }, [asr.recording, freezeAsrSegments, inputRef]);

  useEffect(() => {
    if (disabled && asr.recording) void handleStop();
  }, [asr.recording, disabled, handleStop]);

  useEffect(() => {
    if (!asr.recording || maxDuration <= 0 || !Number.isFinite(maxDuration)) return;
    const timer = setTimeout(() => void handleStop(), maxDuration);
    return () => clearTimeout(timer);
  }, [asr.recording, handleStop, maxDuration]);

  if (!asr.configured) return null;

  return (
    <div
      className={cn(
        "relative inline-flex h-7 transition-[width] duration-300 ease-out flex-none",
        asr.recording ? "w-18" : "w-12.5",
        className,
      )}
    >
      <div
        className={cn(
          "absolute inset-0 transition-[opacity,transform,visibility] duration-300 ease-out",
          asr.recording
            ? "visible scale-100 opacity-100"
            : "pointer-events-none invisible scale-90 opacity-0",
        )}
        aria-hidden={!asr.recording}
      >
        <Button
          variant="default"
          size="sm"
          className="h-full w-full rounded-lg bg-muted hover:bg-input border border-input text-amber-600/70 hover:text-amber-600 dark:text-amber-300/50 dark:hover:text-amber-200"
          onClick={() => void handleStop()}
          aria-label={t("chatInput.stopVoiceInput", "Stop voice input")}
          aria-pressed="true"
          title={t("chatInput.stopVoiceInput", "Stop voice input")}
        >
          <Mic className="size-3.5 shrink-0 animate-pulse" />
          <span
            className="flex h-4 flex-1 items-center justify-center gap-0.5 overflow-hidden"
            aria-hidden="true"
          >
            {ASR_WAVEFORM_BARS.map((scale, index) => (
              <span
                key={index}
                className="border-l rounded-full border-amber-600/70 bg-amber-600/70 dark:border-amber-300/50 dark:bg-amber-300/50 transition-[height] duration-75"
                style={{
                  height: `${Math.max(2, Math.round(2 + asr.audioLevel * 16 * scale))}px`,
                }}
              />
            ))}
          </span>
        </Button>
      </div>
      <div
        className={cn(
          "absolute inset-0 transition-[opacity,transform,visibility] duration-300 ease-out",
          asr.recording
            ? "pointer-events-none invisible scale-90 opacity-0"
            : "visible scale-100 opacity-100",
        )}
        aria-hidden={asr.recording}
      >
        <DropdownMenu open={deviceMenuOpen} onOpenChange={handleDeviceMenuChange}>
          <div className="flex h-full items-stretch">
            <Button
              size="sm"
              className="h-full w-8 rounded-r-none border-r-0 bg-muted hover:bg-input border border-input text-amber-600/70 hover:text-amber-600 dark:text-amber-300/50 dark:hover:text-amber-200"
              onClick={() => void handleMicClick()}
              disabled={disabled || !asr.configured || starting}
              aria-busy={starting}
              aria-label={
                starting
                  ? t("chatInput.startingVoiceInput", "Starting voice input")
                  : t("chatInput.voiceInput", "Voice input")
              }
              title={
                starting
                  ? t("chatInput.startingVoiceInput", "Starting voice input")
                  : asr.configured
                    ? t("chatInput.voiceInput", "Voice input")
                    : t("chatInput.voiceInputNotConfigured", "Configure voice input in Settings")
              }
            >
              {starting ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Mic className="size-3.5" />
              )}
            </Button>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon"
                  className="h-full w-4.5 rounded-l-none bg-muted hover:bg-input border border-input border-l-0 px-0 text-amber-600/70 hover:text-amber-600 dark:text-amber-300/50 dark:hover:text-amber-200"
                  disabled={disabled || !asr.configured || starting}
                  aria-label={t("chatInput.selectVoiceInputDevice", "Select microphone")}
                  title={t("chatInput.selectVoiceInputDevice", "Select microphone")}
                />
              }
            >
              <ChevronDown className="size-3" />
            </DropdownMenuTrigger>
          </div>
          <DropdownMenuContent
            side="top"
            align="center"
            className="w-auto! max-w-72 min-w-(--anchor-width)"
          >
            {asr.inputDevices.length > 0 ? (
              asr.inputDevices.map((device) => (
                <DropdownMenuItem
                  key={device.deviceId}
                  onClick={() => handleSelectDevice(device.deviceId)}
                  className="gap-2"
                >
                  <Check
                    className={cn(
                      "size-3 shrink-0",
                      device.deviceId === savedDeviceId ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <div className="flex min-w-0 flex-col gap-0.5 pr-3">
                    <span className="truncate">{device.label}</span>
                  </div>
                </DropdownMenuItem>
              ))
            ) : (
              <DropdownMenuItem disabled>
                {t("chatInput.noAudioInputDevices", "No audio input devices found")}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
