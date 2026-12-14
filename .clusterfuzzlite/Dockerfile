# ClusterFuzzLite build image for the helios-ctl fuzz harnesses (tests/fuzz).
# Atheris and PyInstaller come with the base image; nothing else is installed.
# Pinned by digest; Dependabot (docker, /.clusterfuzzlite) keeps it current.
FROM gcr.io/oss-fuzz-base/base-builder-python@sha256:16f13dd66aec0bc6bfd80ede8a523f14d641c5e6dbb36f9ba4e7113d75122ab2
COPY . $SRC/helios
WORKDIR $SRC/helios
COPY .clusterfuzzlite/build.sh $SRC/
