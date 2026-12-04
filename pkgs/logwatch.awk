# logwatch.awk — the table work for logwatch.sh (gawk), chosen with -v mode=...
#
# mode=mute: ARGV[1] is the mutes file (id, action, unit, message; tab-separated, from
#   helios-ctl logwatch-mutes --tsv), then the lines ("unit: message"). Prints
#   "<action>\t<id>\t<line>" for each line: the first mute that matches, or keep and -.
#   Matching is on the line with numbers as # (like the patterns): the unit in full, the
#   message anywhere. helios-ctl and pkgs/logwatch-mutes.nix only let through regexes
#   that read the same here, in Python and in Nix.
#
# mode=track: ARGV[1] is seen.tsv, then this run's patterns ("tag\tcount\thash\tpattern",
#   tag W for watch lines, X for muted ones, M for the rest). Writes the updated table to
#   `out` and prints what to do with each pattern:
#     new       first time (M): ask the model
#     newx      first time (X): show the model, marked [muted]; never pushed or warmed up
#     watching  first time (W), warm-up on: Aurora, and remember it
#     flare     first time (W) with warm-up off, or already COUNT lines in this run
#     escalate  warming up and came back enough: Flare (also prints window lines and runs, summary)
#     warming   warming up, not enough yet
#     known     anything else seen in the last 7 days
#   vars: now, cutoff (drop rows first seen before it), win (seconds), cthr (lines),
#   rthr (runs), growth, warm (1 or 0), out.
#
# mode=verdict: ARGV[1] is seen.tsv. Sets severity (sev) and state for the hashes in
#   `set` ("hash:state hash:state ...") and their summary (ENVIRON["VERDICT_SUMMARY"]),
#   and writes the table to `out`.
#
# seen.tsv columns: first-seen hash severity state window-start window-lines window-runs
#   last-run-lines last-seen pattern summary. Rows from before the warm-up have only the
#   first two (and count as known).

BEGIN {
  FS = OFS = "\t"
  if (mode == "verdict") {
    n = split(set, pairs, " ")
    for (i = 1; i <= n; i++) { split(pairs[i], kv, ":"); upd[kv[1]] = kv[2] }
    vsum = ENVIRON["VERDICT_SUMMARY"]
  }
}

function norm(s) { gsub(/0x[0-9a-fA-F]+/, "#", s); gsub(/[0-9]+/, "#", s); return s }

function load() {
  if ($2 == "" || (mode == "track" && $1 + 0 < cutoff)) return
  h = $2
  if (!(h in first)) order[++rows] = h
  first[h] = $1; sev[h] = $3; st[h] = $4; ws[h] = $5; wc[h] = $6; wr[h] = $7; lc[h] = $8; last[h] = $9; pat[h] = $10; sum[h] = $11
}

mode == "mute" && FILENAME == ARGV[1] {
  if (NF >= 4 && $1 != "" && $4 != "") { n++; mid[n] = $1; mact[n] = $2; munit[n] = $3; mmsg[n] = $4 }
  next
}
mode == "mute" {
  line = $0; p = norm(line); i = index(p, ": ")
  if (i) { u = substr(p, 1, i - 1); m = substr(p, i + 2) } else { u = ""; m = p }
  act = "keep"; id = "-"
  for (k = 1; k <= n; k++)
    if ((munit[k] == "" || u ~ ("^(" munit[k] ")$")) && m ~ mmsg[k]) { act = mact[k]; id = mid[k]; break }
  print act, id, line
  next
}

(mode == "track" || mode == "verdict") && FILENAME == ARGV[1] {
  load()
  if (mode == "verdict" && ($2 in upd)) { sev[$2] = vsev; st[$2] = upd[$2]; sum[$2] = vsum }
  next
}

mode == "track" {
  tag = $1; c = $2 + 0; h = $3; p = $4
  if (h == "") next
  # Muted before and not any more: as good as new (triage it, warm it up)
  fresh = !(h in first) || (st[h] == "muted" && tag != "X")
  if (fresh) {
    if (!(h in first)) order[++rows] = h
    first[h] = now; ws[h] = now; wc[h] = c; wr[h] = 1; lc[h] = c; last[h] = now; pat[h] = p; sum[h] = ""
    if (tag == "X") {
      sev[h] = ""; st[h] = "muted"; print "newx", h, c, p
    } else if (tag == "W") {
      sev[h] = "watch"
      if (warm && c < cthr) { st[h] = "warm"; print "watching", h, c, p }
      else { st[h] = "flare"; print "flare", h, c, p }
    } else {
      sev[h] = ""; st[h] = "new"; print "new", h, c, p
    }
    next
  }
  last[h] = now; pat[h] = p
  if (tag == "X") {
    # Muted now: a warm-up in progress stops, and nothing escalates
    if (st[h] == "warm") st[h] = "muted"
    lc[h] = c
    print "known", h, c, p
  } else if (st[h] == "warm") {
    if (now - ws[h] > win) { ws[h] = now; wc[h] = c; wr[h] = 1 } else { wc[h] += c; wr[h]++ }
    grew = (lc[h] > 0 && c >= growth * lc[h] && c >= 3)
    lc[h] = c
    if (wc[h] >= cthr || wr[h] >= rthr || grew) { st[h] = "flare"; print "escalate", h, c, p, wc[h], wr[h], sum[h] }
    else print "warming", h, c, p
  } else {
    lc[h] = c
    print "known", h, c, p
  }
  next
}

END {
  if (mode == "track" || mode == "verdict") {
    printf "" > out
    for (i = 1; i <= rows; i++) {
      h = order[i]
      print first[h], h, sev[h], st[h], ws[h], wc[h], wr[h], lc[h], last[h], pat[h], sum[h] > out
    }
  }
}
