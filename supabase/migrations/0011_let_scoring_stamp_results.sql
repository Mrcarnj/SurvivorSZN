-- Scoring could never write picks.result.
--
-- enforce_pick_rules() is a BEFORE INSERT OR UPDATE trigger, and it raised
-- "Picks are locked for week N" on *any* update once lock_at had passed. But
-- stamping a result is an update, and it happens hours after lock, on a week
-- that is simultaneously being marked scored — so it hit both the lock check
-- and the scored check every single time. scoreWeekOnDb ignores the error on
-- those writes, so it failed silently: lives were deducted correctly while
-- every picks.result stayed null, leaving the season grid blank and the
-- "you survived" popup unable to fire.
--
-- The rules exist to stop a player changing their team after kickoff, so gate
-- them on the team actually changing. A row whose team_id is untouched is
-- bookkeeping, not a pick.
create or replace function enforce_pick_rules() returns trigger
language plpgsql set search_path = public as $$
declare w record;
begin
  select * into w from weeks where season = new.season and week = new.week;
  if w is null then
    raise exception 'Week % is not open yet', new.week;
  end if;

  if tg_op = 'INSERT' or new.team_id is distinct from old.team_id then
    if w.scored then
      raise exception 'Week % has already been scored', new.week;
    end if;
    if w.lock_at is not null and now() >= w.lock_at then
      raise exception 'Picks are locked for week %', new.week;
    end if;
  end if;

  new.exclusive_week := w.exclusive;
  new.updated_at := now();
  return new;
end $$;

-- The trigger was doing double duty: it was also the only thing stopping a
-- player from PATCHing their own picks.result to 'W', since update_own_pick
-- grants update on the whole row. Now that post-lock updates are allowed,
-- that has to be enforced where it belongs — at the column grant. team_id is
-- the only column a player has any business setting; result, exclusive_week
-- and updated_at belong to the system, and service_role is unaffected by
-- these grants.
revoke update on picks from authenticated;
grant update (team_id) on picks to authenticated;
