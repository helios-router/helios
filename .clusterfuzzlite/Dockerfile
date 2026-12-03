# ClusterFuzzLite build image for the helios-ctl fuzz harnesses (tests/fuzz).
# Atheris and PyInstaller come with the base image; nothing else is installed.
# Pinned by digest; Dependabot (docker, /.clusterfuzzlite) keeps it current.
FROM gcr.io/oss-fuzz-base/base-builder-python@sha256:ddef36ee22c7f36b3e0782a4c336cd863d9f13a276c0c2dc57e42dc06e2e842b
COPY . $SRC/helios
WORKDIR $SRC/helios
COPY .clusterfuzzlite/build.sh $SRC/
