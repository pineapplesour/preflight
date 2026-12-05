// Bindings available to Pages Functions. Only AI is required.
export interface Env {
  AI: Ai;
  /** Report permalinks + caches. Optional so local tests can run without it. */
  PREFLIGHT_KV?: KVNamespace;
  /** Optional read-only token, raises the GitHub API limit from 60 to 5000/h. */
  GITHUB_TOKEN?: string;
  /** Comma-separated model chain override, e.g. "@cf/openai/gpt-oss-120b,@cf/openai/gpt-oss-20b". */
  MODEL_CHAIN?: string;
  /** Allowlisted fetch relay for hosts that block Workers egress (secret, not in the repo). */
  RELAY_URL?: string;
  RELAY_TOKEN?: string;
  /** Optional Gemini API key (secret). Enables the free-tier Gemini fallback after the Workers AI chain. */
  GEMINI_API_KEY?: string;
}
