# ClusterFuzzLite build image for the helios-ctl fuzz harnesses (tests/fuzz).
# Atheris and PyInstaller come with the base image; nothing else is installed.
# Pinned by digest; Dependabot (docker, /.clusterfuzzlite) keeps it current.
FROM gcr.io/oss-fuzz-base/base-builder-python@sha256:3644bf12da09a918fcbb3aacfc55e137300169cac657a1e33be3008fa4787ccc
COPY . $SRC/helios
WORKDIR $SRC/helios
COPY .clusterfuzzlite/build.sh $SRC/
