#!/usr/bin/env bash
# Sign the HAP with a system provision profile.
#
# Why this exists instead of arkui-sign: that command takes only a target, a
# mode and a UDID, and reads its profile template from the kit's own
# hapsigner/dist. There is no flag for a different profile, and editing the
# kit's copy would change every project signed on this machine. So this calls
# hap-sign-tool.jar directly with the profile in this repo -- the same two steps
# and the same arguments the kit uses (see arkts_agent_kit/tools/hapsigner.py:
# sign_profile, sign_app), pointed at signing/UnsgnedReleasedProfileTemplate.json.
#
# That profile differs from the kit's release template in exactly three fields:
#   "apl": "system_basic"          -- the level the intent permissions live at
#   "app-feature": "hos_system_app"-- without it every system API answers 202
#   "acls": { "allowed-acls": ... }-- the permissions granted across levels
#
# What to expect on install. The permissions in module.json5 are granted by this
# profile or not at all, and the device decides at install time, not at run
# time:
#   "install bundle successfully"                        -> profile accepted
#   "install failed due to grant request permissions..."  -> profile refused
# So the install output is the answer; there is no need to run anything to find
# out.
set -euo pipefail

SCRIPT_DIR=$(cd -- "$(dirname -- "$0")" && pwd)
. "$SCRIPT_DIR/tool-paths.sh"
HAPSIGNER=$(vera_hapsigner)
DIST="$HAPSIGNER/dist"
HAP_OUT_DIR="${HAP_OUT_DIR:-/tmp/vera-probe-dyn-hap}"
UNSIGNED="$HAP_OUT_DIR/vera-probe-dyn-unsigned.hap"
SIGNED="$HAP_OUT_DIR/vera-probe-dyn-system-signed.hap"
PROFILE_IN="$SCRIPT_DIR/signing/UnsgnedReleasedProfileTemplate.json"
PROFILE_OUT="$HAP_OUT_DIR/vera-probe-dyn-system.p7b"
APP_CERT="$SCRIPT_DIR/signing/OpenHarmonyApplication.pem"

for f in "$DIST/hap-sign-tool.jar" "$DIST/OpenHarmony.p12" \
         "$DIST/OpenHarmonyProfileRelease.pem" "$APP_CERT" \
         "$PROFILE_IN" "$UNSIGNED"; do
  [[ -f "$f" ]] || { echo "ERROR: missing $f" >&2; exit 1; }
done

echo "=== Sign profile ==="
java -jar "$DIST/hap-sign-tool.jar" sign-profile \
  -mode localSign \
  -keyAlias "OpenHarmony Application Profile Release" \
  -keyPwd 123456 \
  -inFile "$PROFILE_IN" \
  -outFile "$PROFILE_OUT" \
  -keystoreFile "$DIST/OpenHarmony.p12" \
  -keystorePwd 123456 \
  -signAlg SHA256withECDSA \
  -profileCertFile "$DIST/OpenHarmonyProfileRelease.pem"

echo
echo "=== Sign app ==="
rm -f "$SIGNED"
java -jar "$DIST/hap-sign-tool.jar" sign-app \
  -mode localSign \
  -keyAlias "OpenHarmony Application Release" \
  -signAlg SHA256withECDSA \
  -appCertFile "$APP_CERT" \
  -profileFile "$PROFILE_OUT" \
  -inFile "$UNSIGNED" \
  -keystoreFile "$DIST/OpenHarmony.p12" \
  -outFile "$SIGNED" \
  -keyPwd 123456 \
  -keystorePwd 123456

echo
echo "=== Done ==="
ls -lh "$SIGNED"
echo "install with: hdc install $SIGNED"
