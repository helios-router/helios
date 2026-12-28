# logwatch-filter.jq — which journal entries logwatch.sh looks at. Input: `journalctl
# -p warning -o json`, one entry per line. Output: "unit: message" for the entries kept.
#
# The journal priority isn't always the real level. Podman's journald driver files
# every stderr line of a container at PRIORITY=3, so AdGuard Home's routine
# "[info] filtering: updated filter ..." lines arrive as errors. Where the message
# names its own level ("[info]", "level=debug", ...) and that level is info or lower,
# the message's level wins, unless the text still reports a problem ("failed",
# "error", ...) once negations such as "no errors" or "0 errors" are taken out.
# Priority 0-2 (emerg, alert, crit) always stays.
#
# Lines that are benign by name (AdGuard's DNS clients hanging up, avahi, ...) aren't
# picked out here: they're mutes, in pkgs/logwatch-mutes.json, where Photosphere can
# list them and the user can add their own.

def prio: (.PRIORITY // "6" | tonumber? // 6);
# A core dump's message carries the whole stack trace, a line per module and frame: one
# crash became 29 patterns. Only its first line counts (who crashed), plus the signal.
def core_dump: test("^Process [0-9]+ \\(.*\\) of user [0-9]+ .*dumped core");
def msg: . as $e | (.MESSAGE | tostring)
  | if core_dump then split("\n")[0] + (if $e.COREDUMP_SIGNAL_NAME then " (" + ($e.COREDUMP_SIGNAL_NAME | tostring) + ")" else "" end)
    else . end;

# The first level tag in the message, lower-cased, or null.
def tag_level:
  (first(capture("(?i)(?:\\[|\\blevel=\"?|\\blvl=)(?<l>trace|debug|info|notice|warn|warning|error|err|fatal|crit|critical|panic)(?:\\]|\\b)")) | .l | ascii_downcase) // null;

def quiet: . as $l | ["trace", "debug", "info", "notice"] | index($l) != null;

# "no errors", "0 errors", "without any failures", "errors=0", "failed: 0" ...
def negations:
  "(?i)\\b(?:no|zero|0|without(?: any)?)\\s+(?:errors?|failures?)\\b|\\b(?:errors?|failures?|failed)\\s*[=:]\\s*0\\b";

def reports_problem:
  gsub(negations; "") | test("(?i)\\b(?:errors?|err|fail(?:s|ed|ure|ures)?|fatal|panic|critical)\\b");

def unit: (._SYSTEMD_UNIT // .SYSLOG_IDENTIFIER // "kernel");

def keep:
  prio <= 2
  or ((msg | tag_level) as $t | $t == null or ($t | quiet | not) or (msg | reports_problem));

# A DNS-over-HTTPS GET carries the query itself, base64url (RFC 8484): AdGuard Home's
# upstream errors quote it, so one outage became a pattern per name looked up. Same
# line, same pattern: the query is replaced with "...".
def dns_query: gsub("(?<k>[?&]dns=)[A-Za-z0-9_-]+=*"; "\(.k)...");

# A Nix store path's hash changes with every update, and would make the same line a new
# pattern each time: the hash is replaced with "...".
def store_path: gsub("/nix/store/[0-9a-z]{32}-"; "/nix/store/...-");

select(keep) | (unit + ": " + (msg | dns_query | store_path))
