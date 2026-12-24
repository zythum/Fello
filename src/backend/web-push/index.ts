/**
 * Web Push：把桌面通知同样的内容推给订阅了的浏览器（WebUI 页面关闭后也能收到）。
 *
 * - 内容、开关、跳过规则全部来自 `describeNotification`，与桌面原生通知一致。
 * - VAPID 密钥一对、永不随域名变化：订阅绑定的是这把公钥，换钥匙会让所有订阅失效。
 * - 载荷由 web-push 用订阅密钥端到端加密，里面带 WebUI 的 token，供点击通知时重新打开页面。
 */
import { randomBytes } from "crypto";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import { describeNotification, targetToRoute } from "../notification/describe";
import type { NotificationContent, NotificationDeps } from "../notification/describe";
import { FELLO_DIR } from "../storage/constant";
import type { BackendContext } from "../types";

// ── Types ────────────────────────────────────────────────────────────

export interface WebPushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

interface StoredSubscription extends WebPushSubscriptionInput {
  createdAt: number;
}

interface StoredState {
  vapid: { publicKey: string; privateKey: string };
  subscriptions: StoredSubscription[];
}

export interface WebPushSubscriptionInfo {
  endpoint: string;
  createdAt: number;
}

export interface WebPushTestResult {
  ok: boolean;
  /** 订阅已失效（404 / 410），并且已经从服务端移除。 */
  gone?: boolean;
  statusCode?: number;
}

export interface WebPushModule {
  getState: (params: { endpoint?: string }) => Promise<{ publicKey: string; registered: boolean }>;
  subscribe: (params: { subscription: WebPushSubscriptionInput }) => Promise<void>;
  unsubscribe: (params: { endpoint: string }) => Promise<void>;
  listSubscriptions: () => Promise<WebPushSubscriptionInfo[]>;
  test: (params: { endpoint: string }) => Promise<WebPushTestResult>;
}

export interface WebPushDeps {
  notification: NotificationDeps;
  /** WebUI 是否在运行及其访问 token；没有运行时不推送。 */
  getAccess: () => { enabled: boolean; token: string | null };
}

// ── Constants ────────────────────────────────────────────────────────

const STATE_FILE = join(FELLO_DIR, "web-push.json");
const MAX_SUBSCRIPTIONS = 50;
/** 超过这个时间还没送达的推送没有意义（提醒、回复完成都有时效）。 */
const PUSH_TTL_SECONDS = 60 * 60;
/**
 * VAPID 联系地址：推送服务商在发现异常时用它联系运营者，不展示给用户。
 * Safari 要求是合法的 mailto: 或 https: 地址。
 */
const DEFAULT_VAPID_SUBJECT = "https://github.com/Zythum/fello";

// ── Helpers ──────────────────────────────────────────────────────────

/** 推送载荷上限约 4KB（超出时 web-push 直接抛错）；提醒原文、提问标题没有长度限制，所以要截断。 */
const MAX_TITLE_CHARS = 100;
const MAX_BODY_CHARS = 300;

function clip(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("").trimEnd()}…` : text;
}

/** 推送服务的 endpoint 一定是 https 域名；拒绝 IP 字面量和本机地址，避免服务端被用来请求内网。 */
function isAcceptableEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:") return false;
    const host = url.hostname;
    if (host === "localhost" || host.endsWith(".localhost")) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return false;
    return true;
  } catch {
    return false;
  }
}

function isValidSubscription(value: unknown): value is WebPushSubscriptionInput {
  if (!value || typeof value !== "object") return false;
  const { endpoint, keys } = value as Partial<WebPushSubscriptionInput>;
  return (
    typeof endpoint === "string" &&
    isAcceptableEndpoint(endpoint) &&
    !!keys &&
    typeof keys.p256dh === "string" &&
    keys.p256dh.length > 0 &&
    typeof keys.auth === "string" &&
    keys.auth.length > 0
  );
}

async function loadState(): Promise<StoredState> {
  try {
    const raw = JSON.parse(await readFile(STATE_FILE, "utf8")) as Partial<StoredState>;
    if (raw.vapid?.publicKey && raw.vapid.privateKey) {
      return {
        vapid: { publicKey: raw.vapid.publicKey, privateKey: raw.vapid.privateKey },
        subscriptions: Array.isArray(raw.subscriptions)
          ? raw.subscriptions.filter((item): item is StoredSubscription =>
              isValidSubscription(item),
            )
          : [],
      };
    }
  } catch {
    // Missing or unreadable: generate a fresh one below.
  }
  const { publicKey, privateKey } = generateVAPIDKeys();
  const state: StoredState = { vapid: { publicKey, privateKey }, subscriptions: [] };
  await saveState(state);
  return state;
}

async function saveState(state: StoredState): Promise<void> {
  await mkdir(dirname(STATE_FILE), { recursive: true });
  // 私钥在里面：只有当前用户可读，并且先写临时文件再替换，避免写一半时丢钥匙。
  const tmp = `${STATE_FILE}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(tmp, STATE_FILE);
}

// ── Factory ──────────────────────────────────────────────────────────

export function createWebPushModule(ctx: BackendContext, deps: WebPushDeps): WebPushModule {
  let statePromise: Promise<StoredState> | null = null;
  // 加载失败（例如首次写密钥文件时磁盘不可写）不能缓存，否则之后每次调用都会拿到同一个失败。
  const getStateOnce = () =>
    (statePromise ??= loadState().catch((error) => {
      statePromise = null;
      throw error;
    }));

  // 同一时刻只写一次文件，写入顺序与修改顺序一致；写失败要让调用方知道（订阅没存上不能
  // 假装成功），但不能让队列从此停摆。
  let writeTail: Promise<void> = Promise.resolve();
  async function mutate(change: (state: StoredState) => boolean): Promise<void> {
    const state = await getStateOnce();
    if (!change(state)) return;
    const write = writeTail.then(() => saveState(state));
    writeTail = write.catch(() => {});
    await write;
  }

  const vapidSubject = () => process.env.FELLO_WEB_PUSH_SUBJECT?.trim() || DEFAULT_VAPID_SUBJECT;

  function hostOf(endpoint: string): string {
    try {
      return new URL(endpoint).host;
    } catch {
      return endpoint;
    }
  }

  /** 向单个订阅投递一条推送；404 / 410 表示订阅已失效，需要从列表里删掉。 */
  async function pushTo(
    state: StoredState,
    subscription: StoredSubscription,
    payload: string,
  ): Promise<{ ok: boolean; gone: boolean; statusCode?: number }> {
    try {
      await sendNotification(
        { endpoint: subscription.endpoint, keys: subscription.keys },
        payload,
        {
          TTL: PUSH_TTL_SECONDS,
          vapidDetails: {
            subject: vapidSubject(),
            publicKey: state.vapid.publicKey,
            privateKey: state.vapid.privateKey,
          },
        },
      );
      return { ok: true, gone: false };
    } catch (error) {
      const statusCode = error instanceof WebPushError ? error.statusCode : undefined;
      const gone = statusCode === 404 || statusCode === 410;
      if (!gone) {
        console.warn(
          `[web-push] Failed to push to ${hostOf(subscription.endpoint)}:`,
          statusCode ?? error,
        );
      }
      return { ok: false, gone, statusCode };
    }
  }

  async function dropSubscriptions(endpoints: Set<string>): Promise<void> {
    await mutate((current) => {
      const before = current.subscriptions.length;
      current.subscriptions = current.subscriptions.filter((item) => !endpoints.has(item.endpoint));
      return current.subscriptions.length !== before;
    });
  }

  async function send(content: NotificationContent): Promise<void> {
    const access = deps.getAccess();
    if (!access.enabled || !access.token) return;

    const state = await getStateOnce();
    if (state.subscriptions.length === 0) return;

    const payload = JSON.stringify({
      title: clip(content.title, MAX_TITLE_CHARS),
      body: clip(content.body, MAX_BODY_CHARS),
      tag: content.id,
      route: `#${targetToRoute(content.target)}`,
      token: access.token,
    });
    const gone = new Set<string>();
    await Promise.allSettled(
      state.subscriptions.map(async (subscription) => {
        const outcome = await pushTo(state, subscription, payload);
        if (outcome.gone) gone.add(subscription.endpoint);
      }),
    );
    if (gone.size > 0) await dropSubscriptions(gone);
  }

  ctx.onEvent((channel, payload) => {
    const content = describeNotification(channel, payload, deps.notification);
    if (!content) return;
    void send(content).catch((error) => {
      console.error("[web-push] Failed to push:", error);
    });
  });

  return {
    async getState({ endpoint }) {
      const state = await getStateOnce();
      return {
        publicKey: state.vapid.publicKey,
        registered: !!endpoint && state.subscriptions.some((item) => item.endpoint === endpoint),
      };
    },
    async subscribe({ subscription }) {
      if (!isValidSubscription(subscription)) throw new Error("Invalid push subscription");
      await mutate((state) => {
        const others = state.subscriptions.filter(
          (item) => item.endpoint !== subscription.endpoint,
        );
        if (others.length >= MAX_SUBSCRIPTIONS) throw new Error("Too many push subscriptions");
        state.subscriptions = [
          ...others,
          {
            endpoint: subscription.endpoint,
            keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth },
            createdAt: Date.now(),
          },
        ];
        return true;
      });
    },
    async unsubscribe({ endpoint }) {
      await mutate((state) => {
        const before = state.subscriptions.length;
        state.subscriptions = state.subscriptions.filter((item) => item.endpoint !== endpoint);
        return state.subscriptions.length !== before;
      });
    },
    async listSubscriptions() {
      const state = await getStateOnce();
      return state.subscriptions
        .map((item) => ({ endpoint: item.endpoint, createdAt: item.createdAt }))
        .sort((a, b) => b.createdAt - a.createdAt);
    },
    async test({ endpoint }) {
      const state = await getStateOnce();
      const subscription = state.subscriptions.find((item) => item.endpoint === endpoint);
      if (!subscription) throw new Error("Push subscription not found");
      const access = deps.getAccess();
      const payload = JSON.stringify({
        title: clip(deps.notification.t("webPush.testTitle"), MAX_TITLE_CHARS),
        body: clip(deps.notification.t("webPush.testBody"), MAX_BODY_CHARS),
        tag: "web-push-test",
        route: "#/",
        // 点击测试通知时用它重新打开 WebUI；WebUI 没在运行时只能空着（点开也无法鉴权）。
        token: access.token ?? "",
      });
      const outcome = await pushTo(state, subscription, payload);
      if (outcome.gone) await dropSubscriptions(new Set([endpoint]));
      return {
        ok: outcome.ok,
        gone: outcome.gone || undefined,
        statusCode: outcome.statusCode,
      };
    },
  };
}
