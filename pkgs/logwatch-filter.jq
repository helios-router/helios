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
# Benign by name: AdGuard Home's dnsproxy tags a DNS client that hangs up on it
# ("reading msg ... err=... connection reset by peer", broken pipe, i/o timeout, EOF)
# as [error]. That's the client's doing, not the router's, so those lines are
# dropped for every AdGuard instance (adguardhome, adguardhome-<tier>). Upstream,
# config and filter errors don't match and still count.

def prio: (.PRIORITY // "6" | tonumber? // 6);
def msg: (.MESSAGE | tostring);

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

def client_hangup:
  (unit | test("^adguardhome(-[A-Za-z0-9_.-]+)?(\\.service)?$"))
  and (msg | test("\\bdnsproxy: (?:reading|writing) msg\\b.*\\berr=.*(?:connection reset by peer|broken pipe|i/o timeout|\\bEOF\\b)"));

def keep:
  (client_hangup | not) and (
  prio <= 2
  or ((msg | tag_level) as $t | $t == null or ($t | quiet | not) or (msg | reports_problem)));

select(keep) | (unit + ": " + msg)
