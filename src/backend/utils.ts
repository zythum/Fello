export function extractErrorMessage(error: unknown): string {
  if (typeof error === "boolean" || typeof error === "undefined" || error === null) {
    return "Errored";
  }

  if (typeof error === "string" || typeof error === "number") {
    return String(error);
  }

  if (typeof error === "object" && error) {
    const messages: string[] = [];
    const push = (value: unknown, text = String(value)) => {
      if (value === undefined || value === null) return;
      if (typeof value === "string" && value.trim() === "") return;
      messages.push(text);
    };
    if ("error" in error && typeof error.error !== "object") {
      push(error.error, `[${error.error}]`);
    }
    if ("code" in error && typeof error.code !== "object") {
      push(error.code, `[${error.code}]`);
    }
    if ("message" in error) {
      push(error.message);
    }
    if ("data" in error && error.data) {
      if (typeof error.data === "string") {
        push(error.data);
      } else if (typeof error.data === "object") {
        for (const name in error.data) {
          const value = (error.data as any)[name];
          if (typeof value === "string" || typeof value === "number") {
            push(value, `${name}:${value}`);
          }
        }
      }
    }
    if (messages.length) {
      return messages.join(" ");
    }
    // message 为空（例如 SDK 抛出的无描述 OAuth 错误）时退回 name / cause，避免返回空字符串。
    if ("name" in error && typeof error.name === "string" && error.name.trim() !== "") {
      return error.name;
    }
    if ("cause" in error && error.cause) {
      return extractErrorMessage(error.cause);
    }
  }
  try {
    return JSON.stringify(error) || String(error);
  } catch (err) {
    console.warn("[Utils] ExtractErrorMessage Error.", err);
    return "";
  }
}
