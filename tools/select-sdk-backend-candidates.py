"""
Picks up to 500 sdk-index entries that tools/generate-sdk-backend.py can turn
into a real VeraSdkBackend.ets adapter without a human reading each one's
actual signature -- the same reasoning as everything upstream of this: only
a namespace-level function is callable as `import X from '...'; X.name(...)`
without first constructing an instance (a `class` or `interface` member
needs one, and how -- a context? a factory call? -- isn't something a script
can read off the declaration generically), and only a small, simple set of
parameter and return types can be marshalled to and from sdk.call's plain
name/value strings without knowing what the type actually means (an enum's
member names, an object's shape).

Counted directly against tools/sdk-index.json on this checkout: strictly
zero-argument, primitive-returning namespace functions number only 165 --
not enough for 500. Broadened to up to 2 simple-typed parameters and a
primitive or void return (sync or wrapped in Promise<...>), the pool is
1,036, spread across every kit. This script selects from that pool, capping
per kit so a couple of large kits (ConnectivityKit, TelephonyKit) don't
crowd out everything else, and ranking by how likely a person is to
recognise the capability from its own description -- a soft signal, not a
guarantee, which is exactly why the output is a document to review rather
than something applied silently.

Usage:
    python3 tools/select-sdk-backend-candidates.py \
        --index entry/src/main/resources/rawfile/sdk-index.json \
        --out-json /tmp/sdk-backend-selected.json \
        --limit 500
"""

import argparse
import json
import re
import sys
from collections import Counter, defaultdict

SIMPLE_PARAM_TYPES = {'string', 'number', 'int', 'long', 'double', 'boolean', 'bigint'}
PRIMITIVE_RETURNS = {'string', 'number', 'int', 'long', 'double', 'boolean', 'bigint', 'void'}
MAX_PARAMS = 2
PER_KIT_CAP = 55

# Soft ranking only: a description that mentions one of these reads as
# something a person would recognise, not an internal implementation detail.
RECOGNIZABLE_WORDS = [
    'battery', 'bluetooth', 'wifi', 'wi-fi', 'network', 'screen', 'display',
    'brightness', 'volume', 'storage', 'notification', 'location', 'gps',
    'sensor', 'camera', 'audio', 'microphone', 'orientation', 'lock',
    'unlock', 'support', 'enabled', 'disabled', 'status', 'state', 'airplane',
    'nfc', 'vibrat', 'flashlight', 'torch', 'charge', 'charging', 'signal',
    'roaming', 'call', 'sms', 'message', 'contact', 'calendar', 'alarm',
    'clock', 'timer', 'app', 'device', 'memory', 'cpu', 'temperature',
]


def split_params(params_text):
    """['name: type', 'name2?: type2'] from the raw joined param text, aware
    of nested <>/()/[] so a generic type's own commas don't split early."""
    if params_text.strip() == '':
        return []
    parts = []
    depth = 0
    cur = ''
    for ch in params_text:
        if ch == ',' and depth == 0:
            parts.append(cur)
            cur = ''
            continue
        if ch in '<([{':
            depth += 1
        if ch in '>)]}':
            depth -= 1
        cur += ch
    if cur.strip():
        parts.append(cur)
    return [p.strip() for p in parts]


def param_info(params_text):
    """(ok, [(name, type, optional), ...]) -- ok is False the moment one
    parameter isn't a simple type this script knows how to coerce."""
    parts = split_params(params_text)
    if len(parts) > MAX_PARAMS:
        return False, []
    if 'callback' in params_text.lower():
        return False, []
    out = []
    for p in parts:
        if ':' not in p:
            return False, []
        name, _, rest = p.partition(':')
        name = name.strip()
        optional = name.endswith('?')
        name = name.rstrip('?').strip()
        t = rest.split('=')[0].strip().rstrip('?').strip()
        if t not in SIMPLE_PARAM_TYPES:
            return False, []
        out.append((name, t, optional))
    return True, out


def return_info(return_type):
    """(ok, base_type, is_promise)."""
    rt = return_type.strip()
    if rt.startswith('Promise<') and rt.endswith('>'):
        inner = rt[len('Promise<'):-1].strip()
        return inner in PRIMITIVE_RETURNS, inner, True
    return rt in PRIMITIVE_RETURNS, rt, False


GRANTED_PERMISSIONS = (
    'ohos.permission.INTERNET',
    'ohos.permission.EXECUTE_INSIGHT_INTENT',
    'ohos.permission.START_INVISIBLE_ABILITY',
    'ohos.permission.ABILITY_BACKGROUND_COMMUNICATION',
    'ohos.permission.GET_BUNDLE_INFO_PRIVILEGED',
    'ohos.permission.STORAGE_MANAGER',
    # Added to reach 500 candidates: without these, only ~443 targets pass
    # every other filter, and none of them are WiFi, telephony or
    # notifications -- exactly the capabilities a person would recognise.
    # ACCESS_BLUETOOTH was tried too and dropped: unlike the rest, it's a
    # user_grant permission (confirmed against hvigor's own
    # userGrantPermissions.json, and the real build failure --
    # "reason and usedScene attributes are mandatory for user_grant
    # permissions" -- said so directly), so it needs a runtime request and
    # string-resource reason like READ_CALENDAR/WRITE_CALENDAR already do,
    # which is a real feature to add, not something a bulk selection script
    # should grant itself. The other six below really are system_grant.
    'ohos.permission.GET_WIFI_INFO',
    'ohos.permission.SET_WIFI_INFO',
    'ohos.permission.GET_TELEPHONY_STATE',
    'ohos.permission.SET_TELEPHONY_STATE',
    'ohos.permission.NOTIFICATION_CONTROLLER',
    'ohos.permission.GET_NETWORK_INFO',
)


GRANTED_PERMISSION_SET = frozenset(GRANTED_PERMISSIONS)

# These targets are intentionally absent from VeraSdkBackend.ets: the timer
# ids only come from createTimer with a callback no generated program can pass;
# rows here made find_sdk_function offer a timer that does nothing.
EXCLUDED_TARGETS = frozenset((
    'BasicServicesKit.systemTimer.destroyTimer',
    'BasicServicesKit.systemTimer.startTimer',
    'BasicServicesKit.systemTimer.stopTimer',
    # Nested under @ohos.request's `request.agent`, not the kit's top-level
    # export; a generated `agent.remove(...)` cannot be imported that way.
    'BasicServicesKit.agent.deleteGroup',
    'BasicServicesKit.agent.remove',
))

# The search index deliberately keeps one overload per name. These adapters
# were shipped with a different signature; preserve their sdk.call argument
# keys and return shape. The generator verifies each against the installed SDK.
COMPATIBLE_SIGNATURES = {
    'ArkTS.taskpool.cancel': ('taskId: number', 'void'),
    'BasicServicesKit.emitter.emit': ('eventId: string', 'void'),
    'DrmKit.drm.isMediaKeySystemSupported': ('name: string', 'boolean'),
    'NotificationKit.notificationManager.isNotificationEnabled': ('', 'Promise<boolean>'),
}

PERMISSION_TOKEN_RE = re.compile(r'ohos\.permission\.[A-Za-z0-9_.]+|\band\b|\bor\b|\(|\)')


def permission_expression(permission_text, granted=GRANTED_PERMISSION_SET):
    """Parse the index's permission prose as a boolean expression.

    The declarations use `and`, `or`, parentheses and trailing `[since ...]`
    notes. A truncated expression (the index sometimes cuts it mid-clause)
    is rejected: an adapter must not be selected on an incomplete permission
    requirement."""
    text = re.sub(r'\[[^\]]*\]', ' ', permission_text)
    tokens = []
    pos = 0
    for match in PERMISSION_TOKEN_RE.finditer(text):
        between = text[pos:match.start()]
        if between.strip():
            raise ValueError('unexpected permission text: ' + between)
        tokens.append(match.group())
        pos = match.end()
    if text[pos:].strip():
        raise ValueError('unexpected permission text: ' + text[pos:])
    if not tokens:
        raise ValueError('empty permission expression')
    i = 0

    def expression():
        nonlocal i
        value = conjunction()
        while i < len(tokens) and tokens[i] == 'or':
            i += 1
            right = conjunction()
            value = value or right
        return value

    def conjunction():
        nonlocal i
        value = factor()
        while i < len(tokens) and tokens[i] == 'and':
            i += 1
            right = factor()
            value = value and right
        return value

    def factor():
        nonlocal i
        if i >= len(tokens):
            raise ValueError('incomplete permission expression')
        token = tokens[i]
        if token == '(':
            i += 1
            value = expression()
            if i >= len(tokens) or tokens[i] != ')':
                raise ValueError('unclosed permission parenthesis')
            i += 1
            return value
        if token in ('and', 'or', ')'):
            raise ValueError('incomplete permission expression')
        i += 1
        return token in granted

    result = expression()
    if i != len(tokens):
        raise ValueError('unexpected permission token: ' + tokens[i])
    return result


def already_granted_permission(permission_text):
    """Empty, or an expression true for the permissions this app's manifest
    and signing profile carry. The expression is parsed, not substring
    matched: `X and Y` requires both X and Y."""
    text = permission_text.strip()
    if text == '':
        return True
    try:
        return permission_expression(text)
    except ValueError:
        return False


def recognizability_score(entry):
    text = (entry['name'] + ' ' + entry['description']).lower()
    return sum(1 for w in RECOGNIZABLE_WORDS if w in text)


def select_entries(data, limit=500, excluded=()):
    excluded = set(excluded) | set(EXCLUDED_TARGETS)
    candidates = []
    for e in data:
        if e.get('scopeKind') != 'namespace':
            continue
        target = e['kit'] + '.' + e['module'] + '.' + e['name']
        if target in excluded:
            continue
        signature = COMPATIBLE_SIGNATURES.get(target)
        if signature is None:
            if e['deprecated'] or not already_granted_permission(e.get('permission', '')):
                continue
            signature = (e['params'], e['returnType'])
        # Index permissions and deprecation belong to the indexed overload,
        # not to a compatibility signature. The generator checks the latter.
        ok_params, params = param_info(signature[0])
        if not ok_params:
            continue
        ok_return, base_return, is_promise = return_info(signature[1])
        if not ok_return:
            continue
        candidates.append({
            'target': target,
            'kit': e['kit'],
            'module': e['module'],
            'name': e['name'],
            'file': e['file'],
            'params': [[name, ptype, optional] for name, ptype, optional in params],
            'returnType': base_return,
            'isPromise': is_promise,
            'description': e['description'],
            'score': recognizability_score(e),
        })

    print(f'{len(candidates)} candidates after filtering (namespace-level, '
          f'<= {MAX_PARAMS} simple params, primitive/void return, no new permission, '
          f'not deprecated)', file=sys.stderr)

    # An overloaded function (same kit.module.name, different signatures)
    # produces one candidate per overload here, but the generator's ADAPTERS
    # map has room for exactly one entry per target string -- a duplicate key
    # would just silently lose one overload when the map literal is built.
    # Keep the simplest overload (fewest parameters; ties broken by which one
    # was scanned first, so re-running is stable).
    by_target = {}
    for c in candidates:
        prev = by_target.get(c['target'])
        if prev is None or len(c['params']) < len(prev['params']):
            by_target[c['target']] = c
    if len(by_target) != len(candidates):
        print(f'{len(candidates) - len(by_target)} overload duplicates '
              f'collapsed to their simplest signature', file=sys.stderr)
    candidates = list(by_target.values())

    # Reserve room for previously shipped signatures before applying the caps.
    # Rank the rest by recognisability, breaking ties by target.
    candidates.sort(key=lambda c: (c['target'] not in COMPATIBLE_SIGNATURES, -c['score'], c['target']))

    per_kit = Counter()
    selected = []
    for c in candidates:
        if len(selected) >= limit:
            break
        if per_kit[c['kit']] >= PER_KIT_CAP:
            continue
        per_kit[c['kit']] += 1
        selected.append(c)
    return selected


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--index', default='entry/src/main/resources/rawfile/sdk-index.json')
    ap.add_argument('--out-json', default='tools/sdk-backend-selected.json')
    ap.add_argument('--out-doc', default=None, help='optional Markdown summary path')
    ap.add_argument('--limit', type=int, default=500)
    ap.add_argument('--exclude', default='',
                     help='comma-separated kit.module.name targets to always skip '
                          '(fed back in by generate/build iteration when one fails to compile)')
    args = ap.parse_args()

    excluded = set(t.strip() for t in args.exclude.split(',') if t.strip())
    data = json.load(open(args.index, encoding='utf-8'))
    selected = select_entries(data, args.limit, excluded)

    with open(args.out_json, 'w', encoding='utf-8') as f:
        json.dump(selected, f, indent=1)

    by_kit = defaultdict(list)
    for c in selected:
        by_kit[c['kit']].append(c)

    lines = [
        f'# {len(selected)} real sdk.call targets',
        '',
        f'Selected by `tools/select-sdk-backend-candidates.py` from '
        f'{len(selected)} selected that a generator can safely turn into a '
        f'real backend call: a namespace-level function (not a class/interface '
        f'method needing an instance), at most {MAX_PARAMS} simple-typed '
        f'parameters, a primitive or void return. Implemented by '
        f'`tools/generate-sdk-backend.py` into `VeraSdkBackend.ets`.',
        '',
        f'**{len(selected)} selected**, across {len(by_kit)} kits.',
        '',
    ]
    for kit in sorted(by_kit, key=lambda k: -len(by_kit[k])):
        entries = by_kit[kit]
        lines.append(f'## {kit} ({len(entries)})')
        lines.append('')
        for c in sorted(entries, key=lambda c: c['name']):
            param_str = ', '.join(f'{n}: {t}' + ('?' if opt else '')
                                   for n, t, opt in c['params'])
            ret = ('Promise<' + c['returnType'] + '>') if c['isPromise'] else c['returnType']
            desc = c['description'] or '(no description)'
            lines.append(f'- `{c["target"]}({param_str}): {ret}` -- {desc}')
        lines.append('')

    if args.out_doc is not None:
        with open(args.out_doc, 'w', encoding='utf-8') as f:
            f.write('\n'.join(lines))

    print(f'selected {len(selected)} across {len(by_kit)} kits', file=sys.stderr)
    print(f'wrote {args.out_json}' + (f' and {args.out_doc}' if args.out_doc else ''), file=sys.stderr)


if __name__ == '__main__':
    main()
