/**
 * Endpoint + key routing for the single OpenAI-compatible provider:
 *  - the OpenAI-compatible key (OPENAI_API_KEY, the OpenRouter key by default)
 *    is NEVER sent to api.openai.com; only OPENAI_MODERATION_API_KEY is, and the
 *    moderation check is off unless FOF_OPENAI_MODERATION=1 AND that key are set;
 *  - the base URL defaults to OpenRouter and every chat call targets it.
 */
import { openaiDirectKey } from "../src/lib/agent/openaiDirect";
import { chatCompletionsUrl, isOpenRouterBaseUrl, openaiBaseUrl } from "../src/lib/agent/models";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failed++;
};
const setEnv = (e: Record<string, string | undefined>) => {
  for (const k of ["OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODERATION_API_KEY", "FOF_OPENAI_MODERATION"]) delete process.env[k];
  for (const [k, v] of Object.entries(e)) if (v !== undefined) process.env[k] = v;
};

setEnv({ OPENAI_API_KEY: "sk-or-router" });
check("no base URL defaults to OpenRouter", openaiBaseUrl() === "https://openrouter.ai/api/v1", openaiBaseUrl());
check("no base URL counts as OpenRouter", isOpenRouterBaseUrl());
check("default chat URL is OpenRouter", chatCompletionsUrl() === "https://openrouter.ai/api/v1/chat/completions");
check("router key NEVER used for OpenAI direct (moderation off)", openaiDirectKey() === "");

setEnv({ OPENAI_API_KEY: "sk-openai", OPENAI_BASE_URL: "https://api.openai.com/v1" });
check("OpenAI base URL is not OpenRouter", !isOpenRouterBaseUrl());
check("moderation stays off without its own key, even on OpenAI", openaiDirectKey() === "");

setEnv({ OPENAI_API_KEY: "sk-or-router", OPENAI_MODERATION_API_KEY: "sk-mod" });
check("moderation key alone does NOT enable moderation (needs FOF_OPENAI_MODERATION=1)", openaiDirectKey() === "");

setEnv({ OPENAI_API_KEY: "sk-or-router", FOF_OPENAI_MODERATION: "1" });
check("opt-in flag without a dedicated key keeps moderation off", openaiDirectKey() === "");

setEnv({ OPENAI_API_KEY: "sk-or-router", OPENAI_BASE_URL: "https://openrouter.ai/api/v1/", OPENAI_MODERATION_API_KEY: "sk-mod", FOF_OPENAI_MODERATION: "1" });
check("opt-in flag + dedicated key enables moderation", openaiDirectKey() === "sk-mod");
check("trailing slash trimmed", chatCompletionsUrl() === "https://openrouter.ai/api/v1/chat/completions");

setEnv({ OPENAI_API_KEY: "sk-x", OPENAI_BASE_URL: "not a url" });
check("malformed base URL is not OpenRouter (fail safe)", !isOpenRouterBaseUrl());
check("malformed base URL: no key for OpenAI direct", openaiDirectKey() === "");

setEnv({});
if (failed) {
  console.log(`\n${failed} OpenAI-direct check(s) failed.`);
  process.exit(1);
}
console.log("✓ OpenAI-compatible endpoint + moderation key routing: all checks passed.");
