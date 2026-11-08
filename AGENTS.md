# CanAgent — workspace laws (binding for every agent session)

## OWNERSHIP & LICENSING LAW (permanent — never soften)
1. **VENDoring LAW**: any external file entering this repo must carry its
   license notice IN THE SAME COMMIT (a LICENSE file next to it, or an entry
   in `THIRD-PARTY-NOTICES.md`). An external file without its license =
   REJECTED — delete it on sight.
2. **NO CLOSED-SOURCE COPYING**: never copy literal text, code, examples, or
   assets from proprietary/closed products into this repo — not even as a
   "reference kept around". The clean-room method is the only path: read the
   idea → close the source → write from understanding in OUR style, OUR
   examples, OUR tools. Mechanical rephrasing of the same sentences is also
   forbidden.
3. **AUTHORED = OURS**: every new doc/skill/plugin is written originally and
   carries correct attribution (`author: CanAgent` in manifests; licensed
   reference material keeps its upstream notice untouched — never strip or
   re-license it).
4. **NO GPL**: GPL/LGPL/AGPL components are never vendored, linked, or
   bundled — permissive licenses only (MIT / Apache-2.0 / BSD).
5. **SHIPPING TRUTH**: `plugins/` is development reference only and is NOT
   part of the shipped product; `THIRD-PARTY-NOTICES.md` must cover everything
   that DOES ship (ui/vendor bundles, npm deps, the Electron/Node toolchain).
6. **HISTORY HYGIENE**: proprietary third-party content must never be
   committed to git. If such content is ever found tracked, remove it from
   tracking AND from history (filter), not just from the worktree.

## WINDOWS SHELL REMINDER
- The bash tool runs cmd.exe here. Prefer the native tools (read/write/edit/glob/grep/list/walk) over shell cat/find.
