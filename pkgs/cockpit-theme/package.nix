{ cockpit, heliosIcon }:

cockpit.overrideAttrs (old: {
  patches = (old.patches or [ ]) ++ [ ./shell.patch ];
  postInstall = (old.postInstall or "") + ''
    shell="$out/share/cockpit/shell"
    install -m 0644 ${./shell.css} "$shell/helios-shell.css"
    install -m 0644 ${heliosIcon} "$shell/helios-icon.png"
    substituteInPlace "$shell/index.html" \
      --replace-fail '</head>' '<link rel="stylesheet" href="helios-shell.css" /></head>'
  '';
})
