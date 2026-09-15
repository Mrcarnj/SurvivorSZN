-- 0011 stopped players writing their own picks.result with a column grant:
--   revoke update on picks from authenticated;
--   grant update (team_id) on picks to authenticated;
--
-- That breaks changing a pick. submitPick() upserts, and PostgREST compiles an
-- upsert to `insert ... on conflict do update set season = excluded.season,
-- week = ..., user_id = ..., team_id = ...` — every column in the payload, not
-- just the one that changed. Postgres needs UPDATE on all of them, so a player
-- picking for the first time succeeded (a plain insert) while a player changing
-- their mind got "permission denied for column season of relation picks".
--
-- Enforce it in the trigger instead, which sees every update regardless of the
-- column list PostgREST happens to send. A player's session runs as the
-- `authenticated` role; the scoring code uses the service key and does not.
grant update on picks to authenticated;

create or replace function enforce_pick_rules() returns trigger
language plpgsql set search_path = public as $$
declare w record;
begin
  select * into w from weeks where season = new.season and week = new.week;
  if w is null then
    raise exception 'Week % is not open yet', new.week;
  end if;

  -- Only a change of team is a "pick". Scoring stamps picks.result long after
  -- lock, on a week being marked scored, and must not trip these.
  if tg_op = 'INSERT' or new.team_id is distinct from old.team_id then
    if w.scored then
      raise exception 'Week % has already been scored', new.week;
    end if;
    if w.lock_at is not null and now() >= w.lock_at then
      raise exception 'Picks are locked for week %', new.week;
    end if;
  end if;

  -- Results are the system's to write. Silently hold the stored value rather
  -- than raising: an upsert from the pick form sends no result at all, and
  -- failing that would break the ordinary path to stop a hypothetical one.
  if current_user = 'authenticated' then
    if tg_op = 'UPDATE' then
      new.result := old.result;
    else
      new.result := null;
    end if;
  end if;

  new.exclusive_week := w.exclusive;
  new.updated_at := now();
  return new;
end $$;
