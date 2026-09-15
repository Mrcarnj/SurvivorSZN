import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { syncSchedule } from "@/lib/schedule";
import { isCronOrAdmin } from "@/lib/cron-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET|POST /api/admin/sync-schedule?week=all
 *
 * One call pulls every regular-season game. Run it in preseason, then again
 * weekly to catch flex-schedule moves. Sets weeks.lock_at to the earliest
 * kickoff of each week, which handles Thursday 8:15, the Friday Black Friday
 * game, and international Sunday-morning starts without hardcoding a time.
 *
 * The work itself lives in lib/schedule so the post-scoring roll-forward runs
 * the same code.
 */
async function run(req: Request) {
  if (!(await isCronOrAdmin(req)))
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const week = new URL(req.url).searchParams.get("week") ?? "all";
  const result = await syncSchedule(supabaseAdmin(), week);

  if (result.error)
    return NextResponse.json({ error: result.error }, { status: 500 });

  return NextResponse.json({
    week,
    synced: result.synced,
    weeksLocked: result.weeksLocked,
    unmatchedAbbrs: result.unmatchedAbbrs,
    message: `Synced ${result.synced} games · set the lock time on ${result.weeksLocked} week(s).`,
  });
}

// POST from the commissioner's browser, GET so a scheduler can call it too.
export const POST = run;
export const GET = run;
