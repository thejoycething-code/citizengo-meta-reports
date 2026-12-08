-- What the CitizenGO Page Inviter has already handled, shared by every copy of
-- the extension, so one campaigner's run doesn't open posts a colleague has
-- already worked through. Without it each browser only knows its own runs, and
-- a second person on the same Page opens every post to find everyone already
-- "Invited" (Facebook remembers an invite per Page, whoever sent it).
--
-- One row per Page and item:
--   item = 'page'     the Page's reaction total (posts from the extension's
--                     Meta window) when a run last finished it: a Page whose
--                     total is unchanged is skipped without being opened.
--   item = <post id>  a post's reaction total in Meta reporting when a run
--                     last handled it: it is opened again only once that rises.
-- Totals come from inviter_posts (last night's Meta snapshot), so every copy
-- compares like with like. Sent with inviter_report_done, read with
-- inviter_done (mcp/inviter-tools.js). The latest report for an item replaces
-- the earlier one. Nothing about the people invited is stored: only Pages,
-- posts, reaction counts and which campaigner handled them.
--
-- RLS on with no policies: only the service key (the hosted MCP) reaches it.

create table if not exists public.inviter_done (
  page_id text not null,
  item text not null,
  reactions integer not null check (reactions >= 0),
  user_email text not null,
  device_id text not null,
  extension_version text,
  done_at timestamptz not null default now(),
  primary key (page_id, item)
);
alter table public.inviter_done enable row level security;
comment on table public.inviter_done is
  'Page Inviter: Pages and posts already handled, with their Meta reaction totals at the time, shared by every copy of the extension (inviter_report_done, inviter_done).';
