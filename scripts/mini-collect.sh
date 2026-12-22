#!/bin/zsh
# Scheduled collections on the Mac Mini (launchd: net.citizengo.meta.<job>).
#
# Why (2 Nov 2026): GitHub started the 04:30 nightly collection at 10:30-12:45
# and the 09:00 watchdog at ~15:00, every day. The Mini runs them on time, and
# GitHub's schedules stand down while the repository variable MINI_COLLECTS is
# 'true' (each workflow's job-level `if`). Manual runs on GitHub still work.
#
# Each job mirrors its workflow's SCHEDULED steps; change both together:
#   nightly       nightly-collect.yml       04:30
#   x             x-collect.yml             05:15   (only while X_COLLECT_ENABLED=true)
#   peers         peer-ig-collect.yml       06:10   (only while PEER_IG_ENABLED=true; also
#                                                    13:00 on the Mini: a second read, Bluesky, Listening re-warmed)
#   ig-connected  ig-connected-collect.yml  06:15
#   links         link-registry.yml         06:40
#   listen        listen-collect.yml        06:45
#   stories       (Mini only)               hourly  (Instagram Stories while live; and the monitor's
#                                                    division drafts, scripts/parl-vote-drafts.js)
#   watchdog      watchdog.yml              09:00   (GitHub's watchdog keeps running too,
#                                                    so a dead Mini is still noticed)
#
# Secrets come from .env in this checkout (lib/graph.js loadEnv), never from
# here: META_TOKENS, ALERT_WEBHOOK_URL, X_CLIENT_ID, X_CLIENT_SECRET,
# X_TOKEN_PRIVATE_KEY, plus SUPABASE_URL and SUPABASE_SERVICE_KEY.
#
# Log: ~/runner/logs/meta-<job>.log (appended), last result: meta-<job>.last.
# Run one by hand to test:  zsh ~/runner/meta-reports/scripts/mini-collect.sh nightly
set -u
export PATH=$HOME/.local/bin:$HOME/.local/node/bin:/opt/homebrew/bin:/usr/bin:/bin
REPO="${0:A:h:h}"
JOB="${1:?usage: mini-collect.sh <nightly|x|peers|ig-connected|stories|links|listen|watchdog>}"
LOGS="$HOME/runner/logs"
LOCK="$HOME/runner/locks/meta-$JOB"
mkdir -p "$LOGS" "$HOME/runner/locks"
LOG="$LOGS/meta-$JOB.log"

# One run per job at a time: a slow nightly must not overlap the next one.
# The lock holds the run's pid. A lock whose run is gone (the Mini restarted
# mid-run, as on 14 Dec 2026, which left meta-nightly locked and skipped the
# next two nights) is cleared and this run goes ahead. A lock with no pid file
# (older script, or a run that has only just taken it) counts as stale once it
# is more than ten minutes old.
lock_is_stale() {
  local pid
  if [ -f "$LOCK/pid" ]; then
    pid=$(cat "$LOCK/pid" 2>/dev/null)
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && return 1
    return 0
  fi
  [ -n "$(find "$LOCK" -maxdepth 0 -mmin +10 2>/dev/null)" ]
}
if ! mkdir "$LOCK" 2>/dev/null; then
  if lock_is_stale; then
    echo "$(date '+%F %T') $JOB: cleared a stale lock (its run is no longer going)" >> "$LOG"
    rm -rf "$LOCK"
    mkdir "$LOCK" 2>/dev/null || { echo "$(date '+%F %T') $JOB lock taken by another run - skipped" >> "$LOG"; exit 0; }
  else
    echo "$(date '+%F %T') $JOB already running (lock $LOCK) - skipped" >> "$LOG"
    exit 0
  fi
fi
echo $$ > "$LOCK/pid"
trap 'rm -rf "$LOCK" 2>/dev/null' EXIT
exec >> "$LOG" 2>&1
echo "== $(date '+%F %T') $JOB start"

cd "$REPO" || exit 1
git pull -q --ff-only origin main || echo "git pull failed - running the code already checked out"

# launchd changes reach the Mini by themselves (22 Nov 2026, Chris: "fully
# automated with no action needed from me"): an installed meta job whose plist
# changed in the repo is copied over and reloaded. Only jobs already installed,
# never this job itself (the next other job reloads it), never one running now,
# and never a plist edited by hand on the Mini (it must match an earlier repo version).
sync_agents() {
  local la="$HOME/Library/LaunchAgents" f base name job h known
  for f in scripts/launchd/net.citizengo.meta.*.plist(N); do
    base="${f:t}"; name="${base:r}"; job="${name#net.citizengo.meta.}"
    [ "$job" = "$JOB" ] && continue
    [ -f "$la/$base" ] || continue
    cmp -s "$f" "$la/$base" && continue
    [ -d "$HOME/runner/locks/meta-$job" ] && continue
    known=0
    for h in $(git log --format=%H -n 40 -- "$f"); do
      git show "$h:$f" 2>/dev/null | cmp -s - "$la/$base" && { known=1; break; }
    done
    if [ $known = 0 ]; then echo "launchd: $name differs from every repo version (edited on the Mini?) - left as it is"; continue; fi
    cp "$f" "$la/$base" && { launchctl bootout "gui/$(id -u)/$name" 2>/dev/null; launchctl bootstrap "gui/$(id -u)" "$la/$base" && echo "launchd: reloaded $name from the repo"; }
  done
}
sync_agents

# The workflows' repository variables. A line in .env wins over these.
default() { grep -q "^$1=" .env 2>/dev/null || export "$1=$2"; }
default GRAPH_VERSION v23.0
default PEER_IG_VIA_ID 17841422748868275
default OPPONENTS_IG_ENABLED true
default PEER_IG_ENABLED true
default X_COLLECT_ENABLED true
default X_MONTHLY_BUDGET_USD 200
default X_ANNUAL_BUDGET_USD 2000
default X_APP_OWNER_ID 1264712994
env_value() { sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | sed "s/^[\"']//; s/[\"']\$//"; }
enabled() { local v="${(P)1:-$(env_value $1)}"; [ "$v" = "true" ]; }

run_job() {
  case "$JOB" in
    nightly)
      node collector/collect.js --lookback-days 14 --max-posts 200 --concurrency 6 ;;
    x)
      enabled X_COLLECT_ENABLED || { echo "X_COLLECT_ENABLED is not true - nothing to do"; return 0; }
      node collector/x.js ;;
    peers)
      enabled PEER_IG_ENABLED || { echo "PEER_IG_ENABLED is not true - nothing to do"; return 0; }
      node scripts/test-peers-ig.js && node scripts/test-ad-library.js && node scripts/test-watchlists.js || return 1
      local rc=0 hr=$(date +%H)
      # Every country (2 Dec 2026), up to 200 a list (6 Dec). Instagram allows
      # our app about 200 calls an hour, so 06:10 and 13:00 read the UK lists
      # as before, and every other hour reads the next slice of the lists
      # abroad, about 70 calls a list (net.citizengo.meta.peers.plist).
      if [ "$hr" != 06 ] && [ "$hr" != 13 ]; then
        node collector/peers-ig.js --list allies --posts 50 --abroad --per-run 70 || rc=1
        node collector/peers-ig.js --list opponents --posts 50 --abroad --per-run 70 || rc=1
        return $rc
      fi
      node collector/peers-ig.js --list allies --posts 50 --countries UK || rc=1
      node collector/peers-ig.js --list opponents --posts 50 --countries UK || rc=1
      # The 13:00 run (Listening A3, Chris 22 Nov 2026) reads posts only: the
      # ad library stays once a day (the UK daily, each other country weekly).
      [ "$hr" -lt 12 ] && { node collector/ad-library.js --days 90 || rc=1; }
      # Bluesky public posts of the same organisations (D5); never fails the job.
      node collector/bluesky.js || echo "bluesky failed (ignored)"
      # Midday: Rising now, Today and the bell re-read the fresh numbers.
      [ "$hr" -ge 12 ] && { node scripts/engine-warm-cache.js --listening || echo "listening warm-up failed (ignored)"; }
      return $rc ;;
    ig-connected)
      node collector/ig-connected.js --days 30 ;;
    stories)
      # Hourly: "How your MPs voted" drafts from the monitor's division watch (E2, 22 Nov 2026).
      node scripts/parl-vote-drafts.js || echo "parl-vote-drafts failed (ignored)"
      node collector/ig-stories.js ;;
    links)
      node collector/links.js --days 30 ;;
    listen)
      # As in the workflow: a hashtag failure does not fail the job.
      node collector/listen-hashtags.js || echo "listen-hashtags failed (ignored, as on GitHub)"
      node collector/listen-news.js ;;
    watchdog)
      local rc=0 frc=0 out tout
      out="$(node scripts/check-freshness.js --max-age-days 2 2>&1)" || frc=$?
      print -r -- "$out"; [ $frc -ne 0 ] && rc=1
      tout="$(node scripts/check-token-expiry.js --warn-days 21 --fail-days 7 2>&1)" || rc=1
      print -r -- "$tout"
      # Two nights with no collection (exit 1; not 3, the database unreachable)
      # opens one Asana task for Chris; collection back closes it (16 Dec 2026).
      # A token Facebook has invalidated or locked opens it at once: every
      # nightly run fails from then on, so waiting two days only loses time
      # (21 Dec 2026).
      local tokbad=0
      [[ "$tout" == *"TOKEN PROBLEM"* ]] && tokbad=1
      if [ $frc -eq 1 ] || [ $tokbad -eq 1 ]; then
        printf '%s\n%s\n' "$out" "$tout" | node scripts/collect-alert-task.js --stale
      elif [ $frc -eq 0 ]; then
        node scripts/collect-alert-task.js --fresh
      fi
      node scripts/check-access-tokens.js --warn-days 21 --fail-days 7 || rc=1
      node scripts/check-x-health.js || rc=1
      # Link in bio (22 Dec 2026): this week's new campaigns on every country
      # page, and the email launch list fresh. Its own Asana task for Chris
      # while something's wrong; it doesn't fail the watchdog (no extra DM).
      node scripts/check-bio.js --task || true
      return $rc ;;
    *)
      echo "unknown job: $JOB"; return 2 ;;
  esac
}

run_job
rc=$?
echo "== $(date '+%F %T') $JOB exit $rc"
echo "$(date '+%F %T') exit $rc" > "$LOGS/meta-$JOB.last"

# Failure alert. On GitHub a failed watchdog shows as a red run; here only
# check-freshness.js alerts for itself, so the watchdog alerts too (a stale-data
# failure can therefore alert twice).
#
# ALERT_WEBHOOK_URL was never set on GitHub either (found 2 Nov 2026), so the
# alert that actually reaches Christopher is a Slack DM through the
# parl-monitor runner's bot (tools/alert_failure.py, the same DM its own Mini
# jobs send), quoting the last 15 lines of this job's log. The webhook is
# still posted to when set.
if [ $rc -ne 0 ]; then
  what="collection FAILED"; [ "$JOB" = "watchdog" ] && what="watchdog found a problem"
  hook="$(env_value ALERT_WEBHOOK_URL)"
  if [ -n "$hook" ]; then
    curl -s -X POST -H 'Content-Type: application/json' \
      -d "{\"text\":\"Meta $JOB $what on the Mac Mini (exit $rc). Log: ~/runner/logs/meta-$JOB.log\"}" \
      "$hook" > /dev/null || true
  fi
  PM="$HOME/runner/parl-monitor"
  if [ -f "$PM/tools/alert_failure.py" ]; then
    tail15="$(awk '/^== .* '"$JOB"' start$/{buf=""} {buf=buf $0 "\n"} END{printf "%s", buf}' "$LOG" | tail -n 15)"
    text=":rotating_light: *Meta Reports: $JOB $what* on the Mac Mini (exit $rc).
\`\`\`
${tail15[-2500,-1]}
\`\`\`
Log: ~/runner/logs/meta-$JOB.log · re-run: zsh ~/runner/meta-reports/scripts/mini-collect.sh $JOB"
    # send() never raises: if Slack is down it prints the message instead.
    ( cd "$PM" && printf '%s' "$text" |
      python3 -c 'import sys; sys.path.insert(0, "tools"); import alert_failure; alert_failure.send(sys.stdin.read())' ) ||
      echo "alert DM failed"
  else
    echo "no alert sent: $PM/tools/alert_failure.py not found"
  fi
fi
exit $rc
