"use server";

import { revalidatePath } from "next/cache";
import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { SEASON } from "@/lib/pool";
import { scoreWeekOnDb } from "@/lib/scoring";
import { advanceToNextWeek } from "@/lib/schedule";

async function me() {
  const sb = await supabaseServer();
  const {
    data: { user },
  } = await sb.auth.getUser();
  if (!user) throw new Error("Not signed in");
  const { data: profile } = await sb
    .from("profiles")
    .select("id,is_admin,display_name")
    .eq("id", user.id)
    .single();
  return { sb, user, profile };
}

async function requireAdmin() {
  const ctx = await me();
  if (!ctx.profile?.is_admin) throw new Error("Commissioner only");
  return ctx;
}

/* ------------------------------------------------------------------ picks */

export async function submitPick(week: number, teamId: string) {
  const { sb, user } = await me();

  // The database enforces lock time, one-team-per-season, and wipeout-week
  // exclusivity. This just surfaces a readable message.
  const { error } = await sb
    .from("picks")
    .upsert(
      { season: SEASON, week, user_id: user.id, team_id: teamId },
      { onConflict: "season,week,user_id" }
    );

  if (error) {
    if (error.code === "23505" && error.message.includes("user_id_team_id"))
      return { error: "You have already used that team this season." };
    if (error.code === "23505")
      return { error: "Someone else claimed that team first this week." };
    return { error: error.message.replace(/^.*ERROR:\s*/, "") };
  }
  revalidatePath("/");
  return { ok: true };
}

export async function clearPick(week: number) {
  const { sb, user } = await me();
  const { error } = await sb
    .from("picks")
    .delete()
    .eq("season", SEASON)
    .eq("week", week)
    .eq("user_id", user.id);
  if (error) return { error: error.message };
  revalidatePath("/");
  return { ok: true };
}

/* ------------------------------------------------------- commissioner ops */

/**
 * Add people to the allowlist. Nothing is emailed — this only decides who is
 * allowed to create an account. Tell them to go and sign in themselves.
 *
 * Accepts one per line or comma separated, either a bare address or
 * "Ryan Fitzpatrick <ryan@example.com>". The name is worth giving: without it
 * handle_new_user() falls back to the email local part, so ryan.fitz@gmail.com
 * shows up on the board as "ryan.fitz".
 */
export async function inviteEmails(raw: string) {
  const { user } = await requireAdmin();

  const invites: { email: string; display_name: string | null }[] = [];
  for (const chunk of raw.split(/[\n;,]+/)) {
    const line = chunk.trim();
    if (!line) continue;

    const angled = line.match(/^(.*?)\s*<\s*([^>]+?)\s*>$/);
    const email = (angled ? angled[2] : line).trim().toLowerCase();
    if (!email.includes("@") || /\s/.test(email)) continue;

    const name = angled?.[1]?.trim();
    invites.push({ email, display_name: name || null });
  }
  if (!invites.length) return { error: "No valid email addresses." };

  const admin = supabaseAdmin();
  const { error } = await admin.from("allowlist").upsert(
    invites.map((i) => ({ ...i, invited_by: user.id })),
    { onConflict: "email" }
  );
  if (error) return { error: error.message };
  revalidatePath("/admin");

  const named = invites.filter((i) => i.display_name).length;
  return {
    ok: true,
    added: invites.length,
    message:
      `${invites.length} on the list (${named} with a display name). ` +
      `Nothing was emailed — send them the link and have them sign in.`,
  };
}

export async function grantRebuy(userId: string) {
  await requireAdmin();
  const admin = supabaseAdmin();

  const { data: season } = await admin
    .from("seasons")
    .select("final_week,champion_user_id")
    .eq("year", SEASON)
    .single();
  if (season?.champion_user_id)
    return { error: "The pool is over — someone has already won." };
  const { data: weeks } = await admin
    .from("weeks")
    .select("week")
    .eq("season", SEASON)
    .eq("scored", false)
    .order("week");
  const openWeek = weeks?.[0]?.week ?? 1;

  if (openWeek >= (season?.final_week ?? 17))
    return { error: `No re-buys in week ${season?.final_week ?? 17}.` };

  const { data: entry } = await admin
    .from("entries")
    .select("lives,rebuy_used")
    .eq("season", SEASON)
    .eq("user_id", userId)
    .single();
  if (!entry) return { error: "No entry found." };
  if (entry.rebuy_used) return { error: "That player has already re-bought." };

  const { error } = await admin
    .from("entries")
    .update({
      lives: entry.lives + 1,
      rebuy_used: true,
      rebuy_paid_at: new Date().toISOString(),
      eliminated: false,
    })
    .eq("season", SEASON)
    .eq("user_id", userId);
  if (error) return { error: error.message };

  // They're back in, so whoever was provisionally last standing no longer is.
  await admin
    .from("seasons")
    .update({ pending_champion_user_id: null })
    .eq("year", SEASON);

  revalidatePath("/");
  revalidatePath("/admin");
  return { ok: true };
}

/**
 * Score a week. Reads finals out of `games`, applies the house rules, and
 * moves the pool forward. Idempotent — a scored week refuses to score twice.
 *
 * Rules applied here:
 *   loss  = your team lost, OR tied, OR you never picked
 *   wipeout = every surviving player lost, so nobody drops a life and the
 *             following week becomes one-team-per-player
 */
/**
 * Commissioner-triggered scoring. The rules themselves live in
 * scoreWeekOnDb() so the Tuesday cron runs identical logic.
 */
export async function scoreWeek(week: number, force = false) {
  await requireAdmin();
  const admin = supabaseAdmin();
  const result = await scoreWeekOnDb(admin, week, force);
  if ("error" in result) return result;

  // Settling a week opens the next one. Re-pull its matchups and lock time so
  // the countdown clock on the board restarts against the right kickoff —
  // flex scheduling moves those, so the stored value can be stale.
  let rolled = "";
  try {
    const next = await advanceToNextWeek(admin, week);
    rolled = next.week
      ? ` Week ${next.week} is now open (${next.games} games synced).`
      : " That was the last week on the board.";
  } catch (e) {
    // The week is already scored and that must stand. A failed schedule pull
    // is recoverable from the button above, so say so rather than throwing.
    rolled = ` Week ${week} is scored, but pulling the next week's schedule failed: ${
      e instanceof Error ? e.message : String(e)
    }. Use "Sync full season schedule".`;
  }

  revalidatePath("/");
  revalidatePath("/season");
  revalidatePath("/admin");
  return { ok: true as const, message: result.message + rolled };
}

/**
 * Confirm a provisional winner.
 *
 * scoreWeekOnDb leaves the last player standing as *pending* when an
 * eliminated player still holds an unused re-buy, since that player may yet
 * buy back and keep the pool alive. This is the commissioner saying no one is
 * buying back — the pool is over.
 */
export async function confirmChampion() {
  await requireAdmin();
  const admin = supabaseAdmin();

  const { data: season } = await admin
    .from("seasons")
    .select("champion_user_id,pending_champion_user_id")
    .eq("year", SEASON)
    .single();

  if (season?.champion_user_id)
    return { error: "This pool already has a confirmed winner." };
  if (!season?.pending_champion_user_id)
    return { error: "Nobody is waiting to be confirmed as the winner." };

  const { data: who } = await admin
    .from("profiles")
    .select("display_name")
    .eq("id", season.pending_champion_user_id)
    .single();

  const { error } = await admin
    .from("seasons")
    .update({
      champion_user_id: season.pending_champion_user_id,
      pending_champion_user_id: null,
      completed_at: new Date().toISOString(),
    })
    .eq("year", SEASON);
  if (error) return { error: error.message };

  revalidatePath("/");
  revalidatePath("/season");
  revalidatePath("/admin");
  return {
    ok: true as const,
    message: `${who?.display_name ?? "The last player standing"} is confirmed as the winner.`,
  };
}

export async function undoScoring(week: number) {
  await requireAdmin();
  const admin = supabaseAdmin();
  await admin
    .from("weeks")
    .update({ scored: false })
    .eq("season", SEASON)
    .eq("week", week);

  // Un-stamp anyone this week knocked out, so the result popup doesn't report
  // an elimination that's being undone. Error ignored for a pre-0010 schema.
  await admin
    .from("entries")
    .update({ eliminated_week: null })
    .eq("season", SEASON)
    .eq("eliminated_week", week);

  // scoreWeekOnDb refuses to run once a champion is recorded, so reopening a
  // week has to un-crown as well — otherwise the commissioner can reopen but
  // never re-score.
  await admin
    .from("seasons")
    .update({
      champion_user_id: null,
      pending_champion_user_id: null,
      completed_at: null,
    })
    .eq("year", SEASON);

  revalidatePath("/");
  revalidatePath("/season");
  revalidatePath("/admin");
  return {
    ok: true,
    message:
      "Week reopened and any crowned winner cleared. Lives were NOT restored — adjust them by hand if you re-score.",
  };
}
