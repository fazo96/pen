# The Claude Code that Construct's Claude agent runs: nixpkgs' recipe at the
# release in claude-code-manifest.json, unless nixpkgs already has a newer one
# (nixpkgs lags behind, and a new model needs a new Claude Code). Bumping it is
# in docs/development.md#nix.
{ lib, claude-code }:

let
  manifest = lib.importJSON ./claude-code-manifest.json;
in
if lib.versionOlder claude-code.version manifest.version then
  claude-code.override { inherit manifest; }
else
  claude-code
