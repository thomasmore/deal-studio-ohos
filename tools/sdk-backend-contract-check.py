#!/usr/bin/env python3
"""Check the generated SDK adapter layer against the installed OHOS SDK.

Runs in the OHOS build job, where both the SDK declarations and the SDK's
PermissionDefinitions.json are available. It does not build or install a HAP:

  1. selects adapters from the tracked sdk-index.json using the selector's
     permission-expression rules (no checked-in selected JSON);
  2. checks permission declarations against module.json5 and the SDK's
     PermissionDefinitions.json;
  3. regenerates VeraSdkBackend.ets with --sdk-dir and --check, validating
     the matched declarations' @syscap and @permission requirements against
     the installed SDK and checking that the generated source is up to date.

Usage:
    python3 tools/sdk-backend-contract-check.py \\
        --sdk-dir /opt/ohos-sdk/26.0.0/ets/api
"""
import argparse
import json
import runpy
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / 'tools'
DEFAULT_INDEX = ROOT / 'entry/src/main/resources/rawfile/sdk-index.json'
DEFAULT_BACKEND = ROOT / 'entry/src/main/ets/vera/VeraSdkBackend.ets'
DEFAULT_MODULE = ROOT / 'entry/src/main/module.json5'


def permission_definitions_path(sdk_dir):
    sdk = Path(sdk_dir).resolve()
    candidates = (
        sdk.parent.parent / 'toolchains/lib/PermissionDefinitions.json',
        sdk.parent / 'toolchains/lib/PermissionDefinitions.json',
        sdk.parent.parent / 'toolchains' / 'lib' / 'PermissionDefinitions.json',
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise SystemExit(f'PermissionDefinitions.json not found near --sdk-dir {sdk}')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--sdk-dir', required=True, type=Path,
                        help='installed SDK ets/api declarations directory')
    parser.add_argument('--index', default=DEFAULT_INDEX, type=Path)
    parser.add_argument('--backend', default=DEFAULT_BACKEND, type=Path)
    parser.add_argument('--module', default=DEFAULT_MODULE, type=Path)
    parser.add_argument('--permission-definitions', type=Path)
    parser.add_argument('--limit', type=int, default=500)
    args = parser.parse_args()

    index = json.loads(args.index.read_text(encoding='utf-8'))
    selector = runpy.run_path(str(TOOLS / 'select-sdk-backend-candidates.py'))
    selected = selector['select_entries'](index, args.limit)

    generator = runpy.run_path(str(TOOLS / 'generate-sdk-backend.py'))
    permissions = generator['manifest_permissions'](args.module)
    definitions_path = args.permission_definitions or permission_definitions_path(args.sdk_dir)
    definitions = {row['name']: row for row in json.loads(definitions_path.read_text(encoding='utf-8'))['definePermissions']}

    for permission in selector['GRANTED_PERMISSIONS']:
        if permission not in permissions:
            raise SystemExit(f'{args.module}: {permission} is used by the selector but not requested')
        if permission not in definitions:
            raise SystemExit(f'{definitions_path}: unknown permission {permission}')
        if definitions[permission].get('grantMode') != 'system_grant':
            raise SystemExit(f'{permission} is {definitions[permission].get("grantMode")}, not system_grant')
    for permission in sorted(permissions):
        if permission not in definitions:
            raise SystemExit(f'{args.module}: unknown permission {permission}')

    with tempfile.TemporaryDirectory(prefix='vera-sdk-backend-') as temporary:
        temp = Path(temporary)
        selected_path = temp / 'sdk-backend-selected.json'
        selected_path.write_text(json.dumps(selected, indent=1), encoding='utf-8')
        backend_path = temp / 'VeraSdkBackend.ets'
        shutil.copyfile(args.backend, backend_path)
        result = subprocess.run(
            [sys.executable, str(TOOLS / 'generate-sdk-backend.py'),
             '--sdk-dir', str(Path(args.sdk_dir).resolve()),
             '--selected', str(selected_path),
             '--module', str(args.module.resolve()),
             '--out', str(backend_path),
             '--check'],
            cwd=ROOT, text=True, capture_output=True)
        if result.stdout.strip():
            print(result.stdout.strip())
        if result.stderr.strip():
            print(result.stderr.strip(), file=sys.stderr)
        if result.returncode != 0:
            raise SystemExit(result.returncode)

    print(f'sdk-backend-contract-check: {len(selected)} selected targets, '
          f'{len(permissions)} manifest permissions, {definitions_path.name} verified')


if __name__ == '__main__':
    main()
