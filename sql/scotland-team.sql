-- Scotland gets its own board (Chris, 1 Dec 2026). Its two accounts leave the
-- UK team; Scotland posts, inbox items and their history move with them.
-- Tobias Bailey (Scotland lead) gets the UK and Scotland boards.
begin;
insert into public.engine_teams (id, name, flag, tz, accounts)
select 'scotland', 'Scotland', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', 'Europe/London', coalesce(jsonb_agg(a), '[]'::jsonb)
from public.engine_teams t, jsonb_array_elements(t.accounts) a
where t.id = 'uk' and a->>'key' like 'sc-%'
on conflict (id) do nothing;
update public.engine_teams set accounts = (select coalesce(jsonb_agg(a), '[]'::jsonb) from jsonb_array_elements(accounts) a where a->>'key' not like 'sc-%') where id = 'uk';

update public.engine_posts set team_id = 'scotland' where team_id = 'uk' and (doc->>'account' = 'scotland'
  or (jsonb_array_length(coalesce(doc->'posting'->'destinations', '[]'::jsonb)) > 0
      and not exists (select 1 from jsonb_array_elements_text(doc->'posting'->'destinations') k where k not like 'sc-%')));
update public.engine_events e set team_id = 'scotland' from public.engine_posts p where p.id = e.post_id and p.team_id = 'scotland' and e.team_id = 'uk';
update public.engine_inbox set team_id = 'scotland' where team_id = 'uk' and account_key like 'sc-%';
update public.engine_inbox_actions set team_id = 'scotland' where team_id = 'uk' and account_key like 'sc-%';
update public.engine_inbox_alerts set team_id = 'scotland' where team_id = 'uk' and account_key like 'sc-%';

insert into public.engine_members (team_id, who, role, added_by) values
  ('scotland', 'chris', 'admin', 'setup'),
  ('scotland', 'christopherjoyce', 'editor', 'setup'),
  ('uk', 'tobias', 'editor', 'chris'),
  ('scotland', 'tobias', 'editor', 'chris')
on conflict (team_id, who) do nothing;
insert into public.engine_people (who, initials, google_email, updated_by) values ('tobias', 'TB', 'tbailey@citizengo.net', 'chris')
on conflict (who) do update set google_email = excluded.google_email;
commit;
