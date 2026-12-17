# Changelog

All notable changes to `@omgbase/git-adapter` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/) (pre-1.0: a minor bump may break).

## [0.1.10] - 2026-12-17

### Patch
- Dependency pins moved: .

## [0.1.9] - 2026-12-09

### Patch
- Dependency pins moved: .

## [0.1.8] - 2026-12-03

### Patch
- Dependency pins moved: .

## [0.1.7] - 2026-11-19

### Patch
- Dependency pins moved: .

## [0.1.6] - 2026-11-07

### Patch
- Dependency pins moved: .

## [0.1.5] - 2026-11-06

### Patch
- Dependency pins moved: .

## [0.1.4] - 2026-11-03

### Patch
- Dependency pins moved: .

## [0.1.3] - 2026-11-03

### Patch
- Dependency pins moved: .

## [0.1.2] - 2026-11-01

### Patch
- Dependency pins moved: .

## [0.1.1] - 2026-10-27

### Patch
- Dependency pins moved: .

### Notes
- Publish `@omgbase/git-adapter` instead of keeping it `private`. The package was
  marked `private: true` and had never reached npm, but `omgbase` (the CLI)
  declares it as an ordinary runtime dependency and `packages/cli/src/seams.ts`
  imports it statically to register the Git history provider at process start —
  so the published `omgbase@0.30.0` has been uninstallable since it shipped:

  ```
  $ npm install omgbase@0.30.0
  npm error code E404
  npm error 404  The requested resource '@omgbase/git-adapter@^0.1.0' could not be found
  ```

  Making it public at its current `0.1.0` satisfies that existing `^0.1.0` range,
  so the broken install is repaired without republishing the CLI. Brought in line
  with every other published package: `publishConfig.access = "public"` (a scoped
  package is `restricted` by default) and `LICENSE` added to the package and to
  `files`. No code change — the version does not move.
