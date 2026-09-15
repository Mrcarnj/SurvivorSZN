"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  grantRebuy,
  scoreWeek,
  undoScoring,
  inviteEmails,
  confirmChampion,
} from "@/actions/pool";
import { Hearts } from "./ui";
import type { Entry, Profile } from "@/lib/pool";

type GameRow = {
  game_id: string;
  status: string;
  home: string | null;
  away: string | null;
  home_score: number | null;
  away_score: number | null;
};

export default function AdminPanel({
  week,
  finalWeek,
  profiles,
  entries,
  games,
  scored,
  championName,
  pendingChampionName,
  rebuysOutstanding,
}: {
  week: number;
  finalWeek: number;
  profiles: Profile[];
  entries: Entry[];
  games: GameRow[];
  scored: boolean;
  /** Set once the pool is decided. */
  championName: string | null;
  /** Last player standing while a re-buy is still outstanding. */
  pendingChampionName: string | null;
  rebuysOutstanding: number;
}) {
  const [log, setLog] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [emails, setEmails] = useState("");
  const [busy, setBusy] = useState(false);
  const [transition, start] = useTransition();
  const router = useRouter();
  const pending = busy || transition;

  const run = (fn: () => Promise<{ error?: string; message?: string; ok?: boolean }>) =>
    start(async () => {
      setErr(null);
      setLog(null);
      const r = await fn();
      if (r.error) setErr(r.error);
      else setLog(r.message ?? "Done.");
      // The server actions revalidate, but the game list and lives on this page
      // are server-rendered — without this the numbers on screen stay stale and
      // every button looks like it did nothing.
      router.refresh();
    });

  /**
   * Route handlers, unlike server actions, don't revalidate anything. Refresh
   * explicitly or the panel keeps showing the pre-sync scores.
   */
  async function sync(path: string) {
    setErr(null);
    setLog("Working…");
    setBusy(true);
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { accept: "application/json" },
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) setErr(json.error ?? `Request failed (${res.status})`);
      else setLog(json.message ?? json.skipped ?? json.note ?? JSON.stringify(json));
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }

  const notFinal = games.filter((g) => g.status !== "final").length;

  return (
    <>
      {log && <div className="banner">{log}</div>}
      {err && <div className="banner alarm">{err}</div>}

      {championName && (
        <div className="banner">
          <strong>{championName} has won the pool.</strong> Scoring is closed. Reopen
          a week below if this needs undoing.
        </div>
      )}

      {!championName && pendingChampionName && (
        <div className="banner alarm">
          <strong>{pendingChampionName} is the last player standing.</strong>{" "}
          {rebuysOutstanding} eliminated player
          {rebuysOutstanding === 1 ? "" : "s"} can still buy back in, so this
          isn&apos;t final yet. Sell a re-buy below to keep the pool alive, or confirm
          the win if nobody is coming back.
          <div className="row" style={{ marginTop: 10 }}>
            <button
              className="btn"
              disabled={pending}
              onClick={() => run(() => confirmChampion())}
            >
              Confirm {pendingChampionName} as winner
            </button>
          </div>
        </div>
      )}

      <div className="cmd">
        <div className="card box">
          <h3>Week {week}</h3>
          <p className="note">
            {games.length} games loaded · {notFinal} not final yet.
          </p>
          {/* The two-step the week runs on: pull the finals, look at them, then
              settle the pool. The Tuesday cron does both in one pass. */}
          <div className="row" style={{ marginTop: 14 }}>
            <button
              className="btn"
              disabled={pending}
              onClick={() => sync(`/api/cron/sync-scores?week=${week}&fetchOnly=1`)}
            >
              1 · Pull week {week} scores
            </button>
            <button
              className="btn"
              disabled={pending || scored || notFinal > 0}
              onClick={() => run(() => scoreWeek(week))}
            >
              2 · Score survivor for week {week}
            </button>
          </div>
          <p className="note" style={{ marginTop: 8 }}>
            Step 1 hits the scores feed and updates the games below — nobody
            loses a life. Step 2 applies the house rules, takes the lives, and
            opens week {week + 1} with a fresh countdown.
            {notFinal > 0 &&
              !scored &&
              ` Step 2 is held until all ${notFinal} remaining game(s) are final.`}
          </p>

          <div className="row" style={{ marginTop: 14 }}>
            <button
              className="btn danger"
              disabled={pending || scored}
              onClick={() => run(() => scoreWeek(week, true))}
            >
              Force score (ignore unfinished)
            </button>
            {scored && (
              <button className="btn ghost" disabled={pending} onClick={() => run(() => undoScoring(week))}>
                Reopen week
              </button>
            )}
          </div>
          {notFinal > 0 && !scored && (
            <p className="note">
              Force-scoring before the scores are pulled counts every pick as a
              loss — run step 1 first.
            </p>
          )}

          <div className="row" style={{ marginTop: 14 }}>
            <button
              className="btn ghost"
              disabled={pending}
              onClick={() => sync("/api/admin/sync-schedule?week=all")}
            >
              Sync full season schedule
            </button>
            <button
              className="btn ghost"
              disabled={pending}
              onClick={() => sync(`/api/admin/sync-schedule?week=${week}`)}
            >
              Refresh week {week} matchups
            </button>
          </div>

          <div style={{ marginTop: 16 }}>
            {games.map((g) => (
              <div key={g.game_id} className="resrow">
                <span style={{ flex: 1, fontSize: 13 }}>
                  {g.away?.toUpperCase()} {g.away_score ?? "–"} @ {g.home?.toUpperCase()}{" "}
                  {g.home_score ?? "–"}
                </span>
                <span className="tag">{g.status}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card box">
          <h3>Lives and buy-backs</h3>
          <p className="note">
            $25 each, one per person, blocked from week {finalWeek} on.
          </p>
          {profiles.map((p) => {
            const e = entries.find((x) => x.user_id === p.id);
            return (
              <div key={p.id} className="resrow">
                <span style={{ flex: 1 }}>
                  {p.display_name}{" "}
                  {e?.eliminated && <span className="tag out">out</span>}
                </span>
                <Hearts entry={e} />
                <button
                  className="btn ghost"
                  disabled={pending || e?.rebuy_used || week >= finalWeek}
                  onClick={() => run(() => grantRebuy(p.id))}
                >
                  Buy-back · $25
                </button>
              </div>
            );
          })}

          <h3 style={{ marginTop: 22 }}>Invite players</h3>
          <p className="note">
            Only allowlisted emails can create an account. Adding someone here
            does not email them — send them the link yourself. One per line or comma
            separated.
          </p>
          <textarea
            rows={3}
            value={emails}
            onChange={(e) => setEmails(e.target.value)}
            placeholder="friend@example.com, other@example.com"
          />
          <button
            className="btn"
            style={{ marginTop: 10 }}
            disabled={pending || !emails.includes("@")}
            onClick={() =>
              run(async () => {
                const r = await inviteEmails(emails);
                if (r.ok) setEmails("");
                return r;
              })
            }
          >
            Add to pool
          </button>
        </div>
      </div>
    </>
  );
}
