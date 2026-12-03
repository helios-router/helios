# Log AI mutes (pkgs/logwatch-mutes.json + state.json "logwatch"): the checks helios-ctl
# makes (lw_regex_problem, lw_mute_problem, LW_WARMUP_RANGES), done again when the router
# is rebuilt, for a hand-edited state.json. Keep the two in step: tests/fixtures/
# logwatch-mute-cases.json holds the cases both are tested against (flake check
# logwatch-mutes, and tests/test_helios_ctl.py).
#
# Mute regexes are a portable subset that Python, gawk and Nix (POSIX ERE) read the same
# way: printable ASCII; a backslash only before one of \^.[$()|*+?{; no { } repeats, no (?
# groups; inside [...] no backslash or [ and no backwards range; no empty group or
# alternative; * + ? only after something to repeat; a literal ] only as []].
{ lib }:
let
  catalog = lib.importJSON ./logwatch-mutes.json;
  lim = { userMutes = 100; id = 48; unit = 120; message = 200; reason = 160; } // (catalog.limits or { });
  escapable = lib.stringToCharacters "\\^.[$()|*+?{";   # ERE's own special characters
  # Order of the printable ASCII characters (for [a-z] ranges); only used after the
  # printable check
  printable = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";
  ord = builtins.listToAttrs (lib.imap0 (i: c: { name = c; value = i; }) (lib.stringToCharacters printable));

  regexProblem = what: longest: rx:
    let
      n = builtins.stringLength rx;
      ch = i: builtins.substring i 1 rx;
      err = msg: "${what}: ${msg}";
      # From just after a "[": where the expression ends, or what's wrong with it
      bracket = i:
        let
          first = if ch i == "^" then i + 1 else i;
          loop = j:
            if j >= n then { err = err "a [ is never closed"; }
            else if ch j == "]" && j != first then { next = j + 1; }
            else if ch j == "\\" || ch j == "[" then { err = err "no backslash or [ inside [...]"; }
            else if j > first && ch j == "-" && j + 1 < n && ch (j + 1) != "]" && ord.${ch (j - 1)} > ord.${ch (j + 1)}
            then { err = err "the range ${ch (j - 1)}-${ch (j + 1)} is backwards"; }
            else loop (j + 1);
        in loop first;
      go = i: depth: prev:
        if i >= n then
          (if depth > 0 then err "a ( is never closed" else if prev == "alt" then err "an empty alternative" else null)
        else
          let c = ch i; in
          if c == "\\" then
            (if i + 1 >= n || !(lib.elem (ch (i + 1)) escapable)
             then err "a backslash may only come before one of \\^.[$()|*+?{ (use # for digits)"
             else go (i + 2) depth "atom")
          else if c == "[" then (let b = bracket (i + 1); in if b ? err then b.err else go b.next depth "atom")
          else if c == "{" || c == "}" then err "no { } repeats (repeat with * + ?)"
          else if c == "]" then err "write []] for a literal ]"
          else if c == "(" then (if ch (i + 1) == "?" then err "no (? groups" else go (i + 1) (depth + 1) "open")
          else if c == ")" then
            (if depth == 0 then err "a ) without its ("
             else if prev == "open" || prev == "alt" then err "an empty group or alternative"
             else go (i + 1) (depth - 1) "atom")
          else if c == "|" then
            (if lib.elem prev [ "start" "open" "alt" ] then err "an empty alternative" else go (i + 1) depth "alt")
          else if lib.elem c [ "*" "+" "?" ] then
            (if prev != "atom" then err "${c} must follow something to repeat" else go (i + 1) depth "quant")
          else if c == "^" || c == "$" then go (i + 1) depth "anchor"
          else go (i + 1) depth "atom";
    in
    if !builtins.isString rx || n < 1 || n > longest then "${what} must be 1 to ${toString longest} characters"
    else if builtins.match "[ -~]+" rx == null then "${what} must be plain printable ASCII"
    else go 0 0 "start";

  # unit and message already normalised (numbers are #). The unit must match in full;
  # the message anywhere.
  matches = m: unit: message:
    ((m.unit or null) == null || builtins.match "(${m.unit})" unit != null)
    && builtins.match ".*(${m.message}).*" message != null;

  fields = [ "id" "unit" "message" "action" "reason" "added" ];
  muteProblem = m:
    let
      id = m.id or null;
      unit = m.unit or null;
      reason = m.reason or null;
      added = m.added or null;
      probes = catalog.probes or { };
      msgs = probes.messages or [ ];
      extra = lib.subtractLists fields (builtins.attrNames m);
      firstOf = lib.findFirst (x: x != null) null;
    in
    if !builtins.isAttrs m then "a mute must be an object"
    else if extra != [ ] then "unknown mute field '${builtins.head extra}'"
    else if !builtins.isString id || builtins.stringLength id > lim.id || builtins.match "[a-z0-9][a-z0-9-]*" id == null
    then "id must be lower-case letters, digits and -, at most ${toString lim.id} characters"
    else if !(lib.elem (m.action or "ignore") [ "ignore" "aurora" ]) then "${id}: action must be ignore or aurora"
    else if unit != null && regexProblem "${id}: unit" lim.unit unit != null then regexProblem "${id}: unit" lim.unit unit
    else if regexProblem "${id}: message" lim.message (m.message or null) != null then regexProblem "${id}: message" lim.message (m.message or null)
    else if reason != null && (!builtins.isString reason || builtins.stringLength reason > lim.reason || builtins.match "[^[:cntrl:]]*" reason == null)
    then "${id}: reason must be one line of at most ${toString lim.reason} characters"
    else if added != null && (!builtins.isInt added || added < 0) then "${id}: added must be a time in seconds"
    else firstOf (
      map (u: if msgs != [ ] && lib.all (pm: matches m u pm) msgs then "${id}: matches every line from ${u}; make it more specific" else null) (probes.units or [ ])
      ++ map (p: if matches m (builtins.elemAt p 0) (builtins.elemAt p 1) then "${id}: would hide a line that always alerts (${builtins.elemAt p 0})" else null) (probes.protected or [ ]));

  defaultIds = map (d: d.id) catalog.defaults;
  badDefaults = lib.filter (x: x != null) (map muteProblem catalog.defaults);

  warmupRanges = { windowMinutes = [ 30 10080 ]; count = [ 2 1000 ]; runs = [ 2 100 ]; growth = [ 2 100 ]; };
in
assert lib.assertMsg (badDefaults == [ ]) "pkgs/logwatch-mutes.json: ${lib.concatStringsSep "; " badDefaults}";
rec {
  inherit catalog regexProblem muteProblem matches warmupRanges;

  # state.json logwatch.mutes, checked: { valid = [ mute ]; problems = [ "text" ]; }
  # (an id may not repeat, nor reuse a default's)
  userMutes = lw:
    let
      raw = if builtins.isList (lw.mutes or null) then lw.mutes else [ ];
      step = acc: m:
        let
          p = muteProblem m;
          problem = if p != null then p else if lib.elem m.id acc.ids then "${m.id}: the id is already taken" else null;
        in
        if problem != null then acc // { problems = acc.problems ++ [ problem ]; }
        else acc // { valid = acc.valid ++ [ m ]; ids = acc.ids ++ [ m.id ]; };
    in
    builtins.removeAttrs (lib.foldl' step { valid = [ ]; problems = [ ]; ids = defaultIds; } raw) [ "ids" ];

  disabledDefaults = lw: lib.filter builtins.isString (if builtins.isList (lw.disabledMutes or null) then lw.disabledMutes else [ ]);

  # What logwatch applies, in order (first match wins): the user's, then the defaults still on
  effective = lw: (userMutes lw).valid ++ lib.filter (d: !(lib.elem d.id (disabledDefaults lw))) catalog.defaults;

  # One mute per line for logwatch.sh: id, action, unit (empty: any), message
  tsv = mutes: lib.concatMapStrings (m: "${m.id}\t${m.action or "ignore"}\t${if (m.unit or null) == null then "" else m.unit}\t${m.message}\n") mutes;

  # Problems with state.json logwatch.warmup (the merged settings)
  warmupProblems = w: if !builtins.isAttrs w then [ "warmup must be an object" ] else
    lib.optional (!builtins.isBool (w.enabled or true)) "warmup.enabled must be true or false"
    ++ lib.concatLists (lib.mapAttrsToList (k: r:
      lib.optional (!builtins.isInt (w.${k} or null) || w.${k} < builtins.elemAt r 0 || w.${k} > builtins.elemAt r 1)
        "warmup.${k} must be a whole number from ${toString (builtins.elemAt r 0)} to ${toString (builtins.elemAt r 1)}") warmupRanges)
    ++ lib.optional (builtins.attrNames (builtins.removeAttrs w ([ "enabled" ] ++ builtins.attrNames warmupRanges)) != [ ])
      "warmup takes enabled, ${lib.concatStringsSep ", " (builtins.attrNames warmupRanges)}";
}
