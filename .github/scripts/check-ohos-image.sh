#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 1 ]]; then
  printf 'Usage: %s <image-ref>\n' "$0" >&2
  exit 2
fi
IMAGE=$1

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
DOCKERFILE="$SCRIPT_DIR/../Dockerfile"

sdk_build=$(sed -n 's/^ARG SDK_BUILD=//p' "$DOCKERFILE")
sdk_version=$(docker run --rm --entrypoint python3 "$IMAGE" -c \
  'import glob, json; print(json.load(open(sorted(glob.glob("/opt/ohos-sdk/*/ets/oh-uni-package.json"))[0]))["version"])')
version_tag="${sdk_version}-${sdk_build}"

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  {
    printf 'sdk_version=%s\n' "$sdk_version"
    printf 'sdk_build=%s\n' "$sdk_build"
    printf 'version_tag=%s\n' "$version_tag"
  } >> "$GITHUB_OUTPUT"
fi
printf 'OHOS image SDK version %s, build %s (tag %s)\n' \
  "$sdk_version" "$sdk_build" "$version_tag"
