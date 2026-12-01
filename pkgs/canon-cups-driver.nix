{ lib, stdenv, fetchurl, dpkg, autoPatchelfHook, makeWrapper, cups, gtk3, jbigkit
, libxml2_13, libjpeg, libgcrypt, variant
}:

let
  release = {
    ufr2 = {
      version = "6.20";
      url = "https://gdlp01.c-wss.com/gds/8/0100007658/47/linux-UFRII-drv-v620-m17n-20.tar.gz";
      hash = "sha256-6QJaaABubEaERpJxfVGxghB8yIb2pCaQZ6+VoqjmYrk=";
    };
    ufr2lt = {
      version = "5.10";
      url = "https://gdlp01.c-wss.com/gds/0/0100005950/11/linux-UFRIILT-drv-v510-m17n.tar.gz";
      hash = "sha256-GZ/w3RLHXV9SHCfCXXKeJg0l+PyqmMGqeuEanZidaXY=";
    };
  }.${variant};
  arch = if stdenv.hostPlatform.isAarch64 then "arm64" else "amd64";
  debDir = if arch == "arm64" then "ARM64" else "x64";
in
stdenv.mkDerivation {
  pname = "canon-cups-${variant}";
  inherit (release) version;
  src = fetchurl { inherit (release) url hash; };
  nativeBuildInputs = [ dpkg autoPatchelfHook makeWrapper ];
  buildInputs = [ cups gtk3 jbigkit libxml2_13 stdenv.cc.cc.lib ];
  dontBuild = true;
  dontConfigure = true;
  dontStrip = true;

  installPhase = ''
    runHook preInstall
    deb=(${debDir}/Debian/cnrdrvcups-${variant}-uk_*_${arch}.deb)
    mkdir -p payload "$out"
    dpkg-deb --fsys-tarfile "''${deb[0]}" | tar -x --no-same-permissions --no-same-owner -C payload ./usr
    cp -a payload/usr/. "$out/"
    find "$out" -type f -perm /6000 -exec chmod a-s {} +
    # The rendering helpers use dlopen for Canon's model libraries and codecs.
    for helper in "$out"/bin/cnrsdrv* "$out"/bin/cnpdfdrv; do
      if [ -x "$helper" ]; then
        wrapProgram "$helper" --prefix LD_LIBRARY_PATH : "$out/lib:${lib.makeLibraryPath [ libjpeg libgcrypt ]}"
      fi
    done
    runHook postInstall
  '';

  meta = {
    description = "Canon ${variant} printer driver for CUPS";
    homepage = "https://global.canon/";
    license = lib.licenses.unfree;
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "x86_64-linux" "aarch64-linux" ];
  };
}
