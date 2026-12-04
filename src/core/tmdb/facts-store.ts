// Where the TMDB module keeps titles' facts (issue 284): the title_facts table
// in the app (postgres-facts-store.ts), memory in tests and scripts. Like the
// cache store, the module owns what goes in it; nothing here is about a user.

import { formatTitleKey } from "../title-id";
import type { TitleId } from "../types";
import type { StoredFacts } from "./facts";

export interface FactsRow {
  facts: StoredFacts;
  /** When TMDB answered. A reader ignores a row older than FACTS_MAX_AGE_MS. */
  fetchedAt: Date;
}

export interface TitleFactsStore {
  /** The rows held for these titles, keyed by formatTitleKey. Titles with no row are absent. */
  getMany(ids: readonly TitleId[]): Promise<Map<string, FactsRow>>;
  /** Insert or replace. */
  putMany(rows: readonly { id: TitleId; row: FactsRow }[]): Promise<void>;
}

/** A process-local store, for tests and scripts. Values are copied in and out, like a database round trip. */
export class MemoryTitleFactsStore implements TitleFactsStore {
  readonly rows = new Map<string, { json: string; fetchedAt: Date }>();

  async getMany(ids: readonly TitleId[]): Promise<Map<string, FactsRow>> {
    const out = new Map<string, FactsRow>();
    for (const id of ids) {
      const key = formatTitleKey(id);
      const r = this.rows.get(key);
      if (r) out.set(key, { facts: JSON.parse(r.json) as StoredFacts, fetchedAt: new Date(r.fetchedAt) });
    }
    return out;
  }

  async putMany(rows: readonly { id: TitleId; row: FactsRow }[]): Promise<void> {
    for (const { id, row } of rows) this.rows.set(formatTitleKey(id), { json: JSON.stringify(row.facts), fetchedAt: new Date(row.fetchedAt) });
  }
}
