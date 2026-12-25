import type { OpenUIError } from "@openuidev/svelte-lang";

export interface Turn {
  id: number;
  question: string;
  /** Raw OpenUI Lang streamed from the model. */
  program: string;
  streaming: boolean;
  /** performance.now() timestamps. */
  startedAt: number;
  firstTokenAt: number | null;
  finishedAt: number | null;
  errors: OpenUIError[];
  failure: string | null;
  model: string | null;
  /** Opened from a shared screen (`/d/:id` or `?fork=id`) instead of asked in this session. */
  shared?: boolean;
}

export interface AskMessage {
  role: "user" | "assistant";
  content: string;
}

/** A saved OpenUI Lang screen served by `GET /api/shares/:id`. */
export interface SharedScreen {
  id: string;
  question: string;
  program: string;
  title: string;
  createdAt: number;
}

export interface ShareState {
  status: "idle" | "creating" | "created" | "error";
  url?: string;
  copied?: boolean;
  message?: string;
}

/** `POST /api/brief` response: the saved briefing share plus its slot metadata. */
export interface BriefingResult {
  shareId: string;
  url: string;
  title: string;
  question: string;
  program: string;
  createdAt: number;
  watchlist: string[];
  generator: "model" | "template";
  cached: boolean;
  dateKey: string;
}
