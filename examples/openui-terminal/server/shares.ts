import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Persistence for shared live screens: the question and the raw OpenUI Lang
 * program, plus a small event log used as the funnel metric
 * (share_created → shared_view → cta_click → fork_started).
 */

export const SHARE_EVENTS = [
  "share_created",
  "shared_view",
  "cta_click",
  "fork_started",
] as const;
export type ShareEvent = (typeof SHARE_EVENTS)[number];
export type ClientShareEvent = Extract<ShareEvent, "cta_click" | "fork_started">;

export interface ShareRecord {
  id: string;
  question: string;
  program: string;
  title: string;
  createdAt: number;
}

export interface ShareStats {
  shareId: string;
  title: string;
  createdAt: number;
  counts: Record<ShareEvent, number>;
}

const ID_BYTES = 9; // base64url → 12 url-safe characters

export function isShareId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,32}$/.test(value);
}

interface ShareRow {
  id: string;
  question: string;
  program: string;
  title: string;
  createdAt: number;
}

interface CountRow {
  event: string;
  count: number;
}

export class ShareStore {
  private readonly db: Database;
  private readonly findShare;
  private readonly insertShare;
  private readonly insertEvent;
  private readonly countEvents;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true });
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS shares (
        id TEXT PRIMARY KEY,
        question TEXT NOT NULL,
        program TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS share_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        share_id TEXT NOT NULL,
        event TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS share_events_share_idx ON share_events (share_id, event);
    `);
    this.findShare = this.db.prepare(
      "SELECT id, question, program, title, created_at AS createdAt FROM shares WHERE id = ?",
    );
    this.insertShare = this.db.prepare(
      "INSERT INTO shares (id, question, program, title, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    this.insertEvent = this.db.prepare(
      "INSERT INTO share_events (share_id, event, ts) VALUES (?, ?, ?)",
    );
    this.countEvents = this.db.prepare(
      "SELECT event, COUNT(*) AS count FROM share_events WHERE share_id = ? GROUP BY event",
    );
  }

  createShare(input: { question: string; program: string; title: string }): ShareRecord {
    const createdAt = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const id = randomBytes(ID_BYTES).toString("base64url");
      if (this.findShare.get(id)) continue;
      this.insertShare.run(id, input.question, input.program, input.title, createdAt);
      this.insertEvent.run(id, "share_created", createdAt);
      return { id, ...input, createdAt };
    }
    throw new Error("Could not allocate a unique share id");
  }

  getShare(id: string): ShareRecord | null {
    if (!isShareId(id)) return null;
    const row = this.findShare.get(id) as ShareRow | null;
    if (!row) return null;
    return {
      id: row.id,
      question: row.question,
      program: row.program,
      title: row.title,
      createdAt: row.createdAt,
    };
  }

  /** Records one view of a shared screen; false when the id is unknown. */
  recordView(id: string): boolean {
    if (!this.getShare(id)) return false;
    this.insertEvent.run(id, "shared_view", Date.now());
    return true;
  }

  /** Records a client funnel event for an existing share. */
  recordEvent(id: string, event: ClientShareEvent): boolean {
    if (!this.getShare(id)) return false;
    this.insertEvent.run(id, event, Date.now());
    return true;
  }

  getStats(id: string): ShareStats | null {
    const share = this.getShare(id);
    if (!share) return null;
    const counts = Object.fromEntries(SHARE_EVENTS.map((event) => [event, 0])) as Record<
      ShareEvent,
      number
    >;
    const rows = this.countEvents.all(id) as CountRow[];
    for (const row of rows) {
      if (row.event in counts) counts[row.event as ShareEvent] = row.count;
    }
    return {
      shareId: share.id,
      title: share.title,
      createdAt: share.createdAt,
      counts,
    };
  }

  close(): void {
    this.db.close();
  }
}
