import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// One-row market snapshot: quotes + history + billboard + sectors + news as
// JSON, replaced atomically by the refresh. fetchedAt drives staleness.
export const snapshot = sqliteTable("snapshot", {
  id: integer("id").primaryKey(),
  payload: text("payload").notNull(),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" }).notNull(),
});

// User watchlist: sina code (sh600519 / sz000001 / gb_nvda) + display name.
export const watchlist = sqliteTable("watchlist", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull(),
  name: text("name").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
