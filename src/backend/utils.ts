export function extractErrorMessage(error: unknown): string {
  if (typeof error === "boolean" || typeof error === "undefined" || error === null) {
    return "Errored";
  }

  if (typeof error === "string" || typeof error === "number") {
    return String(error);
  }

  if (typeof error === "object" && error) {
    const messages = [];
    if ("error" in error && typeof error.error !== "object") {
      messages.push(`[${error.error}]`);
    }
    if ("code" in error && typeof error.code !== "object") {
      messages.push(`[${error.code}]`);
    }
    if ("message" in error) {
      messages.push(error.message);
    }
    if ("data" in error && error.data) {
      if (typeof error.data === "string") {
        messages.push(error.data);
      } else if (typeof error.data === "object") {
        for (const name in error.data) {
          const value = (error.data as any)[name];
          if (typeof value === "string" || typeof value === "number") {
            messages.push(`${name}:${value}`);
          }
        }
      }
    }
    if (messages.length) {
      return messages.join(" ");
    }
  }
  try {
    return JSON.stringify(error);
  } catch (err) {
    console.warn("[Utils] ExtractErrorMessage Error.", err);
    return "";
  }
}
