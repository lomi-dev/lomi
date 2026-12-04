export const threadTitle = (text: string) =>
  [...(text.trim().split(/\r?\n/)[0] || "New chat")].slice(0, 60).join("");
