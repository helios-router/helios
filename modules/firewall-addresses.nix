# Shared address schema for custom policy and manual forwarding. Never interpolate
# unchecked strings into nftables. Python also canonicalizes and collapses ranges.
{ lib, state }:
let
  objects = (state.firewall or {}).addresses or [];
  match = pattern: v: builtins.isString v && builtins.match pattern v != null;
  valid4 = address:
    let octets = lib.splitString "." address;
    in lib.length octets == 4 && builtins.all (x:
      match "0|[1-9][0-9]{0,2}" x && lib.toInt x <= 255) octets;
  valid6 = address:
    let halves = lib.splitString "::" address;
        groups = lib.concatMap (h: if h == "" then [] else lib.splitString ":" h) halves;
    in lib.length halves <= 2 && builtins.all (match "[0-9a-fA-F]{1,4}") groups
      && (if lib.length halves == 1 then lib.length groups == 8 else lib.length groups < 8);
  family = v: if lib.hasInfix ":" v then 6 else 4;
  validEntry = v: builtins.isString v && builtins.stringLength v <= 64 && (
    let parts = lib.splitString "/" v; address = lib.head parts; v6 = family address == 6;
    in (if v6 then valid6 address else valid4 address) &&
       (lib.length parts == 1 || (lib.length parts == 2 &&
         match "0|[1-9][0-9]{0,2}" (lib.last parts) &&
         lib.toInt (lib.last parts) <= (if v6 then 128 else 32))));
  validEntries = xs: builtins.isList xs && xs != [] && lib.length xs <= 512 && builtins.all validEntry xs;
  validObject = o: builtins.isAttrs o && match "[a-z][a-z0-9-]{0,63}" (o.id or null)
    && !(lib.elem o.id ["any" "custom"]) && match ".*[^[:space:]].*" (o.name or null)
    && builtins.stringLength o.name <= 400 && builtins.isString (o.description or "")
    && builtins.stringLength (o.description or "") <= 2000 && validEntries (o.entries or null);
  byId = lib.listToAttrs (map (o: lib.nameValuePair o.id o.entries) objects);
  validSelector = s: builtins.isAttrs s && builtins.isList (s.ids or null) &&
    (if (s.type or null) == "address" then s.ids == [] && validEntries (s.entries or null)
     else (s.type or null) == "addressObject" && lib.length s.ids == 1
       && builtins.isString (lib.head s.ids) && builtins.hasAttr (lib.head s.ids) byId);
  entries = s: if s.type == "address" then s.entries else byId.${lib.head s.ids};
  ofFamily = version: xs: builtins.filter (v: family v == version) xs;
  nftSet = xs: "{ ${lib.concatStringsSep ", " xs} }";
in
assert lib.assertMsg (builtins.isList objects && lib.length objects <= 64 && builtins.all validObject objects
  && lib.length (builtins.attrNames byId) == lib.length objects) "state.json firewall: invalid address object";
{ inherit validSelector entries ofFamily nftSet; }
