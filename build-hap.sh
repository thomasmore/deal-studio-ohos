#!/usr/bin/env bash
set -euo pipefail

UNSIGNED_ONLY=false
case "${1:-}" in
  --unsigned) UNSIGNED_ONLY=true; shift ;;
  "") ;;
  *) printf 'Usage: %s [--unsigned]\n' "$0" >&2; exit 1 ;;
esac
[[ $# -eq 0 ]] || { printf 'Usage: %s [--unsigned]\n' "$0" >&2; exit 1; }

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
. "$SCRIPT_DIR/tool-paths.sh"

if [[ -n "${VERA_COMMAND_LINE_TOOLS:-}" ]]; then
  TOOLS_DIR=$(cd -- "$VERA_COMMAND_LINE_TOOLS" 2>/dev/null && pwd) || {
    echo "ERROR: VERA_COMMAND_LINE_TOOLS is $VERA_COMMAND_LINE_TOOLS but that directory does not exist." >&2
    exit 1
  }
  HVIGOR="$TOOLS_DIR/hvigor/bin/hvigorw"
  OHPM="$TOOLS_DIR/ohpm/bin/ohpm"
  [[ -x "$HVIGOR" ]] || { echo "ERROR: $HVIGOR is not executable." >&2; exit 1; }
  [[ -x "$OHPM" ]] || { echo "ERROR: $OHPM is not executable." >&2; exit 1; }
else
  HVIGOR=$(vera_kit_bin arkui-hvigor)
fi

if [[ "$UNSIGNED_ONLY" == false ]]; then
  HDC_PATH=$(vera_hdc_dir)
  export PATH="$HDC_PATH:$PATH"
fi
UDID=${UDID:-}
HAP_OUT_DIR="${HAP_OUT_DIR:-/tmp/vera-probe-dyn-hap}"
HAP_NAME="vera-probe-dyn-unsigned.hap"

if [[ -n "${VERA_COMMAND_LINE_TOOLS:-}" ]]; then
  export OHOS_BASE_SDK_HOME="${OHOS_BASE_SDK_HOME:-/opt/ohos-sdk}"
  DEPS_DIR="${VERA_DEPS_DIR:-/opt/vera-deps}"
  if [[ -d "$DEPS_DIR" ]]; then
    DEPS_DIR=$(cd -- "$DEPS_DIR" && pwd)
  fi
  for dependency in llama.cpp JoltPhysics; do
    DESTINATION="$SCRIPT_DIR/entry/src/main/cpp/$dependency"
    if [[ ! -e "$DESTINATION" ]]; then
      SOURCE="$DEPS_DIR/$dependency"
      if [[ ! -d "$SOURCE" ]]; then
        echo "ERROR: missing dependency checkout: $SOURCE" >&2
        exit 1
      fi
      cp -a "$SOURCE" "$DESTINATION"
    fi
  done

  echo "=== Build HAP (hvigorw) ==="
  (
    cd "$SCRIPT_DIR"
    "$OHPM" clean --keep-lockfile
    "$OHPM" install --all
    "$HVIGOR" -p product=default clean --no-daemon
    "$HVIGOR" --mode project -p product=default assembleApp \
      -p debuggable=false -p buildMode=release --no-daemon
  )
  echo "  Status: ok"
else
  echo "=== Build HAP (arkui-hvigor) ==="
  HVIGOR_EXIT=0
  HVIGOR_OUTPUT=$("$HVIGOR" --directory /tmp/ --json "$SCRIPT_DIR" 2>/dev/null) || HVIGOR_EXIT=$?
  STATUS=$(echo "$HVIGOR_OUTPUT" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('status','?'))" 2>/dev/null || echo "?")
  DIAGS=$(echo "$HVIGOR_OUTPUT" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('summary',{}).get('diagnostic_count',0))" 2>/dev/null || echo "?")

  echo "  Status: $STATUS"
  echo "  Diagnostics: $DIAGS"

  if [[ "$STATUS" != "ok" || "$HVIGOR_EXIT" -ne 0 ]]; then
    printf 'ERROR: hvigor failed (exit %s, status %s).\n' "$HVIGOR_EXIT" "$STATUS" >&2
    if [[ "$DIAGS" != "0" ]]; then
      echo "$HVIGOR_OUTPUT" | python3 -c "
import sys,json
d=json.load(sys.stdin)
for r in d.get('diagnostics',[]):
    print(f\"  {r.get('code','?')} L{r.get('line','?')}: {r.get('message','?')}\")
" 2>/dev/null
    fi
    exit 1
  fi
fi

echo
echo "=== Copy HAP ==="
HAP_SRC="$SCRIPT_DIR/entry/build/default/outputs/default/entry-default-unsigned.hap"
if [[ ! -f "$HAP_SRC" ]]; then
  echo "ERROR: HAP not found at $HAP_SRC" >&2
  exit 1
fi

mkdir -p "$HAP_OUT_DIR"
cp "$HAP_SRC" "$HAP_OUT_DIR/$HAP_NAME"
ls -lh "$HAP_OUT_DIR/$HAP_NAME"

if [[ "$UNSIGNED_ONLY" == true ]]; then
  printf 'HAP: %s/%s\n' "$HAP_OUT_DIR" "$HAP_NAME"
  exit 0
fi

echo
echo "=== Sign ==="
if [[ -z "$UDID" ]]; then
  UDID=$(hdc shell bm get --udid 2>/dev/null | tr -d '\r' | tail -1)
fi
if [[ -z "$UDID" ]]; then
  echo "No UDID and no device; leaving the HAP unsigned."
  echo "HAP: $HAP_OUT_DIR/$HAP_NAME"
  exit 0
fi
echo "  UDID: $UDID"
# arkui-sign writes its output to the CURRENT directory, not next to its
# input, so run it from the output directory or the HAP lands in your repo.
( cd "$HAP_OUT_DIR" && rm -f vera-probe-dyn-signed.hap \
  && "$(vera_kit_bin arkui-sign)" --mode debug --udid "$UDID" "$HAP_OUT_DIR/$HAP_NAME" )

echo
echo "=== Done ==="
echo "HAP: $HAP_OUT_DIR/vera-probe-dyn-signed.hap"
