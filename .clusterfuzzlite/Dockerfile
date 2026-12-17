# ClusterFuzzLite build image for the helios-ctl fuzz harnesses (tests/fuzz).
# Atheris and PyInstaller come with the base image; nothing else is installed.
# Pinned by digest; Dependabot (docker, /.clusterfuzzlite) keeps it current.
FROM gcr.io/oss-fuzz-base/base-builder-python@sha256:0a8320abad554f96ef9101c8bb4d084c64ce65102309a873567ce19a4bc2675f
COPY . $SRC/helios
WORKDIR $SRC/helios
COPY .clusterfuzzlite/build.sh $SRC/
