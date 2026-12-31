// Service layer: logger that prints a log line to the console and posts it to the Telegram channel.
// Best-effort: a failed Telegram post is reported on the console and never throws.

import { TELEGRAM } from "../config/index.js";

const SEND_TIMEOUT_MS = 5000;
const MAX_TELEGRAM_CHARS = 4096;

export async function log(tag, message) {
  const text = `[${tag}] ${message}`;
  if (!TELEGRAM.botToken || !TELEGRAM.logChatId) return;
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${TELEGRAM.botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: TELEGRAM.logChatId,
          text: text.slice(0, MAX_TELEGRAM_CHARS),
        }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      },
    );
  } catch (err) {
    console.error("[logger] Telegram send failed:", err?.message);
  }
}
