# The scanner behind the weekly vulnerability scan: nixpkgs' vulnix, taught to see the
# patches of packages built with __structuredAttrs.
{ vulnix }:

vulnix.overrideAttrs (old: {
  patches = (old.patches or [ ]) ++ [ ./vulnix-structured-patches.patch ];
})
