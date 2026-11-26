#!/usr/bin/env bash
exec node --no-warnings "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/cli.mjs" "$@"
