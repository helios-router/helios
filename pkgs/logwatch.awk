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
# mode=day: ARGV[1] is today's table (days/<day>.tsv), ARGV[2] seen.tsv (for each pattern's
#   state and severity once this run is done), then this run's records: "P\thash\tcount\tpattern"
#   (tracked patterns), "S\thash\tcount\tpattern" (severe lines) and "R\tline" (the raw
#   lines, for the addresses in them). Writes the updated table to `out`. vars: hour (0-23)
#   and mod (minute of the day) of this run, maxrows. The daily summary (helios-ctl
#   logwatch-digest) reads it, so it never has to go through a day of journal.
#   days/<day>.tsv columns: hash count first last runs hist onsets addrs state sev pattern.
#   first, last and onsets are minutes of the day; hist is 24 counts, one per hour; onsets
#   are the runs where the pattern came back after a run without it (at most 48); addrs
#   are up to 5 IPv4 or MAC addresses seen in its lines. Row "_runs": the day's run count
#   and the last run's minute. Past maxrows, new patterns are added up in row "other".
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

function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }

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

mode == "day" && FILENAME == ARGV[1] {
  if ($1 == "_runs") { druns = $2 + 0; dprev = $4; next }
  if ($1 == "" || NF < 11) next
  h = $1; dorder[++drows] = h; dc[h] = $2 + 0; dfirst[h] = $3; dlast[h] = $4; druns_h[h] = $5 + 0
  dhist[h] = $6; dons[h] = $7; daddr[h] = $8; dst[h] = $9; dsev[h] = $10; dpat[h] = $11
  next
}
mode == "day" && FILENAME == ARGV[2] { if ($2 != "") { sst[$2] = $4; ssev[$2] = $3 }; next }
mode == "day" && ($1 == "P" || $1 == "S") {
  h = $2; c = $3 + 0; p = $4
  if (h == "" || (h in thisrun)) next
  thisrun[h] = 1; byp[p] = h
  if (!(h in dc)) {
    if (drows >= maxrows) { h = "other"; if (!("other" in dc)) { dorder[++drows] = "other"; dc[h] = 0; dfirst[h] = mod; druns_h[h] = 0; dhist[h] = ""; dons[h] = ""; daddr[h] = ""; dpat[h] = "(other patterns)" } }
    else { dorder[++drows] = h; dc[h] = 0; dfirst[h] = mod; druns_h[h] = 0; dhist[h] = ""; dons[h] = ""; daddr[h] = ""; dpat[h] = substr(p, 1, 300) }
  }
  if (h != "other" && (dlast[h] == "" || dlast[h] != dprev)) {
    n = split(dons[h], tmp, ",")
    if (n < 48) dons[h] = (dons[h] == "" ? mod : dons[h] "," mod)
  }
  dc[h] += c; druns_h[h]++; dlast[h] = mod
  n = split(dhist[h], hv, ",")
  out_h = ""
  for (i = 0; i < 24; i++) { v = (i + 1 <= n ? hv[i + 1] + 0 : 0); if (i == hour) v += c; out_h = out_h (i ? "," : "") v }
  dhist[h] = out_h
  if ($1 == "S") { dst[h] = "severe"; dsev[h] = "severe" }
  else if (h != "other") { dst[h] = (h in sst ? sst[h] : dst[h]); dsev[h] = (h in ssev ? ssev[h] : dsev[h]) }
  next
}
mode == "day" && $1 == "R" {
  line = substr($0, 3); p = trim(norm(line))
  if (!(p in byp)) next
  h = byp[p]; if (!(h in dc)) next
  while (match(line, /([0-9]{1,3}\.){3}[0-9]{1,3}|([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}/)) {
    a = tolower(substr(line, RSTART, RLENGTH)); line = substr(line, RSTART + RLENGTH)
    if (index("," daddr[h] ",", "," a ",")) continue
    if (split(daddr[h], tmp, ",") >= 5) break
    daddr[h] = (daddr[h] == "" ? a : daddr[h] "," a)
  }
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
    # Muted now: a warm-up in progress stops, nothing escalates, and the pattern counts
    # as muted from here on (also one first seen before its mute existed)
    st[h] = "muted"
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
  if (mode == "day") {
    printf "" > out
    print "_runs", druns + 1, "", mod, "", "", "", "", "", "", "" > out
    for (i = 1; i <= drows; i++) {
      h = dorder[i]
      print h, dc[h], dfirst[h], dlast[h], druns_h[h], dhist[h], dons[h], daddr[h], dst[h], dsev[h], dpat[h] > out
    }
  }
  if (mode == "track" || mode == "verdict") {
    printf "" > out
    for (i = 1; i <= rows; i++) {
      h = order[i]
      print first[h], h, sev[h], st[h], ws[h], wc[h], wr[h], lc[h], last[h], pat[h], sum[h] > out
    }
  }
}
