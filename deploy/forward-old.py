#!/usr/bin/env python3
"""Forward an old web address to the new one (used by deploy/change-domain.sh).

Usage: forward-old.py <nginx site file> <new address>

In every `server { … }` block of the file whose server_name doesn't include the new address, a line
    return 301 https://<new address>$request_uri;
is added right after server_name, so any page of the old address goes to the same page of the new one.
Lines certbot added (its own http → https step) still run first. Run again: nothing changes. Prints "changed" or "same".
"""
import re
import sys

path, new = sys.argv[1], sys.argv[2]
text = open(path, encoding='utf-8').read()
line = '    return 301 https://%s$request_uri; # moved to the new address (deploy/change-domain.sh)' % new
out, changed = [], False
for ln in text.splitlines():
    out.append(ln)
    m = re.match(r'\s*server_name\s+([^;]*);', ln)
    if m and new not in m.group(1).split():
        out.append(line)
        changed = True
if 'return 301 https://%s$request_uri' % new in text:
    print('same')
    sys.exit(0)
if changed:
    open(path, 'w', encoding='utf-8').write('\n'.join(out) + '\n')
    print('changed')
else:
    print('same')
