---
npm:
  "@omgbase/oqx-syntax": patch
---
The generated `vscode/package.json` carries the package version again: the 2.1.1 release left it at 2.1.0, which failed the package's own "generated assets are current" test.
