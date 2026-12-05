#!/usr/bin/env python3
"""Checks the iPhone app's pt-BR translation (docs/I18N.md).

Every string the app and its share extension show, whether a SwiftUI
literal such as Text("Allow") or a t("…") call, needs a pt-BR entry in
App/Localizable.xcstrings with the same {placeholders}, and the catalog may
not keep unused entries. A SwiftUI literal with \\(…) inside is refused:
it becomes a %@ key nobody can find, so build it with
t("… {name}", ["name": …]) instead.

Run from ios/: python3 scripts/check-i18n.py
"""
import json, pathlib, re, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
APP = ROOT / 'App'
# The share extension uses the app's catalog.
SOURCES = [APP, ROOT / 'Share']
CATALOG = APP / 'Localizable.xcstrings'
STR = r'"((?:\\.|[^"\\])*)"'
# t("…"), and the SwiftUI views and modifiers that look a literal up by themselves.
CALLS = [r'(?<![\w.])t\(', r'\bText\(', r'\bButton\(', r'\bToggle\(', r'\bSection\(', r'\bTextField\(',
         r'\bLabel\(', r'\.navigationTitle\(', r'\.accessibilityLabel\(', r'\.accessibilityHint\(',
         r'\.confirmationDialog\(', r'\.alert\(', r'accessibilityAction\(named:\s*']
PATTERN = re.compile('(?:' + '|'.join(CALLS) + r')\s*' + STR)

def unescape(s: str) -> str:
    return s.replace('\\"', '"').replace('\\\\', '\\')

def holes(s: str) -> list[str]:
    return sorted(re.findall(r'\{(\w+)\}', s))

problems: list[str] = []
used: dict[str, str] = {}
for f in sorted(f for d in SOURCES for f in d.rglob('*.swift')):
    src = f.read_text()
    for m in PATTERN.finditer(src):
        key = unescape(m.group(1))
        at = f'{f.relative_to(ROOT)}:{src[:m.start()].count(chr(10)) + 1}'
        if '\\(' in key:
            problems.append(f'{at}: interpolated literal, use t("… {{name}}", […]): {key}')
            continue
        if not re.search(r'[A-Za-z]{2}', key):
            continue
        used.setdefault(key, at)

catalog = json.loads(CATALOG.read_text())
strings = catalog.get('strings', {})
for key, at in sorted(used.items()):
    pt = strings.get(key, {}).get('localizations', {}).get('pt-BR', {}).get('stringUnit', {}).get('value')
    if pt is None:
        problems.append(f'{at}: no pt-BR for {json.dumps(key, ensure_ascii=False)}')
    elif holes(pt) != holes(key):
        problems.append(f'{at}: placeholders differ in {json.dumps(key, ensure_ascii=False)}')
for key in sorted(strings):
    if key not in used:
        problems.append(f'Localizable.xcstrings: unused entry {json.dumps(key, ensure_ascii=False)}')

if problems:
    print('\n'.join(problems))
    print(f'\n{len(problems)} i18n problem(s)')
    sys.exit(1)
print(f'i18n ok: {len(used)} strings')
