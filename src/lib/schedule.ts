import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getWeeklySchedule } from "@/lib/tank01";
import { SEASON } from "@/lib/pool";

export type ScheduleSync = {
  synced: number;
  weeksLocked: number;
  /**
   * Tank01 uses an abbreviation the seed doesn't have (WSH vs WAS is the usual
   * culprit). Non-empty means fix teams.abbr and re-run.
   */
  unmatchedAbbrs: string[];
  error?: string;
};

/**
 * Pull the schedule for one week ("3") or the whole regular season ("all")
 * into `games`, and set each unscored week's lock_at to its first kickoff.
 *
 * Deliberately writes no status/home_score/away_score: this owns the schedule,
 * sync-scores owns results. getNFLGamesForWeek reports a played game as Final
 * but carries no points, so upserting those columns would blank out stored
 * finals on every refresh. Omitted columns are left untouched on conflict.
 *
 * Callers are responsible for authorisation — this takes a service-role client.
 */
export async function syncSchedule(
  admin: SupabaseClient,
  week: string
): Promise<ScheduleSync> {
  const games = await getWeeklySchedule({ season: String(SEASON), week });
  const { data: teams } = await admin.from("teams").select("id,abbr");
  const byAbbr = new Map((teams ?? []).map((t) => [t.abbr, t.id]));

  const rows = games
    .filter((g) => g.week > 0 && byAbbr.has(g.homeAbbr) && byAbbr.has(g.awayAbbr))
    .map((g) => ({
      game_id: g.gameId,
      season: SEASON,
      week: g.week,
      season_type: g.seasonType,
      home: byAbbr.get(g.homeAbbr)!,
      away: byAbbr.get(g.awayAbbr)!,
      kickoff: g.kickoff?.toISOString() ?? null,
      updated_at: new Date().toISOString(),
    }));

  const unmatched = games.filter(
    (g) => !byAbbr.has(g.homeAbbr) || !byAbbr.has(g.awayAbbr)
  );
  const unmatchedAbbrs = [
    ...new Set(unmatched.flatMap((g) => [g.homeAbbr, g.awayAbbr])),
  ].filter((a) => !byAbbr.has(a));

  if (rows.length) {
    const { error } = await admin
      .from("games")
      .upsert(rows, { onConflict: "game_id" });
    if (error)
      return { synced: 0, weeksLocked: 0, unmatchedAbbrs, error: error.message };
  }

  // When the NFL flexes a game to another day, Tank01 gives it a new gameID
  // (the date is part of it), so the upsert above adds the moved game but
  // leaves the old row behind. Nothing ever scores that row, so it sits
  // "scheduled" forever and sync-scores never closes the week. Drop any
  // unplayed game the feed no longer lists, but only for weeks the feed
  // actually returned, so a partial or empty response can't wipe a week.
  const fresh = new Map<number, string[]>();
  for (const r of rows) fresh.set(r.week, [...(fresh.get(r.week) ?? []), r.game_id]);
  for (const [wk, ids] of fresh) {
    const { error } = await admin
      .from("games")
      .delete()
      .eq("season", SEASON)
      .eq("week", wk)
      .neq("status", "final")
      .not("game_id", "in", `(${ids.map((id) => `"${id}"`).join(",")})`);
    if (error)
      return { synced: rows.length, weeksLocked: 0, unmatchedAbbrs, error: error.message };
  }

  // lock each week at its first kickoff
  const earliest = new Map<number, string>();
  for (const r of rows) {
    if (!r.kickoff) continue;
    const cur = earliest.get(r.week);
    if (!cur || r.kickoff < cur) earliest.set(r.week, r.kickoff);
  }
  for (const [wk, lock] of earliest) {
    await admin
      .from("weeks")
      .update({ lock_at: lock })
      .eq("season", SEASON)
      .eq("week", wk)
      .eq("scored", false);
  }

  return { synced: rows.length, weeksLocked: earliest.size, unmatchedAbbrs };
}

/**
 * Roll the pool forward after a week is scored: make sure the next open week
 * has its matchups and, more importantly, a lock_at — that timestamp is what
 * the board's countdown clock runs off, so without it the header reads
 * "no schedule synced yet" and nothing tells players when picks close.
 *
 * Flex scheduling moves kickoffs weeks in advance, so this re-pulls even when
 * the week already has games: one Tank01 call, once a week, for a lock time
 * that has to be right.
 */
export async function advanceToNextWeek(
  admin: SupabaseClient,
  scoredWeek: number
): Promise<{ week: number | null; games: number; lockAt: string | null }> {
  const { data: weeks } = await admin
    .from("weeks")
    .select("week")
    .eq("season", SEASON)
    .eq("scored", false)
    .gt("week", scoredWeek)
    .order("week")
    .limit(1);

  const next = weeks?.[0]?.week ?? null;
  if (next === null) return { week: null, games: 0, lockAt: null };

  const result = await syncSchedule(admin, String(next));

  const { data: after } = await admin
    .from("weeks")
    .select("lock_at")
    .eq("season", SEASON)
    .eq("week", next)
    .single();

  return { week: next, games: result.synced, lockAt: after?.lock_at ?? null };
}
